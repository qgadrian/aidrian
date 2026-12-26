// What `aidrian check` says of a tracker write guard that is on and still cannot hold (docs/hooks.md#where-the-tracker-guard-is-verified):
// a route a tracker's adapter, or the adapter of a host set up here, says no hook reaches, a host whose hooks wait on a
// person, a host set up here with unverified coverage, and a known connection the lists leave out on a host set up
// here. Each one is silent at run time, since a
// write that no hook judges passes. It also names a connection a host's own config files define under a name no adapter
// lists, where that host's adapter reads them (`capabilities.mcpServers`), by its name alone.
// These are warnings: the guard is right to stay on for the hosts where it holds.
// Only `aidrian check` loads this for all hosts; the start hook asks for one host, so no other hook pays to read a host's files.
// It also says, by the same setup probe, of a host set up here whose sessions no guard holds at all (unguardedWarnings),
// and names the plugin entries such a host's config files order after this plugin's, each of which loads after it
// (laterPluginWarnings).

import { nameMatches } from './agent-gates.mjs';
import { detectHost, HOSTS, trackerGuards, UNKNOWN_HOST } from './hosts/index.mjs';
import { trackerOfEndpoint } from './tracker-guard.mjs';
import { serversOn, TRACKERS, trackerById, trackerOfTools } from './trackers/index.mjs';

const PROBE = 'probe';
const covered = (writeTools, host, standard) => [standard, host.rawToolName(standard)].some((name) => writeTools.some((pattern) => nameMatches(pattern, name)));

// The write verbs of `adapter` the loaded key leaves uncovered on `server`, in `host`'s spelling.
const uncovered = (tracker, adapter, host, server) =>
  adapter.writeVerbs.filter((verb) => !covered(tracker.writeTools, host, `mcp__${server}__${verb.replace(/\*$/u, PROBE)}`));

// The tracker a loaded key belongs to: the one it names, or the one whose known servers its lists name.
const adapterOf = (tracker, trackers) => trackerById(tracker.provider, trackers) ?? trackerOfTools([...tracker.readTools, ...tracker.writeTools], trackers);

// The servers `adapter` knows on `host` that the loaded key leaves a write verb of, as { server, verbs }, in the host's spelling.
export function unwatchedOn(tracker, adapter, host) {
  const unwatched = [];
  for (const known of serversOn(adapter, host.id)) {
    const server = host.serverSpelling(known);
    const verbs = uncovered(tracker, adapter, host, server);
    if (verbs.length) unwatched.push({ server, verbs });
  }
  return unwatched;
}

// Of `servers`, what `host`'s reader read of its own config (mcpRead), those that reach `adapter`'s endpoints, or whose
// endpoint a variable reference leaves unresolved, under a name no adapter lists, as { server, verbs, unresolved } for
// each whose writes the loaded key leaves uncovered, in the host's spelling. Only the name leaves this function: a
// definition's headers, environment, OAuth record and URL never reach a warning.
export function configuredOn(tracker, adapter, host, servers, trackers = TRACKERS) {
  const listed = new Set(serversOn(adapter, host.id).map((known) => host.serverSpelling(known)));
  const found = [];
  for (const [name, definition] of Object.entries(servers)) {
    const server = host.serverSpelling(name);
    if (listed.has(server)) continue;
    // A reference the client expands in its own environment leaves the endpoint unknown, so whether this server is the
    // tracker's cannot be told: that is no reason to pass it, since its writes match no pattern either way.
    const reaches = trackerOfEndpoint(definition, trackers) === adapter;
    if (!reaches && !definition.unresolved) continue;
    const verbs = uncovered(tracker, adapter, host, server);
    if (verbs.length) found.push({ server, verbs, unresolved: !reaches });
  }
  return found;
}

// What `host`'s adapter reads of its own MCP config, `{ servers, unread }`, with a reader that is absent, throws, or
// answers in another shape read as one unread entry: a read this check could not make is never an empty success.
export function mcpRead(host, ask) {
  const empty = { servers: {}, unread: [] };
  if (typeof host.capabilities?.mcpServers !== 'function') return empty;
  let read;
  try {
    read = host.capabilities.mcpServers(ask);
  } catch {
    return { servers: {}, unread: [{ file: null, why: 'its reader failed' }] };
  }
  const servers = read?.servers;
  if (typeof servers !== 'object' || servers === null || Array.isArray(servers)) {
    return { servers: {}, unread: [{ file: null, why: 'its reader answered in no shape this check reads' }] };
  }
  return { servers, unread: Array.isArray(read.unread) ? read.unread : [] };
}

