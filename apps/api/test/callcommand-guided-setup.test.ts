import './_billing-webhook-env.js';
process.env.SESSION_SECRET ||= 'callcommand-guided-setup-test-secret';
process.env.NODE_ENV = 'test'; process.env.APP_ENV = 'test';
process.env.TWILIO_ACCOUNT_SID = `AC${'1'.repeat(32)}`;
process.env.TWILIO_AUTH_TOKEN = 'callcommand-guided-setup-test-token';
process.env.TWILIO_FROM_NUMBER = '+15550109999';
process.env.TWILIO_PUBLIC_BASE_URL = 'https://callcommand-ai.operatoros.net';
process.env.OPENAI_API_KEY = 'sk-callcommand-guided-setup-test';
process.env.OPENAI_PROJECT_ID = 'proj_CallCommandGuidedSetup';
process.env.OPENAI_WEBHOOK_SECRET = 'whsec_callcommand_guided_setup_test';
process.env.CALLCOMMAND_SIP_ROUTE_SECRET = 'callcommand-guided-setup-test-route-secret';
process.env.CALLCOMMAND_REALTIME_MODEL = 'gpt-realtime-2.1-mini';
process.env.STRIPE_PRICE_CALLCOMMAND_ADDITIONAL_LOCAL_NUMBER_MONTHLY = 'price_cc_local_test';
process.env.STRIPE_PRICE_CALLCOMMAND_TOLL_FREE_NUMBER_MONTHLY = 'price_cc_tollfree_test';

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { eq, sql } from 'drizzle-orm';
import { db } from '../src/db.js';
import { modules, planModules, tenantModules, tenantUsers } from '../src/schema.js';
import { signToken } from '../src/lib/auth.js';
import { __setStripeTestOverrides, classifyWebhookEvent } from '../src/lib/billing-service.js';
import { processCallCommandNumberWebhookEvent, requestCallCommandNumberBilling } from '../src/lib/callcommand-number-billing.js';
import { CallCommandNumberProviderError, MockCallCommandNumberProvider } from '../src/lib/callcommand-number-provider.js';
import { __setCallCommandNumberProviderForTests, registerCallCommandCommercialRoutes } from '../src/routes/callcommand-commercial-routes.js';
import { cleanupModule, cleanupUser, createTestUser, createTestModule, ensureSchemaReady } from './_setup.js';

type Row = Record<string, any>;
let owner: Awaited<ReturnType<typeof createTestUser>>;
let other: Awaited<ReturnType<typeof createTestUser>>;
let app: ReturnType<typeof Fastify>;
let assignment: Row;
let createdModuleId: string | undefined;
let firstOrder = '';
let secondOrder = '';
let firstChannel = '';
let checkoutCount = 0;
let mockProvider: MockCallCommandNumberProvider;
const stripeUpdates: Row[] = [];
let paidQuantity = 1;
let priceMismatch = false;
let upgradePending = false;
const metadata = () => ({ type:'feature_addon',feature:'managed_phone_numbers',tenant_id:owner.currentTenantId,requested_billable_local_quantity:'999' });
const stripe = {
  prices: { retrieve: async (id: string) => ({ id, active:true,livemode:false,type:'recurring',billing_scheme:'per_unit',currency:'usd',unit_amount:priceMismatch ? 999 : id.includes('tollfree') ? 800 : 500,recurring:{interval:'month',interval_count:1,usage_type:'licensed'} }) },
  customers: { create: async () => ({ id:'cus_cc_setup_test' }) },
  checkout: { sessions: { create: async () => { checkoutCount++; return { id:'cs_cc_setup_test',url:'https://checkout.stripe.com/c/pay/cc_setup_test' }; } } },
  subscriptions: {
    update: async (_id: string, params: Row) => { stripeUpdates.push(params); if (params.payment_behavior === 'pending_if_incomplete') assert.deepEqual(Object.keys(params).sort(), ['expand','items','payment_behavior','proration_behavior']); return {}; },
    retrieve: async () => ({ id:'sub_cc_setup_test',status:'active',customer:'cus_cc_setup_test',metadata:metadata(),latest_invoice:{id:'in_cc_setup_test',status:upgradePending ? 'open' : 'paid'},pending_update:upgradePending ? {} : null,
      items:{data:[{id:'si_cc_local_test',price:{id:'price_cc_local_test'},quantity:paidQuantity}]} }),
  },
};
const base = '/v1/modules/callcommand-ai/product/commercial';
function headers(user = owner) { return { authorization:`Bearer ${signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'})}`, 'x-tenant-id':user.currentTenantId }; }
async function post(path: string, payload: Row = {}, user = owner) { return app.inject({method:'POST',url:`${base}${path}`,headers:headers(user),payload}); }
async function getOrder() { return (await app.inject({method:'GET',url:`${base}/setup`,headers:headers()})).json().order; }
const selection = (phone: string, cents: number, key: string) => ({phone,profileId:assignment.profileId,flowId:assignment.flowId,monthlyAmountCents:cents,confirmMonthlyCharge:true,idempotencyKey:key});

