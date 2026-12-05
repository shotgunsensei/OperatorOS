import {test} from 'node:test';
import assert from 'node:assert/strict';
import {v2StripeSandboxConfig,matchesSandboxPrice,verifiedSandboxSettlement,disposableSandboxDbName} from '../src/lib/v2-stripe-sandbox-policy.ts';
const env={NODE_ENV:'test',APP_ENV:'test',STRIPE_MODE:'test',
  OPERATOROS_V2_STRIPE_SANDBOX_CHECKOUT:'1',OPERATOROS_V2_STRIPE_SANDBOX_KEY:'rk_test_fixture',
  OPERATOROS_V2_STRIPE_SANDBOX_ACCOUNT:'acct_fixture',OPERATOROS_V2_FIXTURE_TENANT_ID:'fixture-tenant',
  OPERATOROS_V2_STRIPE_SANDBOX_RETURN_ORIGIN:'http://127.0.0.1:5000'};
test('Stripe endpoint rejects production, live credentials, ambiguous global key and remote callbacks',()=>{
  assert.ok(v2StripeSandboxConfig(env));
  for(const override of [{NODE_ENV:'production'},{APP_ENV:'production'},{STRIPE_MODE:'live'}, {STRIPE_SECRET_KEY:'sk_test_global'},
    {OPERATOROS_V2_STRIPE_SANDBOX_KEY:'rk_live_fixture'}, {OPERATOROS_V2_STRIPE_SANDBOX_RETURN_ORIGIN:'http://localhost.evil.example:5000'},
    {OPERATOROS_V2_STRIPE_SANDBOX_RETURN_ORIGIN:'http://localhost:5000/?p=1'}])
    assert.equal(v2StripeSandboxConfig({...env,...override}),null);
});
test('Price must be recurring USD, active, test-mode, exact amount and cadence',()=>{
  const p={id:'price_fixture',active:true,livemode:false,currency:'usd',unit_amount:5000,billing_scheme:'per_unit',
    type:'recurring',recurring:{interval:'month',interval_count:1,usage_type:'licensed'}};
  const quote={interval:'month',amountCents:5000};
  assert.ok(matchesSandboxPrice(p,p.id,quote));
  for(const override of [{livemode:true},{unit_amount:4999},{currency:'eur'},{active:false},
    {recurring:{...p.recurring,interval_count:2}},{id:'price_other'}])
    assert.equal(matchesSandboxPrice({...p,...override},p.id,quote),false);
});
test('settlement must be paid, active, owner/tenant bound and backed by the exact single sandbox price',()=>{
  const price={id:'price_fixture',active:true,livemode:false,currency:'usd',unit_amount:5000,billing_scheme:'per_unit',
    type:'recurring',recurring:{interval:'month',interval_count:1,usage_type:'licensed'}};
  const metadata={integration:'operatoros-v2-sandbox-only',binding:'fixture-binding'};
  const item={price,quantity:1,current_period_start:100,current_period_end:200};
  const sub={id:'sub_fixture',livemode:false,status:'active',metadata,cancel_at_period_end:false,items:{has_more:false,data:[item]}};
  const session={id:'cs_test_fixture',livemode:false,status:'complete',mode:'subscription',payment_status:'paid',
    currency:'usd',amount_total:5000,metadata,subscription:sub};
  const quote={interval:'month',amountCents:5000};
  const verify=(s,b=metadata.binding)=>verifiedSandboxSettlement(s,session.id,b,price.id,quote,150);
  assert.deepEqual(verify(session),{providerSubscriptionId:'sub_fixture',periodStart:100,periodEnd:200,cancelAtPeriodEnd:false});
  assert.equal(verify(session,'other-owner'),null);
  for(const override of [{livemode:true},{payment_status:'unpaid'},{status:'open'},{amount_total:1},{mode:'payment'},
    {subscription:'sub_fixture'},{subscription:{...sub,metadata:{...metadata,binding:'another-tenant'}}},
    {subscription:{...sub,status:'past_due'}},{subscription:{...sub,items:{has_more:true,data:[item]}}},
    {subscription:{...sub,items:{has_more:false,data:[{...item,current_period_end:149}]}}},
    {subscription:{...sub,items:{has_more:false,data:[{...item,price:{...price,id:'price_other'}}]}}}])
    assert.equal(verify({...session,...override}),null);
});

test('settlement writes require a matching captured loopback disposable database',()=>{
  const url='postgresql://opos@127.0.0.1:5432/operatoros_v2_sandbox_smoke';
  const env2={...env,OPERATOROS_V2_PERSIST_SANDBOX:'1',DATABASE_URL:url};
  assert.equal(disposableSandboxDbName(env2,url),'operatoros_v2_sandbox_smoke');
  for(const bad of [url.replace('127.0.0.1','database.example.com'), url.replace('operatoros_v2_sandbox_smoke','neondb'),
    url+'?host=database.example.com',url.replace(':5432','')])
    assert.equal(disposableSandboxDbName({...env2,DATABASE_URL:bad},bad),null);
  assert.equal(disposableSandboxDbName(env2,undefined),null);
  assert.equal(disposableSandboxDbName({...env2,OPERATOROS_V2_PERSIST_SANDBOX:'0'},url),null);
  assert.equal(disposableSandboxDbName({...env2,NODE_ENV:'production'},url),null);
});
