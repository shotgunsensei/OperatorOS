import type { FastifyInstance } from 'fastify';
import type { IncomingMessage } from 'node:http';

/** @fastify/websocket 11.3.0's test-only injectWS builds a synthetic request
 * with numeric 13. ws 8.23.4 deliberately requires exact wire strings.
 * Normalize only that synthetic value, never real traffic or malformed keys;
 * leave the production handshake and ws validation unchanged. */
export async function wireInjectWS(
  app: FastifyInstance,
  ...args: Parameters<FastifyInstance['injectWS']>
): ReturnType<FastifyInstance['injectWS']> {
  const path = args[0] ?? '/';
  const wireVersion = (request: IncomingMessage) => {
    if (request.url === path && (request.headers['sec-websocket-version'] as unknown) === 13) {
      request.headers['sec-websocket-version'] = '13';
    }
  };
  app.server.prependOnceListener('upgrade', wireVersion);
  try { return await app.injectWS(...args); }
  finally { app.server.removeListener('upgrade', wireVersion); }
}
