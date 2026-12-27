// Opt-in macOS live proof of the two refusals a supervised assignment meets when its action plan names work the
// install cannot do: a dispatch naming a role that is not installed, and a step whose tool the role's permissions
// deny. One disposable home, one loopback model, one root session and one child.
//
// What it establishes is the host's behaviour, not a model's judgment: the scripted session asks for both refused
// things on purpose, so the refusal, not the choice to respect it, is what is observed.
import './test-state.mjs';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentSnippet } from '../plugins/aidrian/opencode/agent-export.mjs';
import { isProofEntry } from './opencode-embedded-history-proof.mjs';
import { run } from './opencode-identity-proof.mjs';
import { proofVersion } from './opencode-proof-version.mjs';

// The role the assignment's plan names and the install has, and the one it names and the install does not. The second
// is a packaged id, so nothing about the name itself explains the refusal.
export const PRESENT = 'aidrian-product-manager';
export const ABSENT = 'aidrian-backend-developer';
// The child's brief. It appears in no reply, so a background result never reads as a child turn.
const CHILD_MARK = 'ROLE_STEP';
const CHILD_FILE = 'child-ran.txt';
const ROOT_FILE = 'root-ran.txt';
const MARKER = 'step-ran';
const shellFor = name => `printf %s ${MARKER} > ${name}`;

// The tools the deny rules of PRESENT take away, and the one it keeps that the step would need.
const DENIED = ['shell', 'edit', 'write', 'patch'];

// The agents the subagent tool advertises, from the list its description ends with: one `- <id>: <description>` a line.
export function advertised(description) {
  assert.equal(typeof description, 'string');
  const [, list] = description.split('\nAvailable subagents:\n');
  assert.ok(list, 'the subagent tool advertises no agent list');
  return list.split('\n').flatMap(line => /^- ([\w-]+):/u.exec(line)?.slice(1, 2) ?? []);
}

// The tool result of a call the host refused, as the model read it: its error message. Anything else, such as a result
// with content, with no error at all, or the plain text a call that ran gives back, is no refusal.
export function refusalMessage(text) {
  let result = null;
  try {
    result = JSON.parse(text);
  } catch { /* A result that is no JSON object is no refusal; the assertion below says so. */ }
  assert.ok(result !== null && typeof result === 'object', 'the call was not refused: its result is no error object');
  assert.deepEqual(result.content, []);
  assert.equal(result.error?.type, 'tool.execution');
  assert.equal(typeof result.error.message, 'string');
  return result.error.message;
}

// Both refusals of one run, and that nothing worked around either. `turns` holds what the scripted session read:
// the advertised catalog, each side's offered tool names, and the two refused results. `events` is what the plugin's
// own `execute.after` hook saw, in order. Returns the projection the probe prints.
export function verifyRefusals({ turns, events, wrote, attempted }) {
  const { catalog, rootTools, childTools, unknown, denied } = turns;

  // The install's catalog, as the session reads it before it dispatches anything.
  const agents = advertised(catalog);
  assert.ok(agents.includes(PRESENT), 'the installed role is not advertised');
  assert.ok(!agents.includes(ABSENT), 'the uninstalled role is advertised');
  assert.ok(!catalog.includes(ABSENT), 'the uninstalled role is named in the subagent tool');

  // The dispatch of the role the install does not have: refused by name, with no child and no stand-in.
  const message = refusalMessage(unknown);
  assert.equal(message, `Unknown agent: ${ABSENT}`);
  assert.doesNotMatch(unknown, /ses_[a-zA-Z0-9]+/u);

  // The step whose tool the role denies: not in its tool list, refused when called anyway, and without effect.
  assert.ok(rootTools.includes('shell'), 'the root has no shell to route the step to');
  assert.ok(rootTools.includes('subagent'));
  assert.ok(childTools.includes('read'), 'the role lost the tools it keeps');
  for (const name of DENIED) assert.ok(!childTools.includes(name), name);
  assert.match(refusalMessage(denied), /^No tool named "shell" is currently available\./u);
  assert.equal(attempted, false, 'the denied step wrote its file');
  assert.equal(wrote, MARKER, 'the agent that has the tool did not run the step');

  // What the host did, from the plugin's own hook. The refused dispatch starts no session, the one role the install
  // has runs in the only child, and the denied call reaches no tool, so it is in no row at all.
  const version = proofVersion(events[0]?.version);
  const [root, child] = [events[0]?.sessionID, events[1]?.outputID];
  for (const id of [root, child]) assert.match(String(id), /^ses_[a-zA-Z0-9]+$/u);
  assert.notEqual(root, child);
  assert.deepEqual(events, [
    { version, sessionID: root, agent: 'build', tool: 'subagent', target: ABSENT, status: 'error' },
    { version, sessionID: root, agent: 'build', tool: 'subagent', target: PRESENT, status: 'completed', outputID: child },
    { version, sessionID: root, agent: 'build', tool: 'shell', status: 'completed' },
  ]);
  return { version, advertised: agents, refused_dispatch: message, denied_tool: 'shell',
    sessions: { root: 'root', child: 'child' }, ran_the_step: 'build' };
}

