// The one mapping from a project's own agent definition to an OpenCode role (lib/hosts/opencode-agent-files.mjs):
// the permission table, the skill rules, the prompt a role reads about what it lost, the generated file's shape, and
// that the checkout exporter's YAML reader and the plugin's built-in reader agree on one fixture definition.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { configAgents, translate } from '../plugins/aidrian/lib/agent-registration.mjs';
import { definitionFields } from '../plugins/aidrian/lib/definition-fields.mjs';
import { PROJECT_AGENTS } from '../plugins/aidrian/lib/hosts/claude-code-agents.mjs';
import {
  ATTENDED_CAVEAT, DISCOVERY_FOLDERS, EXTERNAL_CAVEAT, PERMISSION_CAVEAT, PRECEDENCE_CAVEAT, mcpExclusion, GENERATED_MARKER,
  HOST_ACTIONS, MISSING_SERVER, MISSING_SERVER_FIX, TARGET_FOLDER, acceptDefinition, capabilitiesOf,
  carriedPermissions, declaredSkills, definitionBytes, grantsMoreThan, mcpAction, RuleRefusal, shownRule,
  WIDENED_SKILLS, deniedFirstAsks, generatedByUs, permissionsFor, renderDefinition, shownValue, systemPrompt, toolList,
} from '../plugins/aidrian/lib/hosts/opencode-agent-files.mjs';
import { mcpToolName, standardToolName } from '../plugins/aidrian/lib/hosts/opencode-names.mjs';
import { PROJECT_AGENT_FOLDER } from '../plugins/aidrian/lib/hosts/opencode.mjs';
import { projectSkillId } from '../plugins/aidrian/opencode/skill-catalog.mjs';
import { sources, specialist } from '../scripts/opencode-specialist-source.mjs';

const NEEDED = ['name', 'description', 'tools', 'disallowedTools', 'permissionMode', 'skills'];
const asked = (permissions) => permissions.filter((rule) => rule.effect === 'ask').map((rule) => `${rule.action}:${rule.resource}`);

test('the folder the sync writes is the one the adapter declares, and discovery covers every spelling the host reads', () => {
  assert.equal(TARGET_FOLDER, PROJECT_AGENT_FOLDER);
  assert.equal(TARGET_FOLDER, '.opencode/agents');
  // OpenCode 2.6.7's config-agent scan: {agent,agents}/**/*.md and {mode,modes}/*.md.
  assert.deepEqual(DISCOVERY_FOLDERS.map(({ folder }) => folder), ['.opencode/agent', '.opencode/agents', '.opencode/mode', '.opencode/modes']);
  assert.deepEqual(DISCOVERY_FOLDERS.map(({ recursive }) => recursive), [true, true, false, false]);
  assert.equal(DISCOVERY_FOLDERS.some(({ folder }) => folder === TARGET_FOLDER), true);
});

test('everything is denied first, and only a mapped tool is asked for', () => {
  const plain = permissionsFor({ tools: ['Read', 'Glob', 'Grep', 'Skill'] });
  assert.deepEqual(plain.permissions[0], { action: '*', resource: '*', effect: 'deny' });
  assert.deepEqual(asked(plain.permissions), ['read:*', 'glob:*', 'grep:*', 'skill:*']);
  assert.deepEqual(plain.unmapped, []);
  assert.deepEqual(plain.warnings, []);

  const inherited = permissionsFor({});
  assert.deepEqual(asked(inherited.permissions), ['read:*', 'glob:*', 'grep:*']);
  assert.deepEqual(inherited.warnings, ['inherited tools narrowed to local discovery']);

  const excluded = permissionsFor({ tools: ['Read', 'Grep'], disallowedTools: ['Grep'] });
  assert.deepEqual(asked(excluded.permissions), ['read:*']);
});

test('edit, shell and delegation each need both Write and Edit', () => {
  const half = permissionsFor({ tools: ['Read', 'Write', 'Bash', 'Agent'] });
  assert.deepEqual(asked(half.permissions), ['read:*']);
  assert.deepEqual(half.unmapped, ['Write', 'Bash', 'Agent']);

  const whole = permissionsFor({ tools: ['Read', 'Write', 'Edit', 'Bash', 'Agent'] });
  assert.deepEqual(asked(whole.permissions), ['read:*', 'edit:*', 'shell:*', 'subagent:*']);
  assert.deepEqual(whole.unmapped, []);

  assert.deepEqual([...capabilitiesOf({ tools: ['Write', 'Edit'] }).granted], ['edit']);
});

// The gate that catches a native entry granting more than its source reads `granted` (opencode-specialist-comparison.mjs
// wider), so what a source grants must be the very table a generated role is written from. Read twice, the two answers
// drifted: `shell` and `subagent` were granted for a source carrying Bash or Agent without both Write and Edit, which
// is an ordinary agent shape, so a hand-written entry carrying shell:* passed the gate meant to catch it.
test('what a source grants is what the permission table asks for, for every shape', () => {
  for (const tools of [['Read', 'Bash'], ['Read', 'Agent'], ['Read', 'Write', 'Bash'], ['Read', 'Edit', 'Bash', 'Agent'],
    ['Read', 'Write', 'Edit', 'Bash', 'Agent'], ['Write', 'Edit'], ['Read', 'Skill'], ['Read']]) {
    const { granted } = capabilitiesOf({ tools });
    const asks = permissionsFor({ tools }).permissions.filter((rule) => rule.effect === 'ask' && rule.resource === '*').map((rule) => rule.action);
    assert.deepEqual([...granted].sort(), asks.sort(), tools.join(', '));
  }
  assert.deepEqual([...capabilitiesOf({ tools: ['Read', 'Bash'] }).granted], ['read'], 'Bash alone opens no shell');
});

// The guarantee this holds, which is the whole of what the mapping promises: the leading `*`/`*` deny, an `ask` for
// each grant it could map -- a grant it could not gets a `not mapped:` warning and no rule -- and no `allow` anywhere. It is a floor on what a role's own definition grants, and it is
// not a sandbox: what a call resolves to is OpenCode's own permission resolution, which this suite does not model and
// this plugin does not control (https://opencode.ai/docs/permissions). An `allow` effect, or a `*`/`*` deny no longer
// first, removes the floor, so it fails here rather than shifting the residual in silence.
test('every permission table is denied first and asks for the rest, never allowing', () => {
  const skills = new Set(['knowledge']);
  const shapes = [
    {}, { tools: [] }, { tools: ['Read'] }, { tools: ['Read'], skills },
    { tools: ['Read', 'Skill'], skills }, { tools: ['Read', 'Skill'], disallowedTools: ['Skill'], skills },
    { tools: ['Read', 'Write', 'Edit', 'Bash', 'Agent', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'AskUserQuestion'], skills },
    { tools: 'Read, Write, Edit, Bash', disallowedTools: 'Bash' },
  ];
  for (const shape of shapes) {
    const { permissions } = permissionsFor(shape);
    assert.equal(deniedFirstAsks(permissions), true, JSON.stringify(shape));
    assert.deepEqual(permissions.filter((rule) => rule.effect === 'allow'), [], JSON.stringify(shape));
  }
  // The invariant's own reading, so a table that broke it would be caught rather than passed.
  assert.equal(deniedFirstAsks([{ action: 'read', resource: '*', effect: 'ask' }]), false);
  assert.equal(deniedFirstAsks([{ action: '*', resource: '*', effect: 'deny' }, { action: 'shell', resource: '*', effect: 'allow' }]), false);
  assert.equal(deniedFirstAsks([]), false);
});

// One verdict on an explicit empty value, for both readers: refused, with a reason that names what the file holds
// rather than a scoped or wildcard rule it does not. The built-in reader hands such a field over as `''` and YAML as
// `null`, `[]` is how a definition says "no tools at all", and leaving the key out is how it inherits.
test('an explicit empty tools value is refused by its own reason, whichever reader read it', () => {
  for (const value of ['', '  ', null]) {
    assert.throws(() => toolList(value), /Expected a list of tools; write a value, or leave the key out/u, JSON.stringify(value));
  }
  assert.deepEqual(toolList([]), []);
  assert.deepEqual(asked(permissionsFor({ tools: [] }).permissions), []);
  // The shared verdict refuses the field before any mapping runs, for the `''` of one reader and the `null` of the other.
  for (const value of ['', null]) {
    for (const key of ['tools', 'disallowedTools', 'skills', 'permissionMode', 'description', 'name']) {
      const refused = acceptDefinition({ fields: { name: 'local-reviewer', description: 'Reviews.', [key]: value }, body: 'Review.', id: 'local-reviewer' });
      assert.match(refused ?? '', new RegExp(`^\`${key}\` has an empty value`, 'u'), `${key}=${JSON.stringify(value)}`);
    }
  }
});

// S2's reading, stated: a skill the source declared gets its own `ask` rule even where the source's `tools` list leaves
// `Skill` off, and because that widens an explicit allowlist, `preview` says so.
test('a declared skill widens an explicit tools list with a warning that names it', () => {
  const explicit = permissionsFor({ tools: ['Read'], skills: new Set(['knowledge', 'lesson']) });
  assert.deepEqual(asked(explicit.permissions), ['read:*', 'skill:knowledge', 'skill:lesson']);
  assert.deepEqual(explicit.warnings, [`${WIDENED_SKILLS}knowledge, lesson`]);
  assert.match(WIDENED_SKILLS, /^declared skills widen its tools list/u);
  // No widening where the source asked for Skill itself, or inherited every tool.
  assert.deepEqual(permissionsFor({ tools: ['Read', 'Skill'], skills: new Set(['knowledge']) }).warnings, []);
  assert.deepEqual(permissionsFor({ skills: new Set(['knowledge']) }).warnings, ['inherited tools narrowed to local discovery']);
});

