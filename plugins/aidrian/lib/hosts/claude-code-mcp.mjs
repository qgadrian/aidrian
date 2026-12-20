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

export function importClaudeMcpServer(server) {
  const definition = comparableClaudeMcp(server);
  if (!definition || typeof definition !== 'object' || Array.isArray(definition)) return undefined;
  const { type, command, args, env, url, headers, ...other } = definition;
  const portable = (value) => typeof value === 'string'
    && !/\{(?:env|file):|\$\{(?![A-Za-z_][A-Za-z0-9_]*\})/.test(value);
  const expand = (value) => value.replaceAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, '{env:$1}');
  const map = (entries) => entries && Object.fromEntries(Object.entries(entries).map(([key, value]) => [key, expand(value)]));
  const portableMap = (entries) => entries === undefined || (entries !== null && typeof entries === 'object'
    && !Array.isArray(entries) && Object.values(entries).every(portable));
  if (Object.keys(other).length) return undefined;
  if (type === 'stdio' && !Object.hasOwn(definition, 'url') && !Object.hasOwn(definition, 'headers')) {
    if (!command || !portable(command) || !Array.isArray(args) || !args.every(portable) || !portableMap(env)) return undefined;
    return { command: [command, ...args].map(expand), ...(env && { env: map(env) }) };
  }
  if (type === 'http' && !['command', 'args', 'env'].some((key) => Object.hasOwn(definition, key))) {
    if (!portable(url) || !portableMap(headers)) return undefined;
    return { url: expand(url), ...(headers && { headers: map(headers) }) };
  }
  return undefined;
}
