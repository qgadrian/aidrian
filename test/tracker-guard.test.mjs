import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { hookCall } from './hook-call.mjs';

import { nameMatches } from '../plugins/aidrian/lib/agent-gates.mjs';
import { expandTracker, TRACKERS } from '../plugins/aidrian/lib/trackers/index.mjs';
import { fold } from '../plugins/aidrian/lib/lesson-inbox.mjs';
import { bodyHash, judgeTrackerWrite, readsByName, readTrackerValue, runCallKind, runWriteRefusal, trackerOfEndpoint, trackerOfTool, unlistedTool } from '../plugins/aidrian/lib/tracker-guard.mjs';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';

const PLUGIN = path.resolve(import.meta.dirname, '../plugins/aidrian');
const MODULE = path.join(PLUGIN, 'lib/tracker-guard.mjs');
const PRE = path.join(PLUGIN, 'scripts/hook-tracker-pre.mjs');
const POST = path.join(PLUGIN, 'scripts/hook-tracker-post.mjs');
const END = path.join(PLUGIN, 'scripts/hook-session-end.mjs');
const AGENT_POST = path.join(PLUGIN, 'scripts/hook-agent-post.mjs');
const CLI = path.join(PLUGIN, 'bin/aidrian');
const PROBE = path.resolve(import.meta.dirname, 'fixtures/tracker-probe-mcp.mjs');

const EXPECT = 'https://tracker.example/acme';
const READ = 'mcp__x__get_workspace';
const WRITE = 'mcp__x__save_issue';
const UUID = '2f6c1e0a-9b3d-4c7e-8a15-6d0f4b2c9e11';

const tracker = {
  enabled: true,
  workspace: { expect: EXPECT, field: 'url' },
  readTools: [READ],
  writeTools: ['mcp__x__save_*', 'mcp__x__delete_issue'],
  team: { key: 'NOTES', values: ['Notes'], createFields: ['team'], keyFields: ['id', 'issueId'] },
  project: { values: ['Notes launch'], field: 'project' },
};
const config = (overrides = {}) => ({ tracker: { ...tracker, ...overrides }, names: { human: 'the Human', ai: null } });
const record = (value = EXPECT) => ({ value, unreadable: false, tool: READ, at: '2026-11-04T10:00:00.000Z' });
const unreadable = { value: null, unreadable: true, tool: READ, at: '2026-11-04T10:00:00.000Z' };
const denial = (input = {}, seen = record(), { settings = config(), tool = WRITE, options } = {}) =>
  judgeTrackerWrite(settings, tool, input, seen, options);
const judge = (...call) => denial(...call)?.reason ?? null;

const OK = { url: EXPECT };
const text = (body) => ({ type: 'text', text: body });

test('the reader takes the value from an object', () => {
  assert.equal(readTrackerValue(OK, 'url'), EXPECT);
});

test('the reader takes the value from a JSON string', () => {
  assert.equal(readTrackerValue(JSON.stringify(OK), 'url'), EXPECT);
});

test('the reader takes the value from a content-block array', () => {
  assert.equal(readTrackerValue([text(JSON.stringify(OK))], 'url'), EXPECT);
  assert.equal(readTrackerValue(JSON.stringify([text(JSON.stringify(OK))]), 'url'), EXPECT);
});

test('the reader takes the value from the shape observed on Codex', () => {
  assert.equal(readTrackerValue({ content: [text(JSON.stringify(OK))] }, 'url'), EXPECT);
  assert.equal(readTrackerValue(JSON.stringify({ content: [text(JSON.stringify(OK))] }), 'url'), EXPECT);
});

// What Claude Code 2.1.318 sent to a PostToolUse hook for a real get_workspace call, with the values replaced: the same
// shape on the plugin's server and on the claude.ai connector.
const CLAUDE_CODE_READ = [text(JSON.stringify({ id: 'redacted-id', name: 'Redacted', url: EXPECT }))];

test('the reader takes the value from the shape observed on Claude Code', () => {
  assert.equal(readTrackerValue(CLAUDE_CODE_READ, 'url'), EXPECT);
});

test('the reader parses the first text block holding JSON, past blocks that hold none', () => {
  const blocks = [{ type: 'image', data: 'x' }, 'stray', text('Connected workspace:'), text(JSON.stringify(OK))];
  assert.equal(readTrackerValue(blocks, 'url'), EXPECT);
  assert.equal(readTrackerValue([{ url: EXPECT }, text(JSON.stringify(OK))], 'url'), EXPECT);
});

test('a block that is not a text block is never read, even when it carries JSON', () => {
  const other = '{"url":"https://other.example"}';
  assert.equal(readTrackerValue([{ type: 'resource', text: other }, text(JSON.stringify(OK))], 'url'), EXPECT);
  assert.equal(readTrackerValue({ content: [{ text: other }, text(JSON.stringify(OK))] }, 'url'), EXPECT);
});

test('the reader stops at the first block holding JSON, even when it lacks the field', () => {
  assert.equal(readTrackerValue([text('{"name":"acme"}'), text(JSON.stringify(OK))], 'url'), null);
  assert.equal(readTrackerValue([text('3'), text(JSON.stringify(OK))], 'url'), null);
});

test('an object that has the field keeps it, even beside content blocks', () => {
  assert.equal(readTrackerValue({ url: EXPECT, content: [text('{"url":"https://other.example"}')] }, 'url'), EXPECT);
});

test('a response with no value reads as null', () => {
  const empty = [
    undefined, null, 7, true, '', 'not json', '"just text"', '{"url":', [], {}, { content: [] }, { content: 'text' }, [text('no json here')],
    { url: '' }, { url: '   ' }, { url: 12 }, { url: null }, { url: { href: EXPECT } }, { name: 'acme' }, [{ url: EXPECT }], { content: [{ type: 'text' }] },
  ];
  for (const response of empty) assert.equal(readTrackerValue(response, 'url'), null, JSON.stringify(response));
});

test('the reader follows the field it is given, not a fixed name', () => {
  assert.equal(readTrackerValue({ url: EXPECT, slug: 'acme' }, 'slug'), 'acme');
  assert.equal(readTrackerValue({ url: EXPECT }, 'slug'), null);
});

// What a live Linear connection that names its tools in PascalCase answers GetCurrentUser with: the workspace sits two
// levels down, under the user's organization, and only when the call selects it. A bare call reports no workspace at all.
const CURRENT_USER = { user: { id: 'redacted-id', organization: { id: 'redacted-id', name: 'Redacted', url: EXPECT } } };
const CURRENT_USER_BARE = { user: { id: 'redacted-id', name: 'Redacted', timezone: 'UTC', status: 'active' } };

test('the reader follows a nested field path, in every response shape', () => {
  const field = 'user.organization.url';
  assert.equal(readTrackerValue(CURRENT_USER, field), EXPECT);
  assert.equal(readTrackerValue(JSON.stringify(CURRENT_USER), field), EXPECT);
  assert.equal(readTrackerValue([text(JSON.stringify(CURRENT_USER))], field), EXPECT);
  assert.equal(readTrackerValue({ content: [text(JSON.stringify(CURRENT_USER))] }, field), EXPECT);
});

test('a path that stops short of text reads as null, so such a read clears nothing', () => {
  for (const response of [CURRENT_USER_BARE, { user: null }, { user: 'acme' }, { user: { organization: {} } }, { user: { organization: { url: '' } } }, {}]) {
    assert.equal(readTrackerValue(response, 'user.organization.url'), null, JSON.stringify(response));
  }
  assert.equal(readTrackerValue({ url: EXPECT }, 'user.organization.url'), null, 'a path is never met by a field of its last name alone');
  assert.equal(readTrackerValue(CURRENT_USER, 'url'), null, 'and a plain field never reaches into a nested object');
});

test('the reader takes the first of several field paths that holds text, so one key serves two reads', () => {
  const fields = ['user.organization.url', 'url'];
  assert.equal(readTrackerValue(CLAUDE_CODE_READ, fields), EXPECT, 'the flat read of get_workspace');
  assert.equal(readTrackerValue(CURRENT_USER, fields), EXPECT, 'the nested read of GetCurrentUser');
  assert.equal(readTrackerValue(CURRENT_USER_BARE, fields), null, 'and a read that reports neither');
  assert.equal(readTrackerValue(OK, []), null, 'a list with no path reads nothing');
  // The first path that holds text wins, so a broad path listed first would shadow every specific one after it: the
  // adapter's own list runs most specific first for that reason.
  const both = { url: 'https://other.example', user: { organization: { url: EXPECT } } };
  assert.equal(readTrackerValue(both, fields), EXPECT, 'the specific path, listed first');
  assert.equal(readTrackerValue(both, ['url', 'user.organization.url']), 'https://other.example', 'and a broad one first shadows it');
});

test('a direct object still beats a content block, whichever path each holds the workspace at', () => {
  // lib/hosts/response.mjs promises the most direct object first, and a path list never reorders that: the whole of one
  // object is tried before the next, so a field of a block never beats a field of the response itself.
  const fields = ['user.organization.url', 'url'];
  const direct = { user: { organization: { url: EXPECT } }, content: [text(JSON.stringify({ url: 'https://other.example' }))] };
  assert.equal(readTrackerValue(direct, fields), EXPECT, 'the direct object holds the nested path');
  const flat = { url: EXPECT, content: [text(JSON.stringify({ user: { organization: { url: 'https://other.example' } } }))] };
  assert.equal(readTrackerValue(flat, fields), EXPECT, 'and the direct object holds the broad one');
});

test('a tracker that is off, or a tool outside writeTools, passes', () => {
  assert.equal(judge({}, null, { settings: config({ enabled: false }) }), null);
  assert.equal(judge({}, null, { settings: config({ enabled: 'true' }) }), null);
  assert.equal(judge({}, null, { settings: { names: { human: 'the Human', ai: null } } }), null);
  assert.equal(judge({}, null, { tool: READ }), null);
  assert.equal(judge({}, null, { tool: 'mcp__x__delete_issue_label' }), null);
  assert.equal(judgeTrackerWrite(config(), undefined, {}, null), null);
});

test('writeTools match exactly, or by a trailing *', () => {
  assert.equal(nameMatches('mcp__x__delete_issue', 'mcp__x__delete_issue'), true);
  assert.equal(nameMatches('mcp__x__delete_issue', 'mcp__x__delete_issue_label'), false);
  assert.equal(nameMatches('mcp__x__save_*', 'mcp__x__save_comment'), true);
  assert.equal(nameMatches('mcp__x__save_*', 'mcp__x__get_issue'), false);
  assert.match(judge({}, null, { tool: 'mcp__x__delete_issue' }), /has not read/);
  assert.match(judge({}, null, { tool: 'mcp__x__save_comment' }), /has not read/);
});

test('rule 1: a write with no read refuses and names the read tool; a record passes', () => {
  assert.match(judge({}, null), /mcp__x__get_workspace/);
  assert.match(judgeTrackerWrite(config(), WRITE, {}, undefined).reason, /mcp__x__get_workspace/);
  assert.equal(judge({}, record()), null);
  const several = judge({}, null, { settings: config({ readTools: [READ, 'mcp__x__whoami'] }) });
  assert.match(several, /mcp__x__get_workspace or mcp__x__whoami/);
});

test('rule 1 names the field the read must report, so a read that selects its fields is called right', () => {
  assert.match(judge({}, null), /url/, 'the plain field');
  const nested = config({ workspace: { expect: EXPECT, field: 'user.organization.url' } });
  assert.match(judge({}, null, { settings: nested }), /user\.organization\.url/);
  const several = config({ workspace: { expect: EXPECT, field: ['user.organization.url', 'url'] } });
  assert.match(judge({}, null, { settings: several }), /user\.organization\.url or url/);
});

// The defect #1276 reports: the adapter's read must be a tool the connection offers, and calling it must clear the rule.
test('Linear asks for a read its live connection offers, and that read, called so it reports the workspace, clears rule 1', () => {
  const linear = TRACKERS.find((each) => each.id === 'linear');
  const expanded = expandTracker({ enabled: true, workspace: { expect: EXPECT }, team: { key: 'NOTES', values: ['Notes'] } }, linear);
  const settings = { tracker: { ...expanded, project: null }, names: { human: 'the Human', ai: null } };
  const write = 'mcp__linear__CreateIssue';
  const refusal = judgeTrackerWrite(settings, write, {}, null);
  assert.match(refusal.reason, /GetCurrentUser/, 'the connection offers no get_workspace, so the refusal must name a tool it has');
  const { field } = settings.tracker.workspace;
  const seen = (response, tool) => {
    const value = readTrackerValue(response, field);
    return { value, unreadable: value === null, tool: `mcp__linear__${tool}`, at: '2026-12-26T10:00:00.000Z' };
  };
  assert.equal(judgeTrackerWrite(settings, write, {}, seen(CURRENT_USER, 'GetCurrentUser')), null, 'the read the refusal names clears it');
  assert.equal(judgeTrackerWrite(settings, write, {}, seen(CLAUDE_CODE_READ, 'get_workspace')), null, 'and so does the read an older connection offers');
  const bare = seen(CURRENT_USER_BARE, 'GetCurrentUser');
  assert.equal(bare.value, null, 'a call that selects no organization reports no workspace');
  assert.match(judgeTrackerWrite(settings, write, {}, bare).reason, /returned no/, 'so it clears nothing');
  assert.match(judgeTrackerWrite(settings, write, {}, seen({ user: { organization: { url: 'https://other.example' } } }, 'GetCurrentUser')).reason, /tracker\.workspace\.expect/);
});

test('rule 1 has a way out for a caller with no session, and the other rules still run', () => {
  const options = { skipMissingRecord: true };
  assert.equal(judge({}, null, { options }), null);
  assert.match(judge({ team: 'Other' }, null, { options }), /"Other"/);
  assert.match(judge({ project: 'Other' }, null, { options }), /"Other"/);
  assert.match(judge({}, unreadable, { options }), /returned no url/);
  assert.match(judge({}, record('https://other.example'), { options }), /tracker\.workspace\.expect/);
});

test('rule 1 and the other workspace rules skip when workspace is unset', () => {
  const settings = config({ workspace: null, readTools: [] });
  assert.equal(judge({}, null, { settings }), null);
  assert.equal(judge({}, unreadable, { settings }), null);
  assert.equal(judge({}, record('https://other.example'), { settings }), null);
  assert.match(judge({ team: 'Other' }, null, { settings }), /"Other"/);
});

test('rule 2: an unreadable record refuses, says what the read lacked, offers the read again, and asks the Human to fix it', () => {
  const reason = judge({}, unreadable);
  assert.match(reason, /the read returned no url/);
  assert.match(reason, /mcp__x__get_workspace/);
  assert.match(reason, /the Human/);
  assert.match(reason, /connection/);
  assert.match(reason, /tracker\.workspace\.field/);
  // A read that chooses the fields it answers with reports nothing until it is asked for this one, which the agent can fix itself.
  assert.match(reason, /Call mcp__x__get_workspace again so it reports url/);
  assert.equal(judge({}, record()), null);
});

test('rule 2 reads a record with no text value as unreadable, and names the human the config names', () => {
  for (const seen of [{}, { value: null }, { value: 3 }, { value: '' }, { value: EXPECT, unreadable: true }]) {
    assert.match(judge({}, { ...seen, tool: READ }), /the read returned no url/, JSON.stringify(seen));
  }
  const settings = { ...config(), names: { human: 'Sam', ai: null } };
  assert.match(judge({}, unreadable, { settings }), /Sam/);
});

test('rule 2 names the read that came back empty, not every configured read', () => {
  const settings = config({ readTools: ['mcp__x__whoami', READ] });
  const reason = judge({}, unreadable, { settings });
  assert.match(reason, /mcp__x__get_workspace/);
  assert.doesNotMatch(reason, /mcp__x__whoami/);
});

test('rule 3: another workspace refuses, naming both values and the key; the same one passes', () => {
  const reason = judge({}, record('https://tracker.example/other'));
  assert.match(reason, /"https:\/\/tracker\.example\/other"/);
  assert.match(reason, /"https:\/\/tracker\.example\/acme"/);
  assert.match(reason, /tracker\.workspace\.expect/);
  assert.equal(judge({}, record(EXPECT)), null);
});

