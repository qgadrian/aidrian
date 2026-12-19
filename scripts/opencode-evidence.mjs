// Build-time only: installed plugins never need a checkout's fixtures.
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { canBlock } from '../plugins/aidrian/lib/hook-result.mjs';
import { standardToolName } from '../plugins/aidrian/lib/hosts/opencode-names.mjs';
import { selectRoutes } from '../plugins/aidrian/opencode/route-select.mjs';
import { admits, GUARDS, HOOKS } from '../plugins/aidrian/opencode/routes.mjs';

function read(name) {
  const file = new URL(`../test/fixtures/hosts/opencode/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(file, 'utf8'));
}

function matches(route, data, verdict) {
  const call = data?.pre;
  if (data?.live !== true || data.script !== route.script || data.verdict !== verdict ||
      typeof data.provenance !== 'string' || !data.provenance.trim() || !call?.opencode?.version ||
      call.hook_event_name !== route.event || !call.session_id) return false;
  if (route.matcher === null) return true;
  const name = standardToolName(call.tool_name, call.opencode.info);
  return call.tool_input && selectRoutes([route], HOOKS, HOOKS[route.event], name).length === 1;
}

export function checkGuards(routes, guards = GUARDS, load = read) {
  const seen = new Set();
  for (const row of guards) {
    const key = `${row.event}/${row.script}`;
    const found = routes.filter((route) => route.event === row.event && route.script === row.script);
    if (seen.has(key) || found.length !== 1 || !canBlock(row.event) || !admits(found[0], [row])) {
      throw new Error(`Unknown, ambiguous or incomplete OpenCode guard: ${key}`);
    }
    seen.add(key);
    const [refusal, control] = ['refusal', 'control'].map((verdict) => {
      const data = load(`${row.fixture}-${verdict}`);
      if (!matches(found[0], data, verdict)) throw new Error(`${key} lacks a live ${verdict} for this route`);
      return data.pre;
    });
    const same = found[0].matcher === null ? isDeepStrictEqual(refusal, control) :
      isDeepStrictEqual([refusal.tool_name, refusal.tool_input, refusal.opencode.info], [control.tool_name, control.tool_input, control.opencode.info]);
    if (refusal.opencode.version !== control.opencode.version || same) {
      throw new Error(`${key} needs two distinct calls on the same OpenCode version`);
    }
  }
}
