import { readFileSync } from 'node:fs';

const policyFile = new URL('../apps/web/public/ninjaremote/privacy.html', import.meta.url);
const policyHost = /^ninjaremote\.operatoros\.net\.?(?::\d+)?$/i;
let policyBytes;

// Replit can carry the public host in the first forwarded entry. A direct
// policy host stays public-only even when a different forwarded value arrives.
export function isNinjaRemotePolicyHost(headers) {
  const forwarded = headers['x-forwarded-host'];
  return (typeof headers.host === 'string' && policyHost.test(headers.host.trim()))
    || (typeof forwarded === 'string' && policyHost.test(forwarded.split(',', 1)[0].trim()));
}

export function serveNinjaRemotePrivacy(request, response) {
  const path = (request.url ?? '/').split('?', 1)[0];
  const head = request.method === 'HEAD';
  const headers = {
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'vary': 'X-Forwarded-Host',
  };
  if (!['/', '/privacy', '/privacy/'].includes(path)) {
    response.writeHead(404, { ...headers, 'content-type': 'text/plain; charset=utf-8' });
    return response.end(head ? undefined : 'Page not found');
  }
  if (!head && request.method !== 'GET') {
    response.writeHead(405, { ...headers, allow: 'GET, HEAD' });
    return response.end();
  }
  if (path !== '/privacy') {
    response.writeHead(308, { ...headers, location: '/privacy' });
    return response.end();
  }

  // One fixed public file per process. Neither request data nor credentials
  // are passed to Next, the API, a filesystem path, or a user session.
  try {
    policyBytes ??= readFileSync(policyFile);
  } catch {
    response.writeHead(503, { ...headers, 'retry-after': '60' });
    return response.end();
  }
  response.writeHead(200, {
    ...headers,
    'cache-control': 'public, max-age=300',
    'content-type': 'text/html; charset=utf-8',
    'content-length': policyBytes.length,
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    'x-frame-options': 'DENY',
  });
  return response.end(head ? undefined : policyBytes);
}
