import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import Stripe from 'stripe';
import {and,eq,inArray} from 'drizzle-orm';
import {db,databasePool} from '../src/db.js';
import {accountTrials,moduleWorkflowItems,subscriptions,subscriptionPlans,users} from '../src/schema.js';
import {cleanupUser,createTestUser,ensureSchemaReady} from './_setup.js';
import {getTenantV2Subscription} from '../src/lib/v2-subscription-access.js';
import {startLiveCheckout,processLiveEvent,type LiveEvent} from '../src/lib/v2-live-checkout.js';
import {verifyLiveEvent,type V2LiveProvider} from '../src/lib/v2-live-stripe.js';
import {liveCheckoutConfig,V2_LIVE_SCOPE,V2_LIVE_WEBHOOK_URL,V2_LIVE_WEBHOOK_EVENTS,type ProviderObject,type V2LiveConfig} from '../src/lib/v2-live-checkout-policy.js';
import {getV2PlanQuote,v2LivePriceLookupKey} from '@operatoros/sdk';

const syntheticKey=['rk','live','NoNetworkSyntheticFixture'].join('_');
const signingSecret=['whsec','SyntheticLiveAcceptanceOnly'].join('_');
const quote=getV2PlanQuote('tenant10','year')!;
const sku={quote,priceId:'price_TenantFixture',productId:'prod_TenantFixture'};
const prices:Record<string,ProviderObject>={price_TenantFixture:{id:sku.priceId,active:true,livemode:true,lookup_key:v2LivePriceLookupKey(quote),product:sku.productId,type:'recurring',billing_scheme:'per_unit',currency:'usd',unit_amount:quote.amountCents,recurring:{interval:'year',interval_count:1,usage_type:'licensed'}}};
const products:Record<string,ProviderObject>={prod_TenantFixture:{id:sku.productId,active:true,livemode:true,metadata:{operatoros_catalog:'operatoros-v2',operatoros_plan:'tenant10'}}};
function fakeProvider(){const sessions=new Map<string,ProviderObject>(),subs=new Map<string,ProviderObject>(),invoices=new Map<string,ProviderObject>(),intent=new Map<string,ProviderObject>(),charges=new Map<string,ProviderObject>(),payments=new Map<string,ProviderObject>(),keys=new Map<string,string>();let creates=0,account='acct_LiveFixture';
 const get=(map:Map<string,ProviderObject>,id:string)=>{const o=map.get(id);if(!o)throw Error('synthetic missing resource');return o;};
 const provider:V2LiveProvider={accountId:async()=>account,price:async id=>prices[id],product:async id=>products[id],
  createSession:async(data,key)=>{if(keys.has(key))return get(sessions,keys.get(key)!);creates++;assert.equal(data.mode,'subscription');assert.equal(data.line_items?.[0]?.quantity,1);assert.equal(data.payment_method_types,undefined);assert.equal(data.client_reference_id,data.metadata?.attempt_id);assert.deepEqual(data.subscription_data?.metadata,data.metadata);const id='cs_live_Fixture'+creates;const session={id,livemode:true,mode:'subscription',status:'open',payment_status:'unpaid',metadata:data.metadata,client_reference_id:data.client_reference_id,url:'https://checkout.stripe.com/c/pay/'+id,subscription:null,customer:null,priceId:data.line_items?.[0]?.price};sessions.set(id,session);keys.set(key,id);return session;},
  session:async id=>get(sessions,id),subscription:async id=>get(subs,id),invoice:async id=>get(invoices,id),invoicePayments:async id=>({has_more:false,data:[get(payments,id)]}),
  webhookEndpoint:async id=>({id,livemode:true,status:"enabled",url:V2_LIVE_WEBHOOK_URL,enabled_events:[...V2_LIVE_WEBHOOK_EVENTS]}),portalConfig:async id=>({id,active:true,livemode:true,features:{subscription_update:{enabled:false},subscription_cancel:{enabled:true,mode:"at_period_end"},invoice_history:{enabled:true},payment_method_update:{enabled:true}}}),createPortal:async()=>{throw Error("Portal prohibited in fixture")},paymentsForIntent:async id=>({has_more:false,data:[...payments.values()].filter(p=>p.payment.payment_intent===id)}),intent:async id=>get(intent,id),charge:async id=>get(charges,id)};
 function paidPeriod(sessionId:string,tag:string,start:number,end:number){const s=get(sessions,sessionId),sid='sub_'+sessionId.split('_').at(-1),customer='cus_'+sessionId.split('_').at(-1),item='si_'+sessionId.split('_').at(-1),iid='in_'+tag,pi='pi_'+tag,ch='ch_'+tag,price=prices[s.priceId],amount=price.unit_amount;
  Object.assign(s,{status:'complete',payment_status:'paid',currency:'usd',amount_total:amount,subscription:sid,customer,url:null});
  const sub={id:sid,livemode:true,customer,metadata:s.metadata,status:'active',cancel_at_period_end:false,pending_update:null,pause_collection:null,latest_invoice:iid,items:{has_more:false,data:[{id:item,quantity:1,price,current_period_start:start,current_period_end:end}]}};
  subs.set(sid,sub);const invoice={id:iid,livemode:true,customer,status:'paid',collection_method:'charge_automatically',billing_reason:tag==='First'?'subscription_create':'subscription_cycle',parent:{type:'subscription_details',subscription_details:{subscription:sid}},currency:'usd',amount_due:amount,amount_paid:amount,amount_remaining:0,total:amount,lines:{has_more:false,data:[{quantity:1,currency:'usd',amount,period:{start,end},parent:{type:'subscription_item_details',subscription_item_details:{subscription_item:item,proration:false}},pricing:{type:'price_details',price_details:{price:price.id,product:price.product}}}]}};
  invoices.set(iid,invoice);payments.set(iid,{id:'inpay_'+tag,livemode:true,invoice:iid,currency:'usd',status:'paid',amount_paid:amount,payment:{type:'payment_intent',payment_intent:pi}});intent.set(pi,{id:pi,livemode:true,status:'succeeded',amount_received:amount,currency:'usd',customer,latest_charge:ch});charges.set(ch,{id:ch,livemode:true,status:'succeeded',paid:true,refunded:false,amount_refunded:0,disputed:false,amount,currency:'usd',customer,payment_intent:pi});return {sub,invoice,charge:get(charges,ch),intent:get(intent,pi)};
 }
 return {provider,sessions,subs,paidPeriod,created:()=>creates,setAccount:(a:string)=>{account=a;}};
}



