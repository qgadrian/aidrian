// The Code Mode proof's verifier (scripts/opencode-codemode-proof.mjs), held to the run it recorded on OpenCode 2.7.0:
// it accepts that run, and rejects each shape the bridge gave before the wrapper was read as one, or a guard that a
// code-mode call slipped past.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { verify } from '../scripts/opencode-codemode-proof.mjs';

const recorded = JSON.parse(readFileSync(new URL('./fixtures/opencode-codemode-proof.json', import.meta.url), 'utf8'));
const run = () => structuredClone(recorded);

test('the recorded run: the wrapper ran no route, the tracker guard refused the first write and allowed the rest, and an unidentified tool was refused', () => {
  assert.equal(verify(run()), '2.7.0');
});

test('the verifier rejects the wrapper refused, a code-mode call refused unjudged, a write that reached the server, and a lost refusal', () => {
  const unknown = { step: 'refuse', status: 'unknown' };
  const changes = {
    'the wrapper refused as unknown': (r) => { r.trace.splice(3, 1, unknown); },
    'a code-mode call refused before any guard ran': (r) => { r.trace.splice(4, 3, { step: 'refuse', status: 'codemode' }); },
    'the first write reached the server': (r) => { r.received.unshift(['save_issue', 'first']); },
    'the tracker guard allowed the first write': (r) => { r.trace[5].status = 0; r.trace[6] = { step: 'run', script: 'hook-tracker-post.mjs', status: 0 }; },
    'the program never read the refusal': (r) => { r.results[0].content = JSON.stringify(['inert-probe-complete', { workspace: 'probe' }, 'inert-probe-complete']); },
    'an inner call out of code mode': (r) => { r.events[1].codemode = false; },
    'an inner call without its own arguments': (r) => { r.events[3].title = null; },
    'no wrapper call at all': (r) => { r.events.shift(); },
    'the unidentified tool ran': (r) => { r.trace.splice(r.trace.findIndex((row) => row.status === 'unknown'), 1); },
    'the program never read the unidentified tool`s refusal': (r) => { r.results[0].content = r.results[0].content.replace(/"unknown":"[^"]*"/u, '"unknown":"x"'); },
  };
  for (const [name, change] of Object.entries(changes)) {
    const changed = run();
    change(changed);
    assert.throws(() => verify(changed), name);
  }
});
