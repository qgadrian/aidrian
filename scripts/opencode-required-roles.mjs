// The roles a skill's own delivered body names, and whether a host offers them. Read by the installed catalog proof,
// which checks them in the turn a step reaches for one, and by the readiness check, which reports the absent ones.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const plugin = path.resolve(import.meta.dirname, '../plugins/aidrian');
const read = file => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');

// What OpenCode receives for a skill: the replacement body where one exists, else the shared steps. Found by the
// skill's own file name rather than through the installer's map, so a reader of this stays independent of it.
// A skill the plugin does not ship, such as a project's own, has no body here: the answer is null, never an empty one.
export function deliveredBody(id) {
  const shared = path.join(plugin, 'skills', id, 'SKILL.md');
  if (!/^[\w-]+$/u.test(id) || !existsSync(shared)) return null;
  const replaced = path.join(plugin, 'opencode/skill-bodies', `${id}.md`);
  if (existsSync(replaced)) return read(replaced).trimEnd();
  const source = read(shared);
  return source.slice(source.indexOf('\n---\n\n') + 6).trimEnd();
}

// A plugin agent this body names, by the host's own ID. The plugin writes an agent as `code-reviewer`, `aidrian:code-reviewer`
// or `aidrian-code-reviewer`; the catalog decides which of those names is a role, so no name outside it is read as one.
// A name an installed skill shares with a role, such as `planning-agent`, counts here too: the clause this answers is
// whether the role exists, and a body naming the skill names the role's name as well.
export function requiredRoles(body, catalog) {
  const ids = Object.keys(catalog).filter(id => /^aidrian-[a-z0-9-]+$/u.test(id));
  return ids.filter(id => {
    const name = id.slice('aidrian-'.length);
    return new RegExp(`\`(?:aidrian[:-])?${name}\``, 'u').test(body);
  }).sort();
}

// Which of `ids` the host offers for dispatch, read from the `subagent` tool of one request: its description names each
// agent the session may dispatch. A caller passes the host's own agents too, as the control that this read still works.
export function offeredRoles(tools, ids) {
  const tool = (tools ?? []).find(entry => entry?.function?.name === 'subagent');
  if (!tool) return null;
  const text = JSON.stringify(tool.function);
  return ids.filter(id => new RegExp(`(?<![\\w-])${id}(?![\\w-])`, 'u').test(text));
}
