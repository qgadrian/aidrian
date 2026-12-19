// The server entry OpenCode loads from this package: its plugin object, `{ id, setup }`. It imports nothing from
// OpenCode's plugin package, whose `define` returns its argument as it is. Its setup hands the bridge OpenCode's context
// alone, so an argument a later OpenCode adds never reaches the bridge's test seams.

import { setup } from './bridge.mjs';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

async function install(context) {
  await setup(context);
  if (typeof context?.skill?.transform !== 'function') return;
  try {
    // Only the read-only knowledge skill is supported. Preserve an existing definition with the same id.
    const path = fileURLToPath(new URL('../skills/knowledge/SKILL.md', import.meta.url));
    const source = readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
    const match = /^---\nname: knowledge\ndescription: ([^\n]+)\n---\n+([\s\S]+)$/u.exec(source);
    if (!match) return;
    await context.skill.transform((editor) => {
      if (!editor.get('knowledge')) editor.add({ id: 'knowledge', name: 'knowledge', description: match[1], path, content: match[2] });
    });
  } catch {
    // Skill discovery must never disable the hooks already registered.
  }
}

export default { id: 'aidrian', setup: install };
