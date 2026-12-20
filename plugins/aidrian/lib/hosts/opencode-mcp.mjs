export function opencodeMcpServers(config) {
  const { timeout, servers, ...legacy } = config?.mcp ?? {};
  return { ...legacy, ...servers };
}

export function opencodeMcpServer({ command, env, url, headers, auth }) {
  if (command) return { type: 'local', command, ...(env && { environment: env }) };
  return { type: 'remote', url, ...(headers && { headers }), ...(auth === 'headers' && { oauth: false }) };
}

export function comparableOpencodeMcp(server) {
  if (!server || typeof server !== 'object' || Array.isArray(server)) return server;
  const { enabled, disabled, ...rest } = server;
  return disabled === true || enabled === false ? { ...rest, disabled: true } : rest;
}
