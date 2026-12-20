export function claudeMcpServer({ command, env, url, headers }) {
  const expand = (value) => value.replaceAll(/\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g, '${$1}');
  const variables = (entries) => Object.fromEntries(Object.entries(entries).map(([key, value]) => [key, expand(value)]));
  if (command) {
    const [executable, ...args] = command.map(expand);
    return { type: 'stdio', command: executable, args, ...(env && { env: variables(env) }) };
  }
  return { type: 'http', url: expand(url), ...(headers && { headers: variables(headers) }) };
}

export function comparableClaudeMcp(server) {
  if (!server || typeof server !== 'object' || Array.isArray(server)) return server;
  const { type = 'stdio', ...rest } = server;
  if (type === 'stdio') return { type, args: [], ...rest };
  return { type: type === 'streamable-http' ? 'http' : type, ...rest };
}