test('the workspace compares as exact text, ignoring one trailing / on either side', () => {
  assert.equal(judge({}, record(`${EXPECT}/`)), null);
  assert.equal(judge({}, record(), { settings: config({ workspace: { expect: `${EXPECT}/`, field: 'url' } }) }), null);
  assert.match(judge({}, record(`${EXPECT}//`)), /tracker\.workspace\.expect/);
  assert.match(judge({}, record(EXPECT.toUpperCase())), /tracker\.workspace\.expect/);
  assert.match(judge({}, record(`${EXPECT} `)), /tracker\.workspace\.expect/);
});

test('rule 4: a create value outside team.values refuses, naming both values and the key; a listed one passes', () => {
  const reason = judge({ team: 'Other' });
  assert.match(reason, /"Other"/);
  assert.match(reason, /"Notes"/);
  assert.match(reason, /tracker\.team\.values/);
  assert.match(reason, /\bteam\b/);
  assert.equal(judge({ team: 'Notes' }), null);
});

test('rule 4 passes the team key in a create field, in any case; a listed value stays exact text', () => {
  assert.equal(judge({ team: 'NOTES' }), null);
  assert.equal(judge({ team: 'notes' }), null);
  assert.match(judge({ team: 'Other' }), /"Other"/);
  const settings = config({ team: { ...tracker.team, key: 'NTS' } });
  assert.equal(judge({ team: 'nts' }, record(), { settings }), null);
  assert.equal(judge({ team: 'Notes' }, record(), { settings }), null);
  assert.match(judge({ team: 'notes' }, record(), { settings }), /"notes"/);
});

test('a refused create value is told the team key would pass too', () => {
  assert.match(judge({ team: 'Other' }), /team key "NOTES"/);
  assert.doesNotMatch(judge({ project: 'Other' }), /team key/);
});

test('the team key does not stand in for a project value', () => {
  assert.match(judge({ project: 'NOTES' }), /"NOTES"/);
  assert.match(judge({ project: ['NOTES'] }), /tracker\.project\.values/);
});

test('an array in a create field is judged entry by entry, and the first that fails is named', () => {
  assert.equal(judge({ team: ['Notes'] }), null);
  assert.equal(judge({ team: ['Notes', 'notes', UUID] }), null);
  assert.equal(judge({ project: ['Notes launch', UUID] }), null);
  const mixed = judge({ team: ['Notes', 'Other', 'Another'] });
  assert.match(mixed, /team has "Other"/);
  assert.doesNotMatch(mixed, /Another/);
  assert.match(judge({ project: ['Notes launch', 'Other launch'] }), /project has "Other launch"/);
  assert.match(judge({ team: [7] }), /team has 7/);
  assert.match(judge({ team: [''] }), /team has ""/);
  assert.match(judge({ team: [null] }), /team has null/);
  assert.match(judge({ team: [['Notes']] }), /team has \["Notes"\]/);
});

test('an empty array names no value to check, as an absent field does', () => {
  assert.equal(judge({ team: [] }), null);
  assert.equal(judge({ project: [] }), null);
});

test('rule 4: a key with another prefix refuses, naming both values and the key; the team key passes in any case', () => {
  for (const field of ['id', 'issueId']) {
    const reason = judge({ [field]: 'OTHER-12' });
    assert.match(reason, /"OTHER-12"/);
    assert.match(reason, /"NOTES"/);
    assert.match(reason, /tracker\.team\.key/);
    assert.ok(reason.includes(field));
  }
  assert.match(judge({ id: 'OTHER-12' }), /the item's UUID when it is not an issue/);
  assert.equal(judge({ id: UUID }), null, 'the route the reason offers passes this check');
  assert.equal(judge({ id: 'NOTES-12' }), null);
  assert.equal(judge({ id: 'notes-12' }), null);
  assert.equal(judge({ id: 'NoTeS-12' }), null);
});

test('a key field value not of the form <KEY>-<n> skips the team check only', () => {
  for (const id of [UUID, 'abc123', 'OTHER-', '-12', 'OTHER-12a', 'OTHER-12-3', 'two words-1', 12, ['OTHER-12']]) {
    assert.equal(judge({ id }), null, JSON.stringify(id));
  }
});

test('a UUID in a key field skips the team check and still runs the workspace and project checks', () => {
  assert.equal(judge({ id: UUID }), null);
  assert.match(judge({ id: UUID }, null), /mcp__x__get_workspace/);
  assert.match(judge({ id: UUID }, unreadable), /returned no url/);
  assert.match(judge({ id: UUID }, record('https://other.example')), /tracker\.workspace\.expect/);
  assert.match(judge({ id: UUID, project: 'Other' }), /tracker\.project\.values/);
  assert.match(judge({ id: UUID, team: 'Other' }), /tracker\.team\.values/);
});

test('a UUID in a create field skips that check, in either case', () => {
  assert.equal(judge({ team: UUID }), null);
  assert.equal(judge({ team: UUID.toUpperCase() }), null);
  assert.match(judge({ team: `${UUID}x` }), /tracker\.team\.values/);
});

test('rule 5: a project outside project.values refuses, naming both values; a listed one passes', () => {
  const reason = judge({ project: 'Other launch' });
  assert.match(reason, /"Other launch"/);
  assert.match(reason, /"Notes launch"/);
  assert.match(reason, /tracker\.project\.values/);
  assert.equal(judge({ project: 'Notes launch' }), null);
});

test('a UUID in the project field skips the check; a project identifier or slug must be listed', () => {
  assert.equal(judge({ project: UUID }), null);
  assert.match(judge({ project: 'P-NOTES-12' }), /"P-NOTES-12"/);
  assert.match(judge({ project: 'notes-launch' }), /"notes-launch"/);
  assert.equal(judge({ project: 'notes-launch' }, record(), { settings: config({ project: { values: ['Notes launch', 'notes-launch'], field: 'project' } }) }), null);
});

test('a field absent from the input, or null, has nothing to check; any other value that is not listed refuses', () => {
  assert.equal(judge({}), null);
  assert.equal(judge({ team: null, id: null, project: null }), null);
  assert.equal(judge(null), null);
  assert.equal(judge('not an object'), null);
  assert.match(judge({ team: 7 }), /tracker\.team\.values/);
  assert.match(judge({ team: '' }), /tracker\.team\.values/);
  assert.match(judge({ project: '' }), /tracker\.project\.values/);
});

test('the team and project checks skip when their group is unset', () => {
  assert.equal(judge({ team: 'Other', id: 'OTHER-1' }, record(), { settings: config({ team: null }) }), null);
  assert.equal(judge({ project: 'Other' }, record(), { settings: config({ project: null }) }), null);
});

test('the rules run in order: the first that a call breaks gives the reason', () => {
  const input = { team: 'Other', id: 'OTHER-1', project: 'Other launch' };
  assert.match(judge(input, null), /mcp__x__get_workspace/);
  assert.doesNotMatch(judge(input, null), /tracker\.team/);
  assert.match(judge(input, unreadable), /returned no url/);
  assert.match(judge(input, record('https://other.example')), /tracker\.workspace\.expect/);
  assert.match(judge(input), /tracker\.team\.values/);
  assert.match(judge({ id: 'OTHER-1', project: 'Other launch' }), /tracker\.team\.key/);
  assert.match(judge({ project: 'Other launch' }), /tracker\.project\.values/);
});

test('the fields and values come from the config, so another tracker\'s names work the same', () => {
  const settings = config({
    workspace: { expect: 'acme-org', field: 'organization' },
    readTools: ['mcp__y__me'],
    writeTools: ['mcp__y__update'],
    team: { key: 'ENG', values: ['Engineering'], createFields: ['squad'], keyFields: ['ticket'] },
    project: { values: ['Roadmap'], field: 'board' },
  });
  const seen = { ...record('acme-org'), tool: 'mcp__y__me' };
  const on = (input, read = seen) => judgeTrackerWrite(settings, 'mcp__y__update', input, read)?.reason ?? null;
  assert.equal(on({ squad: 'Engineering', ticket: 'ENG-1', board: 'Roadmap' }), null);
  assert.match(on({}, null), /mcp__y__me/);
  assert.match(on({}, { ...unreadable, tool: 'mcp__y__me' }), /returned no organization/);
  assert.match(on({ squad: 'Sales' }), /squad/);
  assert.match(on({ ticket: 'OPS-1' }), /ticket/);
  assert.match(on({ board: 'Other' }), /board/);
  assert.equal(on({ team: 'Other', id: 'OTHER-1', project: 'Other' }), null);
});

test('a refusal is { match, reason }, and routine when it says so: match is the cause alone, and fits a deny row with its values', () => {
  const REPORT_ROW_CHARS = 120;
  const causes = [
    [denial({}, null), /^this session has not read the connected workspace$/, ['match', 'reason', 'routine']],
    [denial({}, unreadable), /^the read returned no url \(mcp__x__get_workspace\)$/],
    [denial({}, record('https://other.example')), /^the connected workspace is "https:\/\/other\.example", and tracker\.workspace\.expect is "https:\/\/tracker\.example\/acme"$/],
    [denial({ team: 'Other' }), /^team is "Other", and tracker\.team\.values allows "Notes"$/],
    [denial({ id: 'OTHER-1' }), /^id is "OTHER-1", whose prefix is not tracker\.team\.key "NOTES"$/],
    [denial({ project: 'Other' }), /^project is "Other", and tracker\.project\.values allows "Notes launch"$/],
  ];
  for (const [refusal, cause, keys = ['match', 'reason']] of causes) {
    assert.deepEqual(Object.keys(refusal), keys);
    assert.match(refusal.match, cause);
    assert.ok(refusal.match.length <= REPORT_ROW_CHARS, refusal.match);
    assert.ok(refusal.reason.startsWith(`aidrian: this tracker write is refused because ${refusal.match}. `), refusal.reason);
    assert.match(refusal.reason, /\.$/u);
  }
});

test('the workspace mismatch reason asks the Human whether the key is wrong, and tells the agent not to edit it', () => {
  const reason = judge({}, record('https://tracker.example/other'));
  assert.match(reason, /Ask the Human whether tracker\.workspace\.expect is wrong/);
  assert.match(reason, /do not edit the key/);
  assert.doesNotMatch(reason, /change the key/);
  const settings = { ...config(), names: { human: 'Sam', ai: null } };
  assert.match(judge({}, record('https://tracker.example/other'), { settings }), /Ask Sam whether/);
});

test('the team, issue key, and project refusals tell the agent not to edit the key', () => {
  for (const input of [{ team: 'Other' }, { team: ['Other'] }, { id: 'OTHER-1' }, { project: 'Other' }, { project: ['Other'] }]) {
    assert.match(judge(input), /, and do not edit the key\.$/, JSON.stringify(input));
  }
});

// Two servers connected to the workspaces they report: each has a read tool and a write tool.
const twoServers = config({ readTools: ['mcp__a__read', 'mcp__b__read'], writeTools: ['mcp__a__write', 'mcp__b__write'] });
const readOn = (tool, value = EXPECT) => ({ value, unreadable: false, tool, at: '2026-11-04T10:00:00.000Z' });
const NO_READ = /has not read the connected workspace/;

test('a record counts only when its tool is on the write\'s server, and the refusal names that server\'s read', () => {
  const onB = judge({}, readOn('mcp__a__read'), { settings: twoServers, tool: 'mcp__b__write' });
  assert.match(onB, NO_READ);
  assert.match(onB, /Call mcp__b__read so it reports url, then write again/);
  assert.doesNotMatch(onB, /mcp__a__read/);
  const onA = judge({}, readOn('mcp__b__read'), { settings: twoServers, tool: 'mcp__a__write' });
  assert.match(onA, /Call mcp__a__read so it reports url, then write again/);
  assert.doesNotMatch(onA, /mcp__b__read/);
  assert.equal(judge({}, readOn('mcp__a__read'), { settings: twoServers, tool: 'mcp__a__write' }), null);
  const none = judge({}, null, { settings: twoServers, tool: 'mcp__b__write' });
  assert.match(none, /Call mcp__b__read so it reports url, then write again/);
  assert.doesNotMatch(none, /mcp__a__read/);
});

test('a record from another server names no value of that server: a wrong workspace there gives the no-read refusal', () => {
  const reason = judge({}, readOn('mcp__a__read', 'https://other.example'), { settings: twoServers, tool: 'mcp__b__write' });
  assert.match(reason, NO_READ);
  assert.doesNotMatch(reason, /other\.example/);
});

test('with no read tool listed on the write\'s server, the refusal asks the Human for one, since no read can clear it', () => {
  const settings = config({ readTools: ['mcp__a__read'], writeTools: ['mcp__b__write'] });
  for (const seen of [null, readOn('mcp__a__read')]) {
    const reason = judge({}, seen, { settings, tool: 'mcp__b__write' });
    assert.match(reason, NO_READ);
    assert.match(reason, /Ask the Human to add a read tool on this server to tracker\.readTools, and do not edit the key/);
    assert.doesNotMatch(reason, /mcp__a__read/);
  }
});

test('a record with no tool, or that is no record, belongs to no server and gives the no-read refusal', () => {
  for (const seen of [{}, { value: EXPECT }, { value: EXPECT, tool: 7 }, { value: EXPECT, tool: 'Bash' }, 'broken']) {
    assert.match(judge({}, seen), NO_READ, JSON.stringify(seen));
  }
});

test('a server ends at the first double underscore, so single underscores stay in its name and double ones stay in the tool', () => {
  const held = (read, write) => judge({}, readOn(read), { settings: config({ readTools: [read], writeTools: [write] }), tool: write });
  assert.equal(held('mcp__plugin_a_b__read', 'mcp__plugin_a_b__write'), null);
  assert.equal(held('mcp__a__read', 'mcp__a__write_issue'), null);
  assert.equal(held('mcp__a__get__workspace', 'mcp__a__write'), null, 'a double underscore in the tool name stays in the tool');
  assert.match(held('mcp__plugin_a__read', 'mcp__plugin_a_b__write'), NO_READ, 'one server\'s name starting another\'s is another server');
  assert.match(held('mcp__plugin_a_b__read', 'mcp__plugin_a__write'), NO_READ);
  assert.match(held('mcp__my__read', 'mcp__my_server__write'), NO_READ);
  assert.equal(held('mcp__a__read', 'mcp__a__b__write'), null, 'the limit: a server named a__b reads as server a');
});

test('a write tool with no server gets its own next step, even with a read tool that has no server either', () => {
  for (const readTools of [[READ], ['mcp__solo_read']]) {
    const settings = config({ readTools, writeTools: ['mcp__solo'] });
    for (const seen of [null, record(), readOn('mcp__solo_read')]) {
      const reason = judge({}, seen, { settings, tool: 'mcp__solo' });
      assert.match(reason, /tracker\.writeTools names this tool with no server, so no read can clear it/);
      assert.match(reason, /Ask the Human to correct that entry, and do not edit the key\.$/);
      assert.doesNotMatch(reason, /Call |add a read tool/);
    }
  }
});

test('skipMissingRecord also covers a record from another server, which no read could replace', () => {
  const options = { skipMissingRecord: true };
  const seen = readOn('mcp__a__read', 'https://other.example');
  assert.equal(judge({}, seen, { settings: twoServers, tool: 'mcp__b__write', options }), null);
  assert.match(judge({ team: 'Other' }, seen, { settings: twoServers, tool: 'mcp__b__write', options }), /tracker\.team\.values/);
  assert.match(judge({}, seen, { settings: twoServers, tool: 'mcp__a__write', options }), /tracker\.workspace\.expect/);
});

test('the only routine refusal is the no-read one a listed read clears', () => {
  assert.equal(denial({}, null).routine, true);
  assert.equal(denial({}, readOn('mcp__a__read'), { settings: twoServers, tool: 'mcp__b__write' }).routine, true, 'a read on another server asks for the same step');
  const others = [
    denial({}, unreadable),
    denial({}, record('https://other.example')),
    denial({ team: 'Other' }),
    denial({ id: 'OTHER-1' }),
    denial({ project: 'Other' }),
    denial({}, null, { settings: config({ readTools: ['mcp__a__read'], writeTools: ['mcp__b__write'] }), tool: 'mcp__b__write' }),
    denial({}, null, { settings: config({ writeTools: ['mcp__solo'] }), tool: 'mcp__solo' }),
  ];
  for (const refusal of others) assert.equal(refusal.routine, undefined, refusal.match);
});

test('an unlisted tool is on a server the lists name, in neither list, with no name that says it reads', () => {
  const unlisted = (tool, settings = tracker) => unlistedTool(settings, tool);
  for (const tool of [
    'mcp__x__archive_issue', 'mcp__x__mark_notification', 'mcp__x__getter', 'mcp__x__listen', 'mcp__x__set_list', 'mcp__x__Getter', 'mcp__x__ArchiveIssue',
    // `mcp__x__save_*` matches as it is written, so a respelling of its tools is noted until a whole name lists it.
    'mcp__x__SaveIssue', 'mcp__x__saveissue',
  ]) {
    assert.equal(unlisted(tool), true, tool);
  }
  for (const tool of [
    READ, WRITE, 'mcp__x__delete_issue',
    // A connection that names the same tools in PascalCase, and a host that runs a name's words together.
    'mcp__x__Get_issue', 'mcp__x__GetIssue', 'mcp__x__ListIssues', 'mcp__x__getworkspace', 'mcp__x__DeleteIssue', 'mcp__x__deleteissue',
    'mcp__x__get_issue', 'mcp__x__getIssue', 'mcp__x__get-issue', 'mcp__x__list_issues', 'mcp__x__search', 'mcp__x__read_file', 'mcp__x__find_user',
    'mcp__x__fetch_page', 'mcp__x__query_items', 'mcp__x__view_item', 'mcp__x__show_item', 'mcp__x__describe_item', 'mcp__x__whoami',
    'mcp__other__archive_issue', 'mcp__xy__archive_issue', 'mcp__solo', 'Bash', '', undefined, 42, ['mcp__x__archive_issue'],
  ]) {
    assert.equal(unlisted(tool), false, String(tool));
  }
  assert.equal(unlisted('mcp__b__archive', { readTools: ['mcp__b__read'], writeTools: [] }), true, 'a read tool alone names the server');
  assert.equal(unlisted('mcp__b__archive', { readTools: [], writeTools: ['mcp__b__save_*'] }), true, 'a write pattern alone names the server');
  assert.equal(unlisted('mcp__b__archive', { readTools: [], writeTools: ['mcp__*'] }), false, 'the widest pattern lists every tool');
  assert.equal(unlisted('mcp__b__archive', { readTools: [], writeTools: ['mcp__b*'] }), false, 'a pattern with no server still lists what it matches');
  assert.equal(unlisted('mcp__c__archive', { readTools: [], writeTools: ['mcp__b*'] }), false, 'and names no server');
});

test('the module and its hooks name no tracker', () => {
  for (const file of [MODULE, PRE, POST]) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), /linear|jira|github|gitlab|asana|trello|notion|clickup|youtrack/iu, file);
  }
});