before(async () => {
  await ensureSchemaReady(); owner = await createTestUser(); other = await createTestUser();
  const [existing] = await db.select().from(modules).where(eq(modules.slug,'callcommand-ai')).limit(1);
  const module = existing || await createTestModule('callcommand-ai');
  if (!existing) createdModuleId = module.id;
  for (const user of [owner,other]) await db.insert(tenantModules).values({tenantId:user.currentTenantId,moduleId:module.id,status:'enabled',source:'admin',allowAllMembers:true});
  __setStripeTestOverrides({enabled:true,client:stripe});
  mockProvider = new MockCallCommandNumberProvider(['+19105550601','+19105550602','+19105550603','+19105550604'].map(phoneNumber => ({
    provider:'twilio',phoneNumber,friendlyName:phoneNumber,isoCountry:'US',locality:'Fayetteville',region:'NC',postalCode:'28301',numberType:'local',addressRequirement:'none',
    capabilities:{voice:true,sms:false,mms:false,fax:false},cost:{pricingModel:'provider_usage_based',currency:null,monthlyAmount:null,usageAmount:null,quoteRequired:true},
  })));
  __setCallCommandNumberProviderForTests(mockProvider);
  app = Fastify(); await app.register(cookie); await registerCallCommandCommercialRoutes(app); await app.ready();
});
after(async () => {
  await app?.close(); __setStripeTestOverrides(null); __setCallCommandNumberProviderForTests(null);
  for (const user of [owner,other].filter(Boolean)) {
    for (const table of ['callcommand_setup_orders','callcommand_number_reconciliation_issues','callcommand_number_orders','callcommand_number_billing_entitlements','callcommand_channels',
      'callcommand_tenant_runtime_settings','callcommand_telephony_accounts','shared_secret_references','callcommand_flow_versions','callcommand_flows','callcommand_profiles','shared_activity_events','shared_idempotency_keys']) {
      await db.execute(sql.raw(`DELETE FROM ${table} WHERE tenant_id='${user.currentTenantId}'`));
    }
    await db.delete(tenantModules).where(eq(tenantModules.tenantId,user.currentTenantId)); await cleanupUser(user.id);
  }
  if (createdModuleId) {
    await db.delete(planModules).where(eq(planModules.moduleId,createdModuleId));
    await cleanupModule(createdModuleId);
    assert.equal((await db.select().from(modules).where(eq(modules.id,createdModuleId))).length, 0,
      'guided setup must not leave its synthetic module or plan mappings in the shared test catalog');
  }
});