// The one line each read a host's MCP config reader could not make: an unparseable or unreadable config also leaves
// `capabilities.setUp` false, so a host that is set up here then looks absent, and silence here would read as
// "that host is not set up". `aidrian check` is no hook, so it owes no session the silence a hook owes.
// Its own subject, since it says a read failed and coverage is unknown, where a `tracker.servers:` line says an
// uncovered write path exists: one prefix for two conditions costs every test and reader that sorts them by it.
// The subject is what the read was for: the install this config describes always, and the tracker connections it may
// define only where `tracker` is the loaded key with the guard on. A project that configures no tracker is told of
// none, so its reader is not sent looking for a key it does not have.
export function unreadWarnings(host, ask, read = mcpRead(host, ask), tracker = null) {
  const connections = tracker?.enabled === true ? ', and whether it defines a tracker connection no pattern covers' : '';
  return read.unread.map(({ file, why }) =>
    `host.config: ${host.name}'s config ${typeof file === 'string' ? file : 'files'} could not be read whole (${typeof why === 'string' ? why : 'this check does not say why'}), ` +
    `so whether it sets this plugin up here, and what it asks this plugin for${connections}, is unknown; ` +
    'read it, or remove it, and run this check again');
}

// A server the lists name, written in a form `host` does not send: nothing the lists hold matches what it does send.
function respelled(tracker, host) {
  const found = new Map();
  for (const pattern of tracker.writeTools) {
    const match = /^mcp__(.+?)__(.*)$/u.exec(pattern);
    if (!match) continue;
    const spelled = host.serverSpelling(match[1]);
    if (spelled !== match[1] && !covered(tracker.writeTools, host, `mcp__${spelled}__${match[2].replace(/\*$/u, PROBE)}`)) found.set(match[1], spelled);
  }
  return [...found];
}

// The one line the start hook prints when the host this session runs on reaches a known server the loaded key leaves out, or null.
export function unwatchedLine(tracker, host, trackers = TRACKERS) {
  if (tracker?.enabled !== true || host === UNKNOWN_HOST) return null;
  const adapter = adapterOf(tracker, trackers);
  if (!adapter) return null;
  const servers = unwatchedOn(tracker, adapter, host).map(({ server }) => server);
  if (!servers.length) return null;
  return `Tracker guard: on ${host.name}, tracker.writeTools leaves out ${adapter.name} tools on ${servers.join(', ')}, so a write through them passes unchecked. Tell the Human; aidrian check says the fix, and do not edit the key.`;
}

// Whether `host`'s own probe of its config files, `capabilities.setUp({ env, root })`, finds it set up to run this plugin
// for the project at `root`. A host without one, or one that throws, is not found so.
function probedSetUp(host, ask) {
  try {
    return host.capabilities?.setUp?.(ask) === true;
  } catch {
    return false;
  }
}

// The clause the unguarded warning adds for what `host`'s own install asks of those guards, from its reader of its
// config files, `capabilities.sessionGuardsOption({ env, root })`: 'on' for an install whose plugin entry asks for
// them, 'off' for one where every entry read asks for none, and 'unknown' where a read it could not make leaves that
// unsaid, with `unread` naming each such read. The clause says what the install asks for and never that a guard ran,
// which no config file shows: an install whose setup registered nothing therefore reads as the opt-in it is written as,
// and `unguarded.what` is where that path is named uncovered. 'unknown' says the read failed, never that the install
// asks for none: the file that could not be read is one that could have carried the entry. A host with no such reader,
// one that throws, or an answer this list does not hold adds no clause, and its warning stays the one sentence it was.
function guardsAsked(host, ask) {
  let read;
  try {
    read = host.capabilities?.sessionGuardsOption?.(ask);
  } catch {
    return '';
  }
  if (read?.sessionGuards === 'on') return ' This install asks for them, which no config file can show took effect.';
  if (read?.sessionGuards === 'off') return ' This install asks for none of them.';
  if (read?.sessionGuards !== 'unknown') return '';
  const files = (Array.isArray(read.unread) ? read.unread : []).map(({ file }) => file).filter((file) => typeof file === 'string');
  return ` Its config ${files.length ? files.join(', ') : 'files'} could not be read, so whether this install asks for them is unknown.`;
}