// The hooks run as processes, in a git repository of their own with `settings` as its config.json: as given when it is a
// string, such as text that does not parse. With null, the folder is no project.
let sessions = 0;
// A session in a fresh repository with `settings`. Its hooks are called in this process, as the host runs their
// scripts; `runProcess` runs a script as its own process, and `{ spawn: true }` sends every call through it.
function project(t, settings = { version: 1, tracker }, { spawn = false } = {}) {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-tracker-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const dir = path.join(base, 'repo');
  spawnSync('git', ['init', '-q', '-b', 'main', dir]);
  if (settings !== null) {
    mkdirSync(path.join(dir, '.aidrian'));
    writeFileSync(path.join(dir, '.aidrian/config.json'), typeof settings === 'string' ? settings : JSON.stringify(settings));
  }
  const temp = path.join(base, 'tmp');
  mkdirSync(temp);
  const state = path.join(base, 'state');
  const env = { ...process.env, XDG_STATE_HOME: state, TMPDIR: temp };
  const session = `session-${sessions += 1}`;
  const options = (input) => ({ input: JSON.stringify({ cwd: dir, session_id: session, ...input }), encoding: 'utf8', env });
  const runProcess = async (script, input) => spawnSync(process.execPath, [script], options(input));
  const run = spawn ? runProcess : (script, input) => hookCall(script, options(input));
  // The project's state folder, found on disk: `aidrian state` exits 1 on a config whose problems `check` reports.
  const stateRows = (file) => {
    const projects = path.join(state, 'aidrian/projects');
    const found = existsSync(projects) ? readdirSync(projects).map((id) => path.join(projects, id, file)).find(existsSync) : null;
    return found ? readFileSync(found, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
  };
  return {
    base,
    dir,
    temp,
    counts: path.join(state, 'aidrian', 'hook-counts'),
    state,
    session,
    env,
    log: () => stateRows('dispatch-log.jsonl'),
    file: (id = session) => path.join(state, 'aidrian/sessions', `${id}.tracker.json`),
    read: (response = OK, input = {}) => run(POST, { tool_name: READ, tool_response: response, ...input }),
    write: (input = {}, extra = {}) => run(PRE, { tool_name: WRITE, tool_input: input, ...extra }),
    end: (extra = {}) => run(END, extra),
    inbox: () => stateRows('lessons/inbox.jsonl'),
    run,
    runProcess,
    stateFiles: () => (existsSync(state) ? readdirSync(state, { recursive: true }) : []),
    report: (args) => spawnSync(CLI, ['report', ...args], { cwd: dir, env, encoding: 'utf8' }),
  };
}

const assertRuns = ({ status, stderr }, label) => assert.deepEqual([status, stderr], [0, ''], label);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('a write is refused before a read, allowed after a matching one, and refused again after a later mismatched read', async (t) => {
  // The real scripts, as the host runs them.
  const { read, write } = project(t, undefined, { spawn: true });
  const before = await write();
  assert.equal(before.status, 2);
  assert.match(before.stderr, /has not read the connected workspace/);
  assert.match(before.stderr, /mcp__x__get_workspace/);

  assertRuns(await read());
  assertRuns(await write());

  assertRuns(await read({ url: 'https://tracker.example/other' }));
  const after = await write();
  assert.equal(after.status, 2);
  assert.match(after.stderr, /"https:\/\/tracker\.example\/other"/);
  assert.match(after.stderr, /Ask the Human whether tracker\.workspace\.expect is wrong/);

  assertRuns(await read());
  assertRuns(await write());
});

test('a read under a name the same entry covers in another spelling lands its record and clears the write', async (t) => {
  // The recorder, unlistedTool and judgeTrackerWrite read one `readTools` entry, so a host that respells `get_workspace`
  // must land a record through it: a suppressed lesson and no record would refuse every write with a read already made.
  const { file, run, write, inbox } = project(t);
  assertRuns(await run(POST, { tool_name: 'mcp__x__GetWorkspace', tool_response: OK }));
  assert.deepEqual(JSON.parse(readFileSync(file(), 'utf8')).value, EXPECT);
  assertRuns(await write());
  assert.deepEqual(inbox().map((row) => row.key), [], 'and the read asks for no lesson');
});

test('a read in the shape observed on Claude Code clears the write', async (t) => {
  const { file, read, write } = project(t);
  assertRuns(await read(CLAUDE_CODE_READ));
  assert.deepEqual(JSON.parse(readFileSync(file(), 'utf8')).value, EXPECT);
  assertRuns(await write());
});

test('no tracker hook runs on a failed read, so it leaves the record as it was', () => {
  const { hooks } = JSON.parse(readFileSync(path.join(PLUGIN, 'hooks/hooks.json'), 'utf8'));
  assert.ok(JSON.stringify(hooks.PostToolUse).includes('hook-tracker-post.mjs'));
  assert.ok(!JSON.stringify(hooks.PostToolUseFailure ?? []).includes('hook-tracker-post.mjs'));
});

test('the probe server speaks MCP: initialize, tools/list, a read, a write that does nothing, and a failed read', () => {
  const lines = [
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } } },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/list' },
    { id: 3, method: 'tools/call', params: { name: 'get_workspace', arguments: {} } },
    { id: 4, method: 'tools/call', params: { name: 'save_issue', arguments: { team: 'Notes', title: 'x' } } },
    { id: 5, method: 'tools/call', params: { name: 'get_workspace', arguments: { fail: true } } },
  ].map((line) => JSON.stringify({ jsonrpc: '2.0', ...line })).join('\n');
  const env = { ...process.env, TRACKER_PROBE_URL: EXPECT };
  delete env.NODE_TEST_CONTEXT;
  const { status, stdout } = spawnSync(process.execPath, [PROBE], { input: `${lines}\n`, encoding: 'utf8', env });
  assert.equal(status, 0);
  const answers = stdout.trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(answers.map(({ id }) => id), [1, 2, 3, 4, 5], 'the notification gets no answer');
  assert.equal(answers[0].result.protocolVersion, '2025-06-18');
  assert.deepEqual(answers[1].result.tools.map(({ name }) => name), ['get_workspace', 'save_issue']);
  assert.equal(readTrackerValue(answers[2].result.content, 'url'), EXPECT);
  assert.match(answers[3].result.content[0].text, /did nothing/);
  assert.equal(answers[4].result.isError, true);
});

test('the probe server exits at once under the test runner, which holds its stdin open', () => {
  const line = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' });
  const { status, stdout } = spawnSync(process.execPath, [PROBE], { input: `${line}\n`, encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: 'child-v8' } });
  assert.deepEqual([status, stdout], [0, '']);
});

test('the post hook records { value, unreadable, tool, at }, and the latest read replaces an earlier one', async (t) => {
  const { file, read } = project(t);
  assertRuns(await read());
  const first = JSON.parse(readFileSync(file(), 'utf8'));
  assert.deepEqual(Object.keys(first), ['value', 'unreadable', 'tool', 'at']);
  assert.deepEqual([first.value, first.unreadable, first.tool], [EXPECT, false, READ]);
  assert.equal(new Date(first.at).toISOString(), first.at);

  assertRuns(await read('not json'));
  const second = JSON.parse(readFileSync(file(), 'utf8'));
  assert.deepEqual([second.value, second.unreadable, second.tool], [null, true, READ]);
});

test('a read with no value refuses a write and asks the Human, until a later read has one', async (t) => {
  const { read, write } = project(t);
  assertRuns(await read({ name: 'acme' }));
  const refused = await write();
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /the read returned no url \(mcp__x__get_workspace\)/);
  assertRuns(await read({ content: [text(JSON.stringify(OK))] }));
  assertRuns(await write());
});

test('only a tool in readTools leaves a record, and it never replaces one', async (t) => {
  const { file, read, run, write } = project(t);
  assertRuns(await run(POST, { tool_name: 'mcp__x__get_issue', tool_response: { url: 'https://other.example' } }));
  assertRuns(await run(POST, { tool_name: WRITE, tool_response: { url: 'https://other.example' } }));
  assert.equal(existsSync(file()), false);
  assertRuns(await read());
  assertRuns(await run(POST, { tool_name: 'mcp__x__get_issue', tool_response: { url: 'https://other.example' } }));
  assertRuns(await write());
});

test('one record serves one server: a read on a clears a write on a and not on b, and a read on b takes its place', async (t) => {
  const settings = { version: 1, tracker: { ...tracker, readTools: ['mcp__a__read', 'mcp__b__read'], writeTools: ['mcp__a__write', 'mcp__b__write'] } };
  const { read, write } = project(t, settings);
  const on = (server) => write({}, { tool_name: `mcp__${server}__write` });
  const readOnServer = (server, response = OK) => read(response, { tool_name: `mcp__${server}__read` });

  assertRuns(await readOnServer('a'));
  assertRuns(await on('a'));
  const refusedOnB = await on('b');
  assert.equal(refusedOnB.status, 2);
  assert.match(refusedOnB.stderr, /Call mcp__b__read so it reports url, then write again/);

  assertRuns(await readOnServer('b'));
  assertRuns(await on('b'));
  const refusedOnA = await on('a');
  assert.equal(refusedOnA.status, 2);
  assert.match(refusedOnA.stderr, /Call mcp__a__read so it reports url, then write again/);

  assertRuns(await readOnServer('a'));
  assertRuns(await on('a'));
  assertRuns(await readOnServer('b', { url: 'https://other.example' }));
  assert.match((await on('b')).stderr, /"https:\/\/other\.example"/);
  assert.match((await on('a')).stderr, /Call mcp__a__read/, 'the mismatched read on b replaced the good read on a');
});

test('a session whose record cannot be saved skips the no-read rule and keeps the others, under any uid', async (t) => {
  const { read, state, write } = project(t);
  writeFileSync(state, 'a plain file, so no folder can be made under it');
  assertRuns(await read());
  assertRuns(await write());
  const refused = await write({ team: 'Other' });
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /tracker\.team\.values/);
  assert.match((await write({ project: 'Other' })).stderr, /tracker\.project\.values/);
  assert.match((await write({ id: 'OTHER-1' })).stderr, /tracker\.team\.key/);
});

test('a record folder that exists but is read-only skips the no-read rule and keeps the others', { skip: process.getuid?.() === 0 && `${SKIP_REQUIRES}a non-root user` }, async (t) => {
  const { file, write } = project(t);
  const folder = path.dirname(file());
  mkdirSync(folder, { recursive: true });
  chmodSync(folder, 0o555);
  try {
    assertRuns(await write());
    const refused = await write({ team: 'Other' });
    assert.equal(refused.status, 2);
    assert.match(refused.stderr, /tracker\.team\.values/);
  } finally {
    chmodSync(folder, 0o755);
  }
});

test('check reports a write no read can clear, and the guard stays on and refuses it at run time', async (t) => {
  const settings = { version: 1, tracker: { ...tracker, readTools: ['mcp__a__read'], writeTools: ['mcp__b__write'] } };
  const { dir, write } = project(t, settings);
  const refused = await write({}, { tool_name: 'mcp__b__write' });
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /Ask the Human to add a read tool on this server to tracker\.readTools/);
  const checked = spawnSync(CLI, ['check'], { cwd: dir, encoding: 'utf8' });
  assert.equal(checked.status, 1);
  assert.match(checked.stderr, /"tracker\.writeTools" has "mcp__b__write": no tool in "tracker\.readTools" is on its server/);
});

test('a missing record folder that can be made keeps the no-read rule, and the pre hook does not make it', async (t) => {
  const { state, stateFiles, write } = project(t);
  assert.equal(existsSync(state), false);
  assert.match((await write()).stderr, /has not read the connected workspace/);
  assert.deepEqual(stateFiles().filter((entry) => entry.includes('sessions')), []);
  mkdirSync(state, { recursive: true });
  assert.match((await write()).stderr, /has not read the connected workspace/);
});

test('a record that already exists is judged, though its folder cannot be written', async (t) => {
  const { file, read, write } = project(t);
  assertRuns(await read({ url: 'https://other.example' }));
  const folder = path.dirname(file());
  chmodSync(folder, 0o555);
  try {
    assert.match((await write()).stderr, /"https:\/\/other\.example"/);
  } finally {
    chmodSync(folder, 0o755);
  }
});

test('the pre hook judges only writeTools, and the team and project rules from the tool input', async (t) => {
  const { read, run, write } = project(t);
  assertRuns(await run(PRE, { tool_name: 'mcp__x__get_issue', tool_input: { team: 'Other' } }));
  assertRuns(await read());
  assert.match((await write({ team: 'Other' })).stderr, /tracker\.team\.values/);
  assert.match((await write({ id: 'OTHER-1' })).stderr, /tracker\.team\.key/);
  assert.match((await write({ project: 'Other' })).stderr, /tracker\.project\.values/);
  assertRuns(await write({ team: 'Notes', id: 'NOTES-1', project: 'Notes launch' }));
});

test('with no session id, nothing is recorded, rule 1 is skipped, and the other rules still run', async (t) => {
  const { read, stateFiles, write } = project(t);
  for (const session_id of [undefined, '', 42, '../escape', 'a/b']) {
    assertRuns(await read(OK, { session_id }), `post: ${session_id}`);
    assertRuns(await write({}, { session_id }), `pre: ${session_id}`);
  }
  assert.deepEqual(stateFiles(), []);
  const refused = await write({ team: 'Other' }, { session_id: undefined });
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /tracker\.team\.values/);
});