test('onboarding rejects missing business information and browser authority fields', async () => {
  assert.equal((await post('/setup/receptionist',{})).statusCode,400);
  assert.equal((await post('/setup/receptionist',{tenantId:other.currentTenantId})).statusCode,400);
});
test('one save prepares a persistent business receptionist and actionable published workflow; retry reuses both', async () => {
  const payload = { businessName:'Synthetic Garage',businessDescription:'Repair shop. Open weekdays 9 to 5.' };
  const saved = await post('/setup/receptionist',payload); assert.equal(saved.statusCode,200,saved.body); assignment = saved.json();
  const retry = (await post('/setup/receptionist',payload)).json(); assert.equal(retry.profileId,assignment.profileId); assert.equal(retry.flowId,assignment.flowId);
  const flow = (await db.execute(sql`SELECT graph_json FROM callcommand_flow_versions WHERE tenant_id=${owner.currentTenantId} AND flow_id=${assignment.flowId}`)).rows[0] as Row;
  assert.equal(flow.graph_json.nodes[0].config.actionType,'task');
});
test('tenant boundary rejects a foreign receptionist and an unprivileged administrator operation', async () => {
  const foreign = await post('/setup/receptionist',{businessName:'Other',businessDescription:'Other business',profileId:assignment.profileId},other); assert.equal(foreign.statusCode,404);
  await db.update(tenantUsers).set({role:'member'}).where(eq(tenantUsers.userId,other.id));
  assert.equal((await post('/setup/receptionist',{businessName:'Other',businessDescription:'Other business'},other)).statusCode,403);
});
test('purchase selection rejects changed price, missing consent, and unconfigured AI before buying', async () => {
  assert.equal((await post('/setup/orders',selection('+19105550601',500,'setup-first-test'))).statusCode,409);
  assert.equal((await post('/setup/orders',{...selection('+19105550601',0,'setup-first-test'),confirmMonthlyCharge:false})).statusCode,409);
  const key = process.env.OPENAI_API_KEY; delete process.env.OPENAI_API_KEY;
  assert.equal((await post('/setup/orders',selection('+19105550601',0,'setup-first-test'))).statusCode,409); process.env.OPENAI_API_KEY=key;
});
test('included number selection survives reload, exact replay, and cross-tenant access attempts', async () => {
  const chosen=await post('/setup/orders',selection('+19105550601',0,'setup-first-test')); assert.equal(chosen.statusCode,201,chosen.body); firstOrder=chosen.json().orderId;
  const original=await getOrder();assert.equal(original.phone,'+19105550601');
  assert.equal(original.providerOrderExists,false);assert.equal(original.selectionExpired,false);
  await db.execute(sql`UPDATE callcommand_setup_orders SET expires_at=NOW()-interval '1 minute' WHERE tenant_id=${owner.currentTenantId} AND id=${firstOrder}`);
  const expired=await getOrder();assert.equal(expired.id,firstOrder);assert.equal(expired.selectionExpired,true);assert.equal(expired.providerOrderExists,false);
  const lookup=await app.inject({method:'GET',url:`${base}/setup/orders/by-key?key=setup-first-test`,headers:headers()});
  assert.equal(lookup.statusCode,200);assert.equal(lookup.json().order.selectionExpired,true);assert.equal(lookup.json().order.providerOrderExists,false);
  const expiry=await post(`/setup/orders/${firstOrder}/continue`);assert.equal(expiry.statusCode,409);assert.equal(expiry.json().code,'CALLCOMMAND_SETUP_EXPIRED');
  assert.equal((await getOrder()).providerOrderExists,false);
  // Restore the original synthetic fixture's deadline; the next case separately
  // exercises the exact same native selection through the mock provider.
  await db.execute(sql`UPDATE callcommand_setup_orders SET expires_at=${new Date(original.expiresAt)} WHERE tenant_id=${owner.currentTenantId} AND id=${firstOrder}`);
  assert.equal((await post('/setup/orders',selection('+19105550601',0,'setup-first-test'))).json().orderId,firstOrder);
  assert.equal((await post('/setup/orders',selection('+19105550602',0,'setup-first-test'))).statusCode,409);
  assert.equal((await post(`/setup/orders/${firstOrder}/continue`,{},other)).statusCode,403);
});
test('included number acquires once and separates phone readiness from AI activation', async () => {
  const response = await post(`/setup/orders/${firstOrder}/continue`); assert.equal(response.statusCode,200,response.body); assert.equal(response.json().state,'ready'); firstChannel=response.json().channelId;
  assert.equal((await post(`/setup/orders/${firstOrder}/continue`)).json().channelId,firstChannel); assert.equal(checkoutCount,0);
  assert.equal((await getOrder()).providerOrderExists,true);
  const runtime=(await db.execute(sql`SELECT realtime_enabled FROM callcommand_tenant_runtime_settings WHERE tenant_id=${owner.currentTenantId}`)).rows[0] as Row|undefined;
  assert.notEqual(runtime?.realtime_enabled,true);
  const channel=(await db.execute(sql`SELECT status,activated_at FROM callcommand_channels WHERE tenant_id=${owner.currentTenantId} AND id=${firstChannel}`)).rows[0] as Row;
  assert.equal(channel.status,'paused');assert.equal(channel.activated_at,null);
});
test('exact line activation succeeds and released or unpaid lines cannot be activated', async () => {
  const activate=() => app.inject({method:'PATCH',url:`${base}/runtime-settings`,headers:headers(),payload:{realtimeEnabled:true,activationChannelId:firstChannel}});
  let response=await activate(); assert.equal(response.statusCode,200,response.body);
  await db.execute(sql`UPDATE callcommand_channels SET lifecycle_state='RELEASE_PENDING' WHERE tenant_id=${owner.currentTenantId} AND id=${firstChannel}`);
  assert.equal((await activate()).statusCode,409);
  assert.equal((await post(`/numbers/${firstChannel}/repair`)).statusCode,404);
  await db.execute(sql`UPDATE callcommand_channels SET lifecycle_state='ACTIVE',billing_status='suspended' WHERE tenant_id=${owner.currentTenantId} AND id=${firstChannel}`);
  assert.equal((await activate()).statusCode,409);
  await db.execute(sql`UPDATE callcommand_channels SET billing_status='included' WHERE tenant_id=${owner.currentTenantId} AND id=${firstChannel}`);
  await db.execute(sql`UPDATE callcommand_setup_orders SET status='attention' WHERE tenant_id=${owner.currentTenantId} AND id=${firstOrder}`);
  assert.equal((await activate()).statusCode,200);
  assert.equal((await getOrder()).status,'ready');
  const selected=(await db.execute(sql`SELECT c.version AS channel_version,p.version AS profile_version,f.active_version AS flow_version FROM callcommand_channels c
    JOIN callcommand_profiles p ON p.tenant_id=c.tenant_id AND p.id=c.profile_id JOIN callcommand_flows f ON f.tenant_id=c.tenant_id AND f.id=c.active_flow_id
    WHERE c.tenant_id=${owner.currentTenantId} AND c.id=${firstChannel}`)).rows[0];
  const reviewed={realtimeEnabled:true,activationChannelId:firstChannel,reviewedExistingLineActivation:true,confirmed:true,
    expectedChannelVersion:Number(selected.channel_version),expectedProfileVersion:Number(selected.profile_version),expectedFlowVersion:Number(selected.flow_version)};
  const reviewActivate=(payload:object)=>app.inject({method:'PATCH',url:`${base}/runtime-settings`,headers:headers(),payload});
  await db.execute(sql`UPDATE callcommand_tenant_runtime_settings SET overflow_policy='queue',default_lease_seconds=123,maximum_lease_seconds=456 WHERE tenant_id=${owner.currentTenantId}`);
  assert.equal((await reviewActivate({...reviewed,expectedChannelVersion:reviewed.expectedChannelVersion+1})).statusCode,409);
  assert.equal((await reviewActivate({...reviewed,overflowPolicy:'refuse'})).statusCode,409);
  const exactActivation=await reviewActivate(reviewed);assert.equal(exactActivation.statusCode,200,exactActivation.body);assert.equal(exactActivation.json().activationChannelId,firstChannel);assert.equal(exactActivation.json().providerActionConfirmed,false);
  assert.equal(exactActivation.json().runtime.overflowPolicy,'queue');assert.equal(exactActivation.json().runtime.defaultLeaseSeconds,123);assert.equal(exactActivation.json().runtime.maximumLeaseSeconds,456);
  assert.equal((await reviewActivate(reviewed)).statusCode,409);
  await db.execute(sql`UPDATE callcommand_tenant_runtime_settings SET overflow_policy='refuse',default_lease_seconds=900,maximum_lease_seconds=14400 WHERE tenant_id=${owner.currentTenantId}`);
});
test('additional number waits for payment and retries do not duplicate checkout or provision capacity', async () => {
  const chosen=await post('/setup/orders',selection('+19105550602',500,'setup-second-test')); assert.equal(chosen.statusCode,201,chosen.body); secondOrder=chosen.json().orderId;
  const billing=await post(`/setup/orders/${secondOrder}/continue`); assert.equal(billing.statusCode,200,billing.body); assert.equal(billing.json().state,'awaiting_payment');
  await post(`/setup/orders/${secondOrder}/continue`); assert.equal(checkoutCount,1);
  const replay=await requestCallCommandNumberBilling({tenantId:owner.currentTenantId,userId:owner.id,billableLocalQuantity:1,billableTollFreeQuantity:0,idempotencyKey:'same-checkout-new-key'});
  assert.equal(replay.checkoutUrl,billing.json().checkoutUrl); assert.equal(checkoutCount,1);
  const count=(await db.execute(sql`SELECT COUNT(*)::int AS count FROM callcommand_channels WHERE tenant_id=${owner.currentTenantId}`)).rows[0] as Row; assert.equal(count.count,1);
});
test('current Stripe invoice metadata classifies correctly and paid quantities come from subscription items', async () => {
  const event={id:'evt_cc_paid',created:100,type:'invoice.paid',data:{object:{id:'in_cc_setup_test',customer:'cus_cc_setup_test',parent:{subscription_details:{metadata:metadata(),subscription:'sub_cc_setup_test'}}}}};
  assert.equal(classifyWebhookEvent(event).featureKey,'managed_phone_numbers');
  const result=await processCallCommandNumberWebhookEvent(event); assert.equal(result.rowsAffected,1);
  const row=(await db.execute(sql`SELECT licensed_billable_local_quantity FROM callcommand_number_billing_entitlements WHERE tenant_id=${owner.currentTenantId}`)).rows[0] as Row;
  assert.equal(row.licensed_billable_local_quantity,1);
});
test('late subscription observation does not undo payment and setup automatically resumes the chosen number', async () => {
  await processCallCommandNumberWebhookEvent({id:'evt_cc_observed',created:101,type:'customer.subscription.updated',data:{object:{id:'sub_cc_setup_test',customer:'cus_cc_setup_test',status:'active',metadata:metadata()}}});
  const response=await post(`/setup/orders/${secondOrder}/continue`); assert.equal(response.statusCode,200,response.body); assert.equal(response.json().state,'ready'); assert.notEqual(response.json().channelId,firstChannel);
  assert.equal((await getOrder()).phone,'+19105550602');
});
test('stale failure/deletion cannot change settled channel status and active numbers cannot be unbilled', async () => {
  for (const type of ['invoice.payment_failed','customer.subscription.deleted']) await processCallCommandNumberWebhookEvent({id:`evt_old_${type}`,created:50,type,data:{object:{id:'sub_cc_setup_test',subscription:'sub_cc_setup_test',metadata:metadata()}}});
  const rows=(await db.execute(sql`SELECT billing_status FROM callcommand_channels WHERE tenant_id=${owner.currentTenantId}`)).rows as Row[];
  assert.ok(rows.every(row=>['included','active'].includes(row.billing_status)));
  await assert.rejects(requestCallCommandNumberBilling({tenantId:owner.currentTenantId,userId:owner.id,billableLocalQuantity:0,billableTollFreeQuantity:0,idempotencyKey:'reduce-live-test'}),/Release/);
});
test('Stripe updates use supported pending fields, remain unlicensed until settlement, and replay exactly', async () => {
  const input={tenantId:owner.currentTenantId,userId:owner.id,billableLocalQuantity:2,billableTollFreeQuantity:0,idempotencyKey:'quantity-update-test'};
  const first=await requestCallCommandNumberBilling(input); const second=await requestCallCommandNumberBilling(input); assert.deepEqual(second,first); assert.equal(stripeUpdates.length,2);
  assert.equal((await db.execute(sql`SELECT licensed_billable_local_quantity FROM callcommand_number_billing_entitlements WHERE tenant_id=${owner.currentTenantId}`)).rows[0].licensed_billable_local_quantity,1);
});
test('mismatched Stripe catalog price fails before charging and an old invoice cannot settle a new request', async () => {
  priceMismatch=true;
  await assert.rejects(requestCallCommandNumberBilling({tenantId:owner.currentTenantId,userId:owner.id,billableLocalQuantity:3,billableTollFreeQuantity:0,idempotencyKey:'bad-price-test'}),/does not match/); priceMismatch=false;
  const result=await processCallCommandNumberWebhookEvent({id:'evt_cc_old_invoice',created:200,type:'invoice.paid',data:{object:{id:'in_previous',customer:'cus_cc_setup_test',subscription:'sub_cc_setup_test',metadata:metadata()}}}); assert.equal(result.rowsAffected,0);
});

