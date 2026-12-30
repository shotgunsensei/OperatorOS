import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { middleware } from '../src/middleware';
import { CALLCOMMAND_PROVIDER_CALLBACK_HOST as host, CALLCOMMAND_PROVIDER_CALLBACK_PATHS as paths } from '../../../packages/modules/callcommand-provider-callbacks.mjs';

const canonical = `https://${host}`;
const incoming = paths[0];

test('only exact signed provider paths reach the canonical CallCommand ingress without browser SSO', async () => {
  for (const path of paths) {
    const request = new NextRequest(canonical + path + '?call_id=fixture', {method:'POST', headers:{host}});
    const response = await middleware(request);
    assert.equal(response.headers.get('x-middleware-next'), '1', path);
    assert.equal(response.headers.get('location'), null, path);
    assert.equal(response.headers.get('x-middleware-rewrite'), null, path);
  }
  const forwarded = await middleware(new NextRequest('http://127.0.0.1:5000'+incoming, {
    method:'POST',headers:{host:'127.0.0.1:5000','x-forwarded-host':host+', proxy.example','x-forwarded-proto':'https'},
  }));
  assert.equal(forwarded.headers.get('x-middleware-next'),'1');
  const callbackChoice='/v1/modules/callcommand-ai/twilio/voice/transfer-callback-choice';
  assert.ok(paths.includes(callbackChoice));
  assert.equal((await middleware(new NextRequest(canonical+callbackChoice,{headers:{host}}))).status,405);
  assert.equal((await middleware(new NextRequest(canonical+callbackChoice+'/private',{method:'POST',headers:{host}}))).status,307);
  assert.equal((await middleware(new NextRequest('https://techdeck.operatoros.net'+callbackChoice,{method:'POST',headers:{host:'techdeck.operatoros.net','x-forwarded-host':host}}))).status,307);
  const get = await middleware(new NextRequest(canonical+incoming,{headers:{host}}));
  assert.equal(get.status,405); assert.equal(get.headers.get('allow'),'POST');
  for (const path of [incoming+'/private','/v1/modules/callcommand-ai/product/commercial/setup','/v1/modules/callcommand-ai/openai/realtime/incoming']) {
    const response=await middleware(new NextRequest(canonical+path,{method:'POST',headers:{host}}));
    assert.equal(response.status,307,path);assert.equal(new URL(response.headers.get('location')!).hostname,'auth.operatoros.net');
  }
  const foreign=await middleware(new NextRequest(`https://techdeck.operatoros.net${incoming}`,{method:'POST',headers:{host:'techdeck.operatoros.net'}}));
  assert.equal(foreign.status,307);
  const spoofed=await middleware(new NextRequest(`https://techdeck.operatoros.net${incoming}`,{method:'POST',headers:{host:'techdeck.operatoros.net','x-forwarded-host':host}}));
  assert.equal(spoofed.status,307);
});
