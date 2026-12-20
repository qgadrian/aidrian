import { readFileSync } from 'node:fs';

// Load the whole package before installing a transform. A partial build should
// never leave an agent registered without its instructions or restrictions.
export function readCatalog(directory) {
  const manifest = directory ? new URL('agents.generated.json', directory) : new URL('agents.generated.json', import.meta.url);
  const metadata = JSON.parse(readFileSync(manifest, 'utf8'));
  return Object.fromEntries(Object.entries(metadata).map(([id, fields]) => {
    if (!/^aidrian-[a-z0-9-]+$/u.test(id) || fields.mode !== 'subagent' || !Array.isArray(fields.permissions)) {
      throw new Error('Invalid generated agent metadata');
    }
    const markdown = readFileSync(new URL(`agents/${id}.md`, manifest), 'utf8');
    const end = markdown.indexOf('\n---\n');
    const system = markdown.slice(end + 5).trim();
    if (!markdown.startsWith('---\n') || end < 4 || !system) throw new Error(`Missing instructions for ${id}`);
    return [id, { ...fields, system }];
  }));
}

export function registerAgents(ctx, configured, catalog = readCatalog()) {
  return ctx.agent.transform(editor => {
    for (const [id, definition] of Object.entries(catalog)) {
      if (Object.hasOwn(configured, id) || editor.get(id)) continue;
      editor.update(id, target => {
        const { permissions, ...fields } = structuredClone(definition);
        Object.assign(target, fields);
        // Keep native defaults first. The last matching permission wins.
        target.permissions = [...target.permissions, ...permissions];
      });
    }
  });
}
