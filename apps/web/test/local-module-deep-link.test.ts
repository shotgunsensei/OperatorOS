import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { middleware } from '../src/middleware';

const local = 'http://127.0.0.1:56946';
const path = '/modules/techdeck/tickets';
const headers = {cookie:'operatoros_session=fixture'};
test('signed-in loopback deep link is passed through to the internal Next route', async () => {
  const response = await middleware(new NextRequest(local+path, {headers}));
  assert.equal(response.headers.get('x-middleware-next'),'1');
  assert.equal(response.headers.get('x-middleware-rewrite'),null);
});
test('anonymous loopback deep link still requires sign-in and retains its destination', async () => {
  const response = await middleware(new NextRequest(local+path));
  assert.equal(response.status,307);
  const target=new URL(response.headers.get('location')!);
  assert.equal(target.pathname,'/login');
  assert.equal(new URL(target.searchParams.get('next')!,local).pathname,path);
});
test('the canonical module host still maps the suffix into the internal module route', async () => {
  const response = await middleware(new NextRequest('https://techdeck.operatoros.net/tickets',{headers}));
  const target=new URL(response.headers.get('x-middleware-rewrite')!);
  assert.equal(target.pathname,path);
});

test('recorded native cross-app receipts reach only the registered exact destination', async () => {
  const id='2202e764-826d-48b7-87e7-86c0f9cc7d35';
  const cases=[
    ['https://techdeck.operatoros.net','/modules/ninjamation/scripts/'+id,'https://scriptops.operatoros.net/scripts/'+id],
    ['https://callcommand-ai.operatoros.net','/modules/techdeck/tickets/'+id,'https://techdeck.operatoros.net/tickets/'+id],
    ['https://callcommand-ai.operatoros.net','/modules/tradeflowkit/leads/'+id,'https://tradeflowkit.operatoros.net/leads/'+id],
    ['https://callcommand-ai.operatoros.net','/modules/pulsedesk/tickets/'+id,'https://pulsedesk.operatoros.net/tickets/'+id],
  ];
  for(const [origin,from,to] of cases){
    const response=await middleware(new NextRequest(origin+from+'?redirect=https://example.invalid',{headers}));
    assert.equal(response.status,307);
    assert.equal(response.headers.get('location'),to);
  }
  const invalid=await middleware(new NextRequest('https://callcommand-ai.operatoros.net/modules/techdeck/tickets/not-a-uuid',{headers}));
  assert.ok(!invalid.headers.get('location')?.startsWith('https://techdeck.operatoros.net'));
});
