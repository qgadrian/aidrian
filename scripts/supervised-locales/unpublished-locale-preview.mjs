// Import-only synthetic experiment. The fixture owns the checkout. These receipts
// compare observations, not identities of callers, and confer no authority.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { planMessages } from './messages.mjs';
import { readProposal } from './opencode.mjs';
import { localePaths } from './workspace.mjs';

const assignment = {
  directory: '/synthetic', projectID: 'preview', parent: 'ses_root', session: 'ses_child',
  owner: 'translator', request: 'trial', ids: ['msg_source', 'msg_targets'],
  source: 'en', targets: 'de es fr it ja ko nl pl pt sv tr uk'.split(' '),
  namespaces: ['news', 'shop'], generated: 'keys.d.ts',
};
const paths = localePaths(assignment);
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const regular = text => ({ mode: 0o644, text });
const baseline = Object.fromEntries(paths.map(path => {
  if (path === assignment.generated) return [path, regular('export type Key = "news.old" | "shop.old";\n')];
  const tree = { old: path };
  if (path === 'locales/uk/shop.json') tree.local = 'existing target only';
  return [path, regular(JSON.stringify(tree, null, 2) + '\n')];
}));

function requireEvidence(ok) {
  if (!ok) throw new Error('Invalid synthetic preview evidence');
}

function parse(text) {
  requireEvidence(typeof text === 'string');
  const data = JSON.parse(text);
  requireEvidence(JSON.stringify(data) === text);
  return data;
}

function freeze(value) {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function exact(value, expected) {
  requireEvidence(isDeepStrictEqual(value, expected));
}

async function proposals(root, child, messages) {
  const { directory, projectID, parent, session, owner, ids } = assignment;
  const location = { directory };
  exact(root, { id: parent, projectID, location });
  exact(child, { id: session, projectID, location, parentID: parent, agent: owner });
  requireEvidence(Array.isArray(messages) && messages.length === 2);
  const responses = new Map([[`/api/session/${parent}`, root], [`/api/session/${session}`, child]]);
  for (const [i, message] of messages.entries()) {
    const { created, completed } = message.time;
    const content = [{ type: 'text', text: message.content[0].text }];
    exact(message, { id: ids[i], sessionID: session, type: 'assistant', agent: owner,
      finish: 'stop', time: { created, completed }, content });
    responses.set(`/api/session/${session}/message/${ids[i]}`, message);
  }
  requireEvidence(messages[0].time.created > 0 && messages[1].time.created > messages[0].time.completed);
  function lookup(path, dir) {
    requireEvidence(dir === directory && responses.has(path));
    return { data: responses.get(path) };
  }
  const first = await readProposal(assignment, ids[0], lookup);
  const second = await readProposal(assignment, ids[1], lookup);
  requireEvidence(first.phase === 'new-key' && second.phase === 'sync');
  return [first, second];
}

const keysOf = proposal => proposal.entries.map(({ namespace, key }) => JSON.stringify([namespace, ...key]))
  .sort().map(key => JSON.parse(key));

function plan(first, second) {
  const keys = keysOf(first);
  exact(keysOf(second), keys);
  const files = new Map(paths.slice(0, -1).map(path => [path, baseline[path].text]));
  const source = planMessages({ ...assignment, ...first, files });
  const targets = planMessages({ ...assignment, ...second, files: new Map([...files, ...source]) });
  requireEvidence(source.size === 2 && targets.size === 24);
  // Predict from the assignment and requested keys, not observed generator output.
  const names = [...assignment.namespaces.map(ns => `${ns}.old`), ...keys.map(parts => parts.join('.'))];
  const declaration = `export type Key = ${names.sort().map(name => JSON.stringify(name)).join(' | ')};\n`;
  return { keys, source: Object.fromEntries(source), targets: Object.fromEntries(targets), declaration };
}

function overlay(before, changes) {
  const files = { ...before };
  for (const [path, text] of Object.entries(changes)) files[path] = regular(text);
  return files;
}

// Each observation consumes its own continuation even on failure. No action
// selector, resume token, caller-supplied transport or validator.
function checkpoint(steps, binding, body) {
  if (!steps.length) {
    const result = { ...body, lastObservation: binding };
    return freeze({ ...result, digest: digest(result) });
  }
  const [[stage, changes, expected], ...remaining] = steps;
  let spent = false;
  const pin = digest({ binding, stage, expected });
  return freeze({ status: 'blocked', published: false, changes, pin, observe(text) {
    requireEvidence(!spent);
    spent = true;
    requireEvidence(arguments.length === 1);
    exact(parse(text), { stage, pin, files: expected });
    return checkpoint(remaining, pin, body);
  } });
}

export async function preparePreview(text) {
  requireEvidence(arguments.length === 1);
  const packet = parse(text);
  const { root, child, messages } = packet;
  exact(packet, { root, child, messages, baseline });
  const [first, second] = await proposals(root, child, messages);
  const { keys, source, targets, declaration } = plan(first, second);
  const frozen = overlay(baseline, source);
  const translated = overlay(frozen, targets);
  const generated = overlay(translated, { [assignment.generated]: declaration });
  const provenance = { root, child, messages };
  const binding = digest({ assignment, provenance, baseline });
  const snapshot = freeze({ keys, files: source, digest: digest({ keys, source }) });
  const body = { status: 'blocked', published: false, assignment, provenance, source: snapshot,
    manifests: { baseline, frozen, translated, generated },
    outstanding: ['independent isolation', 'hook setup', 'baseline JSON audit', 'generation',
      'final JSON audit', 'general audit', 'site audit', 'key checks', 'typecheck', 'lint',
      'affected Jest', 'independent reviews', 'human publication'] };
  return checkpoint([
    ['source', source, frozen], ['targets', targets, translated],
    ['generation', {}, generated], ['typecheck', {}, generated],
  ], binding, body);
}
