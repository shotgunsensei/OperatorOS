import assert from 'node:assert/strict';
import test from 'node:test';
import {setupOrderView,setupLookupKey} from '../src/lib/callcommand-setup-order-view.js';
const id='44444444-4444-4444-8444-444444444444',tenant='tenant-a';
const raw={id,tenant_id:tenant,phone_e164:'+19105550101',number_type:'local',profile_id:'profile',flow_id:'flow',channel_id:null,
 status:'selected',monthly_amount_cents:0,idempotency_key:'setup:exact-key',last_error_code:null,expires_at:new Date('2027-01-01'),provider_order_exists:false,selection_expired:false,billing_response:{secret:'never'},provider_account_sid:'never'};
test('actual database setup projection contains exact identity and selection key required by the guided UI',()=>{
 const view=setupOrderView(raw,tenant);
 assert.ok(view);
 assert.deepEqual(view,{id,tenantId:tenant,phone:raw.phone_e164,numberType:'local',profileId:'profile',flowId:'flow',channelId:null,
  status:'selected',monthlyAmountCents:0,idempotencyKey:'setup:exact-key',lastErrorCode:null,expiresAt:raw.expires_at,providerOrderExists:false,selectionExpired:false});
 assert.equal(setupOrderView({...raw,provider_order_exists:true,selection_expired:true},tenant)?.providerOrderExists,true);
 assert.equal(setupOrderView({...raw,provider_order_exists:true,selection_expired:true},tenant)?.selectionExpired,true);
 assert.equal(setupOrderView({...raw,provider_order_exists:undefined,selection_expired:undefined},tenant)?.providerOrderExists,null);
 assert.equal(setupOrderView(undefined,tenant),null);
 for(const patch of [{tenant_id:'other'},{idempotency_key:undefined},{phone_e164:'invalid'},{status:'canceled'},{monthly_amount_cents:-1}])
  assert.throws(()=>setupOrderView({...raw,...patch},tenant));
});

import {readFileSync} from 'node:fs';
import {readSavedSetup,exactSetupOrder} from '../../web/src/components/module-shells/callcommand-exact-setup.ts';
test('real route selects and returns the identity the browser requires, rather than generic camel masking',()=>{
 const route=readFileSync(new URL('../src/routes/callcommand-commercial-routes.ts',import.meta.url),'utf8');
 const block=route.slice(route.indexOf('app.get(`${base}/commercial/setup`'),route.indexOf('app.post(`${base}/commercial/setup/orders`'));
 assert.match(block,/SELECT s\.id,s\.tenant_id,s\.phone_e164,[^\n]+\n\s*s\.monthly_amount_cents,s\.idempotency_key/);
 assert.match(block,/setupOrderView\(order,tenant\(request\)\)/);
 assert.equal((block.match(/AS provider_order_exists/g)||[]).length,2);
 assert.equal((block.match(/s\.expires_at\s*<=\s*NOW\(\) AS selection_expired/g)||[]).length,2);
 const order=setupOrderView(raw,tenant);
 assert.ok(order);
 assert.deepEqual(readSavedSetup({order},tenant),order);
 assert.equal(exactSetupOrder(order,tenant,id,{tenant,phone:raw.phone_e164,profileId:'profile',flowId:'flow',monthlyAmountCents:0,idempotencyKey:raw.idempotency_key}),true);
});

test('exact setup lookup validates bounded key and is tenant-scoped and read-only',()=>{
 for(const invalid of [undefined,null,'','short',' key-with-space','a'.repeat(161),['setup:exact-key']])assert.equal(setupLookupKey(invalid),null);
 assert.equal(setupLookupKey('setup:exact-key'),'setup:exact-key');
 const route=readFileSync(new URL('../src/routes/callcommand-commercial-routes.ts',import.meta.url),'utf8');
 const start=route.indexOf('app.get(`${base}/commercial/setup/orders/by-key`'),end=route.indexOf('app.post(`${base}/commercial/setup/orders`',start);
 const block=route.slice(start,end);
 assert.match(block,/preHandler: admins/);
 assert.match(block,/Cache-Control','private, no-store'/);
 assert.match(block,/WHERE s\.tenant_id=\$\{tenant\(request\)\} AND s\.idempotency_key=\$\{key\}/);
 assert.doesNotMatch(block,/\b(?:UPDATE|INSERT|DELETE)\b|numberProvider\(|provisionManagedNumber\(|requestCallCommandNumberBilling\(|activity\(/);
});
