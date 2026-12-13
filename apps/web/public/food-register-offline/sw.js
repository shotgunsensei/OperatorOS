'use strict';

// Scope is intentionally smaller than Workspace. Only immutable, public
// files are fetched, without cookies; never capture an authenticated
// response, a page under /app, a query-bearing URL, or an API.
const VERSION = '4';
const ROOT = new URL('/food-register-offline/', self.location.origin);
const CACHE = 'operatoros-food-register-offline-shell-v' + VERSION;
const pins = new Map([
  [new URL('index.html', ROOT).href, ['text/html', 1154, '3d7b6a659b75a3171a84147b41f6445919bd3daab7fea032bf9d38513b07c27d']],
  [new URL('register.css', ROOT).href, ['text/css', 1443, 'f619104b0839e7904bf4b5957c0f3ebc15fe86d060cefada21073cf5d2c285bb']],
  [new URL('register.js', ROOT).href, ['javascript', 2629, '5ce457d096d1d4430675cb8a8e56936ce254d39d479ffba7115628de5a384db6']],
  [new URL('pilot.js', ROOT).href, ['javascript', 476558, 'faef47651c21b986326e9e140ccb576d966c74ee290db7b35604e32e6cbdb2d6']],
]);
const index = new URL('index.html',ROOT).href;
const exactScope = () => self.registration.scope === ROOT.href;
const hex = (bytes) => [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2,'0')).join('');

async function verifiedBytes(response, pin) {
  if (!response?.ok || response.redirected || response.status !== 200) return null;
  const type = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() ?? '';
  if (pin[0] === 'javascript' ? !['text/javascript','application/javascript'].includes(type) : type !== pin[0]) return null;
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength !== pin[1]) return null;
  if (hex(await crypto.subtle.digest('SHA-256',bytes)) !== pin[2]) return null;
  return {bytes,type};
}

function safelyServe(asset) {
  const headers = {
    'Content-Type':asset.type+'; charset=utf-8',
    'X-Content-Type-Options':'nosniff',
    'Referrer-Policy':'no-referrer',
    'X-Frame-Options':'DENY',
    'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; worker-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  };
  return new Response(asset.bytes,{status:200,headers});
}

async function ready() {
  if (!exactScope() || !await caches.has(CACHE)) return false;
  const cache = await caches.open(CACHE);
  for (const [url,pin] of pins) if (!await verifiedBytes(await cache.match(url),pin)) return false;
  return true;
}

async function prepare() {
  if (!exactScope()) throw new Error('Offline screen scope does not match');
  if (await ready()) return;
  const validated = await Promise.all([...pins].map(async ([url,pin])=>{
    const response = await fetch(url,{cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'});
    const asset = response.url === url ? await verifiedBytes(response,pin) : null;
    if (!asset) throw new Error('Offline screen asset did not match its release');
    return [url,asset];
  }));
  const cache = await caches.open(CACHE);
  try {
    for (const [url,asset] of validated) await cache.put(url,safelyServe(asset));
    if (!await ready()) throw new Error('Offline screen cache is incomplete');
  } catch (error) {
    // This version was not usable before preparation. Never evict a previous
    // version or supersede an active cashier tab with skipWaiting.
    await caches.delete(CACHE);
    throw error;
  }
}

self.addEventListener('install',event=>event.waitUntil(prepare()));
self.addEventListener('activate',event=>event.waitUntil((async ()=>{
  if (!await ready()) throw new Error('Offline screen cache is not verified');
  await self.clients.claim();
})()));

self.addEventListener('fetch',event=>{
  const req=event.request;
  if (!exactScope() || req.method!=='GET') return;
  const pin=pins.get(req.url);
  if (!pin || (req.mode === 'navigate' && req.url !== index)) return;
  event.respondWith((async ()=>{
    const cache=await caches.open(CACHE);
    const valid=await verifiedBytes(await cache.match(req.url),pin);
    if (valid) return safelyServe(valid);
    // Network may recover a verified file for display; it cannot advertise
    // offline readiness while the original cache is incomplete.
    const fresh=await fetch(req.url,{cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'});
    const asset=fresh.url===req.url?await verifiedBytes(fresh,pin):null;
    return asset?safelyServe(asset):Response.error();
  })());
});

self.addEventListener('message',event=>{
  const port=event.ports[0];
  if (!port || event.source?.url!==index || event.data?.type!=='verify-food-register-shell') return;
  event.waitUntil((async ()=>{
    let verified=false;
    try { verified=event.data.version===VERSION&&await ready(); } catch { /* fail closed */ }
    port.postMessage({version:VERSION,verified});
  })());
});
