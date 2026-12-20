import { install } from './install.mjs';

export function createEmbeddedPlugin(listMessages) {
  if (typeof listMessages !== 'function') throw new TypeError('Expected a message list function');
  const client = { message: {
    list({ sessionID, limit, order, cursor }, { signal }) {
      const page = cursor === undefined ? { order } : { cursor };
      return listMessages({ sessionID, limit, ...page }, { signal });
    },
  } };
  return { id: 'aidrian', setup: context => install(context, client) };
}
