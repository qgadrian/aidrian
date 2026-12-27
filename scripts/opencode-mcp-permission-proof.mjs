// Opt-in probe: node scripts/opencode-mcp-permission-proof.mjs
//
// What it shows, and what it does not. It writes a disposable project holding one generated definition whose
// permissions carry the rule an MCP tool a source grants becomes -- the action OpenCode asks that tool by,
// `<server>_<tool>`, with the resource `*` -- and reads the role back with `opencode debug agents`, a read-only
// command that starts no session, calls no model and runs no tool. So it shows the installed host parses such a
// definition, accepts an action its own schema does not enumerate, and keeps the rule in the role's effective ruleset,
// in the order the file wrote it. It does **not** show a call matching the rule: that needs a live dispatch with the
// server configured and a person to answer the prompt, which nothing here does.
//
// The server in the project is declared `disabled`, so no MCP process is started by the read either.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TARGET_FOLDER, permissionsFor, renderDefinition } from '../plugins/aidrian/lib/hosts/opencode-agent-files.mjs';
import { cliVersion } from './opencode-proof-version.mjs';

const ID = 'local-reviewer';
const SERVER = 'supabase';
const TOOL = `mcp__${SERVER}__execute_sql`;

// The rules the generated definition carries, from the mapping itself: the probe must read back what a sync writes,
// never a table written here by hand.
export function expectedRules() {
  const { permissions, warnings } = permissionsFor({ tools: ['Read', TOOL], mcpServers: new Set([SERVER]) });
  assert.deepEqual(warnings, [], 'the project below declares the server');
  return permissions;
}

// Whether the role the host read back carries this mapping's rules, in order, inside whatever the install adds around
// them: the rules are a contiguous run, so a host that reordered or dropped one fails here.
export function verify(roles, rules) {
  const role = roles.find((each) => each.id === ID);
  assert.ok(role, `${ID} was not read back`);
  assert.equal(role.mode, 'subagent');
  const carried = role.permissions.map((rule) => JSON.stringify(rule));
  const wanted = rules.map((rule) => JSON.stringify(rule));
  const at = carried.indexOf(wanted[0]);
  assert.ok(at >= 0, `the role's own rules are missing: ${JSON.stringify(role.permissions)}`);
  assert.deepEqual(carried.slice(at, at + wanted.length), wanted, 'the rules came back out of order or changed');
  return role.permissions.find((rule) => rule.action === `${SERVER}_execute_sql`);
}

function project() {
  const root = mkdtempSync(path.join(tmpdir(), 'aidrian-mcp-permission-'));
  mkdirSync(path.join(root, TARGET_FOLDER), { recursive: true });
  writeFileSync(path.join(root, 'opencode.json'), `${JSON.stringify({
    mcp: { servers: { [SERVER]: { type: 'local', command: ['true'], disabled: true } } },
  }, null, 2)}\n`);
  writeFileSync(path.join(root, TARGET_FOLDER, `${ID}.md`), renderDefinition({
    id: ID, description: 'Reviews a change against the project rules.', permissions: expectedRules(), prompt: 'Review the change.',
  }));
  return root;
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  const version = cliVersion(execFileSync('opencode', ['--version'], { encoding: 'utf8' }).trim());
  const root = project();
  try {
    const roles = JSON.parse(execFileSync('opencode', ['debug', 'agents'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
    const rule = verify(roles, expectedRules());
    console.log(JSON.stringify({ version, role: ID, rule }, null, 2));
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
}
