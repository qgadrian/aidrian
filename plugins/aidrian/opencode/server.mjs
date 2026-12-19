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
    await context.skill.transform((editor) => {
      // Only verified workflows. Extra frontmatter (including invocation restrictions) needs host support first.
      for (const id of ['knowledge', 'adr-writer', 'lesson', 'harness-health']) {
        try {
          if (editor.get(id)) continue;
          const path = fileURLToPath(new URL(`../skills/${id}/SKILL.md`, import.meta.url));
          const source = readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
          const match = /^---\nname: ([\w-]+)\ndescription: ([^\n]+)\n---\n+([\s\S]+)$/u.exec(source);
          if (!match || match[1] !== id) continue;
          editor.add({ id, name: id, description: match[2], path, content: match[3] });
        } catch {
          // One unavailable skill must not hide the rest, even when the host reapplies the transform later.
        }
      }
    });
  } catch {
    // Skill discovery must never disable the hooks already registered.
  }
}

export default { id: 'aidrian', setup: install };
