import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withLocks } from '../../plugins/aidrian/lib/jsonl.mjs';
import { planMessages } from './messages.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const stages = ['initial', 'adding', 'source-frozen', 'syncing', 'review', 'committing', 'committed', 'pushing', 'published'];
const keys = entries => entries.map(({ namespace, key }) => JSON.stringify([namespace, key])).sort();

// Each operation writes intent before its first side effect. A missing result
// requires reconciliation by the operator, even if a hook appeared to fail.
export function advance(dir, spec, action, data, ops) {
  const file = stage => join(dir, `${stage}.json`);
  return withLocks([file('initial')], () => {
    const binding = hash(spec);
    let state = { stage: 'initial', binding };
    for (const stage of stages.slice(1)) {
      if (!existsSync(file(stage))) break;
      state = JSON.parse(readFileSync(file(stage), 'utf8'));
      const { digest, ...body } = state;
      if (state.binding !== binding || state.stage !== stage || hash(body) !== digest) {
        throw new Error('Changed assignment or receipt');
      }
    }
    function record(stage, details = {}) {
      const receipt = { stage, binding, ...details };
      receipt.digest = hash(receipt);
      writeFileSync(file(stage), JSON.stringify(receipt), { flag: 'wx', mode: 0o600, flush: true });
      return receipt;
    }
    if (action === 'status') return state;
    const expected = { initial: 'new-key', 'source-frozen': 'sync', review: 'commit', committed: 'push' };
    if (expected[state.stage] !== action || !action) throw new Error(`Stopped at ${state.stage}`);
    if (action === 'commit' || action === 'push') {
      if (data !== state.digest) throw new Error('Approval does not match the current receipt');
      const publication = { ...spec, tree: state.tree, remoteHead: state.remoteHead };
      if (action === 'commit') {
        record('committing');
        const commit = ops.commitReviewed(publication);
        return record('committed', { tree: state.tree, remoteHead: state.remoteHead, commit });
      }
      record('pushing');
      ops.pushReviewed({ ...publication, commit: state.commit });
      return record('published', { commit: state.commit });
    }
    if (data.phase !== action || !Array.isArray(data.entries) || !data.entries.length) {
      throw new Error('Expected a nonempty proposal for the current phase');
    }
    const files = ops.inspectWorkspace(spec);
    const changes = planMessages({ ...spec, phase: action, files, entries: data.entries });
    const requested = keys(data.entries);
    if (action === 'new-key') {
      if (!ops.clean(spec)) throw new Error('Start from a clean checkout');
      // Dry-run the same additions against every target before freezing source.
      const entries = data.entries.map(({ namespace, key, values }) => ({
        namespace, key, values: Object.fromEntries(spec.targets.map(id => [id, values[spec.source]])),
      }));
      planMessages({ ...spec, phase: 'sync', files: new Map([...files, ...changes]), entries });
      record('adding');
      ops.runChecks(spec, 'baseline');
      ops.applyMessages(spec, files, changes);
      return record('source-frozen', { snapshot: ops.snapshot(spec), keys: requested });
    }
    if (state.snapshot !== ops.snapshot(spec) || hash(requested) !== hash(state.keys)) {
      throw new Error('Changed workspace or different translation keys');
    }
    record('syncing');
    ops.applyMessages(spec, files, changes);
    ops.runChecks(spec, 'final');
    const { tree, remoteHead } = ops.reviewTree(spec);
    return record('review', { tree, remoteHead });
  });
}
