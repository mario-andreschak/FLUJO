import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';

/**
 * Report every request FLUJO sends over a server's connection.
 *
 * Use of a server is not only tool calls under a lease: listing, reading
 * resources and skills, and polling a remote task all talk to the server too.
 * Each of those restarts the idle clock, so the idle sweep closes only a
 * server nothing talked to. Pings are liveness checks, not use, and
 * notifications are not requests.
 */
export function observeHostRequests(transport: Transport, onRequest: () => void): void {
  if (typeof transport.send !== 'function') return;
  const send = transport.send.bind(transport);
  transport.send = (message, options) => {
    if (isUseRequest(message)) onRequest();
    return send(message, options);
  };
}

function isUseRequest(message: unknown): boolean {
  if (!message || typeof message !== 'object') return false;
  const { method, id } = message as { method?: unknown; id?: unknown };
  return typeof method === 'string' && id !== undefined && method !== 'ping';
}
