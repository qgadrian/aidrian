// Opt-in macOS live proof: the briefs a root issued, including the one it issued by resuming a child, reach that
// root's own Stop send-back, on the real CLI with the plugin installed from a snapshot of the committed tree.
// The loopback provider scripts every call; the model judges nothing.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { childTurn, reviewDispatch } from '../plugins/aidrian/opencode/call.mjs';
import { reviewLoopOwed } from '../plugins/aidrian/lib/stop-review-loop.mjs';
import { isProofEntry } from './opencode-embedded-history-proof.mjs';
import { runSkillProof } from './opencode-health-proof.mjs';
import { hostRelease, install, passFor, pull } from './opencode-review-receipt-proof.mjs';

const agent = 'aidrian-architect';
const description = 'Review fixture architecture';
const review = 'aidrian pr review 7';
const DISPATCH_LEAD = 'The review workflow requested a reviewer for #';
const RESUMED = 'A child named above more than once was resumed with a newer brief, which replaced neither the handoff' +
  ' file its own launch named nor the work owed at that file, so retire the superseded work by name and give the' +
  ' replacement work a fresh child.';

// What the shared layer composes for this payload, which the live send-back must carry whole. This host gives the
// hook no transcript, so the checks read the payload alone and `actions` is null there as it is here.
export function expectedReason(child, markers, pr, head) {
  return reviewLoopOwed({ stop_hook_active: false, review_evidence: { kind: 'dispatch', pr, head } }, null,
    { reviewLoop: 'auto', dispatches: markers.map((marker) => ({ child, marker })), earlier: [] });
}

// Whether `message` is a completed result of `child`, in either shape this run reads: a `synthetic` message of the
// session context, whose metadata and text must both name the child, or a `user` message of a provider request, which
// carries the text alone. Every count and choice of child results in this probe goes through it, so another synthetic
// message, such as a send-back, or another child's result is never read as this child's. The text must be one whole
// envelope, as OpenCode 2.7.0 writes it in both shapes:
// `<background-result kind="subagent" sessionID="<child>" state="completed" description="…">\n…\n</background-result>`,
// so a message cut off before its opening tag closes, or before its closing tag, is no result.
export function childResult(message, child) {
  if (typeof child !== 'string' || !/^ses_[a-zA-Z0-9]+$/u.test(child)) return false;
  const envelope = new RegExp(`^<background-result kind="subagent" sessionID="${child}" state="completed"(?: [a-z]+="[^"]*")*>\\n[\\s\\S]*\\n</background-result>$`, 'u');
  if (message?.type === 'synthetic') {
    const meta = message.metadata;
    return meta?.source === 'subagent' && meta.state === 'completed' && meta.childID === child
      && typeof message.text === 'string' && envelope.test(message.text);
  }
  return message?.role === 'user' && typeof message.content === 'string' && envelope.test(message.content);
}

// Whether the root still waits on its child at an idle whose context is `messages`: a `subagent` call, the launch or
// a resume, whose `completed` result has not yet landed. Results are counted, not matched to calls, since the two
// calls of this run dispatch the same child.
const waiting = (messages, child) => messages.filter((m) => m.type === 'assistant' && Array.isArray(m.content))
  .flatMap((m) => m.content).filter((p) => p?.type === 'tool' && p.name === 'subagent').length >
  messages.filter((m) => childResult(m, child)).length;

