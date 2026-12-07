import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createPublicGateway } from './start-unified-runtime.mjs';

const host = 'ninjaremote.operatoros.net';
const expected = readFileSync(new URL('../apps/web/public/ninjaremote/privacy.html', import.meta.url));
const id = 'ninja-privacy-' + randomUUID();
const socketPath = process.platform === 'win32' ? '\\\\.\\pipe\\' + id : join(tmpdir(), id + '.sock');
let ready = false;
const gateway = createPublicGateway({ apiPort: 5001, nextPort: 5002 }, { isReady: () => ready });

before(async () => {
  const listening = once(gateway, 'listening');
  gateway.listen(socketPath);
  await listening;
});
after(() => new Promise(resolve => gateway.close(resolve)));

// Exercise real HTTP parsing, headers and response bodies without requiring an open TCP port.
function request(path, options = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      socketPath, path, agent: false, method: options.method || 'GET',
      headers: { host, ...options.headers },
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.setTimeout(3000, () => req.destroy(new Error('Gateway request timed out')));
    req.on('error', reject);
    req.end();
  });
}

test('GET serves the approved standalone policy without login, even during application startup', async () => {
  const { status, headers, body } = await request('/privacy');
  assert.equal(status, 200);
  assert.equal(headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(Number(headers['content-length']), expected.length);
  assert.deepEqual(body, expected);
  assert.equal(createHash('sha256').update(body).digest('hex'), 'ed3190590c98498561c13d5d44986ad508e68b76853c6e985d25cb5b8d1258a1');
  assert.equal(headers['set-cookie'], undefined);
  assert.equal(headers.location, undefined);
  const html = body.toString('utf8');
  assert.match(html, /<title>NinjaRemote Privacy Policy/);
  assert.match(html, /href="mailto:john@shotgunninjas\.com/);
  assert.equal((html.match(/<article\b[\s\S]*?<\/article>/)?.[0].match(/<section\b/g) ?? []).length, 6);
});

test('HEAD reports the same representation and does not send a response body', async () => {
  const get = await request('/privacy');
  const head = await request('/privacy', { method: 'HEAD' });
  assert.equal(head.status, 200);
  for (const key of ['content-type', 'content-length', 'cache-control', 'content-security-policy']) {
    assert.equal(head.headers[key], get.headers[key]);
  }
  assert.equal(head.body.length, 0);
});

test('Replit forwarded host and normalized direct host serve the same policy', async () => {
  const variants = [
    { host: 'operator-os.replit.app', 'x-forwarded-host': 'NinjaRemote.OperatorOS.Net:443, edge.internal' },
    { host: 'NINJAREMOTE.OPERATOROS.NET.:443' },
    { host, 'x-forwarded-host': 'operatoros.net' },
  ];
  for (const headers of variants) {
    const result = await request('/privacy?source=play', { headers });
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, expected);
    assert.equal(result.headers.vary, 'X-Forwarded-Host');
  }
});

test('root and trailing slash point directly to the canonical policy path', async () => {
  for (const path of ['/', '/?source=play', '/privacy/', '/privacy/?source=play']) {
    for (const method of ['GET', 'HEAD']) {
      const result = await request(path, { method });
      assert.equal(result.status, 308);
      assert.equal(result.headers.location, '/privacy');
      assert.equal(result.body.length, 0);
    }
  }
});

test('the policy endpoint allows only read methods', async () => {
  const result = await request('/privacy', { method: 'POST' });
  assert.equal(result.status, 405);
  assert.equal(result.headers.allow, 'GET, HEAD');
});

test('other paths on this dedicated host stay unavailable', async () => {
  for (const path of ['/login', '/app', '/api/health', '/readyz', '/ws']) {
    const result = await request(path);
    assert.equal(result.status, 404);
    assert.equal(result.headers['set-cookie'], undefined);
  }
});

test('WebSocket requests on the dedicated host receive 404', async () => {
  const result = await request('/ws', { headers: { connection: 'Upgrade', upgrade: 'websocket' } });
  assert.equal(result.status, 404);
});

test('the main domain, other subdomains and similar names keep the original gateway behavior', async () => {
  for (const headers of [
    { host: 'operatoros.net' }, { host: 'lunchbreak.operatoros.net' },
    { host: 'ninjaremote.operatoros.net.example' },
    { host: 'operatoros.net', 'x-forwarded-host': 'operatoros.net, ninjaremote.operatoros.net' },
  ]) {
    const result = await request('/privacy', { headers });
    if (headers.host === 'lunchbreak.operatoros.net') {
      assert.equal(result.status, 404);
    } else {
      assert.equal(result.status, 503);
      assert.equal(result.headers['x-operatoros-runtime-state'], 'starting');
    }
    assert.notDeepEqual(result.body, expected);
  }
});

test('GET still serves the same policy once the application is ready', async () => {
  ready = true;
  try {
    const result = await request('/privacy');
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, expected);
  } finally {
    ready = false;
  }
});