test('a failed pending upgrade leaves already-paid numbers active', async () => {
  upgradePending=true;
  const result=await processCallCommandNumberWebhookEvent({id:'evt_cc_failed_upgrade',created:300,type:'invoice.payment_failed',data:{object:{id:'in_cc_setup_test',customer:'cus_cc_setup_test',subscription:'sub_cc_setup_test',metadata:metadata()}}});
  upgradePending=false; assert.equal(result.rowsAffected,0);
  const rows=(await db.execute(sql`SELECT billing_status FROM callcommand_channels WHERE tenant_id=${owner.currentTenantId}`)).rows as Row[];
  assert.ok(rows.every(row=>['included','active'].includes(row.billing_status)));
});

test('an unrelated subscription cannot suspend this tenant number subscription', async () => {
  const result=await processCallCommandNumberWebhookEvent({id:'evt_cc_wrong_subscription',created:301,type:'customer.subscription.deleted',data:{object:{id:'sub_unrelated_test',customer:'cus_cc_setup_test',metadata:metadata()}}});
  assert.equal(result.rowsAffected,0);
});


test('an uncertain provider acquisition is durable and a new key cannot attempt another purchase', async () => {
  // Only the isolated test tenant and in-memory mock provider are modified.
  await db.execute(sql`UPDATE callcommand_number_billing_entitlements SET licensed_billable_local_quantity=2,billing_status='active' WHERE tenant_id=${owner.currentTenantId}`);
  const purchase = mockProvider.provisionNumber.bind(mockProvider);
  const inventory = mockProvider.listNumbers.bind(mockProvider);
  let calls = 0;
  mockProvider.provisionNumber = async input => {
    calls++;
    await purchase(input);
    throw new CallCommandNumberProviderError('PROVIDER_PROVISION_FAILED','Synthetic response lost',true);
  };
  mockProvider.listNumbers = async () => { throw new CallCommandNumberProviderError('PROVIDER_INSPECT_FAILED','Synthetic inventory unavailable',true); };
  try {
    const phone='+19105550603';
    const key='commercial-ambiguous-receipt-test';
    const payload={phone,numberType:'local',profileId:assignment.profileId,flowId:assignment.flowId,idempotencyKey:key,confirmRecurringProviderCharge:true};
    const lost=await post('/numbers/provision',payload);
    assert.equal(lost.statusCode,202,lost.body);
    const receipt=lost.json().receipt;
    assert.deepEqual(receipt,{tenantId:owner.currentTenantId,phone,idempotencyKey:key,orderId:receipt.orderId,channelId:null,state:'pending'});
    assert.equal(lost.json().providerActionConfirmed,false);
    const saved=(await db.execute(sql`SELECT id,provisioning_state,reconciliation_status FROM callcommand_number_orders WHERE tenant_id=${owner.currentTenantId} AND idempotency_key=${key}`)).rows[0] as Row;
    assert.equal(saved.id,receipt.orderId);
    assert.equal(saved.provisioning_state,'RECONCILIATION_REQUIRED');
    assert.equal(saved.reconciliation_status,'manual_review');
    const retry=await post('/numbers/provision',payload);
    assert.equal(retry.statusCode,202,retry.body);
    assert.deepEqual(retry.json().receipt,receipt);
    const fresh=await post('/numbers/provision',{...payload,idempotencyKey:'commercial-ambiguous-new-key'});
    assert.equal(fresh.statusCode,409,fresh.body);
    assert.equal(fresh.json().code,'CALLCOMMAND_NUMBER_ORDER_PENDING_REVIEW');
    assert.equal(fresh.json().orderId,receipt.orderId);
    assert.equal(calls,1);
    const channels=(await db.execute(sql`SELECT id FROM callcommand_channels WHERE tenant_id=${owner.currentTenantId} AND phone_e164=${phone}`)).rows;
    assert.equal(channels.length,0);
    const orders=(await db.execute(sql`SELECT id FROM callcommand_number_orders WHERE tenant_id=${owner.currentTenantId} AND requested_phone_e164=${phone}`)).rows;
    assert.equal(orders.length,1);
  } finally {
    mockProvider.provisionNumber=purchase;
    mockProvider.listNumbers=inventory;
  }
});

