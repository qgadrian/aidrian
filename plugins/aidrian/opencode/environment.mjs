// What the OpenCode bridge (bridge.mjs) reads and changes of its process's and a shell's environment: the Node program its
// scripts run under, the trace file AIDRIAN_OPENCODE_TRACE names, the PATH of a shell OpenCode starts, and what this
// setup publishes about itself for the guard receipt. It imports
// node: built-ins and output.mjs's file check, so it loads in OpenCode's Bun and under `node --test` alike.

import { createHash, randomBytes } from 'node:crypto';
import { accessSync, appendFileSync, constants, readFileSync } from 'node:fs';
import path from 'node:path';

import { isFile } from './output.mjs';

export const absolute = (value) => typeof value === 'string' && path.isAbsolute(value);
const isProgram = (file) => {
  if (!absolute(file) || !isFile(file)) return false;
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

// A trace value that names no path, command, or payload: a script's file name, a word, or a number.
const SCRIPT = /^[a-z0-9-]+\.mjs$/u;
const WORD = /^[A-Za-z0-9._-]{1,40}$/u;
const kept = (value, pattern) => (typeof value === 'string' && pattern.test(value) ? value : undefined);
const counted = (value) => (Number.isInteger(value) ? value : undefined);

// The trace writer of `env`: appends { at, step, script?, status?, count? } to an absolute AIDRIAN_OPENCODE_TRACE, else
// nothing. A value of another shape is left out.
export function tracer(env) {
  const file = env?.AIDRIAN_OPENCODE_TRACE;
  if (!absolute(file)) return () => {};
  return (step, { script, status, count } = {}) => {
    const line = { at: new Date().toISOString(), step, script: kept(script, SCRIPT), status: counted(status) ?? kept(status, WORD), count: counted(count) };
    try {
      appendFileSync(file, `${JSON.stringify(line)}\n`, { mode: 0o600 });
    } catch {
      // A trace that cannot be written changes nothing the bridge does.
    }
  };
}

// The Node program as an absolute file, or null: an absolute AIDRIAN_NODE, else this process's own program when it is
// Node, else the first `node` on an absolute PATH entry. OpenCode's own binary is Bun, and a bare `node` would be
// looked up on each spawn.
export function nodeOf(env, execPath = process.execPath) {
  if (isProgram(env?.AIDRIAN_NODE)) return env.AIDRIAN_NODE;
  if (/^node(?:\.exe)?$/u.test(path.basename(execPath ?? '')) && isProgram(execPath)) return execPath;
  const dirs = typeof env?.PATH === 'string' ? env.PATH.split(path.delimiter).filter(absolute) : [];
  return dirs.map((dir) => path.join(dir, 'node')).find(isProgram) ?? null;
}

// The PATH hook: prepends `bin` to a shell's PATH unless the PATH holds it, and returns normally whatever fails inside
// it. A `bin` that is not absolute, or that holds the delimiter, would add a relative entry or more than one, so it
// changes nothing. It answers whether this shell's PATH now holds `bin`, so the caller gives the setup identifier to a
// shell that can run `aidrian` and to no other (addGuardSetup).
export function addBin(event, bin) {
  try {
    if (!absolute(bin) || bin.includes(path.delimiter)) return false;
    const vars = event?.env;
    if (typeof vars !== 'object' || vars === null) return false;
    // A shell with no PATH of its own keeps none: bin alone would hide every system program. In OpenCode 2.4.0 the event
    // lacks a PATH only for a shell on another machine, where the server's own PATH is not that machine's.
    const current = vars.PATH;
    if (typeof current !== 'string' || current === '') return false;
    if (current.split(path.delimiter).includes(bin)) return true;
    vars.PATH = `${bin}${path.delimiter}${current}`;
    return true;
  } catch {
    // A shell whose environment cannot be changed starts as it would without the plugin.
    return false;
  }
}

// What this setup publishes about itself, for the guard receipt (lib/guard-receipt.mjs, which holds the same two names
// and the same script list and says what each is for). The bridge imports no module that is not a leaf of built-ins, so
// the names live on both sides and test/guard-receipt-bridge.test.mjs holds them in step.
const GUARD_SETUP_VAR = 'AIDRIAN_GUARD_SETUP';
const GUARD_CLAIM_VAR = 'AIDRIAN_GUARD_CLAIM';
// The guard scripts a merge passes through: the Bash rules for a shell command, the GitHub hook for a connector's merge
// call. A setup's claim must name both, or its receipt attests nothing.
export const MERGE_GUARD_SCRIPTS = Object.freeze(['hook-bash.mjs', 'hook-mcp-github.mjs']);

// An identifier for one setup: 16 random bytes as hex. It is NOT A SECRET and grants nothing. Its only job is telling
// one setup from another, so that a record written under a setup that is gone, such as one before a restart, is not
// read as a record of the setup now running. A reader that takes a match for integrity has misread it.
export const newGuardSetup = () => randomBytes(16).toString('hex');

// The claim of a setup that registered the blocking tool hook, `{ host, scripts }`: the host's own version, `unknown`
// when the plugin context exposes none rather than a guess, and the sha256 of each merge-guard script among `routes` as
// it is on disk now. It is the bridge's statement and never a guard's: a guard child that hashed itself would attest to
// its own bytes, which proves nothing, so the digests are taken here, once a setup, and a guard only carries them.
// A script it cannot read is left out, and a claim short of either script attests nothing to the reader.
export function guardClaim(routes, version) {
  const scripts = {};
  for (const route of routes ?? []) {
    if (!MERGE_GUARD_SCRIPTS.includes(route?.script) || Object.hasOwn(scripts, route.script)) continue;
    try {
      scripts[route.script] = createHash('sha256').update(readFileSync(route.file)).digest('hex');
    } catch {
      // A script not on disk at setup leaves its name out, and the reader finds the claim short.
    }
  }
  return { host: typeof version === 'string' && version !== '' ? version : 'unknown', scripts };
}

// Gives a shell's environment the setup identifier `setup`, as addBin gives it the PATH, and returns normally whatever
// fails inside it. A shell the plugin could not put `bin` on the PATH of is never given one: `aidrian` cannot run
// there, so no reader of a receipt is reached, and such a shell must read the receipt as none of its own.
export function addGuardSetup(event, setup) {
  try {
    const vars = event?.env;
    if (typeof vars === 'object' && vars !== null && typeof setup === 'string' && setup !== '') vars[GUARD_SETUP_VAR] = setup;
  } catch {
    // A shell whose environment cannot be changed starts as it would without the plugin.
  }
}

// `env` with this setup's identifier and claim, the environment the bridge runs its guards with. Only the host process
// writes it, which is what makes the claim the bridge's own.
export const withGuardSetup = (env, setup, claim) => ({ ...env, [GUARD_SETUP_VAR]: setup, [GUARD_CLAIM_VAR]: JSON.stringify(claim) });

// `env` without either variable, for every environment of a setup that publishes nothing. AN INHERITED VALUE IS THE
// WHOLE REASON THIS EXISTS: the service may have been started from a shell some other setup gave an identifier to, and
// a copy of the service environment then carries it. Left in place it would make a default install, or one whose hooks
// OpenCode refused, announce configured merge in the session's own start line while the installer delivers the refusing
// bodies, and a guard of such a setup could write a record a reader then matches, since the claim would be inherited
// too. The publishing path overwrites both, so only the paths that publish nothing need this, and they need it on
// every environment they hand out.
//
// THE INHERITANCE CASE, and what does NOT save it. The reader compares the identifier, the plugin version, the
// installed copy and both digests, and the tempting reading is that an inherited identifier therefore fails one of
// those. It does not, in the case that matters: a service started from a shell of an EARLIER SESSION OF THIS SAME
// INSTALLED COPY inherits that setup's identifier and its PATH together, so the `aidrian` that reads is the same copy at
// the same base and version with the same guard scripts on disk, and a record that setup wrote for a session id the new
// service resumes reads `live`. Nothing about the record is wrong; what is wrong is that it attests a setup which is no
// longer the one running. So the clearing here, and `clearGuardSetup` on each shell, is the whole of the mitigation -
// not a digest, not a version. Where OpenCode refuses the shell callback there is nothing to clear a shell with, and
// that shell keeps what the service handed it; it is also a shell this setup could not put `bin` on the PATH of, so the
// reader it would reach is whatever `aidrian` the inherited PATH names rather than this copy's.
export function withoutGuardSetup(env) {
  const copy = { ...env };
  delete copy[GUARD_SETUP_VAR];
  delete copy[GUARD_CLAIM_VAR];
  return copy;
}

// Takes either variable out of a shell's environment, as addGuardSetup puts one in, and returns normally whatever fails
// inside it. Every shell of a setup that published nothing gets this, so a shell never inherits another setup's
// identifier through the service.
export function clearGuardSetup(event) {
  try {
    const vars = event?.env;
    if (typeof vars !== 'object' || vars === null) return;
    delete vars[GUARD_SETUP_VAR];
    delete vars[GUARD_CLAIM_VAR];
  } catch {
    // A shell whose environment cannot be changed starts as it would without the plugin.
  }
}