// The warnings for each host its setup probe finds set up here whose adapter says no guard holds its sessions
// (`capabilities.unguarded`, { what, doc }), whether a tracker is on or not. The probe reads files alone, so the check
// gives one answer whichever host's shell runs it, and the clause between the two says what that install asks for.
export function unguardedWarnings({ env = process.env, hosts = HOSTS, root } = {}) {
  return hosts.filter((host) => typeof host.capabilities?.unguarded?.what === 'string' && probedSetUp(host, { env, root }))
    .map((host) => `${host.name} is set up here, and ${host.capabilities.unguarded.what}.${guardsAsked(host, { env, root })} ` +
      `Work there only in a task worktree, and never merge from it (${host.capabilities.unguarded.doc})`);
}

// The warnings naming the plugin entries a host's own config files order after this plugin's, for each host its setup
// probe finds set up here that reads them (`capabilities.laterPlugins({ env, root })`, { later, unread }). An entry
// ordered after this one loads after it, where a call's `tool` and `input` may both still change once this plugin's
// guards have answered: a residual the host owns, which no install can close, and which an install can at least detect,
// since it stands in the same config files this check already reads. A host with no such reader, one that throws, or an
// answer in another shape adds no warning.
// The line names entries and nothing else: this reads configuration alone, so it never says that one of those plugins
// registered a callback, ran, or changed a call, none of which a config file holds.
// A config file that could not be read is told only where an entry was found, as what may hide more of them. It is
// never read as "no plugin loads later", because this says nothing at all when it finds nothing: the file itself is
// already refused by name, with the install behind it, in the one `host.config:` refusal that carries every subject
// that read was for (unreadWarnings), and a second refusal for the same file would be the one prefix for two
// conditions that refusal's own rule keeps apart.
export function laterPluginWarnings({ env = process.env, hosts = HOSTS, root } = {}) {
  const warnings = [];
  for (const host of hosts) {
    if (typeof host.capabilities?.laterPlugins !== 'function' || !probedSetUp(host, { env, root })) continue;
    let read;
    try {
      read = host.capabilities.laterPlugins({ env, root });
    } catch {
      continue;
    }
    const later = (Array.isArray(read?.later) ? read.later : []).filter((name) => typeof name === 'string');
    if (!later.length) continue;
    const unread = Array.isArray(read.unread) ? read.unread : [];
    const named = unread.map(({ file }) => file).filter((file) => typeof file === 'string');
    const files = named.length ? named.join(', ') : 'files';
    const more = unread.length ? ` Its config ${files} could not be read, so there may be more.` : '';
    const doc = host.capabilities.unguarded?.doc;
    warnings.push(`host.plugins: ${host.name}'s config orders ${later.length} plugin ${later.length === 1 ? 'entry' : 'entries'} after this plugin's here, ` +
      `${later.map((name) => JSON.stringify(name)).join(', ')}: each loads after this plugin, so each may change a call's tool or input once its guards have answered. ` +
      `This reads config files alone, so whether one of them ran, or changed a call, is in none of them and is not claimed here.${more}` +
      `${typeof doc === 'string' ? ` (${doc})` : ''}`);
  }
  return warnings;
}