test('a confirmed historical release is not an unresolved acquisition', async () => {
  // Reproduce the persisted terminal state of a released number, without a real provider operation.
  const phone='+19105550601';
  await db.execute(sql`UPDATE callcommand_channels SET lifecycle_state='RELEASED',provider_number_status='released',provisioning_status='released',status='archived',billing_status='released',released_at=NOW() WHERE tenant_id=${owner.currentTenantId} AND id=${firstChannel}`);
  const purchase=mockProvider.provisionNumber.bind(mockProvider);
  let calls=0;
  mockProvider.provisionNumber=async input=>{calls++;return purchase(input);};
  try{
    const payload={phone,numberType:'local',profileId:assignment.profileId,flowId:assignment.flowId,idempotencyKey:'commercial-released-number-test',confirmRecurringProviderCharge:true};
    const rejected=await post('/numbers/provision',payload);
    // The mock no longer offers this exact number; a genuine inventory rejection
    // must reach the provider rather than a stale historical-order conflict.
    assert.equal(rejected.statusCode,409,rejected.body);
    assert.equal(rejected.json().code,'CALLCOMMAND_NUMBER_INVENTORY_CHANGED');
    assert.equal(calls,1);
  }finally{mockProvider.provisionNumber=purchase;}
});


test('exact guided selection lookup is read-only and can recover an older original choice',async()=>{
  const lookup=(key:string,user=owner)=>app.inject({method:'GET',url:`${base}/setup/orders/by-key?key=${encodeURIComponent(key)}`,headers:headers(user)});
  const effects=async()=> (await db.execute(sql`
    SELECT
      (SELECT COUNT(*) FROM callcommand_setup_orders WHERE tenant_id=${owner.currentTenantId})::int setup,
      (SELECT COUNT(*) FROM callcommand_number_orders WHERE tenant_id=${owner.currentTenantId})::int orders,
      (SELECT COUNT(*) FROM callcommand_channels WHERE tenant_id=${owner.currentTenantId})::int channels,
      (SELECT COUNT(*) FROM shared_activity_events WHERE tenant_id=${owner.currentTenantId})::int activity
  `)).rows[0];
  const before=await effects(),checkouts=checkoutCount,updates=stripeUpdates.length;
  const first=await lookup('setup-first-test');
  assert.equal(first.statusCode,200,first.body);assert.equal(first.headers['cache-control'],'private, no-store');
  assert.equal(first.json().order.id,firstOrder);assert.equal(first.json().order.phone,'+19105550601');
  assert.equal(first.json().order.tenantId,owner.currentTenantId);assert.equal(first.json().order.idempotencyKey,'setup-first-test');
  assert.doesNotMatch(first.body,/billingResponse|credential|authToken|providerAccountSid/);
  const second=await lookup('setup-second-test');assert.equal(second.json().order.id,secondOrder);
  assert.equal((await lookup('missing-exact-key')).json().order,null);
  assert.equal((await lookup('bad')).statusCode,422);
  assert.equal((await lookup('setup-first-test',other)).statusCode,403);
  await db.update(tenantUsers).set({role:'owner'}).where(eq(tenantUsers.userId,other.id));
  try{const foreign=await lookup('setup-first-test',other);assert.equal(foreign.statusCode,200,foreign.body);assert.equal(foreign.json().order,null);}
  finally{await db.update(tenantUsers).set({role:'member'}).where(eq(tenantUsers.userId,other.id));}
  assert.deepEqual(await effects(),before);assert.equal(checkoutCount,checkouts);assert.equal(stripeUpdates.length,updates);
});

