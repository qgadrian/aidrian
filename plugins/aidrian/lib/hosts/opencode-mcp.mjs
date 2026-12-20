export function opencodeMcpServers(config) {
  const { timeout, servers, ...legacy } = config?.mcp ?? {};
  return { ...legacy, ...servers };
}

export function opencodeMcpServer({ command, env, url, headers, auth, opencodeDisabled, opencodeOAuth }) {
  const server = command
    ? { type: 'local', command, ...(env && { environment: env }) }
    : { type: 'remote', url, ...(headers && { headers }), ...(auth === 'headers' && { oauth: false }) };
  if (opencodeDisabled) server.disabled = true;
  if (opencodeOAuth) server.oauth = opencodeOAuth;
  return server;
}

export function comparableOpencodeMcp(server) {
  if (!server || typeof server !== 'object' || Array.isArray(server)) return server;
  const { enabled, disabled, ...rest } = server;
  return disabled === true || enabled === false ? { ...rest, disabled: true } : rest;
}