test('a record that is not one reads as no read, so a new read recovers', async (t) => {
  const { file, read, write } = project(t);
  assertRuns(await read());
  for (const broken of ['not json', '[]', 'null', '3']) {
    writeFileSync(file(), broken);
    const refused = await write();
    assert.equal(refused.status, 2, broken);
    assert.match(refused.stderr, /has not read the connected workspace/, broken);
  }
  assertRuns(await read());
  assertRuns(await write());
});

test('with the tracker off, a broken config, or no project, both hooks let the call run and write no file', async (t) => {
  const off = [
    ['the key unset', { version: 1 }],
    ['enabled false', { version: 1, tracker: { ...tracker, enabled: false } }],
    ['enabled the wrong type', { version: 1, tracker: { ...tracker, enabled: 'true' } }],
    ['no write tool survives', { version: 1, tracker: { ...tracker, writeTools: ['Bash(git push)'] } }],
    ['no group survives', { version: 1, tracker: { enabled: true, writeTools: tracker.writeTools, team: { key: 'NOTES' } } }],
    ['the key the wrong type', { version: 1, tracker: 'on' }],
    ['config.json that does not parse', '{ "version": 1, "tracker": '],
    ['config.json of another version', { version: 99, tracker }],
    ['no project', null],
  ];
  for (const [label, settings] of off) {
    const { read, stateFiles, write } = project(t, settings);
    assertRuns(await write({ team: 'Other' }), `pre: ${label}`);
    assertRuns(await read(), `post: ${label}`);
    assertRuns(await write({ team: 'Other' }), `pre after a read: ${label}`);
    assert.deepEqual(stateFiles(), [], label);
  }
});

test('input a hook cannot read lets the call run and writes no file', async (t) => {
  const { run, stateFiles } = project(t);
  for (const input of [{ tool_name: undefined }, { tool_name: 42 }, { cwd: 42, tool_name: 42 }, { tool_name: ['mcp__x__get_workspace'] }]) {
    assertRuns(await run(PRE, input), `pre: ${JSON.stringify(input)}`);
    assertRuns(await run(POST, input), `post: ${JSON.stringify(input)}`);
  }
  assert.deepEqual(stateFiles(), []);
});

test('a refusal appears as a tracker-guard row in the report, naming the cause and never the rest of the input', async (t) => {
  const { read, report, write } = project(t, { version: 1, tracker, telemetry: { enabled: true, hookDenies: true } });
  assertRuns(await read());
  assert.equal((await write({ team: 'Other', title: 'SECRET title' })).status, 2);
  const { status, stdout } = report(['--json']);
  assert.equal(status, 0);
  const denies = JSON.parse(stdout).hook_denies;
  assert.equal(denies.count, 1);
  assert.deepEqual(denies.by_rule.map((rule) => rule.rule), ['tracker-guard']);
  assert.doesNotMatch(stdout, /SECRET/);
  assert.match(stdout, /team is \\"Other\\", and tracker\.team\.values allows \\"Notes\\"/);
  assert.match(report([]).stdout, /tracker-guard/);
});

const TELEMETRY = { version: 1, tracker, telemetry: { enabled: true, hookDenies: true } };

const NO_READ_LANDED = 'this session was refused for no read of the connected workspace, and no read landed';
const denyRows = ({ log }) => log().filter((row) => row.event === 'hook_deny');

test('a batch of first writes is refused with its reason, adds no row and no block count, and files no lesson', async (t) => {
  const { inbox, log, session, state, write } = project(t, TELEMETRY);
  for (let call = 0; call < 5; call += 1) {
    const refused = await write();
    assert.equal(refused.status, 2);
    assert.match(refused.stderr, /has not read the connected workspace/);
    assert.match(refused.stderr, /Call mcp__x__get_workspace so it reports url, then write again/);
  }
  assert.deepEqual(log().filter((row) => row.event === 'hook_deny'), []);
  assert.equal(existsSync(path.join(state, 'aidrian', 'hook-counts', `aidrian-denials-${session}`)), false);
  assert.deepEqual(inbox(), []);
});

test('a session refused for no read whose read never lands writes one row at its end, and cleans up', async (t) => {
  const refused = project(t, TELEMETRY);
  const { counts, end, inbox, session, write } = refused;
  for (let call = 0; call < 3; call += 1) assert.equal((await write({}, { agent_type: 'worker' })).status, 2);
  const marker = path.join(counts, `aidrian-tracker-refused-${session}`);
  assert.equal(existsSync(marker), true);
  assert.deepEqual(denyRows(refused), [], 'nothing counts before the end');

  assertRuns(await end());
  const rows = denyRows(refused);
  assert.deepEqual(rows.map((row) => [row.rule, row.tool, row.agent_type, row.session_id, row.reason]), [['tracker-guard', WRITE, 'worker', session, NO_READ_LANDED]]);
  assert.ok(NO_READ_LANDED.length <= 120);
  assert.equal(existsSync(marker), false);
  assert.equal(existsSync(path.join(counts, `aidrian-denials-${session}`)), false, 'the recorder\'s count goes with the session');
  assert.deepEqual(inbox(), [], 'one block is no lesson');

  assertRuns(await end());
  assert.equal(denyRows(refused).length, 1, 'a second end writes no second row');
});

test('the first refusal of a session keeps its marker, so the row names that call', async (t) => {
  const refused = project(t, TELEMETRY);
  assert.equal((await refused.write({}, { agent_id: 'a1' })).status, 2);
  assert.equal((await refused.write({}, { agent_type: 'second', agent_id: 'a2' })).status, 2);
  assertRuns(await refused.end());
  assert.deepEqual(denyRows(refused).map((row) => [row.agent_type, row.agent_id]), [['general-purpose', 'a1']], 'a subagent whose call names no agent is never the main thread');
});

test('with telemetry.enabled or telemetry.hookDenies off, a session stuck on the no-read refusal is refused and leaves no row and no lesson', async (t) => {
  for (const telemetry of [{ enabled: true, hookDenies: false }, { enabled: false, hookDenies: true }]) {
    const stuck = project(t, { version: 1, tracker, telemetry });
    for (let call = 0; call < 5; call += 1) {
      const refused = await stuck.write();
      assert.equal(refused.status, 2, JSON.stringify(telemetry));
      assert.match(refused.stderr, /has not read the connected workspace/);
    }
    assertRuns(await stuck.end());
    assert.deepEqual(denyRows(stuck), [], JSON.stringify(telemetry));
    assert.deepEqual(stuck.inbox(), [], JSON.stringify(telemetry));
  }
});

test('a session with a recorded read writes no row at its end, whatever the read returned', async (t) => {
  for (const response of [OK, { url: 'https://other.example' }, { name: 'no url' }]) {
    const session = project(t, TELEMETRY);
    assert.equal((await session.write()).status, 2);
    assertRuns(await session.read(response));
    const before = denyRows(session).length;
    assertRuns(await session.end());
    assert.equal(denyRows(session).length, before);
    assert.equal(existsSync(path.join(session.counts, `aidrian-tracker-refused-${session.session}`)), false);
  }
});

test('the row at a session\'s end respects the switches and goes to the project that refused, wherever the session ends', async (t) => {
  for (const telemetry of [{ enabled: true, hookDenies: false }, { enabled: false, hookDenies: true }]) {
    const off = project(t, { version: 1, tracker, telemetry });
    assert.equal((await off.write()).status, 2);
    assertRuns(await off.end());
    assert.deepEqual(denyRows(off), []);
    assert.equal(existsSync(path.join(off.counts, `aidrian-tracker-refused-${off.session}`)), false);
  }
  const moved = project(t, TELEMETRY);
  assert.equal((await moved.write()).status, 2);
  assertRuns(await moved.end({ cwd: moved.base }));
  assert.deepEqual(denyRows(moved).map((row) => row.reason), [NO_READ_LANDED]);
});

test('a refusal whose marker cannot be written is still refused', async (t) => {
  const { counts, write } = project(t, TELEMETRY);
  mkdirSync(path.dirname(counts), { recursive: true });
  writeFileSync(counts, 'a plain file where the counts folder goes');
  const refused = await write();
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /has not read the connected workspace/);
});

test('session end still deletes and hands off when the refusal cannot be settled', async (t) => {
  const failures = [
    ['a marker that cannot be read', ({ session, counts }) => {
      const marker = path.join(counts, `aidrian-tracker-refused-${session}`);
      mkdirSync(marker);
      writeFileSync(path.join(marker, 'held'), '');
    }],
    ['a marker that is no record', ({ session, counts }) => writeFileSync(path.join(counts, `aidrian-tracker-refused-${session}`), 'not json')],
  ];
  for (const [label, arrange] of failures) {
    const failing = project(t, TELEMETRY);
    const { base, counts, end, log, session } = failing;
    mkdirSync(counts, { recursive: true });
    arrange(failing);
    const length = path.join(counts, `aidrian-session-length-${session}`);
    writeFileSync(length, '{}\n');
    const transcript = path.join(base, 'transcript.jsonl');
    writeFileSync(transcript, JSON.stringify({ type: 'assistant', timestamp: '2026-11-04T10:00:00Z', message: { id: 'm1', model: 'claude-opus-5-5', usage: { input_tokens: 10, output_tokens: 5 }, content: [] } }));
    assertRuns(await end({ transcript_path: transcript }), label);
    assert.equal(existsSync(length), false, label);
    for (const deadline = Date.now() + 15_000; !log().some((row) => row.event === 'session'); await sleep(25)) {
      if (Date.now() > deadline) assert.fail(`the session row never landed: ${label}`);
    }
  }
});

test('a row that cannot be written at session end costs nothing else', async (t) => {
  // The real scripts, as the host runs them.
  const { counts, end, session, state, write } = project(t, TELEMETRY, { spawn: true });
  assert.equal((await write()).status, 2);
  const length = path.join(counts, `aidrian-session-length-${session}`);
  writeFileSync(length, '{}\n');
  // A plain file where the projects' state folders go, so no state folder can be made under it.
  const projects = path.join(state, 'aidrian', 'projects');
  rmSync(projects, { recursive: true, force: true });
  writeFileSync(projects, 'a plain file, so no state folder can be made under it');
  assertRuns(await end());
  assert.equal(existsSync(length), false);
  assert.equal(existsSync(path.join(counts, `aidrian-tracker-refused-${session}`)), false);
});

test('every refusal but the routine one still counts: its rows, and the lesson at three in a session', async (t) => {
  const refusals = [
    ['a read with no value', TELEMETRY, async ({ read, write }) => { assertRuns(await read({ name: 'acme' })); return write; }, WRITE],
    ['another workspace', TELEMETRY, async ({ read, write }) => { assertRuns(await read({ url: 'https://other.example' })); return write; }, WRITE],
    ['a wrong team', TELEMETRY, async ({ read, write }) => { assertRuns(await read()); return () => write({ team: 'Other' }); }, WRITE],
    ['a server with no read tool', { ...TELEMETRY, tracker: { ...tracker, readTools: ['mcp__a__read'], writeTools: ['mcp__b__write'] } }, ({ write }) => () => write({}, { tool_name: 'mcp__b__write' }), 'mcp__b__write'],
    ['a write tool with no server', { ...TELEMETRY, tracker: { ...tracker, writeTools: ['mcp__solo'] } }, ({ write }) => () => write({}, { tool_name: 'mcp__solo' }), 'mcp__solo'],
  ];
  for (const [label, settings, arrange, tool] of refusals) {
    const session = project(t, settings);
    const refuse = await arrange(session);
    for (let call = 0; call < 3; call += 1) assert.equal((await refuse()).status, 2, label);
    assert.deepEqual(session.log().filter((row) => row.event === 'hook_deny').map((row) => [row.rule, row.tool]), Array(3).fill(['tracker-guard', tool]), label);
    assert.deepEqual(fold(session.inbox()).lessons.map((lesson) => [lesson.key, lesson.target]), [['hook-deny:tracker-guard', 'project']], label);
  }
});