test('guided setup exposes durable provider review after interruption and cannot cancel an uncertain purchase', async () => {
  const phone='+19105550604';
  const chosen=await post('/setup/orders',selection(phone,500,'setup-ambiguous-provider-review'));
  assert.equal(chosen.statusCode,201,chosen.body);
  const orderId=chosen.json().orderId;
  const purchase=mockProvider.provisionNumber.bind(mockProvider);
  const inventory=mockProvider.listNumbers.bind(mockProvider);
  let calls=0;
  mockProvider.provisionNumber=async input=>{
    calls++;await purchase(input);
    throw new CallCommandNumberProviderError('PROVIDER_PROVISION_FAILED','Synthetic response lost',true);
  };
  mockProvider.listNumbers=async()=>{throw new CallCommandNumberProviderError('PROVIDER_INSPECT_FAILED','Synthetic inventory unavailable',true);};
  try {
    const continued=await post(`/setup/orders/${orderId}/continue`);
    assert.equal(continued.statusCode,200,continued.body);
    assert.equal(continued.json().state,'provisioning');
    assert.equal(continued.json().code,'CALLCOMMAND_NUMBER_RECONCILIATION_REQUIRED');
    // Simulate the durable provider row surviving while the guided progress response did not.
    await db.execute(sql`UPDATE callcommand_setup_orders SET status='selected',last_error_code=NULL WHERE tenant_id=${owner.currentTenantId} AND id=${orderId}`);
    const saved=await getOrder();
    assert.equal(saved.id,orderId);
    assert.equal(saved.phone,phone);
    assert.equal(saved.lastErrorCode,'CALLCOMMAND_NUMBER_RECONCILIATION_REQUIRED');
    const cancel=await post(`/setup/orders/${orderId}/cancel`);
    assert.equal(cancel.statusCode,409,cancel.body);
    assert.equal(cancel.json().code,'CALLCOMMAND_SETUP_PROVIDER_REVIEW_REQUIRED');
    const replay=await post(`/setup/orders/${orderId}/continue`);
    assert.equal(replay.statusCode,200,replay.body);
    assert.equal(replay.json().code,'CALLCOMMAND_NUMBER_RECONCILIATION_REQUIRED');
    const review=()=>app.inject({method:'GET',url:`${base}/setup/orders/${orderId}/provider-review`,headers:headers()});
    let checked=await review();assert.equal(checked.statusCode,200,checked.body);
    assert.equal(checked.json().ownership,'unavailable');
    mockProvider.listNumbers=inventory;
    checked=await review();assert.equal(checked.statusCode,200,checked.body);
    assert.equal(checked.json().ownership,'confirmed');
    assert.equal(checked.json().phone,phone);
    assert.equal(checked.json().setupOrderId,orderId);
    assert.equal(checked.json().tenantId,owner.currentTenantId);
    assert.equal(checked.json().changed,false);
    assert.equal(checked.json().readyForLiveCalls,false);
    const denied=await app.inject({method:'GET',url:`${base}/setup/orders/${orderId}/provider-review`,headers:headers(other)});
    assert.equal(denied.statusCode,403);
    mockProvider.listNumbers=async()=>[];
    checked=await review();assert.equal(checked.statusCode,200,checked.body);
    assert.equal(checked.json().ownership,'unconfirmed');
    assert.equal(calls,1);
    const stillPending=await getOrder();
    assert.equal(stillPending.channelId,null);
    assert.equal(stillPending.lastErrorCode,'CALLCOMMAND_NUMBER_RECONCILIATION_REQUIRED');
    const numberOrderId=checked.json().numberOrderId;
    const recoveryPayload={numberOrderId,phone,confirmExistingOwnership:true};
    const recover=(payload=recoveryPayload)=>post(`/setup/orders/${orderId}/recover-existing`,payload);
    assert.equal((await recover({...recoveryPayload,confirmExistingOwnership:false})).statusCode,409);
    assert.equal((await recover()).statusCode,409); // empty inventory is never positive ownership
    mockProvider.listNumbers=inventory;
    const recovered=await recover();
    assert.equal(recovered.statusCode,200,recovered.body);
    const receipt=recovered.json();
    assert.equal(receipt.state,'attention');
    assert.equal(receipt.readyForLiveCalls,false);
    assert.equal(receipt.duplicate,false);
    assert.equal(receipt.setupOrderId,orderId);
    assert.equal(receipt.numberOrderId,numberOrderId);
    assert.equal(receipt.phone,phone);
    const reopened=await getOrder();
    assert.equal(reopened.channelId,receipt.channelId);
    assert.equal(reopened.status,'attention');
    const local=(await db.execute(sql`SELECT status,lifecycle_state,health_status FROM callcommand_channels WHERE tenant_id=${owner.currentTenantId} AND id=${receipt.channelId}`)).rows[0] as Row;
    assert.equal(local.status,'paused');
    assert.equal(local.lifecycle_state,'RECONCILIATION_REQUIRED');
    assert.equal(local.health_status,'unknown');
    const exactRetry=await recover();
    assert.equal(exactRetry.statusCode,200,exactRetry.body);
    assert.deepEqual(exactRetry.json(),{...receipt,duplicate:true});
    assert.equal(calls,1);
    const localCount=(await db.execute(sql`SELECT id FROM callcommand_channels WHERE tenant_id=${owner.currentTenantId} AND phone_e164=${phone}`)).rows;
    assert.equal(localCount.length,1);
    const blocked=await app.inject({method:'PATCH',url:`${base}/runtime-settings`,headers:headers(),payload:{realtimeEnabled:true,activationChannelId:receipt.channelId}});
    assert.equal(blocked.statusCode,409);
    // The tenant already enabled Realtime on a different line. Repair must not
    // silently start answering on this recovered, intentionally paused line.
    const repaired=await post(`/numbers/${receipt.channelId}/repair`);
    assert.equal(repaired.statusCode,200,repaired.body);
    assert.equal(repaired.json().readyForActivation,true);
    assert.equal(repaired.json().readyForLiveCalls,false);
    assert.equal(repaired.json().channelId,receipt.channelId);
    const readySetup=await getOrder();
    assert.equal(readySetup.status,'ready');
    assert.equal(readySetup.channelId,receipt.channelId);
    const repairedLine=(await db.execute(sql`SELECT status,lifecycle_state,health_status,activated_at FROM callcommand_channels WHERE tenant_id=${owner.currentTenantId} AND id=${receipt.channelId}`)).rows[0] as Row;
    assert.equal(repairedLine.status,'paused');
    assert.equal(repairedLine.lifecycle_state,'ACTIVE');
    assert.equal(repairedLine.health_status,'healthy');
    assert.equal(repairedLine.activated_at,null);
    const finalOrder=(await db.execute(sql`SELECT status,provisioning_state,reconciliation_status FROM callcommand_number_orders WHERE tenant_id=${owner.currentTenantId} AND id=${numberOrderId}`)).rows[0] as Row;
    assert.equal(finalOrder.status,'completed');
    assert.equal(finalOrder.provisioning_state,'ACTIVE');
    assert.equal(finalOrder.reconciliation_status,'reconciled');
    const activate=await app.inject({method:'PATCH',url:`${base}/runtime-settings`,headers:headers(),payload:{realtimeEnabled:true,activationChannelId:receipt.channelId,activationOnly:true,activationSetupOrderId:orderId}});
    assert.equal(activate.statusCode,200,activate.body);
    const enabled=(await db.execute(sql`SELECT status,activated_at FROM callcommand_channels WHERE tenant_id=${owner.currentTenantId} AND id=${receipt.channelId}`)).rows[0] as Row;
    assert.equal(enabled.status,'active');
    assert.ok(enabled.activated_at);
    assert.equal(calls,1);
  }finally{mockProvider.provisionNumber=purchase;mockProvider.listNumbers=inventory;}
});