// What the root's own idles carried, as the Stop route reads them. OpenCode 2.7.0 idles the root after the launch and
// after the resume, while the child still runs, and lists the child in `background` at those idles only. So every
// root idle must list the child exactly while a call of it awaits its result. The idle the route reads is the last one
// before the send-back, and it lists nothing. The child's result arrives as a `synthetic` message, which wakes the root
// and begins its next turn: the review step is read from that turn, so the strict child-evidence rule, which counts a
// prompt alone as a boundary, reads no turn in this live shape at all. That is the negative control of the fix in
// `call.mjs`: the recorded context fails the old rule and passes the new one.
export function verifyIdle(rows, { root, child, pr, head }) {
  assert.ok(rows.length >= 1, 'the observer recorded no root idle');
  assert.match(child, /^ses_[a-zA-Z0-9]+$/u);
  for (const row of rows) {
    assert.equal(row.sessionID, root);
    const listed = row.background.filter((entry) => entry.kind === 'subagent' && entry.sessionID === root
      && entry.childSessionID === child);
    assert.equal(listed.length === row.background.length && listed.length <= 1, true, 'a background entry other than the child was listed');
    assert.equal(listed.length === 1, waiting(row.messages, child), 'the child was listed at an idle other than while it ran');
  }
  const before = rows.filter((row) => !row.messages.some((m) => m.type === 'synthetic' && m.text?.startsWith(DISPATCH_LEAD)));
  assert.ok(before.length >= 1, 'no root idle came before the send-back');
  const { background, messages } = before.at(-1);
  assert.deepEqual(background, [], 'a background task was still listed at the idle the route read');
  // The child's results since the Human's prompt: the launch's result opened the turn that resumed the child, and the
  // resume's result opened the turn the review step is read from, so only the latest one is that turn's boundary.
  const start = messages.findLastIndex((m) => m.type === 'user');
  const results = messages.slice(start + 1).filter((m) => childResult(m, child));
  assert.ok(results.length > 0, 'no child result woke the root before the idle the route read');
  assert.equal(childTurn(messages), null, 'the live shape no longer needs the synthetic boundary');
  // The turn the review step is read from opens at the child's latest result, not at any later synthetic message.
  const opened = results.at(-1).id;
  assert.deepEqual(reviewDispatch(messages), { evidence: { kind: 'dispatch', pr, head }, turn: opened });
  return { results: results.length, opened };
}

// The clauses of criterion 9, read off the text the model actually received and not off the composer: both briefs
// named, oldest first, the resumed child named twice, the superseded work retired by name, the replacement work
// given a fresh child, and no handoff file written for either brief.
export function verifyRetirement({ delivered, child, markers, pr, head, files, launches, receipts }) {
  assert.match(child, /^ses_[a-zA-Z0-9]+$/u);
  assert.deepEqual(launches, ['launch', 'resume'], 'expected one launch and one resume of the same child');
  assert.equal(receipts, markers.length, 'expected a completed receipt for each brief');
  assert.equal(delivered.length, 1, `expected exactly one send-back, got ${delivered.length}`);
  const [text] = delivered;
  assert.ok(text.endsWith(expectedReason(child, markers, pr, head)), `send-back did not carry the composed reason:\n${text}`);
  for (const marker of markers) {
    assert.equal(text.split(`${child} (${marker})`).length, 2, `brief ${marker} named other than once`);
  }
  assert.ok(text.indexOf(markers[0]) < text.indexOf(markers[1]), 'the briefs are not named oldest first');
  assert.equal(text.split(child).length, markers.length + 1, 'the resumed child must be named once a brief');
  assert.ok(text.includes('retire the work a newer brief superseded'), 'the superseded work is not retired');
  assert.ok(text.includes(RESUMED), 'the replacement work is not given a fresh child');
  assert.ok(text.includes(`#${pr}.`) && text.includes(head), 'the review step the send-back rides is not named');
  assert.equal(files, 0, 'a handoff file was written');
}

// A second plugin beside the installed one, which records each root idle as the Stop route sees it: the host's own
// `background` list and the context it would read. Recording alone changes nothing the route does.
function observerPlugin(root, file) {
  const dir = path.join(root, 'observer');
  mkdirSync(dir);
  writeFileSync(path.join(dir, 'package.json'),
    JSON.stringify({ name: 'retirement-observer', type: 'module', exports: { '.': './observer.mjs' } }));
  writeFileSync(path.join(dir, 'observer.mjs'), `import { appendFileSync } from 'node:fs';
    export default { id: 'retirement-observer', async setup(ctx) {
      await ctx.session.hook('experimental.idle', async ({ sessionID, background }) => {
        const who = await ctx.session.get({ sessionID });
        if (who.parentID) return;
        const messages = await ctx.session.context({ sessionID });
        appendFileSync(${JSON.stringify(file)}, JSON.stringify({ sessionID, background, messages }) + '\\n');
      });
    } };`);
  return dir;
}