// What aidrian report health says of `sessions` sessions that each dispatch an agent, so the log sees them, and then take `flow`.
async function healthAfter({ base, dir, env, run, runProcess }, sessions, flow) {
  for (let each = 0; each < sessions; each += 1) {
    const session_id = `flow-${each}`;
    // The first dispatch runs the real script.
    assertRuns(await (each === 0 ? runProcess : run)(AGENT_POST, { session_id, tool_name: 'Agent', tool_input: { subagent_type: 'worker', description: `task ${each}` }, tool_response: { agentId: `agent-${each}`, status: 'completed' } }));
    await flow(session_id);
  }
  // No GitHub for the reviews signal to reach.
  const bin = path.join(base, 'bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const { status, stdout, stderr } = spawnSync(CLI, ['report', 'health', '--json', '--project', dir], { cwd: base, env: { ...env, PATH: `${bin}${path.delimiter}${env.PATH}` }, encoding: 'utf8' });
  assert.equal(status, 0, stderr);
  return JSON.parse(stdout);
}

test('report health: sessions that read after the first refusal show no hot spot, and refusals of another kind do', async (t) => {
  const SESSIONS = 6;
  const healthy = project(t, TELEMETRY);
  const flowing = await healthAfter(healthy, SESSIONS, async (session_id) => {
    assert.equal((await healthy.write({}, { session_id })).status, 2);
    assertRuns(await healthy.read(OK, { session_id }));
    assertRuns(await healthy.write({}, { session_id }));
    assertRuns(await healthy.end({ session_id }));
  });
  assert.deepEqual([flowing.signals.denies.status, flowing.signals.denies.count, flowing.signals.denies.sample.n], ['ok', 0, SESSIONS]);
  assert.deepEqual(flowing.problems.filter((problem) => problem.kind === 'deny-hot-spot'), []);
  assert.deepEqual(healthy.inbox(), []);

  const wrong = project(t, TELEMETRY);
  const refused = await healthAfter(wrong, SESSIONS, async (session_id) => {
    assertRuns(await wrong.read({ url: 'https://other.example' }, { session_id }));
    assert.equal((await wrong.write({}, { session_id })).status, 2);
  });
  const [hot] = refused.problems.filter((problem) => problem.kind === 'deny-hot-spot');
  assert.deepEqual([hot?.subject, hot?.value], ['tracker-guard', SESSIONS]);
});

test('report health: sessions whose listed read never records raise the hot spot, one row a session, with no new lesson', async (t) => {
  const SESSIONS = 6;
  const broken = project(t, TELEMETRY);
  const health = await healthAfter(broken, SESSIONS, async (session_id) => {
    for (let call = 0; call < 4; call += 1) assert.equal((await broken.write({}, { session_id })).status, 2);
    // A read that fails, or a read tool renamed upstream, reaches no hook-tracker-post.mjs record.
    assertRuns(await broken.end({ session_id }));
  });
  assert.deepEqual([health.signals.denies.status, health.signals.denies.count], ['problem', SESSIONS]);
  const [hot] = health.problems.filter((problem) => problem.kind === 'deny-hot-spot');
  assert.deepEqual([hot?.subject, hot?.value, hot?.lesson.key], ['tracker-guard', SESSIONS, 'hook-deny:tracker-guard']);
  assert.ok(hot.summary.includes(NO_READ_LANDED), hot.summary);
  assert.deepEqual(broken.inbox(), []);
});

const UNLISTED = 'mcp__x__archive_issue';

test('an unlisted tool on a guarded server files one project lesson, a row per session, and the call runs', async (t) => {
  const { inbox, run } = project(t);
  const call = async (tool = UNLISTED, extra = {}) => assertRuns(await run(POST, { tool_name: tool, tool_response: { body: 'SECRET output' }, agent_type: 'worker', ...extra }));
  for (let each = 0; each < 3; each += 1) await call();
  assert.equal(inbox().length, 1, 'once per session and tool');
  const [lesson] = fold(inbox()).lessons;
  assert.deepEqual([lesson.key, lesson.target, lesson.tier, lesson.kind, lesson.source, lesson.agent], [`tracker-unlisted:${UNLISTED}`, 'project', 'P2', 'gap', 'auto', 'worker']);
  assert.match(lesson.title, /mcp__x__archive_issue/);
  assert.match(lesson.note, /add it to tracker\.writeTools/);
  assert.doesNotMatch(JSON.stringify(inbox()), /SECRET/);

  await call(UNLISTED, { session_id: 'another-session' });
  assert.equal(inbox().length, 2, 'another session adds its row');
  assert.equal(fold(inbox()).lessons[0].seen, 1, 'and it is the same event');

  await call('mcp__x__merge_diff');
  assert.deepEqual(fold(inbox()).lessons.map((each) => each.key), [`tracker-unlisted:${UNLISTED}`, 'tracker-unlisted:mcp__x__merge_diff']);
});

test('a rejected unlisted tool stays rejected in later sessions, so it is noted once and gone', async (t) => {
  const { dir, env, inbox, run } = project(t);
  assertRuns(await run(POST, { tool_name: UNLISTED }));
  const [{ id }] = fold(inbox()).lessons;
  const resolved = spawnSync(CLI, ['lesson', 'resolve', id, '--outcome', 'rejected', '--link', 'it only reads'], { cwd: dir, env, encoding: 'utf8' });
  assert.equal(resolved.status, 0, resolved.stderr);
  assertRuns(await run(POST, { tool_name: UNLISTED, session_id: 'a-later-session' }));
  assert.equal(fold(inbox()).lessons[0].status, 'resolved');
});

test('no note for a listed tool, a read by its name, another server, no session id, lessons off, or the tracker off', async (t) => {
  const quiet = project(t);
  for (const tool_name of [READ, WRITE, 'mcp__x__delete_issue', 'mcp__x__get_issue', 'mcp__x__list_issues', 'mcp__other__archive_issue', 'Bash']) {
    assertRuns(await quiet.run(POST, { tool_name, tool_response: OK }), tool_name);
  }
  for (const session_id of [undefined, '', 42, '../escape']) assertRuns(await quiet.run(POST, { tool_name: UNLISTED, session_id }), String(session_id));
  assert.deepEqual(quiet.inbox(), []);

  const off = [{ version: 1, tracker, lessons: { auto: false } }, { version: 1, tracker: { ...tracker, enabled: false } }];
  for (const settings of off) {
    const { inbox, run } = project(t, settings);
    assertRuns(await run(POST, { tool_name: UNLISTED }));
    assert.deepEqual(inbox(), []);
  }
});

test('a note that cannot be saved lets the call run, and a later call in the session tries again', async (t) => {
  const { inbox, run, state } = project(t);
  writeFileSync(state, 'a plain file, so no inbox can be made under it');
  assertRuns(await run(POST, { tool_name: UNLISTED }));
  rmSync(state);
  assert.deepEqual(inbox(), []);
  assertRuns(await run(POST, { tool_name: UNLISTED }));
  assert.equal(inbox().length, 1);
});

test('session end forgets which tools the session noted', async (t) => {
  const { end, run, session, state } = project(t);
  assertRuns(await run(POST, { tool_name: UNLISTED }));
  const folder = path.join(state, 'aidrian', 'hook-counts', `aidrian-denials-${session}`);
  assert.equal(existsSync(path.join(folder, `${UNLISTED}.noted`)), true);
  assertRuns(await end());
  assert.equal(existsSync(folder), false);
});

test('a refusal\'s row holds the whole cause with both values, and no lead from the reason the agent reads', async (t) => {
  const { log, read, report, write } = project(t, { version: 1, tracker, telemetry: { enabled: true, hookDenies: true } });
  assertRuns(await read({ url: 'https://other.example' }));
  assert.match((await write()).stderr, /^aidrian: this tracker write is refused because /);
  const cause = `the connected workspace is "https://other.example", and tracker.workspace.expect is "${EXPECT}"`;
  assert.deepEqual(log().filter((row) => row.event === 'hook_deny').map((row) => [row.rule, row.reason]), [['tracker-guard', cause]]);
  const [{ reasons }] = JSON.parse(report(['--json']).stdout).hook_denies.by_rule;
  assert.deepEqual(reasons, [[cause, 1]]);
});

test('session end deletes the record, of this session only, tracker on or off', async (t) => {
  const { end, file, read, run } = project(t);
  assertRuns(await read());
  assertRuns(await read(OK, { session_id: 'another-session' }));
  assert.equal(existsSync(file()), true);
  assertRuns(await end());
  assert.equal(existsSync(file()), false);
  assert.equal(existsSync(file('another-session')), true);
  assertRuns(await end(), 'a record already gone is no error');
  assertRuns(await run(END, { session_id: '../another-session' }), 'an id that cannot name a file deletes nothing');
  assert.equal(existsSync(file('another-session')), true);

  const outside = project(t, null);
  mkdirSync(path.dirname(outside.file()), { recursive: true });
  writeFileSync(outside.file(), '{}');
  assertRuns(await outside.end());
  assert.equal(existsSync(outside.file()), false, 'the session may end outside the project it read in');
});

test('a record session end cannot delete skips nothing: the session-length marker goes and the session row lands', async (t) => {
  const { base, counts, end, file, log, session } = project(t, { version: 1, tracker, telemetry: { enabled: true } });
  mkdirSync(counts, { recursive: true });
  // A folder at the record's path with a file in it: rmSync refuses that under any uid.
  mkdirSync(file(), { recursive: true });
  writeFileSync(path.join(file(), 'held'), '');
  const marker = path.join(counts, `aidrian-session-length-${session}`);
  writeFileSync(marker, '{}\n');
  const transcript = path.join(base, 'transcript.jsonl');
  writeFileSync(transcript, JSON.stringify({ type: 'assistant', timestamp: '2026-11-04T10:00:00Z', message: { id: 'm1', model: 'claude-opus-5-5', usage: { input_tokens: 10, output_tokens: 5 }, content: [] } }));

  assertRuns(await end({ transcript_path: transcript }));

  assert.equal(existsSync(marker), false);
  assert.equal(existsSync(file()), true);
  for (const deadline = Date.now() + 15_000; !log().some((row) => row.event === 'session'); await sleep(25)) {
    if (Date.now() > deadline) assert.fail('the session row never landed');
  }
});

// A project run's sessions (runWriteRefusal), against a tracker that does not exist, so the rule names none: its adapter
// says which tools and fields a run writes, which tool merges code, and which call marks a change ready.
const runTracker = {
  id: 'ticketbox',
  name: 'Ticketbox',
  servers: { any: ['ticketbox'], 'claude-code': [], codex: [] },
  endpoints: ['mcp.ticketbox.example'],
  readTools: ['site_info'],
  workspaceField: 'url',
  writeVerbs: ['put_*', 'note_*', 'land_*', 'edit_change'],
  team: { createFields: ['board'], keyFields: ['ticket'] },
  unguardedRoutes: [],
  run: {
    issue: { tool: 'put_ticket', key: 'ticket', status: 'phase', label: 'tags', started: 'active', done: 'closed', fields: ['points', 'edits'], text: ['edits'], anchors: ['old'] },
    comment: { tool: 'note_ticket', key: 'ticket', body: 'text' },
  },
  mergeVerbs: ['land_*'],
  readyCalls: [{ tool: 'edit_change', field: 'state', values: ['ready'] }],
};
const child = { role: 'child', run: 'launch', issue: 'TB-1' };
const owedBody = 'Project run launch: TB-1, attempt 1, merged.';
const driver = { role: 'driver', run: 'launch', owed: [{ key: 'TB-1', status: 'closed', label: null, sha256: bodyHash(owedBody) }, { key: 'TB-2', status: null, label: 'needs-decision', sha256: bodyHash('b') }] };
const runJudge = (writer, short, input, more = {}) => runWriteRefusal({ writer, tool: `mcp__ticketbox__${short}`, input, trackers: [runTracker], ...more })?.reason ?? null;

test('an issue\'s session writes only its own issue, by its key, through the adapter\'s run tools and fields', () => {
  assert.equal(runJudge(child, 'put_ticket', { ticket: 'TB-1', phase: 'active', points: 3 }), null);
  assert.equal(runJudge(child, 'put_ticket', { ticket: 'TB-1', edits: [{ op: 'replace', old: '- [ ] export', new: '- [x] export' }] }), null);
  assert.equal(runJudge(child, 'note_ticket', { ticket: 'TB-1', text: 'progress' }), null);
  assert.match(runJudge(child, 'put_ticket', { ticket: 'TB-2', phase: 'active' }), /ticket is "TB-2", and an issue's session of the run launch writes only its own issue TB-1/u);
  assert.match(runJudge(child, 'put_ticket', { board: 'TB', title: 'new' }), /it names no issue in ticket, which makes a new item/u);
  assert.match(runJudge(child, 'put_ticket', { ticket: UUID, phase: 'x' }), /names the item by a UUID in ticket/u);
  assert.match(runJudge(child, 'put_ticket', { ticket: 'TB-1', tags: ['x'] }), /put_ticket sets tags, which an issue's session/u);
  assert.match(runJudge(child, 'put_ticket', { ticket: 'TB-1', description: 'all new' }), /put_ticket sets description/u, 'the whole body: only a patch');
  assert.match(runJudge(child, 'note_ticket', { ticket: 'TB-1', text: 'x', parent: 'c-1' }), /note_ticket sets parent/u);
  assert.match(runJudge(child, 'put_board', { board: 'TB' }), /put_board is not a write the run's tools make, and an issue's session of the run launch writes only its own issue TB-1/u);
  assert.equal(runJudge(child, 'get_ticket', { ticket: 'TB-2' }), null, 'a read');
  assert.equal(runWriteRefusal({ writer: child, tool: 'mcp__elsewhere__put_ticket', input: { ticket: 'TB-2' }, trackers: [runTracker] }), null, 'a server no tracker serves');
});

test('an issue\'s session sets only the started status, and writes plain text', () => {
  assert.match(runJudge(child, 'put_ticket', { ticket: 'TB-1', phase: 'closed' }), /sets phase to "closed", and an issue's session sets only "active"/u);
  for (const text of ['ping @lead', 'see [spec](https://x.example/a)', 'at evil.example/x', '![x](y.png)', '<b>bold</b>', 'hidden​mark', 'ref &#64;lead', 'www.example.org']) {
    assert.match(runJudge(child, 'note_ticket', { ticket: 'TB-1', text }), /note_ticket sets text with a mention, link, address, image, HTML, or hidden character/u, text);
    assert.match(runJudge(child, 'put_ticket', { ticket: 'TB-1', edits: [{ op: 'append', text }] }), /put_ticket sets edits with a mention/u, text);
  }
  assert.equal(runJudge(child, 'note_ticket', { ticket: 'TB-1', text: 'Two\n\nparagraphs, plain; v1.2 shipped.' }), null, 'white space and plain text pass');
  assert.equal(runJudge(child, 'put_ticket', { ticket: 'TB-1', edits: [{ op: 'replace', old: 'see [spec](https://x.example/a)', new: 'see the spec' }] }), null, 'an anchor is not inserted text');
  assert.match(runJudge(child, 'put_ticket', { ticket: 'TB-1', edits: [{ op: 'replace', old: 'x', new: 'see [spec](https://x.example/a)' }] }), /sets edits with a mention/u);
  // Every string of an operation is text but the anchors: a key the adapter does not know, at any depth, is checked too.
  for (const edit of [{ op: 'append', body: 'ping @lead' }, { op: 'insert', anchor: '## Notes', content: { lines: ['see https://evil.example/x'] } }, { op: 'replace', from: 'a', to: 'b', with: '<img src=x>' }, ['@lead']]) {
    assert.match(runJudge(child, 'put_ticket', { ticket: 'TB-1', edits: [edit] }) ?? '', /sets edits with a mention/u, JSON.stringify(edit));
  }
  assert.equal(runJudge(child, 'put_ticket', { ticket: 'TB-1', edits: [{ op: 'move', anchor: 'see [x](https://y.example)', from: '@a', to: '@b', old: '<b>x</b>' }] }), null, 'anchors and the operation name are not inserted text');
  assert.equal(runJudge(child, 'note_ticket', { ticket: 'TB-1', text: 'Updated `config.json` on `api.example.org`.' }), null, 'a file or host name in backticks');
  assert.match(runJudge(child, 'note_ticket', { ticket: 'TB-1', text: 'Updated config.json.' }), /put a file or host name in backticks, such as `config\.json`/u);
  assert.match(runJudge(child, 'note_ticket', { ticket: 'TB-1', text: 'run `rm -rf x`' }), /sets text with a mention/u, 'a code span around anything but one file or host name');
});

test('for an issue\'s session, the driver, and a held session, every call on a tracker server is a write unless its name reads', () => {
  for (const short of ['mark_notification', 'frob_ticket', 'archive_all']) {
    assert.match(runJudge(child, short, {}), /is not a write the run's tools make/u, short);
    assert.match(runJudge(driver, short, {}), /is not a write the run's tools make/u, short);
    assert.match(runJudge({ role: 'held', why: 'x' }, short, {}), /because x/u, short);
    assert.equal(runJudge({ role: 'unattended' }, short, {}), null, `${short}: unattended outside a run`);
    assert.equal(runJudge(null, short, {}), null, `${short}: attended`);
  }
  for (const short of ['get_ticket', 'list_tickets', 'site_info', 'search_tickets']) assert.equal(runJudge(child, short, {}), null, short);
});

test('the driver writes only the status, label, and comment body a report owes, and only on an issue that owes one', () => {
  assert.equal(runJudge(driver, 'put_ticket', { ticket: 'TB-1', phase: 'closed' }), null);
  assert.equal(runJudge(driver, 'note_ticket', { ticket: 'TB-1', text: owedBody }), null);
  assert.equal(runJudge(driver, 'put_ticket', { ticket: 'TB-2', tags: ['needs-decision'] }), null);
  assert.match(runJudge(driver, 'note_ticket', { ticket: 'TB-1', text: `${owedBody} ` }), /the comment on TB-1 is not the body `aidrian project report launch` printed/u);
  assert.match(runJudge(driver, 'put_ticket', { ticket: 'TB-1', phase: 'canceled' }), /sets phase to "canceled" on TB-1, and `aidrian project report launch` owes "closed"/u);
  assert.match(runJudge(driver, 'put_ticket', { ticket: 'TB-2', phase: 'closed' }), /put_ticket sets phase on TB-2/u, 'a status the report does not owe');
  assert.match(runJudge(driver, 'put_ticket', { ticket: 'TB-1', points: 1 }), /sets points on TB-1/u);
  assert.match(runJudge(driver, 'put_ticket', { ticket: 'TB-1' }), /put_ticket sets nothing on TB-1/u);
  assert.match(runJudge(driver, 'note_ticket', { ticket: 'TB-3', text: owedBody }), /ticket is "TB-3", and the run launch's driver writes only what/u);
  assert.match(runJudge(driver, 'put_ticket', { board: 'TB', title: 'x' }), /names no issue in ticket/u);
  assert.match(runJudge(driver, 'put_board', { board: 'TB' }), /put_board is not a write the run's tools make, and the run launch's driver writes only what/u);
  assert.match(runJudge({ ...driver, owed: [] }, 'note_ticket', { ticket: 'TB-1', text: owedBody }), /driver writes only what/u, 'recorded: nothing owed');
});

test('a tracker\'s merge tool is refused to every session, pointing at gh pr merge; a merge-named tool anywhere to every marked one', () => {
  assert.match(runJudge(null, 'land_change', { change: '12' }), /land_change merges code through the tracker, past the merge guard\. Merge with `gh pr merge <number>`, which the merge guard judges/u, 'attended');
  for (const writer of [child, driver, { role: 'unattended' }, { role: 'held', why: 'x' }]) {
    assert.match(runJudge(writer, 'land_change', { change: '12' }), /merges code through the tracker.*only through the pr-auto-merge skill/u, writer.role);
    const elsewhere = runWriteRefusal({ writer, tool: 'mcp__renamed_box__land_change', input: {}, trackers: [runTracker] });
    assert.match(elsewhere?.reason ?? '', /land_change is named like a tool that merges, and a session no Human attends never calls one, on any server/u, `${writer.role}: a server no list names`);
    assert.doesNotMatch(elsewhere?.reason ?? '', /through the tracker/u);
  }
  assert.equal(runWriteRefusal({ writer: null, tool: 'mcp__renamed_box__land_change', input: {}, trackers: [runTracker] }), null, 'attended, on a server no tracker is known on');
  assert.equal(runJudge({ role: 'unattended' }, 'put_ticket', { ticket: 'TB-9' }), null);
  assert.match(runJudge({ role: 'held', why: 'another session\'s start holds this one, which lapses within 5 minutes' }, 'note_ticket', { ticket: 'TB-1', text: 'x' }), /lapses within 5 minutes/u);
});

test('a tracker call that marks a change ready is refused to every session, pointing at gh pr ready', () => {
  for (const writer of [null, child, driver, { role: 'unattended' }]) {
    assert.match(runJudge(writer, 'edit_change', { change: '12', state: 'ready' }) ?? '', /edit_change marks a pull request ready through the tracker, past the ready hold\. Mark it ready with `gh pr ready <number>`/u, writer?.role ?? 'attended');
  }
  assert.equal(runJudge(null, 'edit_change', { change: '12', state: 'draft' }), null);
});

test('a tracker\'s ready call on a server no config maps is refused to every marked session, and runs for an attended one', () => {
  const ready = (writer, more = {}) => runWriteRefusal({ writer, tool: 'mcp__renamed_box__edit_change', input: { change: '12', state: 'ready' }, trackers: [runTracker], ...more });
  for (const writer of [child, driver, { role: 'unattended' }, { role: 'held', why: 'x' }]) {
    for (const more of [{}, { unread: 'git names no base branch commit' }]) {
      assert.match(ready(writer, more)?.reason ?? '', /edit_change is called as a tracker's tool that marks a pull request ready, and a session no Human attends never makes that call, on any server\. Mark it ready with `gh pr ready <number>`/u, `${writer.role} ${JSON.stringify(more)}`);
    }
  }
  assert.equal(ready(null), null, 'attended: its working copy maps its own aliases');
  assert.equal(runWriteRefusal({ writer: { role: 'unattended' }, tool: 'mcp__renamed_box__edit_change', input: { change: '12', state: 'draft' }, trackers: [runTracker] }), null, 'another value runs');
  assert.equal(runWriteRefusal({ writer: { role: 'unattended' }, tool: 'mcp__ticketbox__put_ticket', input: { ticket: 'TB-9' }, trackers: [runTracker] }), null, 'a write on a known server runs');
});

test('a server named otherwise in projectRun.mcpServers maps to its tracker by endpoint, and holds the child to its issue', () => {
  const mcpServers = { tickets: { type: 'http', url: 'https://mcp.ticketbox.example/mcp' }, proxied: { command: 'npx', args: ['mcp-remote', 'https://mcp.ticketbox.example/sse'] }, other: { url: 'https://db.example/mcp' } };
  assert.equal(trackerOfEndpoint(mcpServers.tickets, [runTracker]), runTracker);
  assert.equal(trackerOfEndpoint(mcpServers.proxied, [runTracker]), runTracker);
  assert.equal(trackerOfEndpoint(mcpServers.other, [runTracker]), null);
  for (const server of ['tickets', 'proxied']) {
    const reason = runWriteRefusal({ writer: child, tool: `mcp__${server}__put_ticket`, input: { ticket: 'TB-2' }, trackers: [runTracker], mcpServers })?.reason ?? '';
    assert.match(reason, /ticket is "TB-2"/u, server);
  }
  assert.match(runWriteRefusal({ writer: child, tool: 'mcp__other__put_ticket', input: { ticket: 'TB-2' }, trackers: [runTracker], mcpServers })?.reason ?? '', /other, a server projectRun\.mcpServers lists, maps to no tracker/u, 'a listed server no tracker maps');
  assert.equal(runWriteRefusal({ writer: child, tool: 'mcp__other__put_ticket', input: { ticket: 'TB-2' }, trackers: [runTracker], mcpServers, otherServers: ['other'] }), null, 'declared to reach no tracker');
});

// A tracker connection the run rule cannot map: a stdio server under a name no adapter knows, whose command reaches no
// endpoint an adapter names, as a team might list Linear's own server.
test('a listed server no tracker maps holds an issue\'s session, the driver, and a held session to calls that read by their name', () => {
  const mcpServers = { issues: { command: 'npx', args: ['-y', 'linear-mcp'] }, docs: { command: 'npx', args: ['-y', 'docs-mcp'] } };
  const judge = (writer, tool, more = {}) => runWriteRefusal({ writer, tool, input: { id: 'ENG-2', state: 'completed' }, mcpServers, ...more })?.reason ?? null;
  for (const writer of [{ role: 'child', run: 'launch', issue: 'ENG-1' }, driver]) {
    assert.match(judge(writer, 'mcp__issues__save_issue'), /save_issue does not say by its name that it reads, and issues, a server projectRun\.mcpServers lists, maps to no tracker.*list issues in projectRun\.nonTrackerServers when it reaches no tracker/u, writer.role);
    assert.match(judge(writer, 'mcp__issues__archive'), /archive does not say by its name/u, `${writer.role}: any name that does not read`);
    assert.equal(judge(writer, 'mcp__issues__get_issue'), null, `${writer.role}: a read by its name`);
    assert.equal(judge(writer, 'mcp__issues__save_issue', { otherServers: ['issues'] }), null, `${writer.role}: declared to reach no tracker`);
    assert.match(judge(writer, 'mcp__issues__save_issue', { otherServers: ['docs'] }), /issues, a server projectRun\.mcpServers lists/u, `${writer.role}: another server's declaration`);
  }
  // The child loads projectRun.mcpServers alone; the driver runs with the user's own servers, so it is held on any server
  // projectRun.nonTrackerServers does not name.
  assert.equal(judge({ role: 'child', run: 'launch', issue: 'ENG-1' }, 'mcp__unlisted__save_issue'), null, 'child: a server the run never listed');
  assert.match(judge(driver, 'mcp__unlisted__save_issue'), /save_issue does not say by its name that it reads, and unlisted, a server of this session projectRun\.nonTrackerServers does not name, maps to no tracker/u, 'driver: a server the run never listed');
  assert.equal(judge(driver, 'mcp__unlisted__get_issue'), null, 'driver: a read by its name there');
  assert.equal(judge(driver, 'mcp__unlisted__save_issue', { otherServers: ['unlisted'] }), null, 'driver: a server declared to reach no tracker');
  assert.match(judge({ role: 'held', why: 'x' }, 'mcp__issues__save_issue'), /because x/u);
  assert.equal(judge({ role: 'unattended' }, 'mcp__issues__save_issue'), null, 'unattended outside a run');
  assert.equal(judge(null, 'mcp__issues__save_issue'), null, 'attended');
  assert.equal(runWriteRefusal({ writer: { role: 'child', run: 'launch', issue: 'ENG-1' }, tool: 'mcp__issues__merge_pr', input: {}, mcpServers })?.reason.includes('named like a tool that merges'), true, 'a merge name keeps its own refusal');
});

test('to a role the run rule holds, a write verb anywhere in a name makes it a write, and query is no read', () => {
  const mcpServers = { issues: { command: 'npx', args: ['-y', 'linear-mcp'] } };
  const strict = (short) => runCallKind({ tool: `mcp__issues__${short}`, mcpServers, strict: true })?.write ?? false;
  for (const short of ['get_or_create_item', 'list_and_update', 'getOrCreateItem', 'findOrCreate', 'fetch-and-delete', 'search_then_add_label', 'query', 'query_issues', 'read.and.save']) {
    assert.equal(strict(short), true, short);
    assert.equal(readsByName(`mcp__issues__${short}`), false, `${short}: past the hook's time budget too`);
    assert.match(runWriteRefusal({ writer: { role: 'child', run: 'launch', issue: 'ENG-1' }, tool: `mcp__issues__${short}`, input: {}, mcpServers })?.reason ?? '', /does not say by its name that it reads/u, short);
  }
  for (const short of ['get_issue', 'list_issues', 'getIssue', 'search_documentation', 'list_comments', 'get_issue_status', 'list_issue_labels', 'whoami', 'get_settings', 'list_closed_issues']) {
    assert.equal(strict(short), false, short);
    assert.equal(readsByName(`mcp__issues__${short}`), true, short);
  }
  // A tracker's own server keeps its adapter's read verbs, and the note for an attended session keeps its looser read.
  assert.equal(runCallKind({ tool: 'mcp__ticketbox__get_or_create_ticket', trackers: [runTracker], strict: true }).write, true, 'on a tracker server');
  assert.equal(runCallKind({ tool: 'mcp__ticketbox__get_ticket', trackers: [runTracker], strict: true }), null);
});

test('with the base branch unread, an issue\'s session and the driver are refused every call no tracker maps unless it reads, and a held session always', () => {
  const unread = 'the base branch\'s config could not be read (git could not read the base branch\'s config.json)';
  const child = { role: 'child', run: 'launch', issue: 'ENG-1' };
  for (const writer of [child, driver]) {
    assert.match(runWriteRefusal({ writer, tool: 'mcp__issues__save_issue', input: { id: 'ENG-2' }, unread })?.reason ?? '', /save_issue does not say by its name that it reads, and the run rule cannot tell which servers reach a tracker, since the base branch's config could not be read/u, writer.role);
    assert.equal(runWriteRefusal({ writer, tool: 'mcp__issues__list_issues', input: {}, unread }), null, `${writer.role}: a read`);
  }
  assert.equal(runWriteRefusal({ writer: child, tool: 'mcp__issues__save_issue', input: { id: 'ENG-2' } }), null, 'child: read, and no list names it');
  assert.ok(runWriteRefusal({ writer: driver, tool: 'mcp__issues__save_issue', input: { id: 'ENG-2' } }), 'driver: read, and no list names it, on a server the user loads');
  assert.match(runWriteRefusal({ writer: child, tool: 'mcp__linear__save_issue', input: { id: 'ENG-2', state: 'started' }, unread })?.reason ?? '', /id is "ENG-2"/u, 'a known tracker server keeps its own rule');
  assert.match(runWriteRefusal({ writer: { role: 'held', why: 'held here' }, tool: 'mcp__anything__send', input: {} })?.reason ?? '', /because held here/u, 'a held session reads no base branch');
  assert.equal(runWriteRefusal({ writer: { role: 'held', why: 'held here' }, tool: 'mcp__anything__search', input: {} }), null);
  assert.equal(runWriteRefusal({ writer: { role: 'unattended' }, tool: 'mcp__anything__send', input: {}, unread }), null, 'unattended outside a run');
});

test('the run rule reads the host\'s raw name, the base branch\'s servers and lists, and the working copy\'s lists', () => {
  const raw = runWriteRefusal({ writer: child, tool: 'mcp__ticketbox__put_ticket', rawTool: 'ticketbox/put_ticket', input: { ticket: 'TB-2' }, trackers: [runTracker] });
  assert.match(raw.reason, /ticket is "TB-2"/u);
  const own = { provider: 'ticketbox', servers: ['acme-box'] };
  assert.equal(trackerOfTool('mcp__acme-box__put_ticket', own, [runTracker]), runTracker, 'a server the base branch adds for its provider');
  assert.equal(trackerOfTool('mcp__acme-box__put_ticket', null, [runTracker]), null);
  assert.match(runWriteRefusal({ writer: child, tool: 'mcp__acme-box__put_ticket', input: { ticket: 'TB-2' }, tracker: own, trackers: [runTracker] }).reason, /TB-2/u);
  const listed = runWriteRefusal({ writer: child, tool: 'mcp__custom__edit', input: {}, writeTools: ['mcp__custom__*'], trackers: [runTracker] });
  assert.match(listed.reason, /edit is not a write the run's tools make/u, 'a write only a list names, on a server no adapter knows');
  assert.equal(runWriteRefusal({ writer: child, tool: 'mcp__custom__edit', input: {}, trackers: [runTracker] }), null, 'unlisted and unknown: no write to judge');
});

test('the run rule judges a merge, a ready call, or a write, so the hook judges no read', () => {
  const kind = (short, more = {}) => runCallKind({ tool: `mcp__ticketbox__${short}`, trackers: [runTracker], ...more });
  assert.equal(kind('site_info'), null);
  assert.equal(kind('get_ticket'), null);
  assert.equal(kind('get_ticket', { strict: true }), null);
  assert.equal(kind('frob_ticket'), null, 'not strict: only the lists');
  assert.equal(kind('frob_ticket', { strict: true }).write, true);
  assert.deepEqual(kind('put_ticket'), { adapter: runTracker, short: 'put_ticket', merge: null, ready: false, write: true, unscreened: false });
  assert.equal(kind('land_change').merge, 'tracker');
  assert.equal(runCallKind({ tool: 'mcp__other__land_change', trackers: [runTracker] }).merge, 'anywhere');
  assert.equal(kind('edit_change', { input: { state: 'ready' } }).ready, true);
  assert.equal(runCallKind({ tool: 'mcp__other__put_ticket', trackers: [runTracker] }), null);
  assert.equal(runCallKind({ tool: 42, trackers: [runTracker] }), null);
});

// The merge verbs and ready calls that `writeVerbs` leaves out, by tracker: the merge and ready rules refuse them, and
// nothing else judges them. As a write, `UpdatePullRequest` would be refused a title edit too, for want of a workspace read
// that a connection with these names does not offer.
const RULE_ONLY = { linear: ['MergePullRequest', 'EnablePullRequestAutoMerge', 'ManagePullRequestAutopilot'] };

test('the shipped tracker declares the run tools, statuses, merge verbs, and ready calls the run rule reads', () => {
  for (const each of TRACKERS) {
    if (each.run === undefined) continue;
    for (const kind of ['issue', 'comment']) assert.ok(each.writeVerbs.some((verb) => nameMatches(verb, each.run[kind].tool)), `${each.id} ${kind}: its run tool is a write`);
    for (const field of ['key', 'status', 'label', 'started', 'done']) assert.equal(typeof each.run.issue[field], 'string', field);
    for (const field of ['key', 'body']) assert.equal(typeof each.run.comment[field], 'string', field);
    assert.ok(!(each.run.issue.fields ?? []).includes('description'), 'an issue\'s session patches its body, never replaces it');
    // Every name a connection of another spelling offers instead stands in for a tool this run block names, so the
    // refusal that names the gap can never name a tool the run does not drive, and no entry outlives its own tool.
    const own = [each.run.issue.tool, each.run.comment.tool, ...(each.run.textRead?.tools ?? []), each.run.labelRead, each.run.statusRead].filter((tool) => typeof tool === 'string');
    for (const { name, instead } of each.run.otherNames ?? []) {
      assert.ok(typeof name === 'string' && !name.includes('*'), `${each.id}: an other-style name is an exact name: ${name}`);
      assert.ok(own.includes(instead), `${each.id}: ${name} stands in for ${instead}, which this run block does not name`);
    }
    if ((each.run.otherNames ?? []).length > 0) assert.ok(typeof each.run.otherHint === 'string' && each.run.otherHint !== '', `${each.id}: those names need the next step this tracker offers instead`);
    const named = [...(each.mergeVerbs ?? []), ...(each.readyCalls ?? []).map((call) => call.tool)];
    const unwatched = named.filter((verb) => !each.writeVerbs.some((write) => nameMatches(write, verb.replace(/\*$/u, 'x'))));
    assert.deepEqual(unwatched, RULE_ONLY[each.id] ?? [], `${each.id}: every other merge verb and ready call is a write too`);
    // A ready row fires only on a call whose name matches `tool` and whose `field` carries one of `values`
    // (readyCallOf), so a row with an empty name, an empty field, or no value matches no call ever: the hold it was
    // written for never fires, and nothing says so. `unwatched` above does not see it, since `update*` matches a
    // misspelling as readily as the name, and an empty string is a string. What a misspelling against the connection's
    // live tool and input names would take is a recorded list of them, which this repository does not hold; these are
    // the inert shapes that can be read off the adapter alone.
    for (const { tool, field, values, unless } of each.readyCalls ?? []) {
      const where = `${each.id} readyCalls ${JSON.stringify(tool)}`;
      assert.ok(typeof tool === 'string' && tool !== '', `${where}: a ready call names the tool that makes it`);
      assert.ok(typeof field === 'string' && field !== '', `${where}: it names the input field that marks a pull request ready`);
      assert.ok(Array.isArray(values) && values.length > 0 && values.every((value) => typeof value === 'string' && value !== ''), `${where}: it names the values of ${JSON.stringify(field)} that mark one ready`);
      if (unless === undefined) continue;
      assert.deepEqual(Object.keys(unless).sort(), ['field', 'only'], tool);
      assert.ok(typeof unless.field === 'string' && unless.field !== '', tool);
      assert.ok(Array.isArray(unless.only) && unless.only.length > 0 && unless.only.every((value) => typeof value === 'string' && value !== ''), tool);
    }
  }
});

// Linear's server names its tools in snake_case on some connections and in PascalCase on others.
const linearJudge = (writer, tool, input = {}, server = 'linear') => runWriteRefusal({ writer, tool: `mcp__${server}__${tool}`, input })?.reason ?? null;
const PULL = { pullRequest: { id: UUID } };
const linearChild = { role: 'child', run: 'launch', issue: 'ENG-1' };
const MARKED = [linearChild, driver, { role: 'unattended' }, { role: 'held', why: 'x' }];

test('Linear\'s code merges are refused to every session under both name styles, and by name to every marked one on any server', () => {
  for (const [tool, input] of [['merge_diff', { urlOrId: '12' }], ['MergePullRequest', PULL], ['EnablePullRequestAutoMerge', { ...PULL, mergeMethod: 'SQUASH' }]]) {
    assert.match(linearJudge(null, tool, input) ?? '', new RegExp(`${tool} merges code through the tracker, past the merge guard\\. Merge with \`gh pr merge <number>\``, 'u'), `attended: ${tool}`);
    assert.equal(linearJudge(null, tool, input, 'elsewhere'), null, `attended, on a server no tracker is known on: ${tool}`);
    for (const writer of MARKED) {
      assert.match(linearJudge(writer, tool, input) ?? '', /merges code through the tracker.*only through the pr-auto-merge skill/u, `${writer.role}: ${tool}`);
      assert.match(linearJudge(writer, tool, input, 'elsewhere') ?? '', /is named like a tool that merges, and a session no Human attends never calls one, on any server/u, `${writer.role}, elsewhere: ${tool}`);
    }
  }
});

test('Linear\'s ready call is refused to every session under both name styles, and its other uses are not', () => {
  for (const [tool, item] of [['update_diff', { urlOrId: '12' }], ['UpdatePullRequest', PULL]]) {
    const ready = { ...item, statusAction: 'markReadyForReview' };
    for (const writer of [null, ...MARKED]) {
      assert.match(linearJudge(writer, tool, ready) ?? '', new RegExp(`${tool} marks a pull request ready through the tracker, past the ready hold\\. Mark it ready with \`gh pr ready <number>\``, 'u'), `${writer?.role ?? 'attended'}: ${tool}`);
      if (writer) assert.match(linearJudge(writer, tool, ready, 'elsewhere') ?? '', /never makes that call, on any server/u, `${writer.role}, elsewhere: ${tool}`);
    }
    assert.equal(linearJudge(null, tool, ready, 'elsewhere'), null, `attended, on a server no tracker is known on: ${tool}`);
    for (const other of [{ title: 'x' }, ...['close', 'reopen', 'convertToDraft'].map((statusAction) => ({ statusAction }))]) {
      for (const writer of [null, { role: 'unattended' }]) assert.equal(linearJudge(writer, tool, { ...item, ...other }), null, `${tool} ${JSON.stringify(other)}`);
    }
  }
});

// Autopilot's task lists: those that never mark a pull request ready, and those that may, or that the guard cannot read.
const SAFE_SCOPES = [['checks'], ['humanComments', 'checks'], ['checks', 'conflicts', 'agentComments', 'humanComments', 'reviewers']];
const REFUSED_SCOPES = [undefined, null, [], 'checks', { 0: 'checks' }, ['markReady'], ['checks', 'markReady'], ['checks', 'Conflicts'], ['checks', null], [['checks']], ['checks', 'another']];

test('Linear\'s Autopilot is a ready call unless its tasks are listed and none marks a pull request ready, or it is read or turned off', () => {
  for (const tool of ['ManagePullRequestAutopilot', 'managepullrequestautopilot']) {
    for (const action of ['engage', 'updateScopes']) {
      for (const scopes of REFUSED_SCOPES) {
        for (const writer of [null, ...MARKED]) assert.match(linearJudge(writer, tool, { ...PULL, action, scopes }) ?? '', /past the ready hold/u, `${writer?.role ?? 'attended'}: ${tool} ${action} ${JSON.stringify(scopes)}`);
        assert.match(linearJudge({ role: 'unattended' }, tool, { ...PULL, action, scopes }, 'elsewhere') ?? '', /never makes that call, on any server/u);
      }
      for (const scopes of SAFE_SCOPES) {
        for (const writer of [null, { role: 'unattended' }]) assert.equal(linearJudge(writer, tool, { ...PULL, action, scopes }), null, `${tool} ${action} ${scopes}`);
        for (const writer of [linearChild, driver]) assert.match(linearJudge(writer, tool, { ...PULL, action, scopes }) ?? '', /is not a write the run's tools make/u, `${writer.role} keeps its own refusal`);
        assert.notEqual(linearJudge({ role: 'held', why: 'x' }, tool, { ...PULL, action, scopes }), null, 'a held session writes nothing');
      }
    }
    for (const action of ['status', 'disengage']) {
      for (const writer of [null, { role: 'unattended' }]) assert.equal(linearJudge(writer, tool, { ...PULL, action }), null, `${tool} ${action}`);
    }
  }
});

test('the refusal of an Autopilot call names the task list that passes, to a session that may pass one', () => {
  const input = { ...PULL, action: 'updateScopes', scopes: ['checks', 'markReady'] };
  for (const [writer, server] of [[null, 'linear'], [{ role: 'unattended' }, 'linear'], [{ role: 'unattended' }, 'elsewhere']]) {
    const reason = linearJudge(writer, 'ManagePullRequestAutopilot', input, server);
    const list = /`scopes` as a list of one or more of ([^;]+);/u.exec(reason)?.[1] ?? '';
    const named = [...list.matchAll(/`(\w+)`/gu)].map(([, name]) => name);
    assert.equal(linearJudge(writer, 'ManagePullRequestAutopilot', { ...input, scopes: named }, server), null, reason);
    assert.doesNotMatch(reason, /\. Mark it ready/u);
  }
  for (const writer of MARKED.filter((each) => each.role !== 'unattended')) {
    assert.doesNotMatch(linearJudge(writer, 'ManagePullRequestAutopilot', input), /`scopes`/u, `${writer.role}: no list passes for it`);
  }
});

test('a merge or ready name with no star matches with case and underscores ignored, and a pattern that ends in one as it is written', () => {
  const ready = { ...PULL, statusAction: 'markReadyForReview' };
  for (const writer of [null, ...MARKED]) {
    for (const tool of ['mergepullrequest', 'enablepullrequestautomerge', 'enable_pull_request_auto_merge']) assert.match(linearJudge(writer, tool, PULL) ?? '', /merges code through the tracker/u, tool);
    for (const tool of ['updatepullrequest', 'update_pull_request', 'updatediff']) assert.match(linearJudge(writer, tool, ready) ?? '', /past the ready hold/u, tool);
  }
  for (const writer of [null, { role: 'unattended' }]) {
    // `merge_*` with its underscore dropped would match every one of these, on any server for the unattended session.
    for (const tool of ['mergeissuelabels', 'mergeprojectlabels', 'mergeinitiativelabels', 'MergeIssueLabels', 'mergepullrequests', 'updatepullrequestreviewfinding', 'submitpullrequestreview']) {
      for (const server of ['linear', 'codex_apps_linear', 'elsewhere']) assert.equal(linearJudge(writer, tool, ready, server), null, `${server} ${tool}`);
    }
    // A tool of another server that shares a ready call's name, such as GitHub's, has no `statusAction`.
    assert.equal(linearJudge(writer, 'update_pull_request', { pullNumber: 7, title: 'x', state: 'open', draft: false }, 'github'), null);
  }
  for (const [tool, input] of [['mergepullrequest', {}], ['updatepullrequest', ready], ['managepullrequestautopilot', { action: 'engage' }]]) {
    assert.equal(linearJudge(null, tool, input, 'elsewhere'), null, `attended, on a server no tracker is known on: ${tool}`);
  }
});

test('Linear\'s label merges and its review are no code merge and no ready call', () => {
  for (const short of ['MergeIssueLabels', 'MergeProjectLabels', 'MergeInitiativeLabels', 'SubmitPullRequestReview']) {
    for (const writer of [null, { role: 'unattended' }]) assert.equal(linearJudge(writer, short), null, short);
    assert.match(linearJudge(linearChild, short) ?? '', /is not a write the run's tools make/u, `${short}: an issue's session keeps its own refusal`);
  }
});

// The Linear key as a project writes it, expanded by the adapter, and the judgement of one call on it.
const LINEAR_WORKSPACE = 'https://linear.app/acme';
const linearTracker = (key = {}) => expandTracker({ enabled: true, provider: 'linear', workspace: { expect: LINEAR_WORKSPACE }, team: { key: 'ENG' }, ...key }, TRACKERS.find((each) => each.id === 'linear'));
const linearRead = { value: LINEAR_WORKSPACE, unreadable: false, tool: 'mcp__linear__get_workspace', at: '2026-12-26T10:00:00.000Z' };
const linearWrite = (short, input, read = linearRead, key = {}) => judgeTrackerWrite({ tracker: linearTracker(key), names: { human: 'the Human' } }, `mcp__linear__${short}`, input, read)?.reason ?? null;

test('Linear\'s PascalCase writes are judged for the connected workspace, and refused until this session read it', () => {
  for (const short of [
    'CreateIssue', 'UpdateIssue', 'PostComment', 'DeleteIssue', 'DeleteComment', 'UpdatePullRequest', 'SaveReviewCriterion',
    'PrepareFileUpload', 'ShareDocument', 'UnshareDocument', 'SubmitReview', 'RetireProject', 'RestoreIssue', 'ResolveDiffThread',
  ]) {
    const refusal = judgeTrackerWrite({ tracker: linearTracker(), names: { human: 'the Human' } }, `mcp__linear__${short}`, PULL, null);
    assert.match(refusal?.reason ?? '', /has not read the connected workspace\. Call mcp__linear__get_workspace or mcp__linear__GetCurrentUser so it reports user\.organization\.url or url, then write again/u, `${short}: no read recorded`);
    assert.equal(refusal?.routine, true, `${short}: the read is the routine first step`);
    assert.equal(linearWrite(short, PULL), null, `${short}: a matching read clears it`);
    assert.equal(unlistedTool(linearTracker(), `mcp__linear__${short}`), false, `${short}: judged, so no lesson`);
  }
  // A read of another workspace, and one that returned nothing, each refuse: an unreadable input never passes.
  assert.match(linearWrite('CreateIssue', PULL, { ...linearRead, value: 'https://linear.app/other' }) ?? '', /the connected workspace is "https:\/\/linear\.app\/other"/u);
  assert.match(linearWrite('CreateIssue', PULL, { ...linearRead, value: null, unreadable: true }) ?? '', /the read returned no user\.organization\.url or url/u);
});

test('a Linear write under a name a host ran together is judged under every verb, not only the ones listed whole', () => {
  // A Codex app connector lowercases a connector's tool names and runs their words together, so `Create*` reaches none
  // of them. Every verb the adapter claims must be judged in that spelling too, not just the tools named one by one.
  for (const short of [
    'createissue', 'createcomment', 'createproject', 'updateproject', 'updatepullrequest', 'deletecomment', 'savereviewcriterion', 'createissuelabel', 'postcomment',
    // Every verb the adapter claims, not only the ones a create or an update names: `prepare*` most of all, the step
    // before file bytes reach the workspace.
    'preparefileupload', 'sharedocument', 'unsharedocument', 'submitreview', 'retireproject', 'restoreissue', 'resolvediffthread',
  ]) {
    const refusal = judgeTrackerWrite({ tracker: linearTracker(), names: { human: 'the Human' } }, `mcp__codex_apps_linear__${short}`, PULL, null);
    assert.match(refusal?.reason ?? '', /has not read the connected workspace/u, `${short}: judged`);
    assert.equal(unlistedTool(linearTracker(), `mcp__codex_apps_linear__${short}`), false, `${short}: judged, so no lesson`);
  }
  // A label merge is named whole, so it is judged under the run-together spelling too, while `merge_*` still keeps its
  // underscore: no pattern sweeps a code merge into the write class.
  for (const short of ['mergeissuelabels', 'mergeprojectlabels', 'mergeinitiativelabels']) {
    assert.match(judgeTrackerWrite({ tracker: linearTracker(), names: { human: 'the Human' } }, `mcp__codex_apps_linear__${short}`, PULL, null)?.reason ?? '', /has not read the connected workspace/u, short);
  }
  for (const short of ['mergepullrequest', 'enablepullrequestautomerge']) {
    assert.equal(judgeTrackerWrite({ tracker: linearTracker(), names: { human: 'the Human' } }, `mcp__codex_apps_linear__${short}`, PULL, null), null, short);
  }
});

test('Linear\'s unnoted tools ask for no lesson and are still writes to a project run\'s sessions', () => {
  // `authenticate` changes the connection's authentication state and reads no workspace, so the run rule must keep
  // refusing it, while the lesson that only asks for a list entry stays quiet.
  const call = (short) => runCallKind({ tool: `mcp__linear__${short}`, input: {}, strict: true })?.write ?? false;
  for (const short of ['authenticate']) {
    assert.equal(call(short), true, `${short} is no read to the run rule`);
    assert.equal(unlistedTool(linearTracker(), `mcp__linear__${short}`), false, `${short} asks for no lesson`);
  }
  // `RetrieveEntities` takes 1 to 10 `{ type, id }` and a field selection, with no mutation argument: a read, and on a
  // connection whose names the run rule's own read words do not reach, the only way an issue's session reads an entity.
  for (const short of ['RetrieveEntities', 'retrieveentities', 'retrieve_entities']) {
    assert.equal(call(short), false, `${short} reads`);
    assert.equal(unlistedTool(linearTracker(), `mcp__linear__${short}`), false, `${short} asks for no lesson`);
  }
  for (const short of ['GetWorkspace', 'getworkspace', 'get_workspace', 'GetCurrentUser', 'getcurrentuser', 'get_current_user']) {
    assert.equal(call(short), false, `${short} reads`);
  }
});

test('Linear\'s PascalCase writes are judged for the team and project their object inputs name', () => {
  const project = { project: { values: ['Notes launch'] } };
  assert.equal(linearWrite('CreateIssue', { team: { key: 'ENG' } }), null, 'the listed team by its key');
  assert.equal(linearWrite('CreateIssue', { team: { key: 'eng' } }), null, 'the listed team, spelled otherwise');
  assert.match(linearWrite('CreateIssue', { team: { key: 'OPS' } }) ?? '', /team is "OPS", and tracker\.team\.values allows "ENG"/u);
  assert.match(linearWrite('CreateIssue', { team: { key: 'OPS' }, title: 'x' }) ?? '', /do not edit the key/u, 'the refusal keeps its next step');
  // An object that names no team cannot be told from one naming another team, so it is refused.
  for (const team of [{}, { name: 'Ops' }, { key: '' }, { id: 42 }]) {
    assert.match(linearWrite('CreateIssue', { team }) ?? '', /tracker\.team\.values allows "ENG"/u, `team ${JSON.stringify(team)}`);
  }
  // A UUID names no team: the limit tracker.idHint states, under the object shape as under the bare string.
  assert.equal(linearWrite('CreateIssue', { team: { id: UUID } }), null, 'a team by UUID');
  assert.equal(linearWrite('CreateIssue', { project: { id: UUID } }, linearRead, project), null, 'a project by UUID');
  assert.match(linearWrite('CreateIssue', { project: { id: 'Other launch' } }, linearRead, project) ?? '', /project is "Other launch", and tracker\.project\.values allows "Notes launch"/u);
  // An issue field names its item, so a key of another team is refused there too.
  assert.match(linearWrite('UpdateIssue', { issue: { id: 'OPS-7' } }) ?? '', /issue is "OPS-7", whose prefix is not tracker\.team\.key "ENG"/u);
  assert.equal(linearWrite('UpdateIssue', { issue: { id: 'ENG-7' } }), null, 'an issue of the listed team');
  assert.equal(linearWrite('UpdateIssue', { issue: { id: UUID } }), null, 'an issue by UUID');
  // An object that names its item more than one way is judged on every way it names: the guard reads one field and the
  // connector may act on the other, so naming a listed value beside an unlisted one clears nothing.
  assert.match(linearWrite('UpdateIssue', { issue: { key: 'ENG-1', id: 'OPS-7' } }) ?? '', /issue is "OPS-7", whose prefix is not tracker\.team\.key "ENG"/u);
  assert.match(linearWrite('CreateIssue', { team: { key: 'ENG', id: 'OPS' } }) ?? '', /team is "OPS", and tracker\.team\.values allows "ENG"/u);
  assert.match(linearWrite('CreateIssue', { project: { id: 'Other launch', key: 'Notes launch' } }, linearRead, project) ?? '', /project is "Other launch"/u);
  assert.equal(linearWrite('UpdateIssue', { issue: { key: 'ENG-1', id: UUID } }), null, 'a key beside the UUID of the same item');
});

// #1212 criterion 9, against the input schemas a live PascalCase connection publishes rather than against the issue's
// prose. What those schemas add to the shapes above: a create takes its labels, milestone, estimate, and priority as
// objects of their own, which name no team and no project and must leave the team and project rules alone; and a
// comment names its item in `target`, a field no list of `tracker.team` holds, so it falls under the write-by-UUID limit
// `tracker.idHint` states. Each is still judged for the connected workspace, which is the rule that reaches every write.
test('Linear\'s live create and comment shapes are judged for the workspace, and only their team and project fields for a team', () => {
  const project = { project: { values: ['Notes launch'] } };
  const create = { title: 'x', team: { key: 'ENG' }, project: { id: UUID }, labels: [{ name: 'bug' }, { id: UUID }], milestone: { type: 'next' }, estimate: { points: 2 }, priority: { type: 'High' } };
  assert.equal(linearWrite('CreateIssue', create, linearRead, project), null, 'the listed team, with every other object the live schema allows');
  assert.match(judgeTrackerWrite({ tracker: linearTracker(project), names: { human: 'the Human' } }, 'mcp__linear__CreateIssue', create, null)?.reason ?? '', /has not read the connected workspace/u, 'and the workspace rule still reaches it');
  assert.match(linearWrite('CreateIssue', { ...create, team: { key: 'OPS' } }, linearRead, project) ?? '', /team is "OPS"/u, 'the team rule still reads its own field');
  // A comment names its item in `target`, which no field of `tracker.team` holds: a write by UUID to another team
  // passes, the limit `tracker.idHint` states, and the workspace rule is what judges it.
  const comment = { body: 'x', target: { type: 'Issue', id: UUID } };
  assert.equal(linearWrite('PostComment', comment), null, 'a comment on an item of this workspace');
  assert.equal(linearWrite('PostComment', { body: 'x', target: { type: 'Issue', id: 'OPS-7' } }), null, 'target is read by no rule of tracker.team');
  assert.match(judgeTrackerWrite({ tracker: linearTracker(), names: { human: 'the Human' } }, 'mcp__linear__PostComment', comment, null)?.reason ?? '', /has not read the connected workspace/u);
  // The live schema takes a project by UUID only, so no project name can reach that field: the project rule never
  // judges a name on such a connection, which docs/config.md#tracker records.
  assert.equal(linearWrite('UpdateIssue', { issue: { id: UUID }, project: { id: UUID } }, linearRead, project), null, 'a project by UUID, the one shape the live schema takes');
  assert.match(linearWrite('UpdateIssue', { issue: { id: UUID }, project: { id: 'Other launch' } }, linearRead, project) ?? '', /project is "Other launch"/u, 'and a name there is still refused');
});

// What a live connection that names its tools in PascalCase answers `GetCurrentUser` with, in the workspace the key of
// this block expects: the same two shapes the reader tests hold, here under that workspace.
const LINEAR_CURRENT_USER = { user: { id: 'redacted-id', organization: { id: 'redacted-id', name: 'Redacted', slug: 'redacted', url: LINEAR_WORKSPACE } } };

// #1212 criterion 10, through the real hooks: a create for another team is refused before the call, so nothing reaches
// the connection, and no tool of the exchange leaves a `tracker-unlisted` lesson.
test('on a PascalCase connection a create for another team is refused through the real hooks, and its tools file no lesson', async (t) => {
  const tracker = { enabled: true, provider: 'linear', workspace: { expect: LINEAR_WORKSPACE }, team: { key: 'ENG', values: ['Engineering'] } };
  const { run, inbox, file } = project(t, { version: 1, tracker });
  const pre = (tool, input) => run(PRE, { tool_name: `mcp__linear__${tool}`, tool_input: input });
  const post = (tool, response) => run(POST, { tool_name: `mcp__linear__${tool}`, tool_response: response });
  const listed = { title: 'x', team: { key: 'ENG' } };
  // The connection offers no `get_workspace` in any spelling, so the first write must ask for the read it has.
  const first = await pre('CreateIssue', listed);
  assert.equal(first.status, 2, 'the first write asks for the read');
  assert.match(first.stderr, /Call mcp__linear__get_workspace or mcp__linear__GetCurrentUser so it reports user\.organization\.url or url/u);
  assertRuns(await post('GetCurrentUser', LINEAR_CURRENT_USER));
  assert.equal(JSON.parse(readFileSync(file(), 'utf8')).value, LINEAR_WORKSPACE, 'the read lands its record from the nested path');
  assertRuns(await pre('CreateIssue', listed));
  // So the refusal below is the team rule's, on a create that would otherwise have run.
  const other = await pre('CreateIssue', { title: 'x', team: { key: 'OPS' } });
  assert.equal(other.status, 2, 'a create for another team never reaches the connection');
  assert.match(other.stderr, /team is "OPS", and tracker\.team\.values allows "Engineering"/u);
  // A call that selects no organization reports no workspace, so it clears nothing: an unreadable read refuses.
  assertRuns(await post('GetCurrentUser', CURRENT_USER_BARE));
  assert.equal(JSON.parse(readFileSync(file(), 'utf8')).unreadable, true);
  assert.match((await pre('CreateIssue', listed)).stderr, /the read returned no user\.organization\.url or url/u);
  // Neither the write, the read, nor a read of the same connection the lists name by its first word asks for a lesson.
  for (const [tool, response] of [['CreateIssue', OK], ['GetCurrentUser', LINEAR_CURRENT_USER], ['ListIssues', OK], ['RetrieveEntities', OK]]) assertRuns(await post(tool, response), tool);
  assert.deepEqual(inbox().map((row) => row.key), [], 'no tracker-unlisted lesson');
});

test('a write pattern names one server, which no underscore of a tool\'s name stands in for', () => {
  // plainName drops the `mcp__<server>__` delimiter too, so the server is compared as it is written: a server whose own
  // name ends in a write verb is not that verb's tool.
  const settings = config({ writeTools: ['mcp__x__save_*', 'mcp__x__delete_issue'] });
  for (const tool of ['mcp__x_delete__issue', 'mcp__xdelete__issue', 'mcp__x_get__workspace']) {
    assert.equal(judgeTrackerWrite(settings, tool, {}, null), null, `${tool} is on another server`);
  }
  assert.equal(judgeTrackerWrite(settings, 'mcp__x__DeleteIssue', {}, null)?.routine, true, 'and the entry still covers its own tool respelled');
});

test('Linear\'s code merges stay out of the write rules, and a name no list knows is still noted', () => {
  // A merge and an auto-merge are refused to every session by the merge rule, not by the workspace rule, so the
  // workspace rule asks for no read of them; a name the lists have not caught up with keeps leaving its lesson.
  for (const short of ['MergePullRequest', 'EnablePullRequestAutoMerge']) {
    assert.equal(judgeTrackerWrite({ tracker: linearTracker(), names: { human: 'the Human' } }, `mcp__linear__${short}`, PULL, null), null, `${short}: no workspace read is asked for`);
    assert.equal(unlistedTool(linearTracker(), `mcp__linear__${short}`), true, `${short}: still noted when it runs`);
  }
});

test('a label merge is judged for the connected workspace, though it is no code merge', () => {
  // Each of these deletes the source label and moves every item carrying it to the target: a bulk destructive write.
  // Staying out of the merge class, which refuses a call to every session, is no reason to stay out of the workspace
  // rule, and these were the live list's last writes that no rule judged.
  // A snake_case connection's `merge_issue_labels` was always a write, under `merge_*`; the gap was the other two spellings.
  for (const short of ['MergeIssueLabels', 'MergeProjectLabels', 'MergeInitiativeLabels', 'merge_issue_labels']) {
    for (const spelled of [...new Set([short, short.toLowerCase()])]) {
      const refusal = judgeTrackerWrite({ tracker: linearTracker(), names: { human: 'the Human' } }, `mcp__linear__${spelled}`, PULL, null);
      assert.match(refusal?.reason ?? '', /has not read the connected workspace/u, `${spelled}: judged`);
      assert.equal(refusal?.routine, true, `${spelled}: the read is the routine first step`);
    }
    assert.equal(linearWrite(short, PULL), null, `${short}: a matching read clears it`);
    assert.equal(unlistedTool(linearTracker(), `mcp__linear__${short}`), false, `${short}: judged, so no lesson`);
    // The team and project rules reach it too, now that it is a write.
    assert.match(linearWrite(short, { team: { key: 'OPS' } }) ?? '', /team is "OPS"/u, short);
  }
  // `merge_*` still keeps its underscore and its lone spelling, so no pattern turns a code merge into a write.
  for (const short of ['MergePullRequest', 'mergepullrequest', 'EnablePullRequestAutoMerge', 'enablepullrequestautomerge']) {
    assert.equal(judgeTrackerWrite({ tracker: linearTracker(), names: { human: 'the Human' } }, `mcp__linear__${short}`, PULL, null), null, short);
    assert.equal(runCallKind({ tool: `mcp__linear__${short}`, input: {} })?.merge, 'tracker', `${short}: still the merge class`);
  }
});

test('Linear\'s read-only tools and authenticate file no unlisted-tool lesson under either name style', () => {
  const tracker = linearTracker();
  // `AggregateProjects`, `CheckTriageResponsibility` and the four `Suggest` tools report and change nothing (#1276), and
  // the adapter names each, so no first word has to carry them.
  const reads = [
    'ListIssues', 'ListPullRequests', 'GetPullRequestDiff', 'GetPullRequestFile', 'GetCurrentUser', 'SearchEntities', 'RetrieveEntities',
    'DescribeEntityTypes', 'ViewImage', 'ExtractImages', 'QueryIssueActivity', 'AggregateProjects', 'CheckTriageResponsibility',
    'SuggestIssueProperties', 'SuggestProjectProperties', 'SuggestDocumentProperties', 'SuggestIconProperties', 'authenticate',
  ];
  for (const short of [...reads, 'list_issues', 'get_workspace', 'extract_images', 'aggregate_projects']) {
    assert.equal(unlistedTool(tracker, `mcp__linear__${short}`), false, short);
  }
  // A read verb that another word only starts is no read: the limit docs/config.md#tracker states.
  for (const short of ['Getaway', 'ListingCreate', 'Aggregator']) assert.equal(unlistedTool(tracker, `mcp__linear__${short}`), true, short);
  // The run rule is untouched: a PascalCase read is still refused to an issue's session, which fails closed.
  assert.equal(readsByName('mcp__linear__ListIssues'), false, 'the strict read names are unchanged');
  assert.match(linearJudge(linearChild, 'ListIssues') ?? '', /is this connection's name for the run's list_issues, which it does not offer/u, 'still refused, now with the name gap named');
});

// #1212 criterion 7: the run block names the tools of one connection's spelling, and the other spelling's tools cannot
// drive it: they name an issue by UUID where `run.issue.key` is an issue key, take a status as an object where the run
// sets a string, and move labels with delta operations where the run has two fields. So such a call is refused, and the
// refusal must name that gap instead of sending the agent to a tool its connection does not offer.
test('a project run\'s session is refused Linear\'s other-style names with the name gap named, not sent to a tool its connection lacks', () => {
  for (const [short, instead] of [
    ['CreateIssue', 'save_issue'], ['UpdateIssue', 'save_issue'], ['PostComment', 'save_comment'],
    ['ListIssues', 'list_issues'], ['ListIssueLabels', 'list_issue_labels'],
  ]) {
    // Every spelling of the same tool, including the one a connector that runs a name's words together sends.
    for (const spelled of [short, short.toLowerCase()]) {
      for (const writer of [linearChild, driver]) {
        const reason = linearJudge(writer, spelled, { team: { key: 'ENG' } });
        assert.match(reason ?? '', new RegExp(`${spelled} is this connection's name for the run's ${instead}, which it does not offer`, 'u'), `${writer.role}: ${spelled}`);
        assert.doesNotMatch(reason ?? '', /Write only through save_issue/u, `${writer.role}: ${spelled} is never sent to a tool this connection does not offer`);
      }
    }
  }
  // The run's own tools keep their own refusals: naming the gap adds no name to the run block.
  assert.match(linearJudge(linearChild, 'save_issue', { id: 'ENG-2', state: 'started' }) ?? '', /id is "ENG-2"/u);
  assert.equal(linearJudge(linearChild, 'save_issue', { id: 'ENG-1', state: 'started' }), null, 'its own issue still passes');
  // Outside a run nothing changes: a merge, a ready call, and the workspace rule are what judge these names there.
  for (const writer of [null, { role: 'unattended' }]) {
    for (const short of ['CreateIssue', 'ListIssues']) assert.equal(linearJudge(writer, short, { team: { key: 'ENG' } }), null, `${writer?.role ?? 'attended'}: ${short}`);
  }
  assert.match(linearJudge({ role: 'held', why: 'x' }, 'CreateIssue', {}) ?? '', /because x/u, 'a held session keeps its own hold');
  assert.match(linearJudge(linearChild, 'MergePullRequest', PULL) ?? '', /merges code through the tracker/u, 'and a code merge keeps its own refusal, ahead of the gap');
});

// The low finding of the #1300 review: `run.otherNames` fixed the misleading next step for five tools, and for every
// other tool of that spelling the generic refusal still ended in `Write only through save_issue with id or save_comment
// with issueId`, naming tools that connection does not offer. Each still refuses, so nothing passes; what was wrong was
// the instruction.
test('a run refusal for a tool outside otherNames says a connection of the other spelling offers none of the run\'s tools', () => {
  for (const short of ['UpdateProject', 'SearchEntities', 'GetPullRequestDiff', 'CreateComment', 'updateproject']) {
    for (const writer of [linearChild, driver]) {
      const reason = linearJudge(writer, short, {});
      assert.match(reason ?? '', /is not a write the run's tools make/u, `${writer.role}: ${short} still refuses`);
      assert.match(reason ?? '', /offers none of the run's own tools/u, `${writer.role}: ${short} names the spelling that has neither`);
    }
  }
  // The caveat is added to the run's own tool names, never swapped in for them: a connection that does spell its tools
  // the run's way still needs them named, and the hint alone would send that session to a tool it does not have either.
  const own = linearJudge(linearChild, 'delete_comment', { id: 'c1' });
  assert.match(own ?? '', /Write only through save_issue with id or save_comment with issueId ENG-1/u, 'the run\'s own tools');
  assert.match(own ?? '', /offers none of the run's own tools/u, 'and the caveat beside them');
  // A tracker whose connections come in one spelling adds no caveat at all.
  assert.match(runWriteRefusal({ writer: { role: 'child', run: 'launch', issue: 'TB-1' }, tool: 'mcp__ticketbox__put_board', input: { board: 'TB' }, trackers: [runTracker] })?.reason ?? '', /is not a write the run's tools make/u);
  assert.doesNotMatch(runWriteRefusal({ writer: { role: 'child', run: 'launch', issue: 'TB-1' }, tool: 'mcp__ticketbox__put_board', input: { board: 'TB' }, trackers: [runTracker] })?.reason ?? '', /offers none of/u);
});

test('the shipped tracker\'s read-only tools a first word does not name pass for an issue\'s session', () => {
  const child = { role: 'child', run: 'launch', issue: 'ENG-1' };
  for (const tool of ['extract_images', 'get_attachment', 'list_comments']) assert.equal(runWriteRefusal({ writer: child, tool: `mcp__linear__${tool}`, input: {} }), null, tool);
  assert.match(runWriteRefusal({ writer: child, tool: 'mcp__linear__delete_comment', input: { id: 'c1' } })?.reason ?? '', /is not a write the run's tools make/u);
});