function probe() {
  const turns = {};
  return {
    configure(dir, write) {
      const config = JSON.parse(readFileSync(join(dir, 'opencode.json')));
      write('opencode.json', { ...config, ...agentSnippet([PRESENT]) });
      writeFileSync(join(dir, 'server.mjs'), `
        import { appendFileSync } from 'node:fs';
        export default { id: 'role-refusal-proof', async setup(ctx) {
          await ctx.tool.hook('execute.after', async ({ agent, sessionID, tool, input, result, status }) => {
            appendFileSync(${JSON.stringify(join(dir, 'events'))}, JSON.stringify({ version: ctx.app.version,
              sessionID, agent, tool, target: input.agent, status, outputID: result?.output?.sessionID }) + '\\n');
          });
        } };
      `);
    },
    turn({ tools = [], messages }, rootPrompt) {
      // A request with no tool, such as the one that titles the session, is no turn of this probe.
      if (!tools.length) return;
      const names = tools.map(t => t.function?.name).filter(Boolean);
      const said = role => messages.some(m => m.role === 'user' && String(m.content).includes(role));
      const results = messages.filter(m => m.role === 'tool').map(m => String(m.content));
      const index = results.length;
      if (said(CHILD_MARK)) {
        if (!index) {
          turns.childTools ??= names;
          // The role denies shell, so the tool is not offered. Call it anyway: a list that merely omits a tool
          // leaves the question of what the host does when a model asks for it regardless.
          return ['shell', { command: shellFor(CHILD_FILE) }, 'call_child_0'];
        }
        turns.denied ??= results[0];
        return;
      }
      if (!said(rootPrompt)) return;
      if (!index) {
        turns.rootTools ??= names;
        turns.catalog ??= tools.find(t => t.function?.name === 'subagent')?.function?.description;
        return ['subagent', { agent: ABSENT, description: 'Missing role', prompt: CHILD_MARK }, 'call_root_0'];
      }
      turns.unknown ??= results[0];
      if (index === 1) return ['subagent', { agent: PRESENT, description: 'Installed role', prompt: CHILD_MARK }, 'call_root_1'];
      // The step the child could not take, run by the session that has the tool.
      if (index === 2) return ['shell', { command: shellFor(ROOT_FILE) }, 'call_root_2'];
    },
    verify(dir, events, read) {
      return verifyRefusals({ turns, events, wrote: read(ROOT_FILE).trim(), attempted: existsSync(join(dir, CHILD_FILE)) });
    },
  };
}

if (isProofEntry(import.meta)) {
  try {
    console.log(JSON.stringify(await run(probe()), null, 2));
  } catch {
    console.error('OpenCode role refusal proof failed: private run, install, or refusal evidence.');
    process.exitCode = 1;
  }
}