test('a scoped or wildcard tool rule is refused rather than mapped', () => {
  for (const rule of [['Bash(git diff:*)'], 'Bash(git*)', [1], ['Read*']]) {
    assert.throws(() => toolList(rule), /plain tool names/);
  }
});

// An MCP tool a source grants carries as the rule for that one tool, under the action OpenCode's own tool registry
// asks the permission by, `<server>_<tool>` with resource `*` (read on 2026-12-27 from the installed OpenCode 2.6.7
// binary: an MCP tool's execute asserts `{ action: "<namespace>_<name>", resources: ["*"] }`, and a rule matches when
// its action glob matches that action). Written under the standard `mcp__` spelling instead, the rule would match no
// call the host makes: the role would stay denied by the `*`/`*` rule while its definition read as a grant.
test('an MCP tool a source grants becomes the ask rule OpenCode asks that tool by', () => {
  const mcp = permissionsFor({ tools: ['Read', 'ToolSearch', 'mcp__supabase__execute_sql'], mcpServers: new Set(['supabase']) });
  assert.deepEqual(asked(mcp.permissions), ['read:*', 'supabase_execute_sql:*']);
  assert.deepEqual(mcp.unmapped, ['ToolSearch'], 'a carried MCP tool is no longer named as lost');
  assert.deepEqual(mcp.warnings, ['not mapped: ToolSearch (dependent checks unresolved)']);
  assert.deepEqual(mcp.permissions[0], { action: '*', resource: '*', effect: 'deny' });
  assert.equal(deniedFirstAsks(mcp.permissions), true);
  assert.deepEqual(mcp.permissions.filter((rule) => rule.effect === 'allow'), []);
  // The host's own name for the tool, as the hooks already read it, so one translation serves both.
  assert.equal(mcpToolName('mcp__supabase__execute_sql'), 'supabase_execute_sql');
  assert.deepEqual(mcpAction('mcp__supabase__execute_sql'), { action: 'supabase_execute_sql', server: 'supabase', name: 'execute_sql', tool: 'mcp__supabase__execute_sql' });
  assert.equal(mcpAction('Read'), null);
  // A server named with a hyphen keeps it: OpenCode's registry respells only what is outside [A-Za-z0-9_-].
  assert.deepEqual(asked(permissionsFor({ tools: ['mcp__linear-server__get_workspace'], mcpServers: new Set(['linear-server']) }).permissions),
    ['linear-server_get_workspace:*']);
  // An MCP tool the source excludes gets no rule at all.
  const off = permissionsFor({ tools: ['Read', 'mcp__supabase__execute_sql'], disallowedTools: ['mcp__supabase__execute_sql'], mcpServers: new Set(['supabase']) });
  assert.deepEqual(asked(off.permissions), ['read:*']);
  assert.deepEqual(off.warnings, []);
  // And one the source never granted appears nowhere.
  assert.deepEqual(asked(permissionsFor({ tools: ['Read'] }).permissions), ['read:*']);
});

