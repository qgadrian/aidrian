import { sources, specialist } from './opencode-specialist-source.mjs';

try {
  const [project, ...ids] = process.argv.slice(2);
  if (!ids.length || new Set(ids).size !== ids.length) throw new Error('Specify a project and distinct agent IDs.');
  const folder = sources(project);
  const agents = Object.fromEntries(ids.map(id => {
    const { definition, warnings } = specialist(folder, id);
    if (warnings.length) console.error(`${id}: ${warnings.join('; ')}`);
    return [id, definition];
  }));
  console.error('Review permissions before installation: agent ask rules can override global denials.');
  console.log(JSON.stringify({ agents }, null, 2));
} catch (error) {
  const message = error.code ? 'Cannot read project agent sources' : error.message;
  console.error(message);
  process.exitCode = 1;
}