function prepare(project) {
  const { dir, file } = project;
  const system = install(project, [agent]);
  const release = hostRelease(project.run);
  const idles = path.join(path.dirname(dir), 'idles');
  const settings = file('opencode.json');
  const current = JSON.parse(readFileSync(settings, 'utf8'));
  writeFileSync(settings, JSON.stringify({ ...current,
    plugins: [...current.plugins, observerPlugin(path.dirname(dir), idles)] }));
  const { head } = pull(project, { github: { markReady: 'ask', reviewLoop: 'auto' } });
  const folder = path.join(path.dirname(dir), 'records/dispatch');
  mkdirSync(folder, { recursive: true });
  const markers = ['initial', 'replacement'].map((name) => path.join(folder, `${name}-architect.json`));
  const prompts = markers.map((marker, i) =>
    `Check the ${i ? 'replacement' : 'initial'} brief.\nHandoff file: ${marker}`);
  const launches = [], seen = new Set();
  let child, delivered = [], receipts = 0, answer = 'Waiting for the children.';
  const completed = (messages) => messages.filter((m) => childResult(m, child)).length;
  return {
    call({ messages }) {
      if (messages.some((m) => m.role === 'system' && typeof m.content === 'string' && m.content.includes(system))) {
        // The child answers in chat and writes no handoff file, so the work each brief owes stays unresolved.
        seen.add('child');
        answer = 'CHILD_REPLY';
        return;
      }
      // The send-backs this request carried, counted as messages and never as distinct texts: two send-backs that name
      // the same brief carry the same words, so a set keyed on the text would hand verifyRetirement the second one as
      // the first, and its "exactly one send-back" would read one whatever the session was told — the clause this probe
      // is here for, since a brief named twice is where a parent infers permission to replay work it dispatched. Every
      // request carries the messages of the ones before it, so this request's count is the count so far and the largest
      // is the run's. The text is the message's whole content: a send-back reaches the model as a `session.synthetic`
      // message holding the hook's reason and nothing around it (plugins/aidrian/opencode/bridge.mjs).
      // Only this run proves it. No unit test reaches this assignment, and reshaping the probe so one could would cost
      // more than the clause is worth, so a deduplication reintroduced here is caught by running the probe alone.
      const sent = messages.filter((m) => m.role === 'user' && typeof m.content === 'string'
        && m.content.includes(DISPATCH_LEAD)).map((m) => m.content);
      if (sent.length > delivered.length) delivered = sent;
      const results = messages.filter((m) => m.role === 'tool').map((m) => m.content);
      answer = 'Review dispatched.';
      if (!results.length) {
        launches.push('launch');
        return ['subagent', { agent, description, prompt: prompts[0] }];
      }
      child ??= results[0].match(/\(sessionID: (ses_[a-zA-Z0-9]+)\)/u)?.[1];
      assert.ok(child, `no child session in ${results[0]}`);
      receipts = Math.max(receipts, completed(messages));
      // Each brief's own result is awaited before the next step: a receipt landing between the review-loop skill and
      // the dispatch command would end the turn the Stop route reads and prove nothing about the record.
      if (receipts < Math.min(results.length, prompts.length)) return;
      if (results.length === 1) {
        launches.push('resume');
        return ['subagent', { agent, description, sessionID: child, prompt: prompts[1] }];
      }
      if (results.length === 2) return ['skill', { id: 'pr-review-loop' }];
      if (results.length === 3) {
        assert.match(results[2], /# pr-review-loop/u);
        return ['shell', { command: review }];
      }
      assert.equal(results.length, 4);
      passFor(JSON.parse(results[3]), head);
      seen.add('dispatch');
      // The turn ends here: that idle is the one the Stop route reads, and its send-back opens one more request.
      if (delivered.length) {
        seen.add('send-back');
        answer = 'done';
      }
      return;
    },
    reply: () => answer,
    leafSteps: () => seen.size,
    verify() {
      const rows = readFileSync(idles, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
      const idle = verifyIdle(rows, { root: rows[0].sessionID, child, pr: 7, head });
      verifyRetirement({ delivered, child, markers, pr: 7, head,
        files: readdirSync(folder).length, launches, receipts });
      console.log(`OpenCode ${release}: ${idle.results} child results reached the root before the idle the Stop route read,`,
        `the last of them opened the turn the route read the review step from, and its send-back named both briefs of`,
        `${child}, oldest first, retired the superseded one and asked for a fresh child.`);
    },
  };
}

if (isProofEntry(import.meta)) await runSkillProof(prepare, { separateCheckout: true });
