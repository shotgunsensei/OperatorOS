import './_billing-webhook-env.js';
process.env.SESSION_SECRET ||= 'callcommand-preflight-synthetic-test';
process.env.NODE_ENV='test'; process.env.APP_ENV='test';
process.env.TWILIO_ACCOUNT_SID=`AC${'4'.repeat(32)}`;
process.env.TWILIO_AUTH_TOKEN='synthetic-callcommand-preflight-token';
process.env.TWILIO_FROM_NUMBER='+19105550199';
process.env.TWILIO_PUBLIC_BASE_URL='https://callcommand-ai.operatoros.net';
process.env.OPENAI_API_KEY='sk-callcommand-preflight-test';
process.env.OPENAI_PROJECT_ID='proj_CallCommandPreflight';
process.env.OPENAI_WEBHOOK_SECRET='whsec_callcommand_preflight_test';
process.env.CALLCOMMAND_SIP_ROUTE_SECRET='callcommand-preflight-test-route-secret';
process.env.CALLCOMMAND_REALTIME_MODEL='gpt-realtime-2.1-mini';
process.env.STRIPE_PRICE_CALLCOMMAND_ADDITIONAL_LOCAL_NUMBER_MONTHLY='price_cc_local_test';
process.env.STRIPE_PRICE_CALLCOMMAND_TOLL_FREE_NUMBER_MONTHLY='price_cc_tollfree_test';
for(const key of ['REPLIT_CONNECTORS_HOSTNAME','REPL_IDENTITY','WEB_REPL_RENEWAL','TWILIO_API_KEY_SID','TWILIO_API_KEY_SECRET'])delete process.env[key];

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { eq, sql } from 'drizzle-orm';
import { db } from '../src/db.js';
import { modules, planModules, tenantModules, tenantUsers } from '../src/schema.js';
import { signToken } from '../src/lib/auth.js';
import { MockCallCommandNumberProvider, type SearchVoiceNumbersInput, type TwilioProviderCredentials, type SafeAvailablePhoneNumber } from '../src/lib/callcommand-number-provider.js';
import { __setCallCommandNumberProviderForTests, registerCallCommandCommercialRoutes } from '../src/routes/callcommand-commercial-routes.js';
import { cleanupModule, cleanupUser, createTestUser, createTestModule, ensureSchemaReady } from './_setup.js';

const base='/v1/modules/callcommand-ai/product/commercial';
let owner:Awaited<ReturnType<typeof createTestUser>>,other:Awaited<ReturnType<typeof createTestUser>>,app:ReturnType<typeof Fastify>;
let createdModuleId:string|undefined;
let searchCount=0, resultMode:'match'|'miss'|'failure'|'stale'='match';
let orderId='';
const phone='+19105550661';
const candidate:SafeAvailablePhoneNumber={provider:'twilio',phoneNumber:phone,friendlyName:'Synthetic candidate',isoCountry:'US',locality:null,region:'NC',postalCode:null,numberType:'local',addressRequirement:'none',capabilities:{voice:true,sms:false,mms:false,fax:false},cost:{pricingModel:'provider_usage_based',currency:null,monthlyAmount:null,usageAmount:null,quoteRequired:true}};
const provider=new MockCallCommandNumberProvider();
provider.searchVoiceNumbers=async(input:SearchVoiceNumbersInput<TwilioProviderCredentials>)=>{
  searchCount++;
  assert.equal(input.country,'US');assert.equal(input.numberType,'local');assert.equal(input.contains,phone);assert.equal(input.limit,2);
  if(resultMode==='failure')throw new Error('synthetic raw upstream credential-like detail');
  if(resultMode==='stale')await db.execute(sql`UPDATE callcommand_setup_orders SET updated_at=NOW()+interval '1 second' WHERE tenant_id=${owner.currentTenantId} AND id=${orderId}`);
  return resultMode==='miss'?[{...candidate,phoneNumber:'+19105550662'}]:[candidate];
};
for(const method of ['ensureTenantAccount','provisionNumber','inspectNumber','listNumbers','updateRouting','releaseNumber'] as const) {
  Object.defineProperty(provider,method,{value:async()=>{throw new Error(`Unexpected provider operation ${method}`);}});
}
function headers(user=owner,tenantId=user.currentTenantId){return {authorization:`Bearer ${signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'})}`,'x-tenant-id':tenantId};}
async function post(path:string,payload:unknown){return app.inject({method:'POST',url:base+path,headers:headers(),payload});}
async function preflight(user=owner,tenantId=user.currentTenantId){return app.inject({method:'GET',url:`${base}/setup/orders/${orderId}/preflight`,headers:headers(user,tenantId)});}
async function snapshot(){const result=await db.execute(sql`SELECT s.updated_at::text AS revision,s.status,s.channel_id,
  (SELECT COUNT(*)::int FROM callcommand_telephony_accounts a WHERE a.tenant_id=s.tenant_id) AS accounts,
  (SELECT COUNT(*)::int FROM callcommand_number_orders o WHERE o.tenant_id=s.tenant_id) AS orders,
  (SELECT COUNT(*)::int FROM callcommand_channels c WHERE c.tenant_id=s.tenant_id) AS channels,
  (SELECT COUNT(*)::int FROM callcommand_number_billing_entitlements b WHERE b.tenant_id=s.tenant_id) AS billing,
  (SELECT COUNT(*)::int FROM shared_activity_events e WHERE e.tenant_id=s.tenant_id) AS activity
  FROM callcommand_setup_orders s WHERE s.tenant_id=${owner.currentTenantId} AND s.id=${orderId}`);return result.rows[0];}