test('verified new signup converts only on independently verified synthetic signed live-shaped settlement; renewal, duplicate and price mismatch remain tenant-bound', async () => {
 await ensureSchemaReady(); // The captured pool must be disposable before any mutation.
 const overrides={OPERATOROS_V2_SUBSCRIPTION_ACCESS:'1',OPERATOROS_SELF_SERVICE_TRIALS_ENABLED:'1',OPERATOROS_TRIAL_IDENTITY_HMAC_SECRET:'live-fixture-trial-hmac-not-production-32plus',NODE_ENV:'test',APP_ENV:'test',SESSION_SECRET:'live-fixture-session-secret-not-production'};
 const prev=Object.fromEntries(Object.keys(overrides).map(k=>[k,process.env[k]]));Object.assign(process.env,overrides);
 // Never enable the production route or temporarily relabel the disposable database.
 // The production entrypoint remains disabled; exercise its real domain service via a local,
 // explicit fake provider and actual SDK signature validation, without any network calls.
 const cfg:V2LiveConfig={account:'acct_LiveFixture',key:syntheticKey,signingSecret,origin:'https://app.operatoros.net',skus:[sku],webhookEndpointId:'we_LiveFixture',portalConfiguration:'bpc_LiveFixture',newSalesPaused:false};
 assert.equal(liveCheckoutConfig(process.env),null);
 const fixture=fakeProvider(),signatureSdk=new Stripe(syntheticKey),app=Fastify();
 const subjects:string[]=[],tenantIds:string[]=[];
 const oldPlanIds=new Set((await db.select({id:subscriptionPlans.id}).from(subscriptionPlans)).map(x=>x.id));
 try {
  await app.register(cookie);
  const {registerAuthRoutes}=await import('../src/routes/auth-routes.js');
  const {registerV2LiveCheckout}=await import('../src/routes/v2-live-checkout-routes.js');
  const {issueEmailVerificationToken}=await import('../src/lib/email-verification.js');
  const {getTrialConversionSummary}=await import('../src/lib/core-suite-trial.js');
  await registerAuthRoutes(app);registerV2LiveCheckout(app,()=>{throw Error('Disabled route must not instantiate provider');});await app.ready();
  const email='live-trial-'+randomUUID()+'@test.local';
  const res=await app.inject({method:'POST',url:'/v1/auth/register',payload:{email,password:'trial-fixture-password',name:'Live Fixture'}});
  assert.equal(res.statusCode,202,res.body);
  const [owner]=await db.select().from(users).where(eq(users.email,email));assert.ok(owner?.currentTenantId);
  const t=owner.currentTenantId;subjects.push(owner.id);tenantIds.push(t);
  const token=await issueEmailVerificationToken(owner.id,'127.0.0.1');
  const verification=await app.inject({method:'POST',url:'/v1/auth/email-verification/confirm',payload:{token:token.token}});assert.equal(verification.statusCode,200,verification.body);
  assert.equal((await getTrialConversionSummary(owner.id,t))?.status,'active');
  const other=await createTestUser(),otherT=other.currentTenantId;subjects.push(other.id);tenantIds.push(otherT);
  await db.update(users).set({emailVerifiedAt:new Date()}).where(eq(users.id,other.id));
  const access=(tenant=t,user=owner.id)=>getTenantV2Subscription({id:tenant,ownerUserId:user});
  const start=(requestId:string,tenant=t,user=owner.id)=>startLiveCheckout(cfg,fixture.provider,tenant,user,sku,requestId);
  const webhook=await app.inject({method:'POST',url:'/v1/billing/v2/live/webhook',payload:{}});assert.equal(webhook.statusCode,404);
  const requestId=randomUUID();
  prices.price_TenantFixture.unit_amount=49999;
  await assert.rejects(()=>start(requestId),{code:'V2_LIVE_PRICE_MISMATCH'});assert.equal(fixture.created(),0);
  prices.price_TenantFixture.unit_amount=50000;
  await assert.rejects(()=>start(requestId,t,other.id),{code:'V2_LIVE_OWNER_REQUIRED'});
  const pending=await start(requestId);assert.equal(pending.attempt?.status,'pending');assert.equal(pending.entitlementChanged,false);assert.equal(await access(),null);
  assert.equal((await start(requestId)).attempt?.attemptId,pending.attempt?.attemptId);assert.equal(fixture.created(),1);
  await assert.rejects(()=>start(randomUUID()),{code:'V2_LIVE_RESUME_EXISTING_ATTEMPT'});
  const sessionId=[...fixture.sessions.keys()][0],event=(tag:string,type:string,id:string)=>({id:'evt_'+tag,object:'event',livemode:true,type,data:{object:{id}}});
  const signed=async(e:object,override?:string)=>{const raw=Buffer.from(JSON.stringify(e));const sig=override??signatureSdk.webhooks.generateTestHeaderString({payload:raw.toString(),secret:signingSecret});const verified=verifyLiveEvent(cfg,raw,sig) as unknown as LiveEvent;return processLiveEvent(cfg,fixture.provider,verified,raw);};
  const unpaid=event('Unpaid','checkout.session.completed',sessionId);await assert.rejects(()=>signed(unpaid,'invalid'));assert.equal((await signed(unpaid)).outcome,'awaiting_payment');assert.equal(await access(),null);
  const now=Math.floor(Date.now()/1000),initialEnd=now+8;
  const first=fixture.paidPeriod(sessionId,'First',initialEnd-365*86400,initialEnd);
  const paid=event('Paid','invoice.paid',first.invoice.id);
  first.intent.status='processing';await assert.rejects(()=>signed(paid),{code:'V2_LIVE_PAYMENT_UNVERIFIED'});assert.equal(await access(),null);
  first.intent.status='succeeded';
  first.sub.items.data[0].price={...prices.price_TenantFixture,unit_amount:49999};
  await assert.rejects(()=>signed(paid),{code:'V2_LIVE_SUBSCRIPTION_BINDING_CONFLICT'});assert.equal(await access(),null);
  first.sub.items.data[0].price=prices.price_TenantFixture;
  assert.equal((await getTrialConversionSummary(owner.id,t))?.status,'active');
  assert.equal((await signed(paid)).outcome,'verified_live_payment');assert.equal((await access())?.amountCents,50000);assert.equal((await access())?.interval,'year');
  assert.equal(await access(otherT,other.id),null);assert.equal(await access(t,other.id),null);assert.equal(await getTrialConversionSummary(owner.id,t),null);
  const [trial]=await db.select().from(accountTrials).where(eq(accountTrials.subjectUserId,owner.id));assert.ok(trial.convertedAt);
  assert.equal((await signed(paid)).duplicate,true);await assert.rejects(()=>signed({...paid,extra:1}),{code:'V2_LIVE_EVENT_REPLAY_CONFLICT'});
  await new Promise(resolve=>setTimeout(resolve,Math.max(0,initialEnd*1000-Date.now()+100)));
  const renewed=fixture.paidPeriod(sessionId,'Renewal',initialEnd,initialEnd+365*86400);
  assert.equal((await signed(event('Renewed','invoice.paid',renewed.invoice.id))).outcome,'verified_live_payment');
  assert.equal((await access())?.currentPeriodEnd.toISOString(),new Date((initialEnd+365*86400)*1000).toISOString());
  assert.equal((await signed(event('OldInvoice','invoice.paid',first.invoice.id))).outcome,'stale_invoice_ignored');
  assert.equal((await db.select().from(subscriptions).where(and(eq(subscriptions.tenantId,t),eq(subscriptions.scopeType,'operatoros-v2')))).length,1);
  assert.equal((await db.select().from(subscriptions).where(eq(subscriptions.tenantId,otherT))).length,0);
  renewed.sub.status='canceled';assert.equal((await signed(event('Cancel','customer.subscription.deleted',renewed.sub.id))).outcome,'canceled');
  assert.equal(await access(),null);assert.equal(await getTrialConversionSummary(owner.id,t),null);
 }finally{
  await app.close();
  if(tenantIds.length){await db.delete(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.moduleSlug,V2_LIVE_SCOPE),inArray(moduleWorkflowItems.tenantId,tenantIds)));await db.delete(subscriptions).where(inArray(subscriptions.tenantId,tenantIds));}
  for(const p of await db.select({id:subscriptionPlans.id,slug:subscriptionPlans.slug}).from(subscriptionPlans))if(!oldPlanIds.has(p.id)&&p.slug==='operatoros-v2-tenant10-year-v2')await db.delete(subscriptionPlans).where(eq(subscriptionPlans.id,p.id));
  for(const id of subjects){await db.delete(accountTrials).where(eq(accountTrials.subjectUserId,id));await cleanupUser(id);}
  for(const [k,v] of Object.entries(prev)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
  await databasePool.end();
 }
});