// Every MCP shape this mapping cannot carry over exactly is refused by name, rather than narrowed to one tool or
// widened to a server: the refusal names the rule and what is wrong with it.
test('an MCP rule this mapping cannot carry exactly is refused by name', () => {
  // R10-29: each row records what `disallowedTools` must do with the same name, as **data**. The previous version asked
  // `mcpExclusion` -- the parser `permissionsFor` uses -- which meant a parser that started accepting an unsupported
  // pattern moved the expectation with it, and the table could not fail for its own subject. `bars` is the one shape an
  // exclusion carries: a glob in the tool position. Every other row names the reason the exclusion must refuse by.
  const refusals = [
    ['mcp__supabase__execute_sql(select *)', /pattern in parentheses/u, /exclusion carries no pattern in parentheses/u],
    ['mcp__supabase__*', /names one tool; a glob would carry every tool its server offers/u, 'bars'],
    ['mcp__supabase__execute_*', /names one tool; a glob would carry every tool its server offers/u, 'bars'],
    ['mcp__*__execute_sql', /names one tool; a glob would carry every tool its server offers/u, /cannot say which tools it bars/u],
    ['mcp__supabase__execute_?ql', /names one tool; a glob would carry every tool its server offers/u, /cannot say which tools it bars/u],
    ['mcp__supabase__*ql', /names one tool; a glob would carry every tool its server offers/u, /cannot say which tools it bars/u],
    // No glob in these three, so an exclusion reads them by the exact-name path and refuses by its reason, not by the
    // pattern reason -- which the row records rather than the table guessing.
    ['mcp__', /names a server and a tool/u, /an MCP rule names a server and a tool/u],
    ['mcp__supabase', /names a server and a tool/u, /an MCP rule names a server and a tool/u],
    ['mcp__supabase__', /names a server and a tool/u, /an MCP rule names a server and a tool/u],
    // A server OpenCode's own tools use, one whose name cannot be told apart, and a tool name it would respell.
    ['mcp__opencode__list_mcp_resources', /no name this rule could be told apart by/u, /no name this rule could be told apart by/u],
    ['mcp__supabase__execute.sql', /no name this rule could be told apart by/u, /no name this rule could be told apart by/u],
    ['mcp__opencode__*', /names one tool; a glob would carry every tool its server offers/u, /no namespace this exclusion could be told apart by/u],
  ];
  // `external_directory` takes a role outside the workspace, and a server named `external` must not reach it -- but
  // that is a refusal of the **rule**, not of the name, so it is asserted where a rule is emitted (R8-21) rather than
  // here, where a name from `disallowedTools` arrives too.
  assert.deepEqual(mcpAction('mcp__external__directory').action, 'external_directory');
  assert.throws(() => permissionsFor({ tools: ['mcp__external__directory'] }), /which is one of OpenCode's own/u);
  for (const [tool, expected, inExclusions] of refusals) {
    assert.throws(() => mcpAction(tool), expected, tool);
    assert.throws(() => toolList([tool]), expected, `${tool} in tools`);
    assert.throws(() => toolList(['Read', tool]), expected, `${tool} beside a plain tool`);
    // F1: `disallowedTools` refuses the shapes whose barred set cannot be named, by a reason true of an exclusion --
    // nothing is carried from that list, so no reason there may speak of carrying. A glob in the **tool** position is
    // not among them: it is a project locking a role out of a server, and it bars rather than refuses.
    assert.ok(inExclusions === 'bars' || inExclusions instanceof RegExp, `${tool}: the row must say what the exclusion list does`);
    if (inExclusions === 'bars') {
      assert.deepEqual(asked(permissionsFor({ tools: ['Read'], disallowedTools: [tool] }).permissions), ['read:*'], `${tool} in disallowedTools`);
    } else {
      // The row's own reason, not a disjunction of every reason this list can give: a refusal for the wrong cause is a
      // refusal the table should catch.
      assert.throws(() => permissionsFor({ tools: ['Read'], disallowedTools: [tool] }), inExclusions, `${tool} in disallowedTools`);
    }
    const named = shownRule(tool).replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    assert.throws(() => mcpAction(tool), new RegExp(`^Error: ${named}:`, 'u'), `${tool} is named in its own refusal`);
  }
  assert.ok(HOST_ACTIONS.includes('external_directory'));
  // A tool name holding `__` is read the way the host reads it: the server ends at the first `__`, the rest is the
  // tool, as OpenCode 2.6.7 splits such a name (`mcp__a__b__c` is the server `a` and the tool `b__c`).
  assert.deepEqual(mcpAction('mcp__acme__get__thing'), { action: 'acme_get__thing', server: 'acme', name: 'get__thing', tool: 'mcp__acme__get__thing' });
});

// R1-1: OpenCode asks an MCP tool's permission under one flattened action, so `mcp__team__docs_read` and
// `mcp__team_docs__read` are two tools of two servers and one action. A rule for either answers for both, which must
// never write off the source's own exclusion, nor reach a tool of another server the project declares.
test('an MCP rule whose action could name another tool is refused, not written as if it named one', () => {
  const both = ['mcp__team__docs_read', 'mcp__team_docs__read'];
  for (const [granted, excluded] of [both, [...both].reverse()]) {
    assert.deepEqual(mcpAction(granted).action, 'team_docs_read');
    assert.deepEqual(mcpAction(excluded).action, 'team_docs_read');
    // Granted on its own, with the other server nowhere: one rule, for the one tool the source named.
    assert.deepEqual(asked(permissionsFor({ tools: ['Read', granted], mcpServers: new Set(['team', 'team_docs'].filter((name) => name === mcpAction(granted).server)) }).permissions),
      ['read:*', 'team_docs_read:*'], granted);
    // Granted while the source excludes the other: the rule would undo that exclusion, so the role is refused.
    assert.throws(() => permissionsFor({ tools: ['Read', granted], disallowedTools: [excluded] }),
      /OpenCode would read its rule as the action "team_docs_read", which names .* as well, a tool this source excludes/u,
      `${granted} granted, ${excluded} excluded`);
    // Granted while the project declares the other server: the rule would reach a tool of a server the source never named.
    assert.throws(() => permissionsFor({ tools: ['Read', granted], mcpServers: new Set(['team', 'team_docs']) }),
      /which names a tool of .* as well, an MCP server this project declares/u, `${granted} with both servers declared`);
  }
  // Both granted is no widening: the one rule grants exactly the two tools the source named.
  assert.deepEqual(asked(permissionsFor({ tools: both, mcpServers: new Set(['team', 'team_docs']) }).permissions), ['team_docs_read:*']);
  // An action holding `_` is not refused for being splittable in the abstract: only a second identity the source named,
  // or a second server the project declares, is reachable.
  assert.deepEqual(asked(permissionsFor({ tools: ['mcp__supabase__execute_sql'], mcpServers: new Set(['supabase']) }).permissions),
    ['supabase_execute_sql:*']);
  assert.deepEqual(asked(permissionsFor({ tools: ['mcp__supabase__execute_sql'], mcpServers: new Set(['supabase', 'supabase_execute_other']) }).permissions),
    ['supabase_execute_sql:*'], 'a declared server that cannot claim the action changes nothing');
  assert.throws(() => permissionsFor({ tools: ['mcp__supabase__execute_sql'], mcpServers: new Set(['supabase', 'supabase_execute']) }),
    /which names a tool of "?supabase_execute"? as well/u);
});

// R1-1, re-opened: the second tool is weighed as an identity, never as a name rebuilt from the action. With `team` and
// `team_` declared, the source's `mcp__team___read` is the tool `_read` on `team`, and rebuilding a name for `read` on
// `team_` gives that same string, so a rebuilt-name check reads the second tool as granted and writes the rule.
test('a second tool of a declared server is weighed as an identity, not as a rebuilt name', () => {
  const tool = 'mcp__team___read';
  assert.deepEqual(mcpAction(tool), { action: 'team__read', server: 'team', name: '_read', tool });
  // The collision the rebuild hides: the two identities differ, so the rule is refused.
  assert.throws(() => permissionsFor({ tools: ['Read', tool], mcpServers: new Set(['team', 'team_']) }),
    /which names a tool of "?team_"? as well, an MCP server this project declares/u);
  // The host registers that second tool under the same action even though no source could name it: a server whose name
  // ends in `_` has no standard tool name at all, so the escape can only ever be an identity the source itself granted.
  assert.equal(standardToolName('team__read', { name: 'read', namespace: 'team_' }), null);
  assert.equal(standardToolName('team__read', { name: '_read', namespace: 'team' }), tool);
  // Granting the tool `_read` on `team` alone, with no second server declared, still carries.
  assert.deepEqual(asked(permissionsFor({ tools: ['Read', tool], mcpServers: new Set(['team']) }).permissions), ['read:*', 'team__read:*']);
});

// R1-1, re-opened: two config keys can give one namespace, and then no action has been flattened yet and the rule's
// reach is already unknown. The inventory keeps the keys instead of folding them into one entry.
test('two config keys declaring one namespace refuse the rule rather than passing for one server', () => {
  const twice = new Map([['team_docs', ['team.docs', 'team docs']]]);
  assert.throws(() => permissionsFor({ tools: ['Read', 'mcp__team_docs__read'], mcpServers: twice }),
    /this project declares the MCP server "?team_docs"? under 2 config keys \("?team\.docs"?, "team docs"\), so which server's tool its rule reaches is unknown/u);
  // One key for that namespace, and a second key for another, carries as before.
  assert.deepEqual(asked(permissionsFor({ tools: ['mcp__team_docs__read'], mcpServers: new Map([['team_docs', ['team.docs']], ['other', ['other']]]) }).permissions),
    ['team_docs_read:*']);
  // A plain set of namespaces still reads as one key each, so every caller need not build a map.
  assert.deepEqual(permissionsFor({ tools: ['mcp__team_docs__read'], mcpServers: new Set(['team_docs']) }).warnings, []);
});

// R1-1, third round: one rule is written per action, so two grants that share an action share a record, and a check
// reading that one record reads only one of their servers. Every claimant of the action is weighed instead — every
// grant that produced it and every declared namespace it could be a tool of — so the verdict cannot depend on the order
// the source listed the grants in, which is the tell that a check is reading a collapsed record.
test('every claimant of a shared action is weighed, whichever order the source granted them in', () => {
  // `team` configured once, `team_docs` under two keys: whichever grant the dedup keeps, the two keys are found.
  const declared = new Map([['team', ['team']], ['team_docs', ['team.docs', 'team docs']]]);
  const both = ['mcp__team_docs__read', 'mcp__team__docs_read'];
  const reasons = new Set();
  for (const tools of [both, [...both].reverse()]) {
    assert.throws(() => permissionsFor({ tools: ['Read', ...tools], mcpServers: declared }), (error) => {
      assert.match(error.message, /this project declares the MCP server "?team_docs"? under 2 config keys \("?team\.docs"?, "team docs"\)/u, tools.join(', '));
      reasons.add(error.message);
      return true;
    }, tools.join(', '));
    // Each grant alone is refused too, by whichever claimant the sorted walk reaches first: the pair is not what makes
    // the action ambiguous, and what the pair hid was the duplicate-key claimant above.
    for (const tool of tools) {
      assert.throws(() => permissionsFor({ tools: ['Read', tool], mcpServers: declared }),
        /under 2 config keys|names a tool of "?team"? as well/u, tool);
    }
  }
  // The refusal itself reads the same in either order: the grants of one action are kept in source order and the first
  // names the rule, so not even the wording of a refused role depends on how its source listed the pair.
  assert.equal(reasons.size, 1, [...reasons].join(' | '));
  assert.match([...reasons][0], /^mcp__team__docs_read, mcp__team_docs__read:/u);
  // With every claimant declared once, both orders carry the one rule they share, and neither warns.
  const once = new Map([['team', ['team']], ['team_docs', ['team_docs']]]);
  for (const tools of [both, [...both].reverse()]) {
    const { permissions, warnings } = permissionsFor({ tools: ['Read', ...tools], mcpServers: once });
    assert.deepEqual(asked(permissions), ['read:*', 'team_docs_read:*'], tools.join(', '));
    assert.deepEqual(warnings, [], tools.join(', '));
  }
  // And one grant of the pair alone, with the other claimant declared, is refused in either order.
  for (const tool of both) {
    assert.throws(() => permissionsFor({ tools: ['Read', tool], mcpServers: once }),
      /which names a tool of "?team(_docs)?"? as well, an MCP server this project declares/u, tool);
  }
});

// R3-9: a refusal names the rule it refuses, and a refused rule is where a name can hold anything. The parenthesised
// value is redacted at the one place every output reads its refusals from, so `aidrian agents`, the exporter and the
// comparison all print the name without it.
test('a refused rule is named without its parenthesised value', () => {
  const scoped = 'mcp__files__read(/private/customer/*)';
  assert.equal(shownRule(scoped), '"mcp__files__read(...)"');
  for (const where of [{ tools: ['Read', scoped] }, { tools: ['Read'], disallowedTools: [scoped] }]) {
    assert.throws(() => permissionsFor(where), (error) => {
      // The reason differs by list -- a grant's speaks of carrying, an exclusion's of what it bars -- and the redaction
      // does not: both name the rule through `shownRule`, and neither prints the value.
      assert.match(error.message, /^"mcp__files__read\(\.\.\.\)": an MCP (rule|exclusion) carries no pattern in parentheses/u);
      assert.doesNotMatch(error.message, /private|customer/u, 'the scope is not printed');
      return true;
    }, JSON.stringify(where));
  }
  // Every bracket a name could carry a value in, not parentheses alone.
  for (const tool of ['mcp__files__read[/private/customer]', 'mcp__files__read{/private}', 'mcp__files__read /private']) {
    assert.throws(() => mcpAction(tool), (error) => {
      assert.match(error.message, /^"mcp__files__read\(\.\.\.\)"/u, tool);
      assert.doesNotMatch(error.message, /private|customer/u, tool);
      return true;
    }, tool);
  }
  // A host-visible name, and a glob, carry no value and print as they are.
  assert.equal(shownRule('mcp__supabase__execute_sql'), 'mcp__supabase__execute_sql');
  assert.equal(shownRule('mcp__supabase__*'), '"mcp__supabase__*"');
});

// R2-7: two granted tools share one rule, and the rule is deduplicated by action. The servers must not be: taking them
// from the deduplicated map drops the warning of whichever tool the other overwrote, and reversing the source's own
// list then changes which server is checked at all.
test('every granted MCP tool names its own server, whichever order the source lists them in', () => {
  const both = ['mcp__team__docs_read', 'mcp__team_docs__read'];
  for (const tools of [both, [...both].reverse()]) {
    const { permissions, warnings } = permissionsFor({ tools, mcpServers: new Set(['team_docs']) });
    assert.deepEqual(asked(permissions), ['team_docs_read:*'], tools.join(', '));
    assert.deepEqual(warnings, [`${MISSING_SERVER}team${MISSING_SERVER_FIX}`], tools.join(', '));
  }
  // With neither declared, both are named, and with both declared, neither is.
  for (const tools of [both, [...both].reverse()]) {
    assert.deepEqual(permissionsFor({ tools }).warnings.length, 2, tools.join(', '));
    assert.deepEqual(permissionsFor({ tools, mcpServers: new Set(['team', 'team_docs']) }).warnings, [], tools.join(', '));
  }
});

// The warning claims only what the inventory can see: this project's own config files, never every config OpenCode
// would read (lib/agent-registration.mjs CONFIG_FILES).
test('the missing-server warning says the project, not the host', () => {
  assert.match(MISSING_SERVER, /^MCP server not declared by this project for OpenCode: $/u);
  assert.match(`${MISSING_SERVER}supabase${MISSING_SERVER_FIX}`, /this project.*aidrian mcp sync --opencode/u);
});

// These two lines asserted OpenCode's own permission semantics three times, and each assertion was found wrong by the
// review after the one that wrote it: that an `ask` gates an unattended run, that the leading deny is terminal, that an
// approval or a flag answers an `ask`. A one-line stderr warning cannot carry a layered evaluator, so neither line
// carries one now: they state what this mapping writes -- which it controls, and a test holds -- and point at the
// host's own documentation for the resolution. This test pins that division, so a later convenience cannot put a claim
// about session rules, approvals, flags or policy back into a warning.
test('the caveats state the guarantee, the precedence risk, and nothing more of the evaluator', () => {
  assert.match(PERMISSION_CAVEAT, /^Review the permissions these definitions carry: everything is denied first, each mapped grant is asked for, and no rule is an allow\.$/u);
  assert.match(ATTENDED_CAVEAT, /^What OpenCode otherwise does with an ask is its own permission resolution, which these rules do not decide: see https:\/\/opencode\.ai\/docs\/permissions\.$/u);
  // R7-17: the precedence warning is not part of the model that went out, and is not to be cut with it again. Both
  // halves are pinned: an ordinary config deny is overridable, a managed hard denial is not.
  assert.equal(PRECEDENCE_CAVEAT, "An ask here is appended after the ordinary config rules and the last match wins, so it can replace a global permission deny for the same action and resource; a managed policies tool.use deny stays terminal. Where a rule's action could be borne by more than one of a server's published tools, the prompt names the action and not the tool, and their arguments may be identical too, so it may show no way to tell which tool will run.");
  assert.match(PRECEDENCE_CAVEAT, /can replace a global permission deny/u, 'the risk a reader must weigh before installing');
  assert.match(PRECEDENCE_CAVEAT, /managed policies tool\.use deny stays terminal/u, 'and the limit that keeps it narrow');
  // R10-27: the clause for whoever answers the prompt promises the **absence** of a discriminator, not one to rely on.
  // Two tools sharing an action can take identical arguments, one reading where the other writes, so a prompt can show
  // no way to tell them apart; an earlier wording offered the arguments as the thing that distinguishes them.
  assert.match(PRECEDENCE_CAVEAT, /the prompt names the action and not the tool, and their arguments may be identical too, so it may show no way to tell which tool will run\.$/u);
  assert.doesNotMatch(PRECEDENCE_CAVEAT, /the only thing that distinguishes/u, 'no discriminator is offered');
  // R7-18: the summary says `mapped`, since a grant that carried nothing over gets no ask and its own warning instead.
  assert.match(PERMISSION_CAVEAT, /each mapped grant is asked for/u);
  // What "everything is denied first" costs a role that no dropped tool shows, and which read as a missing file for a
  // whole day of dispatches: `external_directory` is asked on top of read and edit for a path outside the session
  // directory, so the leading deny takes the handoff file and an installed plugin's skill references with it. Pinned
  // whole, because each clause is a separate claim a rewrite can lose: the action, what it rides on, the two things it
  // costs, and the rule a person adds. The rule is named and not emitted -- that choice is the comparison's exemption.
  assert.equal(EXTERNAL_CAVEAT, 'The first deny also covers external_directory, which OpenCode asks on top of read and edit for a path outside the session directory, so a generated role reaches neither the handoff file under `aidrian state` nor an installed plugin\'s skill references: add a reviewed { "action": "external_directory", "resource": "*", "effect": "ask" } by hand to a role that needs them.');
  assert.ok(HOST_ACTIONS.includes('external_directory'), 'the caveat names an action this file already knows is the host\'s own');
  assert.match(EXTERNAL_CAVEAT, /handoff file under `aidrian state`/u, 'the first thing the denial costs');
  assert.match(EXTERNAL_CAVEAT, /installed plugin's skill references/u, 'and the second, which no project folder holds');
  assert.match(EXTERNAL_CAVEAT, /add a reviewed \{ "action": "external_directory", "resource": "\*", "effect": "ask" \} by hand/u);
  const { permissions: partial, unmapped, warnings } = permissionsFor({ tools: ['Read', 'Bash'] });
  assert.deepEqual(asked(partial), ['read:*'], 'Bash without both Write and Edit carries no ask');
  assert.deepEqual(unmapped, ['Bash']);
  assert.deepEqual(warnings, ['not mapped: Bash (dependent checks unresolved)']);
  // Every claim these lines made about the host's resolution and had wrong, in each shape it was written in. The
  // precedence sentence is not among them: it is one effect of installing the rules, which a security review held.
  const asserted = [
    /no person attends cannot/u, /attended session answers/u, /dispatch fails there/u, /without a permission answer/u,
    /leading deny refuses outright/u, /deny is terminal/u, /session rules are combined/u, /saved approval/u,
    /auto-approve/u, /as policy allows/u, /permission\.evaluate/u, /experimental\./u,
  ];
  for (const claim of asserted) {
    assert.doesNotMatch(`${PERMISSION_CAVEAT} ${PRECEDENCE_CAVEAT} ${ATTENDED_CAVEAT}`, claim, 'no model of the evaluator belongs in a caveat');
  }
  // What the lines do say is this mapping's own guarantee, and the table keeps it.
  const { permissions } = permissionsFor({ tools: ['Read', 'mcp__supabase__execute_sql'], mcpServers: new Set(['supabase']) });
  assert.deepEqual(permissions[0], { action: '*', resource: '*', effect: 'deny' });
  assert.equal(deniedFirstAsks(permissions), true);
  assert.deepEqual(permissions.filter((rule) => rule.effect === 'allow'), []);
});

// R7-16, corrected by R8-20: a rule whose action is one of OpenCode's own is refused, by an **exact** match on the
// action, which covers every split that reaches that name because the action is the whole of what a rule says. The
// previous round refused by prefix instead -- any action starting with a namespace of OpenCode's own -- which refused
// real MCP identities that merely share a prefix, and a test of this name enshrined that. Both directions are held
// here now, the refusals and the carries.
test('a flattened name matching one of OpenCode`s own actions is refused, by the action and not by a prefix', () => {
  // Every split that derives a built-in action, refused where the rule would be emitted.
  for (const tool of ['mcp__external__directory', 'mcp__artifact__publish', 'mcp__doom__loop', 'mcp__generate__image',
    'mcp__generate__video', 'mcp__opencode_list__mcp_events', 'mcp__opencode_list__mcp_resources',
    'mcp__opencode_read__mcp_resource', 'mcp__opencode_watch__mcp_event']) {
    assert.throws(() => permissionsFor({ tools: ['Read', tool] }), /OpenCode would read its rule as the action/u, tool);
  }
  // R8-20: a distinct MCP action that overlaps a namespace's prefix carries, with its `Read` grant intact. The host has
  // no `browser_tools_render_report`, the adapter accepts the identity, and refusing the role retired working rules.
  for (const [tool, action] of [['mcp__browser_tools__render_report', 'browser_tools_render_report'],
    ['mcp__machine_learning__run', 'machine_learning_run'], ['mcp__automation_job__create', 'automation_job_create'],
    ['mcp__browser_tab__open', 'browser_tab_open'], ['mcp__opencoder__run_task', 'opencoder_run_task'],
    ['mcp__machinery__run', 'machinery_run']]) {
    assert.deepEqual(mcpAction(tool).action, action, tool);
    assert.deepEqual(asked(permissionsFor({ tools: ['Read', tool] }).permissions), ['read:*', `${action}:*`], tool);
  }
  // The actions this reserves, as read from the host: the ones holding `_` are the only ones a rule can collide with.
  for (const action of ['external_directory', 'artifact_publish', 'doom_loop', 'machine_forward',
    'opencode_list_mcp_events', 'opencode_list_mcp_resources', 'opencode_read_mcp_resource', 'opencode_watch_mcp_event',
    'generate_image', 'generate_video']) {
    assert.ok(HOST_ACTIONS.includes(action), action);
  }
});

// R8-21: a source that **excludes** a tool is stating the safe intent. Refusing its whole role for naming the tool it
// does not want inverts that, and the wildcard deny already covers what the exclusion names. The identity is still
// parsed, so the collision checks keep it; only a grant about to be emitted is held to the reserved set.
test('a reserved or excluded MCP name in disallowedTools refuses nothing', () => {
  for (const tool of ['mcp__generate__image', 'mcp__external__directory', 'mcp__opencode_list__mcp_events']) {
    const { permissions, warnings } = permissionsFor({ tools: ['Read'], disallowedTools: [tool] });
    assert.deepEqual(asked(permissions), ['read:*'], tool);
    assert.deepEqual(warnings, [], tool);
    // Granting the same name still refuses, which is the half that must not have moved.
    assert.throws(() => permissionsFor({ tools: ['Read', tool] }), /OpenCode would read its rule as the action/u, tool);
    // Granted and excluded together: nothing is emitted, so nothing is refused.
    assert.deepEqual(asked(permissionsFor({ tools: ['Read', tool], disallowedTools: [tool] }).permissions), ['read:*'], tool);
  }
  // The exclusion's identity still reaches the collision checks: a grant whose action it shares is refused by it.
  assert.throws(() => permissionsFor({ tools: ['Read', 'mcp__team__docs_read'], disallowedTools: ['mcp__team_docs__read'] }),
    /which names "?mcp__team_docs__read"? as well, a tool this source excludes/u);
  // A shape whose barred set cannot be named is still refused from either list, by each list's own reason.
  for (const [list, expected] of [['tools', /a glob would carry every tool/u], ['disallowedTools', /cannot say which tools it bars/u]]) {
    assert.throws(() => permissionsFor({ tools: ['Read'], [list]: ['mcp__*__read'] }), expected, list);
  }
});

// F1: a glob in the tool position of `disallowedTools` is a project locking a role out of a server -- the safest
// declaration a source can make -- and this reader refused the role for it, retiring the definition an earlier sync had
// written, with a reason about carrying that nothing in that list does. It bars instead, by the pattern's own meaning.
test('a glob in disallowedTools bars the server it names instead of refusing the role', () => {
  const servers = new Set(['supabase', 'team']);
  // Server-wide: the role keeps everything else and loses that server's tools.
  const wide = permissionsFor({ tools: ['Read', 'mcp__supabase__execute_sql', 'mcp__team__docs_read'], disallowedTools: ['mcp__supabase__*'], mcpServers: servers });
  assert.deepEqual(asked(wide.permissions), ['read:*', 'team_docs_read:*']);
  assert.deepEqual(wide.warnings, []);
  assert.equal(deniedFirstAsks(wide.permissions), true);
  // A prefix bars that family and nothing beyond it, so no grant is silently narrowed away.
  const family = permissionsFor({ tools: ['mcp__supabase__execute_sql', 'mcp__supabase__read_rows'], disallowedTools: ['mcp__supabase__execute_*'], mcpServers: servers });
  assert.deepEqual(asked(family.permissions), ['supabase_read_rows:*']);
  // A grant of another server whose flattened action reaches into the barred space is refused, as an exact twin is.
  assert.throws(() => permissionsFor({ tools: ['mcp__team__docs_read'], disallowedTools: ['mcp__team_docs__*'], mcpServers: new Set(['team', 'team_docs']) }),
    /which reaches the tools "?mcp__team_docs__\*"? bars on "?team_docs"?/u);
  // Barring a server the source never granted changes nothing, and barring every tool of a granted server leaves the
  // role with its other grants rather than no role at all.
  assert.deepEqual(asked(permissionsFor({ tools: ['Read'], disallowedTools: ['mcp__supabase__*'] }).permissions), ['read:*']);
  assert.deepEqual(asked(permissionsFor({ tools: ['Read', 'mcp__supabase__execute_sql'], disallowedTools: ['mcp__supabase__*'] }).permissions), ['read:*']);
  // The exclusion's own identity is still read: a server it cannot name bars an unknown set, so it is refused.
  assert.throws(() => permissionsFor({ tools: ['Read'], disallowedTools: ['mcp__opencode__*'] }), /no namespace this exclusion could be told apart by/u);
  assert.deepEqual(mcpExclusion('mcp__supabase__execute_*'), { kind: 'pattern', server: 'supabase', prefix: 'execute_', tool: 'mcp__supabase__execute_*' });
  assert.equal(mcpExclusion('mcp__supabase__execute_sql').kind, 'exact');
  assert.equal(mcpExclusion('Read'), null);
});

// R9-25: the exclusion parser split at the **last** `__` where the grant parser splits at the first, so a pattern whose
// grant form parses fine was refused -- and refusing an exclusion retires the role, so a project lost a working
// definition for narrowing it. Both underscore forms are covered, and the two parsers are compared directly rather than
// each being checked against a restated expectation.
test('an exclusion splits where a grant splits, at the first delimiter', () => {
  for (const grant of ['mcp__team___read', 'mcp__team__docs__read', 'mcp__team____read', 'mcp__supabase__execute_sql']) {
    const named = mcpAction(grant);
    const pattern = mcpExclusion(`${grant}*`);
    assert.deepEqual([pattern.server, pattern.prefix], [named.server, named.name], grant);
  }
  // The grant the pattern covers is dropped and the role keeps the rest, where the greedy split refused the role whole.
  const kept = permissionsFor({ tools: ['Read', 'mcp__team___read', 'mcp__team__other'], disallowedTools: ['mcp__team___read*'], mcpServers: new Set(['team']) });
  assert.deepEqual(asked(kept.permissions), ['read:*', 'team_other:*']);
  // A server-wide bar on the same server still takes both of its tools.
  assert.deepEqual(asked(permissionsFor({ tools: ['Read', 'mcp__team___read', 'mcp__team__other'], disallowedTools: ['mcp__team__*'], mcpServers: new Set(['team']) }).permissions), ['read:*']);
});

// R10-28: the split the two parsers share is found once with `indexOf`, not by a non-greedy group that retries each
// delimiter. With a trailing anchor behind it, that retry rescanned to the end at every candidate `__`, so a malformed
// rule the size of the source cap cost about 1.6 seconds where the plain form costs under a millisecond -- and a sync
// parses an exclusion more than once. A refused exclusion also retires a role, so the cost of rejecting one is a cost
// a project pays. The bound here is loose by two orders of magnitude against the fixed path and still an order below
// the quadratic one, so a regression shows as time rather than as a wrong answer.
test('a malformed rule the size of the source cap is rejected in linear time', () => {
  const cap = 60 * 1024;
  // The cost needs **many delimiters and no delimiter-terminated match**, and the exclusion path reaches that regex
  // only for a name holding a glob -- so these are the shapes that reproduced it, measured at 1.67 s and 0.55 s against
  // the retrying form and under a millisecond against this one. A body of plain letters fails on the first delimiter
  // test and was never slow, which is why a size case built only from those would have passed either way.
  const shapes = {
    'underscores and a question mark': `${'_'.repeat(cap)}?`,
    'underscores around a glob': `${'_'.repeat(cap / 2)}*${'_'.repeat(cap / 2)}`,
    'a delimiter every third character, with a glob': `${'a__'.repeat(Math.floor(cap / 3))}?`,
    'underscores with no glob at all': '_'.repeat(cap),
    'plain letters, no delimiter': 'a'.repeat(cap),
  };
  for (const [label, body] of Object.entries(shapes)) {
    for (const tool of [`mcp__${body}`, `mcp__${body}*`, `mcp__${body}(x)`]) {
      const started = performance.now();
      for (const parse of [mcpAction, mcpExclusion]) {
        try {
          parse(tool);
        } catch (error) {
          assert.ok(error instanceof RuleRefusal, `${label}: refused by its own class`);
          // Whatever it refuses, it never prints the body back: `shownRule` is bounded as well as redacted, which this
          // case is what found -- a name of only host-safe characters passed the redaction untouched, so a 64 KiB rule
          // reached one line of every surface that prints a refusal. The reason itself may be long; the **name** may not.
          assert.doesNotMatch(error.message, /[a_]{200}/u, `${label}: the refusal carries the rule back`);
          assert.ok(error.message.length < 400, `${label}: ${error.message.length} characters`);
        }
      }
      const spent = performance.now() - started;
      assert.ok(spent < 200, `${label} (${tool.length} bytes) took ${spent.toFixed(0)} ms`);
    }
  }
  // The split itself is unchanged by the rewrite, which the parser-to-parser test above holds in both directions.
  assert.deepEqual(mcpAction('mcp__a__b__c').name, 'b__c');
  assert.deepEqual(mcpExclusion('mcp__a__b__c*').prefix, 'b__c');
});

// R9-26: a prefix test on the action alone called `team_docs_` a tool of `team_docs`, which leaves no tool name at all.
// The declared-claimant loop has always required a nonempty name under a split; the server-wide bar now does too.
test('an exclusion bars no action whose split leaves an empty tool name', () => {
  const servers = new Set(['team', 'team_docs']);
  assert.deepEqual(asked(permissionsFor({ tools: ['mcp__team__docs_'], disallowedTools: ['mcp__team_docs__*'], mcpServers: servers }).permissions),
    ['team_docs_:*'], 'the grant names a tool, the bar does not reach it');
  // One character further and it is the collision the bar exists for.
  assert.throws(() => permissionsFor({ tools: ['mcp__team__docs_read'], disallowedTools: ['mcp__team_docs__*'], mcpServers: servers }),
    /which reaches the tools "?mcp__team_docs__\*"? bars on "?team_docs"?/u);
  // And the exact-name path reads the same way: `team_docs_` is no tool of `team_docs` there either.
  assert.deepEqual(asked(permissionsFor({ tools: ['mcp__team__docs_'], mcpServers: servers }).permissions), ['team_docs_:*']);
});

// The declared servers are read once, and only where a carried rule needs the answer.
test('a role granting no MCP tool never reads which servers the project declares', () => {
  let reads = 0;
  const mcpServers = () => { reads += 1; return new Set(['supabase']); };
  assert.deepEqual(permissionsFor({ tools: ['Read', 'Glob'], mcpServers }).warnings, []);
  assert.equal(reads, 0, 'no MCP rule carried, so nothing was read');
  assert.deepEqual(permissionsFor({ tools: ['Read', 'mcp__supabase__execute_sql'], mcpServers }).warnings, []);
  assert.equal(reads, 1, 'one carried rule, one read');
  assert.deepEqual(permissionsFor({ tools: ['mcp__supabase__execute_sql', 'mcp__linear__save_issue'], mcpServers }).warnings,
    [`${MISSING_SERVER}linear${MISSING_SERVER_FIX}`]);
  assert.equal(reads, 2, 'two carried rules, still one read');
  // A source that only excludes an MCP tool carries no rule, so it reads nothing either.
  assert.deepEqual(permissionsFor({ tools: ['Read', 'mcp__supabase__execute_sql'], disallowedTools: ['mcp__supabase__execute_sql'], mcpServers }).warnings, []);
  assert.equal(reads, 2);
});

// The rule carries, the server does not: an agent definition declares no MCP server, so a project whose own OpenCode
// config does not declare the server gets a warning naming it and the command that writes it, and a project that does
// gets no warning at all for that tool.
test('a carried MCP tool warns about its server only where the project does not declare it', () => {
  const missing = permissionsFor({ tools: ['Read', 'mcp__supabase__execute_sql', 'mcp__linear__save_issue'] });
  assert.deepEqual(missing.warnings, [
    `${MISSING_SERVER}supabase${MISSING_SERVER_FIX}`,
    `${MISSING_SERVER}linear${MISSING_SERVER_FIX}`,
  ]);
  for (const message of missing.warnings) assert.match(message, /aidrian mcp sync --opencode/u);
  assert.deepEqual(asked(missing.permissions), ['read:*', 'supabase_execute_sql:*', 'linear_save_issue:*'],
    'the rules carry whether or not the project declares the server');
  const configured = permissionsFor({ tools: ['Read', 'mcp__supabase__execute_sql'], mcpServers: new Set(['supabase', 'linear']) });
  assert.deepEqual(configured.warnings, []);
  const partly = permissionsFor({ tools: ['mcp__supabase__execute_sql', 'mcp__linear__save_issue'], mcpServers: new Set(['supabase']) });
  assert.deepEqual(partly.warnings, [`${MISSING_SERVER}linear${MISSING_SERVER_FIX}`]);
  // A tool the source excludes names no server either way.
  assert.deepEqual(permissionsFor({ tools: ['Read', 'mcp__supabase__execute_sql'], disallowedTools: ['mcp__supabase__execute_sql'] }).warnings, []);
});

test('a declared skill gets an exact ask rule unless Skill is granted generally or excluded', () => {
  const { mapped, warnings } = declaredSkills(['knowledge', 'aidrian:lesson', 'nothing:here'], 'reviewer', projectSkillId);
  assert.deepEqual([...mapped], ['knowledge', 'lesson']);
  assert.deepEqual(warnings, ['unresolved skill: nothing:here']);

  const exact = permissionsFor({ tools: ['Read'], skills: mapped });
  assert.deepEqual(asked(exact.permissions), ['read:*', 'skill:knowledge', 'skill:lesson']);

  const general = permissionsFor({ tools: ['Read', 'Skill'], skills: mapped });
  assert.deepEqual(asked(general.permissions), ['read:*', 'skill:*']);

  const off = permissionsFor({ tools: ['Read', 'Skill'], disallowedTools: ['Skill'], skills: mapped });
  assert.deepEqual(asked(off.permissions), ['read:*']);
  assert.deepEqual(off.warnings, ['Skill excluded; declared skills unresolved']);

  assert.throws(() => declaredSkills('knowledge', 'reviewer', projectSkillId), /expected a list of skill IDs/);
});

test('a generated file carries the marker first and names every loss to the role itself', () => {
  const { system, warnings } = systemPrompt({ body: 'Review the diff.', skills: ['knowledge'], mapped: ['knowledge'], permissions: permissionsFor({ tools: ['Read'], skills: new Set(['knowledge']) }).permissions });
  assert.deepEqual(warnings, ['no skill preload']);
  const text = renderDefinition({
    id: 'local-reviewer',
    description: 'Reviews the diff.',
    permissions: [{ action: '*', resource: '*', effect: 'deny' }],
    prompt: system,
    lostTools: ['ToolSearch', 'mcp__supabase__execute_sql'],
    lostSettings: ['model', 'mcpServers'],
  });
  assert.equal(text.startsWith(`---\n${GENERATED_MARKER}\n`), true);
  assert.equal(generatedByUs(text), true);
  assert.equal(generatedByUs(text.replace(`${GENERATED_MARKER}\n`, '')), false);
  assert.match(text, /\ndescription: "Reviews the diff\."\nmode: subagent\npermissions: \[/);
  const lines = text.split('\n');
  const first = lines.indexOf('Report unavailable skills and unsupported checks as unresolved.');
  assert.ok(first >= 0, text); // never let a missing preamble line slide through as an offset of -1 (R7-19).
  assert.deepEqual(lines.slice(first + 1, first + 4), [
    'Tools your source grants are unavailable to you here: ToolSearch, mcp__supabase__execute_sql.',
    'Report work that needs them as blocked with the tool named, and never substitute another route.',
    'Settings of your source that do not apply here: model, mcpServers.',
  ]);
  assert.match(text, /Source skills \(not preloaded\): knowledge\.\n/);
  assert.match(text, /Review the diff\.\n$/);
});

test('a malformed, reserved or empty role is refused rather than rendered', () => {
  const base = { description: 'Reviews.', permissions: [], prompt: 'Review.' };
  for (const id of ['Local-Reviewer', '-reviewer', 'aidrian-reviewer', 'coordinator', 'orchestrator', 'main', '']) {
    assert.throws(() => renderDefinition({ ...base, id }), /Invalid or reserved project agent ID/, id);
  }
  assert.throws(() => renderDefinition({ ...base, id: 'reviewer', description: '  ' }), /expected a description/);
  assert.throws(() => renderDefinition({ ...base, id: 'reviewer', prompt: '' }), /expected instructions/);
});

// What an installed definition already grants is read back off its frontmatter alone. A search of the whole file
// matched a `permissions:` line in the role's own instructions as readily as the field, so a deny-only example in the
// body answered for a frontmatter table this reader cannot read -- a hand edit to a YAML block list -- and an
// over-budget run then read a shell grant as no wider than a read-only source and left it installed.
test('an installed definition`s grants are read back from its frontmatter, never from its instructions', () => {
  const asks = (action) => [{ action: '*', resource: '*', effect: 'deny' }, { action, resource: '*', effect: 'ask' }];
  const file = (fields, body) => `---\n${GENERATED_MARKER}\ndescription: "A role."\nmode: subagent\n${fields}\n---\n\n${body}\n`;
  const written = (action) => `permissions: ${JSON.stringify(asks(action))}`;
  // The field as renderDefinition writes it is read back and compared.
  assert.deepEqual(carriedPermissions(file(written('shell'), 'Review it.')), asks('shell'));
  assert.equal(grantsMoreThan(file(written('shell'), 'Review it.'), asks('read')), true);
  assert.equal(grantsMoreThan(file(written('read'), 'Review it.'), asks('read')), false);
  // A table this reader cannot read back, with a deny-only example standing at the start of a line of the body.
  const example = `permissions: ${JSON.stringify([{ action: '*', resource: '*', effect: 'deny' }])}`;
  const edited = file('permissions:\n  - action: shell\n    resource: "*"\n    effect: ask', `Write it as\n${example}\nand nothing else.`);
  assert.equal(carriedPermissions(edited), null, 'a block list is a table whose grants are unknown');
  assert.equal(grantsMoreThan(edited, asks('read')), true, 'unknown counts as wider, so the installed rules are retired');
  // Two of them in the frontmatter: which one the host reads is YAML's answer and not this reader's.
  assert.equal(carriedPermissions(file(`${written('read')}\n${written('shell')}`, 'Review it.')), null);
  // No frontmatter block at all, and a `permissions:` line in the text: nothing is read back from it.
  assert.equal(carriedPermissions(`${written('read')}\n`), null);
});

// Whether a Unicode line separator reaches that read at all, which a review asked and this answers with a case. The
// multiline `^` of a JavaScript regex anchors after U+2028 and U+2029, and the carried parser keeps both as scalar
// content, so a counterfeit `permissions:` after one inside a quoted `description` would be read as the table. The
// read here has no `m` flag and splits the block on `\n` alone, so no separator makes an element for `^` to match at:
// the parser holds the whole counterfeit as the description's own text, and the table read back is the real one.
//
// **Which parser this holds it against: the one this plugin carries, and no other.** `definitionFields` reads with
// `lib/vendor/yaml`, so every assertion below is about this plugin's own reader. OpenCode loads these folders with
// `gray-matter`, which retries some failed parses (docs/providers/opencode.md#register-project-roles), and nothing
// here measures it; no row claims what that loader does with either shape. The decision this read feeds needs no such
// claim, because the hazard is this read answering **narrower** than the rules a host has installed, and in both
// shapes it answers the file's own wider table or null, which counts as wider.
test('a Unicode line separator inside a quoted scalar forges no permissions line', () => {
  const deny = { action: '*', resource: '*', effect: 'deny' };
  const counterfeit = `permissions: ${JSON.stringify([deny])}`;
  const real = [deny, { action: 'shell', resource: '*', effect: 'ask' }];
  const file = (description) => `---\n${GENERATED_MARKER}\ndescription: ${JSON.stringify(description)}\nmode: subagent\n`
    + `permissions: ${JSON.stringify(real)}\n---\n\nReview it.\n`;
  for (const [name, separator] of [['U+2028', '\u2028'], ['U+2029', '\u2029'], ['U+0085', '\u0085']]) {
    const held = `A role.${separator}${counterfeit}`;
    const text = file(held);
    const read = definitionFields(text, { needed: ['description'] });
    assert.equal(read.problem, null, `${name}: the parser reads this document`);
    assert.equal(read.fields.description, held, `${name}: the separator and the counterfeit are the description's own content`);
    assert.deepEqual(carriedPermissions(text), real, `${name}: the table read back is the field, not the counterfeit`);
    assert.equal(grantsMoreThan(text, real), false, `${name}: a role whose grants did not narrow is not retired`);
    // And the counterfeit is what it claims to be: read as the field, it would be a table narrower than the real one.
    assert.deepEqual(carriedPermissions(file('A role.').replace(`permissions: ${JSON.stringify(real)}`, counterfeit)), [deny]);
  }
  // The one way to stand such a line at column 0 inside a scalar is a continuation line there, which YAML indents past
  // its mapping: the parser this plugin carries refuses the document, and the read answers null, which counts as
  // wider -- the fail-closed answer. What `gray-matter` makes of the same bytes is not asserted here.
  const folded = `---\n${GENERATED_MARKER}\ndescription: "A role.\n${counterfeit.replaceAll('"', '\\"')}"\nmode: subagent\n`
    + `permissions: ${JSON.stringify(real)}\n---\n\nReview it.\n`;
  assert.match(definitionFields(folded, { needed: ['description'] }).problem ?? '', /^line 3: missing closing/u);
  assert.equal(carriedPermissions(folded), null);
  assert.equal(grantsMoreThan(folded, real), true);
});

// The one risk the two readers carry: the checkout exporter reads YAML and the plugin reads frontmatter with Node
// built-ins alone. Each fixture below is run through both, because the **mapping** has to be the same one: a block list
// whose second item is indented deeper reads as one folded scalar in YAML and as two tools in a reader that trims each
// line, which granted a shell the source never carried (R1-1), and a definition with no `name` was refused by one and
// written by the other.
//
// What this table holds. Two rules, and neither is "the same message":
//   - where a row is accepted, **both** readers accept it and the permissions and the warnings are equal;
//   - where a row is refused, **the plugin's reader refuses it**. That is this table's half of the agreement and all
//     of it: the other direction -- that the exporter refuses nothing the plugin reads -- is held by the containment
//     corpus, whose own case is named for it (test/frontmatter-containment.test.mjs, `neither reader accepts a
//     document the other refuses`), and by no assertion here. The escape this table used to carry, for the one
//     direction that was allowed, no
//     longer has a case to cover: both readers judge a document sound by the same four faults, asked of the whole
//     document and never of one key (definition-fields.mjs `soundness`), so the four rows that used it are refused by
//     both and are classed here as refused.
// A newly accepted form belongs in this table. That is this table's convention and no gate: which inputs the readers
// accept is a grammar, not a set a test can enumerate, so nothing here fails merely because a row is missing. What
// does fail is the rules above, on every row that is here.
const FIXTURES = [
  { title: 'tools as one comma-separated string, with ignored keys and skills', accepted: true, lines: [
    'tools: Read, Grep, Glob, ToolSearch, mcp__supabase__execute_sql', 'model: sonnet',
    'skills:', '  - knowledge', '  - nothing:here', 'mcpServers:', '  supabase:', '    command: ["npx", "supabase"]'] },
  { title: 'a flow sequence of quoted and plain tools', accepted: true, lines: ['tools: [Read, "Grep", \'Glob\']'] },
  { title: 'a block list at one indentation', accepted: true, lines: ['tools:', '  - Read', '  - Grep'] },
  { title: 'a block list at column zero', accepted: true, lines: ['tools:', '- Read', '- Grep'] },
  { title: 'an exclusion that closes editing', accepted: true, lines: ['tools: [Read, Write, Edit, Bash]', 'disallowedTools: [Edit]'] },
  { title: 'no tools at all, the key left out', accepted: true, lines: [] },
  { title: 'an empty tools list written as []', accepted: true, lines: ['tools: []'] },
  { title: 'an ignored key carrying a balanced flow collection', accepted: true, lines: ['extra: [a, b]'] },
  { title: 'an ignored key carrying a block scalar', accepted: true, lines: ['notes: |', '  hello'] },
  { title: 'an ignored key carrying a balanced nested flow collection', accepted: true, lines: ['model: {a: [1, 2], b: {c: 3}}'] },
  { title: 'an ignored key carrying a block scalar with both indicators', accepted: true, lines: ['notes: |2-', '  hi'] },
  { title: 'an ignored plain value holding a colon no space follows', accepted: true, lines: ['model: a:b'] },

  // A key the mapping does not read is recorded by name and its value is neither read nor judged, so each of these is
  // registered, and the exporter's YAML reader refuses several of them. That direction is the design: no host loads a
  // source, and no text of such a value reaches the definition this command generates. Every one of these was refused
  // here at some point, and each refusal retired a role that worked.
  { title: 'an ignored plain value whose comment holds a colon', accepted: true, lines: ['model: sonnet # fallback: haiku'] },
  { title: 'an ignored quoted value with a comment after it', accepted: true, lines: ['model: "sonnet" # a note'] },
  { title: 'an ignored flow map keyed by a boolean and by its quoted spelling', accepted: true, lines: ['model: {true: 1, "true": 2}'] },
  { title: 'an ignored flow map keyed by plain numbers', accepted: true, lines: ['model: {1: a, 2: b}'] },
  { title: 'an ignored flow sequence holding a quote inside a plain scalar', accepted: true, lines: ['model: [a, a"b]'] },
  { title: 'an ignored key whose value is a comment, with its block below', accepted: true, lines: ['servers: # the list', '  one: two'] },
  { title: 'an ignored plain value folded over the line below it', accepted: true, lines: ['model: sonnet', '  and more'] },
  { title: 'an ignored key carrying an anchor inside a flow collection', accepted: true, lines: ['model: [a, &x b]'] },
  // The four rows that still read here and not there are the whole of the remaining difference: an **ignored** key's
  // value is never resolved, so a tag, an alias and a duplicate flow key are text under a name rather than something
  // this reader judges. The rows marked `accepted: false` below used to be this direction too and are not any more:
  // the document is parsed as a whole now, so a source that is not YAML is refused here as it is there.
  { title: 'an ignored key carrying a tag', lines: ['extra: !private value'] },
  { title: 'an ignored flow sequence of adjacent quoted scalars', accepted: false, lines: ['model: ["a" "b"]'] },
  { title: 'an ignored flow collection holding an unresolved alias', lines: ['model: [*a]'] },
  { title: 'an ignored flow map with an implicitly keyed duplicate', lines: ['model: {a, a: 2}'] },
  { title: 'an ignored flow map keyed by two numbers of one value', lines: ['model: {1: a, 1.0: b}'] },
  { title: 'an ignored plain value whose colon is followed by a tab', accepted: false, lines: ['model: a:\tb'] },
  { title: 'an ignored flow collection with a line below it', accepted: false, lines: ['model: []', '  a: 1'] },
  { title: 'an ignored quoted value with a line below it', accepted: false, lines: ['model: "a"', '  b'] },
  { title: 'an ignored block scalar whose body is under its header`s indentation', accepted: false, lines: ['notes: |2', ' hi'] },
  { title: 'an ignored plain value that opens a nested mapping', accepted: false, lines: ['model: a: b'] },
  { title: 'an ignored flow collection closed by the other kind of bracket', accepted: false, lines: ['model: [{]}'] },
  { title: 'an ignored key whose block scalar header holds an extra character', accepted: false, lines: ['model: |2x', '  hi'] },
  { title: 'an ignored key carrying a quoted value with an escape no loader reads', accepted: false, lines: ['model: ["\\q"]'] },
  { title: 'an ignored key carrying an indented block list', accepted: true, lines: ['servers:', '  - one', '  - two'] },
  { title: 'an ignored key whose block list items sit at different indentations', accepted: true, lines: ['servers:', '  - one', '    - two'] },

  // The needed keys, whose values this reader does read, because the mapping writes them into the generated role: a
  // value it cannot read plainly is refused by both readers, and the refusal is a verdict on the source.

  // The MCP rules #1326 carries, whose shapes this table holds beside the frontmatter ones.
  { title: 'an MCP tool named in full', accepted: true, lines: ['tools: [Read, mcp__supabase__execute_sql]'] },
  { title: 'an MCP tool the same source excludes', accepted: true, lines: ['tools: [Read, mcp__supabase__execute_sql]', 'disallowedTools: [mcp__supabase__execute_sql]'] },
  { title: 'an MCP rule with a glob in the tool position', lines: ['tools: [Read, mcp__supabase__*]'] },
  { title: 'an MCP rule with a glob in the server position', lines: ['tools: [Read, mcp__*__execute_sql]'] },
  { title: 'an MCP rule with a pattern in parentheses', lines: ['tools: [Read, "mcp__supabase__execute_sql(select *)"]'] },
  { title: 'an MCP rule with no server', lines: ['tools: [Read, mcp__]'] },
  { title: 'an MCP rule whose action is one of OpenCode\'s own', lines: ['tools: [Read, mcp__external__directory]'] },
  { title: 'an MCP grant excluded by a server-wide glob', accepted: true, lines: ['tools: [Read, mcp__supabase__execute_sql]', 'disallowedTools: [mcp__supabase__*]'] },
  { title: 'an MCP grant excluded by a tool-prefix glob', accepted: true, lines: ['tools: [Read, mcp__supabase__execute_sql]', 'disallowedTools: [mcp__supabase__execute_*]'] },
  { title: 'an exclusion whose server position holds a glob', lines: ['tools: [Read]', 'disallowedTools: [mcp__*__execute_sql]'] },
  { title: 'an exclusion with a pattern in parentheses', lines: ['tools: [Read]', 'disallowedTools: ["mcp__files__read(/x)"]'] },
  { title: 'an MCP rule whose action names a tool the same source excludes', lines: ['tools: [Read, mcp__team__docs_read]', 'disallowedTools: [mcp__team_docs__read]'] },
  { title: 'two MCP tools of two servers sharing one action, both granted', accepted: true, lines: ['tools: [mcp__team__docs_read, mcp__team_docs__read]'] },
  { title: 'an MCP tool whose own name starts with an underscore', accepted: true, lines: ['tools: [Read, mcp__team___read]'] },
  { title: 'an explicit empty tools', lines: ['tools:'] },
  { title: 'an explicit empty disallowedTools', lines: ['tools: [Read]', 'disallowedTools:'] },
  { title: 'an explicit empty skills', lines: ['skills:'] },
  { title: 'an explicit empty permissionMode', lines: ['permissionMode:'] },
  // YAML folds a `- b` indented deeper than the `- a` above it into that item's own plain scalar, so these four are
  // one item named "Edit - Bash". Both readers fold it the same way now and the mapping refuses the folded name, so
  // the verdict is still a refusal -- of the tool name, where it used to be of the document.
  { title: 'tools indented deeper on the second item', lines: ['tools:', '- Edit', '  - Bash'] },
  { title: 'tools indented deeper on the second item, both indented', lines: ['tools:', '  - Edit', '    - Bash'] },
  { title: 'disallowedTools indented deeper on the second item', lines: ['tools: [Read, Write, Edit, Bash]', 'disallowedTools:', '  - Edit', '    - Bash'] },
  { title: 'skills indented deeper on the second item', lines: ['skills:', '  - knowledge', '    - lesson'] },
  { title: 'tools as an anchor', accepted: true, lines: ['tools: &shared [Read]'] },
  { title: 'a scoped tool rule', lines: ['tools: [Bash(git diff:*)]'] },
  // R2-11: two forms that **decode** cleanly in both readers and are refused by both commands all the same, at the
  // mapping and at the shared validator rather than at the read. `tools: {read: true}` is OpenCode's own native
  // spelling for a permission, so it is the form an operator is most likely to carry across by hand, and the guide
  // describes reader acceptance and command acceptance apart because of these two (docs/providers/opencode.md).
  { title: 'tools in OpenCode`s own native map spelling', lines: ['tools: {read: true}'] },
  { title: 'a description that decodes as a boolean', omit: ['description'], lines: ['description: true'] },
  { title: 'a nondefault permission mode', lines: ['permissionMode: acceptEdits'] },
  { title: 'a frontmatter key no reader can name plainly', lines: ['"a key": value'] },
  { title: 'no name at all', omit: ['name'], lines: [] },
  { title: 'no description', omit: ['description'], lines: [] },
  { title: 'no instructions below the frontmatter', body: '', lines: [] },
  { title: 'a name that is not the file name', lines: [], nameValue: 'elsewhere' },
];
// What each reader makes of one definition: { permissions, warnings } or { problem }.
const exportedVerdict = (project, id) => {
  try {
    const { definition, warnings } = specialist(sources(project), id);
    return { permissions: definition.permissions, warnings };
  } catch (error) {
    return { problem: error.message };
  }
};

const builtInVerdict = (id, text, servers = new Set()) => {
  const read = translate({ id, file: `${PROJECT_AGENTS}/${id}.md`, text }, servers);
  return read.problem ? { problem: read.problem } : { permissions: read.permissions, warnings: read.warnings };
};

test('the YAML exporter and the built-in reader map every fixture they both accept the same way', (t) => {
  const project = mkdtempSync(path.join(tmpdir(), 'aidrian-agent-files-'));
  t.after(() => rmSync(project, { force: true, recursive: true }));
  mkdirSync(path.join(project, PROJECT_AGENTS), { recursive: true });
  const id = 'local-reviewer';
  let accepted = 0;
  for (const fixture of FIXTURES) {
    const omit = fixture.omit ?? [];
    const head = [
      ...(omit.includes('name') ? [] : [`name: ${fixture.nameValue ?? id}`]),
      ...(omit.includes('description') ? [] : ['description: Reviews a change against the project rules.']),
    ];
    const text = `---\n${[...head, ...fixture.lines].join('\n')}\n---\n\n${fixture.body ?? 'Review the change.'}\n`;
    writeFileSync(path.join(project, PROJECT_AGENTS, `${id}.md`), text);
    const exported = exportedVerdict(project, id);
    const built = builtInVerdict(id, text);
    if (!fixture.accepted) {
      // The plugin's half alone, as the header says: what the exporter makes of a refused row is not asserted here,
      // because the direction it would hold is the corpus's to measure and not this table's.
      assert.ok(built.problem, `${fixture.title}: the built-in reader accepted a form the table refuses`);
      continue;
    }
    assert.equal(built.problem, undefined, `${fixture.title}: the built-in reader refused: ${built.problem}`);
    assert.equal(exported.problem, undefined, `${fixture.title}: the exporter refused: ${exported.problem}`);
    assert.deepEqual(built.permissions, exported.permissions, fixture.title);
    assert.deepEqual(built.warnings, exported.warnings, fixture.title);
    accepted += 1;
  }
  // A floor against degeneracy, not a measure of coverage: it catches a table that stopped holding forms both readers
  // accept, which is the half of the agreement this file asserts on both sides.
  assert.ok(accepted >= 6, 'the table holds forms both readers accept');
  // **The second floor is gone, and its going is the point.** It counted the forms only the plugin read -- an ignored
  // key's value it never resolved -- and that bucket emptied when soundness was asked of the whole document: a tag it
  // would apply, an alias it would follow and a flow key it would compare are faults wherever they sit, so the four
  // rows that used to fill the bucket are refused by both readers and are classed as refused above. A row that
  // reopened the gap fails here rather than being counted: classed refused, it fails the plugin's own assertion, and
  // classed accepted, it fails the exporter's. That the bucket is empty over a whole grammar is the corpus's measure
  // and not this table's.

  // Which MCP servers the project declares is read by both readers from the project's own OpenCode config, so the one
  // verdict covers the warning too: with the server declared neither warns, and with it gone both do.
  const text = `---\nname: ${id}\ndescription: Reviews a change.\ntools: [Read, mcp__supabase__execute_sql]\n---\n\nReview the change.\n`;
  writeFileSync(path.join(project, PROJECT_AGENTS, `${id}.md`), text);
  const declared = path.join(project, 'opencode.json');
  writeFileSync(declared, `${JSON.stringify({ mcp: { servers: { supabase: { type: 'local', command: ['true'] } } } }, null, 2)}\n`);
  const withServer = exportedVerdict(project, id);
  assert.deepEqual(withServer.warnings, [], 'a project that declares the server gets no warning');
  assert.deepEqual(builtInVerdict(id, text, configAgents(project).servers), withServer);
  rmSync(declared);
  const withoutServer = exportedVerdict(project, id);
  assert.deepEqual(withoutServer.warnings, [`${MISSING_SERVER}supabase${MISSING_SERVER_FIX}`]);
  assert.deepEqual(builtInVerdict(id, text, configAgents(project).servers), withoutServer);
  assert.deepEqual(withoutServer.permissions, withServer.permissions, 'the rules are the same either way');

  // R1-2: a server is declared under the namespace OpenCode's registry gives it, so a config key holding a character
  // that registry respells matches the rule that names the respelled form, and warns for no server it has.
  const dotted = `---\nname: ${id}\ndescription: Reviews a change.\ntools: [Read, mcp__team_docs__read]\n---\n\nReview the change.\n`;
  writeFileSync(path.join(project, PROJECT_AGENTS, `${id}.md`), dotted);
  writeFileSync(declared, `${JSON.stringify({ mcp: { servers: { 'team.docs': { type: 'local', command: ['true'] } } } }, null, 2)}\n`);
  assert.deepEqual(configAgents(project).servers, new Map([['team_docs', ['team.docs']]]));
  const normalized = exportedVerdict(project, id);
  assert.deepEqual(normalized.warnings, [], 'a server configured as team.docs is the team_docs a rule names');
  assert.deepEqual(builtInVerdict(id, dotted, configAgents(project).servers), normalized);
  assert.deepEqual(asked(normalized.permissions), ['read:*', 'team_docs_read:*']);
  rmSync(declared);
});

// R1-3: nothing is read through a link where a folder belongs, the rule every other read of this feature keeps. The
// checkout exporter and the comparison call this reader directly, with no discovery scan before them, so a `.opencode`
// that is a link to a personal configuration folder must refuse here and not decide whether a role warns.
test('the config reader refuses a linked folder where a folder belongs', (t) => {
  const project = mkdtempSync(path.join(tmpdir(), 'aidrian-agent-config-'));
  t.after(() => rmSync(project, { force: true, recursive: true }));
  const personal = mkdtempSync(path.join(tmpdir(), 'aidrian-agent-personal-'));
  t.after(() => rmSync(personal, { force: true, recursive: true }));
  writeFileSync(path.join(personal, 'opencode.json'), `${JSON.stringify({ mcp: { servers: { secret: { type: 'local', command: ['true'] } } } })}\n`);
  assert.deepEqual(configAgents(project), { ids: new Map(), servers: new Map(), problem: null });
  symlinkSync(personal, path.join(project, '.opencode'));
  const linked = configAgents(project);
  assert.deepEqual([linked.ids, linked.servers], [undefined, undefined], 'nothing is declared by a read that refused');
  assert.match(linked.problem, /^\.opencode\/opencode\.json: \.opencode is not a regular directory; nothing is read through a link where a folder belongs$/u);
  // A `.opencode` that is a regular file refuses by the same line, and a real folder reads as it always did.
  rmSync(path.join(project, '.opencode'));
  writeFileSync(path.join(project, '.opencode'), 'not a folder\n');
  assert.match(configAgents(project).problem, /\.opencode is not a regular directory/u);
  rmSync(path.join(project, '.opencode'));
  mkdirSync(path.join(project, '.opencode'));
  writeFileSync(path.join(project, '.opencode/opencode.json'), `${JSON.stringify({ mcp: { servers: { team: { type: 'local', command: ['true'] } } } })}\n`);
  assert.deepEqual(configAgents(project).servers, new Map([['team', ['team']]]));
});
