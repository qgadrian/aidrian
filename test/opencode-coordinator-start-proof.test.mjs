import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { verify } from '../scripts/opencode-coordinator-start-proof.mjs';

function fixture(agent) {
  const root = (id, name) => ({
    id, agent: name, model: { providerID: 'localprobe', id: 'probe', variant: 'default' }, messages: 0,
  });
  const before = { route: { type: 'session', sessionID: 'ses_old' }, sessions: [root('ses_old', agent)] };
  const launched = {
    route: { type: 'session', sessionID: 'ses_new' },
    sessions: [root('ses_old', agent), root('ses_new', 'aidrian-coordinator')],
  };
  return [before, structuredClone(before), launched, { ...structuredClone(launched), route: { ...before.route } }];
}

for (const agent of ['build', 'plan']) {
  test(`${agent}: only confirmation adds a root and neither session receives a prompt`, () => {
    verify(agent, fixture(agent), 0);
    assert.throws(() => verify(agent, fixture(agent), 1), assert.AssertionError);
    for (const change of [
      rows => rows[1].sessions.push(rows[2].sessions[1]),
      rows => rows[2].sessions.push(rows[2].sessions[0]),
      rows => { rows[2].route.sessionID = 'ses_old'; },
      rows => { rows[2].sessions[1].id = 'ses_other'; },
      rows => { rows[2].sessions[1].agent = agent; },
      rows => { rows[2].sessions[1].model.id = 'other'; },
      rows => { rows[2].sessions[1].messages++; },
      rows => { rows[3].route.sessionID = 'ses_new'; },
      rows => { rows[3].sessions[0].agent = 'aidrian-coordinator'; },
      rows => { rows[3].sessions[0].model.variant = 'high'; },
      rows => { rows[3].sessions[0].messages++; },
      rows => { rows[3].sessions[1].messages++; },
      rows => rows[3].sessions.pop(),
    ]) {
      const rows = fixture(agent);
      change(rows);
      assert.throws(() => verify(agent, rows, 0), assert.AssertionError, change.toString());
    }
  });
}