before(async()=>{
  await ensureSchemaReady();owner=await createTestUser();other=await createTestUser();
  const [existing]=await db.select().from(modules).where(eq(modules.slug,'callcommand-ai')).limit(1);
  const module=existing||await createTestModule('callcommand-ai');if(!existing)createdModuleId=module.id;
  for(const user of [owner,other])await db.insert(tenantModules).values({tenantId:user.currentTenantId,moduleId:module.id,status:'enabled',source:'admin',allowAllMembers:true});
  await db.insert(tenantUsers).values({tenantId:owner.currentTenantId,userId:other.id,role:'member'});
  __setCallCommandNumberProviderForTests(provider);app=Fastify();await app.register(cookie);await registerCallCommandCommercialRoutes(app);await app.ready();
});
after(async()=>{
  await app?.close();__setCallCommandNumberProviderForTests(null);
  for(const user of [owner,other].filter(Boolean)){
    for(const table of ['callcommand_setup_orders','callcommand_number_reconciliation_issues','callcommand_number_orders','callcommand_number_billing_entitlements','callcommand_channels','callcommand_tenant_runtime_settings','callcommand_telephony_accounts','shared_secret_references','callcommand_flow_versions','callcommand_flows','callcommand_profiles','shared_activity_events','shared_idempotency_keys'])await db.execute(sql.raw(`DELETE FROM ${table} WHERE tenant_id='${user.currentTenantId}'`));
    await db.delete(tenantModules).where(eq(tenantModules.tenantId,user.currentTenantId));await cleanupUser(user.id);
  }
  if(createdModuleId){await db.delete(planModules).where(eq(planModules.moduleId,createdModuleId));await cleanupModule(createdModuleId);}
});

test('signed exact saved selection preflight checks inventory and current quote without mutations',async()=>{
  const prepared=await post('/setup/receptionist',{businessName:'Synthetic Garage',businessDescription:'Take messages.'});assert.equal(prepared.statusCode,200,prepared.body);
  const {profileId,flowId}=prepared.json();
  const selected=await post('/setup/orders',{phone,profileId,flowId,monthlyAmountCents:0,confirmMonthlyCharge:true,idempotencyKey:'setup:preflight-fixture-1'});assert.equal(selected.statusCode,201,selected.body);orderId=selected.json().orderId;
  const before=await snapshot();
  const foreign=await preflight(other);assert.equal(foreign.statusCode,404,foreign.body);
  const member=await preflight(other,owner.currentTenantId);assert.equal(member.statusCode,403,member.body);
  assert.equal(searchCount,0);
  for(let index=0;index<2;index++){
    const response=await preflight();assert.equal(response.statusCode,200,response.body);assert.match(response.headers['cache-control'] as string,/no-store/);
    const report=response.json();assert.equal(report.tenantId,owner.currentTenantId);assert.equal(report.setupOrderId,orderId);assert.equal(report.phone,phone);assert.equal(report.profileId,profileId);assert.equal(report.flowId,flowId);
    assert.equal(report.inventory,'listed');assert.equal(report.selection,'current');assert.equal(report.price,'matches');assert.equal(report.currentMonthlyAmountCents,0);assert.equal(report.assignment,'current');assert.equal(report.callback,'canonical');assert.equal(report.changed,false);assert.equal(report.availabilityNotReserved,true);assert.equal(report.readyForLiveCalls,false);
    assert.ok(Number.isFinite(Date.parse(report.checkedAt)));assert.doesNotMatch(response.body,/AC4444|synthetic-callcommand-preflight-token|accountSid|authToken|friendlyName|19105550199/);
  }
  assert.deepEqual(await snapshot(),before);assert.equal(searchCount,2);
  resultMode='miss';const miss=await preflight();assert.equal(miss.statusCode,200,miss.body);assert.equal(miss.json().inventory,'not_listed');
  resultMode='failure';const failed=await preflight();assert.equal(failed.statusCode,200,failed.body);assert.equal(failed.json().inventory,'unavailable');assert.doesNotMatch(failed.body,/credential-like|upstream/);
  assert.deepEqual(await snapshot(),before);assert.equal(searchCount,4);
  await db.execute(sql`UPDATE callcommand_setup_orders SET monthly_amount_cents=500 WHERE tenant_id=${owner.currentTenantId} AND id=${orderId}`);
  const changed=await preflight();assert.equal(changed.statusCode,200,changed.body);assert.equal(changed.json().price,'changed');assert.equal(changed.json().inventory,'not_checked');assert.equal(searchCount,4);
  await db.execute(sql`UPDATE callcommand_setup_orders SET monthly_amount_cents=0,expires_at=NOW()-interval '1 minute' WHERE tenant_id=${owner.currentTenantId} AND id=${orderId}`);
  const expired=await preflight();assert.equal(expired.statusCode,200,expired.body);assert.equal(expired.json().selection,'expired');assert.equal(expired.json().inventory,'not_checked');assert.equal(searchCount,4);
  await db.execute(sql`UPDATE callcommand_setup_orders SET expires_at=NOW()+interval '1 minute' WHERE tenant_id=${owner.currentTenantId} AND id=${orderId}`);
  resultMode='stale';const stale=await preflight();assert.equal(stale.statusCode,409,stale.body);assert.equal(stale.json().code,'CALLCOMMAND_SETUP_PREFLIGHT_STALE');
  const final=await snapshot();assert.equal(final.accounts,0);assert.equal(final.orders,0);assert.equal(final.channels,0);assert.equal(final.billing,0);assert.equal(final.activity,before.activity);
});