// The warnings for `tracker`, the loaded key, with `root` the project's root, which a host's setup probe may read.
export function trackerWarnings(tracker, { env = process.env, hosts = HOSTS, trackers = TRACKERS, root } = {}) {
  if (tracker?.enabled !== true) return [];
  const warnings = [];
  // A host is known to be here when it runs this command, or its adapter finds it set up: by its hook trust, or by its
  // setup probe, which reads files alone, so the check gives one answer whichever host's shell runs it.
  const here = new Set([detectHost({ env }, hosts).id]);
  for (const { host, verified, evidence, unguardedRoutes = [], hookTrust, trustStep, offStep } of trackerGuards(hosts)) {
    const trust = hookTrust?.(env) ?? 'absent';
    if (trust !== 'absent' || probedSetUp(host, { env, root })) here.add(host.id);
    // A route no hook reaches matters only where its host is set up: a session on another host never takes it.
    const told = here.has(host.id) ? unguardedRoutes : [];
    for (const { name, reason } of told) {
      warnings.push(`tracker.enabled: on ${host.name}, a write through ${name} passes unchecked: ${reason}`);
    }
    if (trust === 'off') {
      warnings.push(`tracker.enabled: ${host.name} has this plugin or its tracker hooks turned off, so each of its tracker writes passes unchecked until a person turns them on: ${offStep}`);
    }
    if (trust === 'untrusted') {
      warnings.push(`tracker.enabled: ${host.name} has no trust on record for this plugin's hooks, so each of its tracker writes passes unchecked until a person gives it: ${trustStep}`);
    }
    if (here.has(host.id) && verified === 'none') {
      warnings.push(`tracker.enabled: coverage of all tracker writes on ${host.name} is unverified, so writes may pass unchecked: ${evidence}`);
    }
  }
  const adapter = adapterOf(tracker, trackers);
  // A route whose entry names a `needs` key matters only to a project that set that key: one that configured no project
  // rule asked for no project confinement, so it is told nothing about a field it never set, and `aidrian check` stays
  // silent where nothing is wrong. An entry with no `needs` is told always, as every route of a host's own is.
  for (const { name, reason, needs } of adapter?.unguardedRoutes ?? []) {
    if (typeof needs === 'string' && !tracker[needs]) continue;
    warnings.push(`tracker.enabled: on ${adapter.name}, a write through ${name} passes unchecked: ${reason}`);
  }
  // Read each host's own MCP config once, for every host: a read that failed is told whether that host counts as set up
  // here or not, since the failed read is itself why it may not.
  const reads = new Map(hosts.map((host) => [host.id, mcpRead(host, { env, root })]));
  for (const host of hosts) warnings.push(...unreadWarnings(host, { env, root }, reads.get(host.id), tracker));
  for (const host of hosts.filter((each) => here.has(each.id))) {
    for (const [written, spelled] of respelled(tracker, host)) {
      warnings.push(`tracker.writeTools: ${host.name} spells server ${JSON.stringify(written)} as ${JSON.stringify(spelled)}, and no pattern covers that, so a write through it passes unchecked; add its patterns and read tool in that spelling`);
    }
    if (!adapter) continue;
    for (const { server, verbs } of unwatchedOn(tracker, adapter, host)) {
      const fix = `set "provider": ${JSON.stringify(adapter.id)} and drop both tool lists, and raise "aidrian" under "requires" to this plugin's version, or add its patterns and read tool`;
      warnings.push(`tracker.writeTools: no pattern covers ${verbs.join(', ')} on ${adapter.name}'s server ${JSON.stringify(server)} on ${host.name}, so a write through it passes unchecked; ${fix}`);
    }
    for (const { server, verbs, unresolved } of configuredOn(tracker, adapter, host, reads.get(host.id).servers, trackers)) {
      // A server whose endpoint a reference hides may be no tracker at all: naming it in `tracker.servers` would then
      // have the guard read its tools as tracker writes and refuse calls that are none, which is the friction that
      // argues a person into turning the guard off. So that fix is given only once the endpoint can be told.
      const endpoint = unresolved
        ? `whose endpoint a variable reference leaves unresolved, so whether it is ${adapter.name}'s cannot be told, and`
        : `whose endpoint is ${adapter.name}'s, and`;
      const fix = unresolved
        ? `resolve the reference so this check can tell its endpoint, and add ${JSON.stringify(server)} to tracker.servers only if it is ${adapter.name}'s`
        : `add ${JSON.stringify(server)} to tracker.servers`;
      warnings.push(`tracker.servers: ${host.name} has an MCP server ${JSON.stringify(server)} configured ${endpoint} no pattern covers ${verbs.join(', ')} on it, so a write through it passes unchecked; ${fix}`);
    }
  }
  return warnings;
}
