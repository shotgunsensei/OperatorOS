import {createHash} from 'node:crypto';
import {and,eq,isNull,ne,sql,desc} from 'drizzle-orm';
import {getV2PlanQuote,getV2ContractQuote,V2_PLAN_KEYS} from '@operatoros/sdk';
import {db} from '../db.js';
import {moduleWorkflowItems as items,subscriptionPlans,subscriptions} from '../schema.js';
import {V2_LIVE_SCOPE as lane,V2_LIVE_ATTEMPT as attemptType,V2_LIVE_EVENT as receiptType,V2_LIVE_INTEGRATION as integration,V2_LIVE_SUB_MARKER as markerPrefix,exactCatalogPrice,exactCatalogProduct,exactLiveWebhookEndpoint,exactLivePortalConfig,exactCheckoutBinding,exactCheckoutUrl,exactSubscription,exactInvoicePayment,exactPaidIntent,invoiceSubscription,isResource,isUuid,resourceId,liveCheckoutConfig,planSlug,type ProviderObject,type Sku,type V2LiveConfig} from './v2-live-checkout-policy.js';
import type { V2LiveProvider } from './v2-live-stripe.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Executor=Pick<typeof db,'execute'|'select'>;
type Attempt=typeof items.$inferSelect;
type Data=Attempt['data'];
const digest=(v:string|Buffer)=>createHash('sha256').update(v).digest('hex');
const fail=(code:string,status=409)=>Object.assign(new Error(code),{code,statusCode:status});
const scope=(type:string)=>[eq(items.moduleSlug,lane),eq(items.itemType,type),isNull(items.deletedAt)];
const attempts=(tenant:string)=>[...scope(attemptType),eq(items.tenantId,tenant)];
function skuOf(c:V2LiveConfig,a:Attempt):Sku|undefined{
 const quote=getV2ContractQuote(a.data.planSlug,a.data.interval,a.data.amountCents);
 const priceId=a.data.priceId,productId=a.data.productId;
 return quote&&quote.key===a.data.plan&&isResource(priceId,'price')&&isResource(productId,'prod')&&a.data.account===c.account
  ?{quote,priceId,productId}:undefined;
}
const binding=(a:Attempt)=>({integration,attempt_id:a.id});
const markerOf=(account:string,subscription:string)=>markerPrefix+digest(account+'|'+subscription);
export function currentLiveCheckoutConfig(){return liveCheckoutConfig(process.env);}

async function onAccount<T>(c:V2LiveConfig,operation:(tx:Tx)=>Promise<T>){return db.transaction(async tx=>{
 const r=await tx.execute(sql`SELECT pg_try_advisory_xact_lock(hashtext(${'operatoros-v2-live-checkout:'+c.account})) AS locked`);
 if(r.rows[0]?.locked!==true)throw fail('V2_LIVE_CHECKOUT_BUSY',503);
 return operation(tx);
});}
async function seatLock(tx:Tx,tenant:string){await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'operatoros-v2-seat:'+tenant}))`);}
async function owned(tx:Tx,tenant:string,owner:string,verified=false){const r=await tx.execute(sql`SELECT t.id FROM tenants t JOIN users u ON u.id=t.owner_user_id JOIN tenant_users membership ON membership.tenant_id=t.id AND membership.user_id=${owner} AND membership.role='owner' WHERE t.id=${tenant} AND t.owner_user_id=${owner} AND t.status='active' AND (NOT ${verified}::boolean OR u.email_verified_at IS NOT NULL) FOR SHARE OF t,membership`);return r.rows.length===1;}
async function countSeats(ex:Executor,tenant:string){const r=await ex.execute(sql`WITH occupied AS (SELECT lower(u.email) AS email FROM tenants t JOIN users u ON u.id=t.owner_user_id WHERE t.id=${tenant} UNION SELECT lower(u.email) FROM tenant_users m JOIN users u ON u.id=m.user_id WHERE m.tenant_id=${tenant} UNION SELECT lower(i.email) FROM tenant_invites i WHERE i.tenant_id=${tenant} AND i.accepted_at IS NULL AND i.declined_at IS NULL AND i.expires_at>NOW()) SELECT count(*)::int AS n FROM occupied`);return Number(r.rows[0]?.n);}
/** Invites use the same seat advisory lock. A pending purchase cannot silently acquire additional seats. */
export async function pendingLiveSeatCap(ex:Executor,tenant:string):Promise<number|null>{

 const rows=await ex.select().from(items).where(and(...attempts(tenant),sql`${items.status} IN ('creating','pending','attention','risk_hold')`)).limit(2);
 if(!rows.length)return null;if(rows.length!==1)return 0;const a=rows[0],q=getV2ContractQuote(a.data.planSlug,a.data.interval,a.data.amountCents);return q&&q.key===a.data.plan?q.seatLimit:0;
}
async function blockingContract(tx:Tx,tenant:string){
 const r=await tx.execute(sql`SELECT 1 FROM subscriptions s JOIN subscription_plans p ON p.id=s.plan_id WHERE s.tenant_id=${tenant} AND (s.scope_type='operatoros-v2' OR s.stripe_subscription_id IS NOT NULL OR p.price>0) UNION ALL SELECT 1 FROM tenant_application_subscriptions WHERE tenant_id=${tenant} UNION ALL SELECT 1 FROM addon_subscriptions WHERE tenant_id=${tenant} UNION ALL SELECT 1 FROM tenant_entitlements WHERE tenant_id=${tenant} AND active=TRUE AND source='stripe' LIMIT 1`);
 return r.rows.length>0;
}
async function newTenantOnly(tx:Tx,tenant:string){
 if(await blockingContract(tx,tenant))throw fail('V2_LIVE_EXISTING_CONTRACT');
}
async function current(tx:Tx,tenant:string){const rows=await tx.select().from(items).where(and(...attempts(tenant),ne(items.status,'expired'))).limit(2);if(rows.length>1)throw fail('V2_LIVE_ATTEMPT_AMBIGUOUS');return rows[0];}
async function byId(tx:Tx,id:string){const rows=await tx.select().from(items).where(and(...scope(attemptType),eq(items.id,id))).limit(2);if(rows.length>1)throw fail('V2_LIVE_ATTEMPT_AMBIGUOUS');return rows[0];}
async function update(tx:Tx,a:Attempt,status:string,patch:Data={}){const result=await tx.update(items).set({status,data:{...a.data,...patch},version:a.version+1,updatedAt:new Date()}).where(and(...scope(attemptType),eq(items.id,a.id),eq(items.tenantId,a.tenantId),eq(items.version,a.version))).returning();if(result.length!==1)throw fail('V2_LIVE_ATTEMPT_CHANGED');return result[0];}
function view(a:Attempt|undefined){if(!a)return null;const quote=getV2ContractQuote(a.data.planSlug,a.data.interval,a.data.amountCents);return {attemptId:a.id,requestId:a.data.requestId,status:a.status==='active'&&typeof a.data.paidEnd==='number'&&a.data.paidEnd*1000<=Date.now()?'period_expired':a.status,planSlug:a.data.planSlug,quote,paidThrough:typeof a.data.paidEnd==='number'?new Date(a.data.paidEnd*1000).toISOString():null,cancelAtPeriodEnd:a.data.cancelAtPeriodEnd===true};}
export async function liveCheckoutStatus(c:V2LiveConfig|null,tenant:string,owner:string){return db.transaction(async tx=>{
 await seatLock(tx,tenant);
 if(!await owned(tx,tenant,owner,true))throw fail('V2_LIVE_OWNER_REQUIRED',403);
 const a=await current(tx,tenant)??(await tx.select().from(items).where(and(...attempts(tenant),eq(items.status,'expired'))).orderBy(desc(items.createdAt)).limit(1))[0];
 if(a&&a.createdByUserId!==owner)throw fail('V2_LIVE_OWNER_CHANGED');
 const occupiedSeats=await countSeats(tx,tenant),blocked=await blockingContract(tx,tenant);
 return {mode:'v2_live_stripe',tenantId:tenant,paymentConfirmed:false,checkoutConfigured:!!c?.portalConfiguration,
  newSalesPaused:c?.newSalesPaused??true,occupiedSeats,existingContract:blocked&&!a,
  offers:V2_PLAN_KEYS.flatMap(plan=>(['month','year'] as const).flatMap(interval=>{
    const quote=getV2PlanQuote(plan,interval);
    return quote?[{quote,configured:!!c?.skus.some(s=>s.quote.key===quote.key&&s.quote.interval===quote.interval)}]:[];
  })),attempt:view(a),portalAvailable:!!c?.portalConfiguration&&!!a&&['active','past_due','canceled','period_expired','risk_hold'].includes(a.status)};
});}
async function verifyCatalog(provider:V2LiveProvider,c:V2LiveConfig,sku:Sku){
 if(await provider.accountId()!==c.account)throw fail('V2_LIVE_ACCOUNT_MISMATCH',503);
 if(!exactCatalogPrice(await provider.price(sku.priceId),sku)||!exactCatalogProduct(await provider.product(sku.productId),sku))throw fail('V2_LIVE_PRICE_MISMATCH',503);
}
export async function startLiveCheckout(c:V2LiveConfig,provider:V2LiveProvider,tenant:string,owner:string,sku:Sku,requestId:string){
 await verifyCatalog(provider,c,sku);
 if(!exactLiveWebhookEndpoint(await provider.webhookEndpoint(c.webhookEndpointId),c))
   throw fail('V2_LIVE_WEBHOOK_NOT_READY',503);
 if(!c.portalConfiguration||!exactLivePortalConfig(await provider.portalConfig(c.portalConfiguration),c.portalConfiguration))
   throw fail('V2_LIVE_PORTAL_NOT_CONFIGURED',503);
 const a=await onAccount(c,async tx=>{
  await seatLock(tx,tenant);if(!await owned(tx,tenant,owner,true))throw fail('V2_LIVE_OWNER_REQUIRED',403);
  const same=await tx.select().from(items).where(and(...attempts(tenant),sql`${items.data}->>'requestId'=${requestId}`)).limit(2);
  if(same.length>1)throw fail('V2_LIVE_ATTEMPT_AMBIGUOUS');
  const prior=await current(tx,tenant);
  if(same.length){const existing=same[0];if(existing.createdByUserId!==owner||skuOf(c,existing)?.priceId!==sku.priceId||existing.data.plan!==sku.quote.key||existing.data.interval!==sku.quote.interval||prior&&prior.id!==existing.id)throw fail('V2_LIVE_REQUEST_CONFLICT');return existing;}
  if(prior)throw fail('V2_LIVE_RESUME_EXISTING_ATTEMPT');
  if(c.newSalesPaused)throw fail('V2_LIVE_NEW_SALES_PAUSED',503);
  await newTenantOnly(tx,tenant);if(await countSeats(tx,tenant)>sku.quote.seatLimit)throw fail('V2_LIVE_SEAT_LIMIT');
  const [saved]=await tx.insert(items).values({tenantId:tenant,createdByUserId:owner,moduleSlug:lane,itemType:attemptType,title:'V2 live plan checkout',status:'creating',data:{account:c.account,requestId,createdEpochSeconds:Math.floor(Date.now()/1000),plan:sku.quote.key,planSlug:planSlug(sku.quote),interval:sku.quote.interval,amountCents:sku.quote.amountCents,priceId:sku.priceId,productId:sku.productId,sessionId:null,subscriptionId:null,customerId:null}}).returning();
  return saved;
 });
 if(skuOf(c,a)?.priceId!==sku.priceId||skuOf(c,a)?.productId!==sku.productId)throw fail('V2_LIVE_PRICE_MISMATCH',503);
 const result=(attempt:Attempt,url:string|null)=>({mode:'v2_live_stripe',paymentConfirmed:false,entitlementChanged:false,attempt:view(attempt),checkoutUrl:url});
 if(!['creating','pending'].includes(a.status))return result(a,null);
 let session:ProviderObject;
 if(typeof a.data.sessionId==='string')session=await provider.session(a.data.sessionId);
 else{
  // Stripe idempotency retention is finite. Never issue a late duplicate charge when the first create response was lost.
  if(typeof a.data.createdEpochSeconds!=='number'||!Number.isSafeInteger(a.data.createdEpochSeconds)||Math.floor(Date.now()/1000)-a.data.createdEpochSeconds>=23*3600||Math.floor(Date.now()/1000)<a.data.createdEpochSeconds)throw fail('V2_LIVE_ATTEMPT_REVIEW_REQUIRED');
  session=await provider.createSession({mode:'subscription',client_reference_id:a.id,line_items:[{price:sku.priceId,quantity:1}],metadata:binding(a),subscription_data:{metadata:binding(a)},success_url:c.origin+'/?page=billing&v2-checkout=returned#v2-subscriptions',cancel_url:c.origin+'/?page=billing&v2-checkout=canceled#v2-subscriptions'},'operatoros-v2-live:'+a.id);
 }
 if(!exactCheckoutBinding(session,a.id)||a.data.sessionId&&session.id!==a.data.sessionId)throw fail('V2_LIVE_CHECKOUT_BINDING_INVALID',503);
 const url=session.status==='open'?exactCheckoutUrl(session.url):null;
 if(session.status==='open'&&!url)throw fail('V2_LIVE_CHECKOUT_URL_INVALID',503);
 const confirmed=await onAccount(c,async tx=>{await seatLock(tx,tenant);if(!await owned(tx,tenant,owner,true))throw fail('V2_LIVE_OWNER_REQUIRED',403);
  const actual=await byId(tx,a.id);if(!actual||actual.tenantId!==tenant||actual.createdByUserId!==owner||skuOf(c,actual)?.priceId!==sku.priceId||actual.data.sessionId&&actual.data.sessionId!==session.id)throw fail('V2_LIVE_ATTEMPT_CHANGED');
  if(actual.status!=='creating'&&actual.status!=='pending')return actual;
  return actual.data.sessionId===session.id&&actual.status==='pending'?actual:update(tx,actual,'pending',{sessionId:String(session.id)});
 });
 return result(confirmed,confirmed.status==='pending'?url:null);
}

const checkoutTypes=new Set(['checkout.session.completed','checkout.session.async_payment_succeeded','checkout.session.async_payment_failed','checkout.session.expired']);
const invoiceTypes=new Set(['invoice.paid','invoice.payment_failed']);
const subscriptionTypes=new Set(['customer.subscription.created','customer.subscription.updated','customer.subscription.deleted','customer.subscription.paused','customer.subscription.resumed']);
const riskTypes=new Set(['charge.refunded','charge.dispute.created','radar.early_fraud_warning.created']);
export type LiveEvent={id:string;livemode:boolean;account?:string;type:string;data:{object:ProviderObject}};
type ExactSub=NonNullable<ReturnType<typeof exactSubscription>>;
async function localRow(tx:Tx,c:V2LiveConfig,a:Attempt,subId:string,sku:Sku){
 const marker=markerOf(c.account,subId);
 const owners=await tx.select({id:subscriptions.id,tenantId:subscriptions.tenantId}).from(subscriptions).where(eq(subscriptions.stripeSubscriptionId,marker)).limit(2);
 if(owners.length>1||owners[0]&&owners[0].tenantId!==a.tenantId)throw fail('V2_LIVE_SUBSCRIPTION_BINDING_CONFLICT');
 const rows=await tx.select({sub:subscriptions,plan:subscriptionPlans}).from(subscriptions).innerJoin(subscriptionPlans,eq(subscriptionPlans.id,subscriptions.planId)).where(and(eq(subscriptions.tenantId,a.tenantId),eq(subscriptions.scopeType,'operatoros-v2'))).limit(2);
 if(rows.length>1)throw fail('V2_LIVE_SUBSCRIPTION_AMBIGUOUS');const row=rows[0];
 if(row&&(row.sub.userId!==a.createdByUserId||row.sub.stripeSubscriptionId!==marker||row.plan.slug!==planSlug(sku.quote)||row.plan.price!==sku.quote.amountCents||row.plan.interval!==sku.quote.interval||row.plan.isActive!==true))throw fail('V2_LIVE_SUBSCRIPTION_BINDING_CONFLICT');
 return row?.sub;
}
async function markLocal(tx:Tx,c:V2LiveConfig,a:Attempt,sub:ExactSub,sku:Sku,status:'past_due'|'canceled'|'expired'){
 const row=await localRow(tx,c,a,sub.subscriptionId,sku);if(row&&row.status!=='canceled')await tx.update(subscriptions).set({status,cancelAtPeriodEnd:sub.cancelAtPeriodEnd,updatedAt:new Date()}).where(eq(subscriptions.id,row.id));
 return update(tx,a,status==='expired'?'period_expired':status,{subscriptionId:sub.subscriptionId,customerId:sub.customerId,cancelAtPeriodEnd:sub.cancelAtPeriodEnd});
}
async function grantPaid(tx:Tx,c:V2LiveConfig,a:Attempt,sub:ExactSub,sku:Sku,invoiceId:string,intentId:string,chargeId:string){
 const row=await localRow(tx,c,a,sub.subscriptionId,sku);if(row?.status==='canceled')throw fail('V2_LIVE_TERMINAL_SUBSCRIPTION');
 const previous=typeof a.data.paidEnd==='number'?a.data.paidEnd:null;
 if(previous!==null&&sub.end<previous)return a;
 if(previous!==null&&(sub.end===previous&&a.data.paidInvoiceId!==invoiceId||sub.end>previous&&sub.start!==previous))throw fail('V2_LIVE_PERIOD_CONFLICT');
 if(await countSeats(tx,a.tenantId)>sku.quote.seatLimit)throw fail('V2_LIVE_SEAT_LIMIT_SETTLEMENT');
 const period={status:'active' as const,currentPeriodStart:new Date(sub.start*1000),currentPeriodEnd:new Date(sub.end*1000),cancelAtPeriodEnd:sub.cancelAtPeriodEnd,updatedAt:new Date()};
 if(row)await tx.update(subscriptions).set(period).where(eq(subscriptions.id,row.id));
 else{
  // Plan rows stay disconnected from legacy Stripe billing. The provider SKU is pinned in the private attempt.
  await tx.insert(subscriptionPlans).values({name:'V2 '+sku.quote.label+' '+sku.quote.interval,slug:planSlug(sku.quote),price:sku.quote.amountCents,interval:sku.quote.interval,isActive:true}).onConflictDoNothing({target:subscriptionPlans.slug});
  const [plan]=await tx.select().from(subscriptionPlans).where(eq(subscriptionPlans.slug,planSlug(sku.quote))).limit(1);
  if(!plan||!plan.isActive||plan.price!==sku.quote.amountCents||plan.interval!==sku.quote.interval||plan.stripePriceId||plan.stripeProductId)throw fail('V2_LIVE_PLAN_CONFLICT');
  await tx.insert(subscriptions).values({tenantId:a.tenantId,userId:a.createdByUserId,planId:plan.id,scopeType:'operatoros-v2',stripeSubscriptionId:markerOf(c.account,sub.subscriptionId),...period});
 }
 await tx.execute(sql`UPDATE account_trials SET converted_at=COALESCE(converted_at,NOW()),updated_at=NOW() WHERE trial_tenant_id=${a.tenantId} AND subject_user_id=${a.createdByUserId} AND offer_code='platform-30d-v2' AND policy_version=2 AND status='active' AND metadata->>'enrollment'='activated' AND converted_at IS NULL`);
 return update(tx,a,'active',{subscriptionId:sub.subscriptionId,customerId:sub.customerId,paidStart:sub.start,paidEnd:sub.end,paidInvoiceId:invoiceId,paymentIntentId:intentId,chargeId,cancelAtPeriodEnd:sub.cancelAtPeriodEnd});
}
async function matchedProviderObjects(provider:V2LiveProvider,event:LiveEvent){
 const obj=event.data.object;
 let session:ProviderObject|null=null,invoice:ProviderObject|null=null,sub:ProviderObject|null=null,charge:ProviderObject|null=null;
 if(checkoutTypes.has(event.type)){if(!isResource(obj.id,'cs_live'))throw fail('V2_LIVE_EVENT_INVALID',400);session=await provider.session(obj.id);if(session.id!==obj.id||session.livemode!==true)throw fail('V2_LIVE_EVENT_RESOURCE_MISMATCH');const sid=resourceId(session.subscription);if(sid){if(!isResource(sid,'sub'))throw fail('V2_LIVE_EVENT_RESOURCE_MISMATCH');sub=await provider.subscription(sid);if(sub.id!==sid)throw fail('V2_LIVE_EVENT_RESOURCE_MISMATCH');}}
 else if(invoiceTypes.has(event.type)){if(!isResource(obj.id,'in'))throw fail('V2_LIVE_EVENT_INVALID',400);invoice=await provider.invoice(obj.id);if(invoice.id!==obj.id||invoice.livemode!==true)throw fail('V2_LIVE_EVENT_RESOURCE_MISMATCH');const sid=invoiceSubscription(invoice);if(!sid)return null;if(!isResource(sid,'sub'))throw fail('V2_LIVE_EVENT_RESOURCE_MISMATCH');sub=await provider.subscription(sid);if(sub.id!==sid)throw fail('V2_LIVE_EVENT_RESOURCE_MISMATCH');}
 else if(subscriptionTypes.has(event.type)){if(!isResource(obj.id,'sub'))throw fail('V2_LIVE_EVENT_INVALID',400);sub=await provider.subscription(obj.id);if(sub.id!==obj.id)throw fail('V2_LIVE_EVENT_RESOURCE_MISMATCH');}
 else if(riskTypes.has(event.type)){
  const id=event.type==='charge.refunded'?obj.id:resourceId(obj.charge);if(!isResource(id,'ch'))throw fail('V2_LIVE_EVENT_INVALID',400);charge=await provider.charge(id);
  if(charge.id!==id||charge.livemode!==true)throw fail('V2_LIVE_EVENT_RESOURCE_MISMATCH');const pi=resourceId(charge.payment_intent);if(!isResource(pi,'pi'))return null;const payments=await provider.paymentsForIntent(pi);
  if(payments.has_more!==false||payments.data.length!==1)throw fail('V2_LIVE_RISK_BINDING_AMBIGUOUS');const payment=payments.data[0];const iid=resourceId(payment.invoice);
  if(!isResource(iid,'in')||payment.livemode!==true||resourceId(payment.payment?.payment_intent)!==pi)throw fail('V2_LIVE_EVENT_RESOURCE_MISMATCH');invoice=await provider.invoice(iid);if(invoice.id!==iid||invoice.livemode!==true)throw fail('V2_LIVE_EVENT_RESOURCE_MISMATCH');const sid=invoiceSubscription(invoice);if(!sid)return null;if(!isResource(sid,'sub'))throw fail('V2_LIVE_EVENT_RESOURCE_MISMATCH');sub=await provider.subscription(sid);if(sub.id!==sid)throw fail('V2_LIVE_EVENT_RESOURCE_MISMATCH');
 }
 else return null;
 const source=session??sub;if(!source||source.metadata?.integration!==integration)return null;
 const attemptId=source.metadata?.attempt_id;if(!isUuid(attemptId)||sub&&sub.metadata?.attempt_id!==attemptId)throw fail('V2_LIVE_EVENT_RESOURCE_MISMATCH');
 return {attemptId,session,invoice,sub,charge};
}
/** Signed event receipt is committed in the same transaction as the exact current entitlement. */
export async function processLiveEvent(c:V2LiveConfig,provider:V2LiveProvider,event:LiveEvent,raw:Buffer){
 if(!isResource(event.id,'evt')||event.livemode!==true||event.account&&event.account!==c.account||!event.data?.object)throw fail('V2_LIVE_EVENT_INVALID',400);
 if(!checkoutTypes.has(event.type)&&!invoiceTypes.has(event.type)&&!subscriptionTypes.has(event.type)&&!riskTypes.has(event.type))return {outcome:'ignored'};
 const hash=digest(raw);
 return onAccount(c,async tx=>{
  const receipts=await tx.select().from(items).where(and(...scope(receiptType),sql`${items.data}->>'account'=${c.account}`,sql`${items.data}->>'eventId'=${event.id}`)).limit(2);
  if(receipts.length){if(receipts.length!==1||receipts[0].data.payloadHash!==hash)throw fail('V2_LIVE_EVENT_REPLAY_CONFLICT');return {outcome:receipts[0].data.outcome,duplicate:true};}
  if(await provider.accountId()!==c.account)throw fail('V2_LIVE_ACCOUNT_MISMATCH',503);
  const resolved=await matchedProviderObjects(provider,event);if(!resolved)return {outcome:'ignored'};
  const a=await byId(tx,resolved.attemptId);if(!a||a.data.account!==c.account)throw fail('V2_LIVE_ATTEMPT_NOT_FOUND');
  await seatLock(tx,a.tenantId);if(!await owned(tx,a.tenantId,a.createdByUserId))throw fail('V2_LIVE_OWNER_CHANGED');
  const sku=skuOf(c,a);if(!sku)throw fail('V2_LIVE_PRICE_MISMATCH',503);
  const receipt=async(outcome:string)=>{await tx.insert(items).values({tenantId:a.tenantId,createdByUserId:a.createdByUserId,moduleSlug:lane,itemType:receiptType,title:'V2 live signed event receipt',status:'recorded',data:{account:c.account,attemptId:a.id,eventId:event.id,eventType:event.type,payloadHash:hash,outcome}});return {outcome,duplicate:false};};
  if(['canceled','risk_hold','expired'].includes(a.status))return receipt('terminal_ignored');
  if(!isResource(a.data.sessionId,'cs_live'))throw fail('V2_LIVE_SESSION_NOT_SAVED',503);
  const session=resolved.session??await provider.session(a.data.sessionId);
  if(session.id!==a.data.sessionId||!exactCheckoutBinding(session,a.id))throw fail('V2_LIVE_CHECKOUT_BINDING_INVALID');
  if(session.status==='expired'&&session.subscription==null&&a.data.subscriptionId==null){await update(tx,a,'expired');return receipt('expired_unpaid');}
  // A signed risk event may precede the successful checkout notification. Do not
  // record it as ordinary unpaid activity and later grant access. Hold the exact
  // live attempt once the provider invoice/charge/subscription relationship is
  // verified, even when the initial Checkout session has not yet completed.
  if(riskTypes.has(event.type)&&resolved.sub){
   const riskSub=exactSubscription(resolved.sub,sku,a.id),linkedSub=resourceId(session.subscription),linkedCustomer=resourceId(session.customer);
   if(!riskSub||linkedSub&&linkedSub!==riskSub.subscriptionId||linkedCustomer&&linkedCustomer!==riskSub.customerId||a.data.subscriptionId&&a.data.subscriptionId!==riskSub.subscriptionId||a.data.customerId&&a.data.customerId!==riskSub.customerId||!resolved.charge||!resolved.invoice||resourceId(resolved.charge.customer)!==riskSub.customerId||resourceId(resolved.invoice.customer)!==riskSub.customerId||invoiceSubscription(resolved.invoice)!==riskSub.subscriptionId||event.type==='charge.refunded'&&Number(resolved.charge.amount_refunded)<=0)throw fail('V2_LIVE_RISK_BINDING_CONFLICT');
   await markLocal(tx,c,a,riskSub,sku,'past_due');const latest=await byId(tx,a.id);if(!latest)throw fail('V2_LIVE_ATTEMPT_CHANGED');await update(tx,latest,'risk_hold',{riskEvent:event.type});return receipt('risk_hold');
  }
  if(session.status!=='complete'||session.payment_status!=='paid'){
   if(event.type==='invoice.paid'||event.type==='checkout.session.async_payment_succeeded')throw fail('V2_LIVE_SETTLEMENT_NOT_READY',503);
   return receipt('awaiting_payment');
  }
  if(session.currency!=='usd'||session.amount_total!==sku.quote.amountCents)throw fail('V2_LIVE_CHECKOUT_TOTAL_MISMATCH');
  const sid=resourceId(session.subscription);if(!isResource(sid,'sub'))throw fail('V2_LIVE_SUBSCRIPTION_UNKNOWN');
  const subObj=resolved.sub??await provider.subscription(sid);if(subObj.id!==sid)throw fail('V2_LIVE_SUBSCRIPTION_BINDING_CONFLICT');
  const sub=exactSubscription(subObj,sku,a.id);
  if(!sub||resourceId(session.customer)!==sub.customerId||a.data.subscriptionId&&a.data.subscriptionId!==sub.subscriptionId||a.data.customerId&&a.data.customerId!==sub.customerId)throw fail('V2_LIVE_SUBSCRIPTION_BINDING_CONFLICT');

  if(['canceled','incomplete_expired'].includes(sub.status)){await markLocal(tx,c,a,sub,sku,'canceled');return receipt('canceled');}
  if(['past_due','unpaid','paused'].includes(sub.status)){await markLocal(tx,c,a,sub,sku,'past_due');return receipt('payment_required');}
  if(sub.status!=='active')return receipt('awaiting_payment');
  if(!isResource(sub.latestInvoiceId,'in'))throw fail('V2_LIVE_INVOICE_UNKNOWN',503);
  if(resolved.invoice&&resolved.invoice.id!==sub.latestInvoiceId)return receipt('stale_invoice_ignored');
  const invoice=resolved.invoice??await provider.invoice(sub.latestInvoiceId);
  if(invoice.id!==sub.latestInvoiceId||invoiceSubscription(invoice)!==sub.subscriptionId||invoice.livemode!==true||resourceId(invoice.customer)!==sub.customerId)throw fail('V2_LIVE_INVOICE_BINDING_CONFLICT');
  if(invoice.status!=='paid'){
   if(event.type==='invoice.payment_failed'){await markLocal(tx,c,a,sub,sku,'past_due');return receipt('payment_required');}
   if(event.type==='invoice.paid'||event.type==='checkout.session.async_payment_succeeded')throw fail('V2_LIVE_SETTLEMENT_NOT_READY',503);
   return receipt('awaiting_payment');
  }
  if(!exactInvoicePayment(invoice,sub,sku))throw fail('V2_LIVE_INVOICE_MISMATCH');
  const payments=await provider.invoicePayments(sub.latestInvoiceId);if(payments.has_more!==false||payments.data.length!==1)throw fail('V2_LIVE_PAYMENT_AMBIGUOUS');const payment=payments.data[0],pi=resourceId(payment.payment?.payment_intent);
  if(!isResource(pi,'pi'))throw fail('V2_LIVE_PAYMENT_UNVERIFIED',503);const intent=await provider.intent(pi),chargeId=resourceId(intent.latest_charge);
  if(intent.id!==pi||!isResource(chargeId,'ch'))throw fail('V2_LIVE_PAYMENT_UNVERIFIED',503);const charge=await provider.charge(chargeId);
  if(charge.id!==chargeId||!exactPaidIntent(payment,sub.latestInvoiceId,intent,charge,sub.customerId,sku.quote.amountCents))throw fail('V2_LIVE_PAYMENT_UNVERIFIED',503);
  const now=Math.floor(Date.now()/1000);if(sub.start>now||sub.end<=now){if(sub.end<=now&&a.data.paidEnd===sub.end){await markLocal(tx,c,a,sub,sku,'expired');return receipt('period_expired');}return receipt('outside_current_period');}
  // Out-of-order failure/update notifications cannot grant or extend access; only a signed success event may settle.
  const success=event.type==='invoice.paid'||event.type==='checkout.session.completed'||event.type==='checkout.session.async_payment_succeeded';
  if(!success){if(a.status==='active'&&a.data.paidInvoiceId===invoice.id&&a.data.paidEnd===sub.end){const row=await localRow(tx,c,a,sub.subscriptionId,sku);if(row?.status==='active'){await tx.update(subscriptions).set({cancelAtPeriodEnd:sub.cancelAtPeriodEnd,updatedAt:new Date()}).where(eq(subscriptions.id,row.id));await update(tx,a,'active',{cancelAtPeriodEnd:sub.cancelAtPeriodEnd});return receipt('paid_period_unchanged');}}return receipt('awaiting_signed_payment');}
  const saved=await grantPaid(tx,c,a,sub,sku,String(invoice.id),pi,chargeId);return receipt(saved===a?'stale_paid_period_ignored':'verified_live_payment');
 });
}

export async function createLivePortal(c:V2LiveConfig,provider:V2LiveProvider,tenant:string,owner:string){
 if(!c.portalConfiguration)throw fail('V2_LIVE_PORTAL_NOT_CONFIGURED',503);
 const customer=await onAccount(c,async tx=>{
  await seatLock(tx,tenant);
  if(!await owned(tx,tenant,owner,true))throw fail('V2_LIVE_OWNER_REQUIRED',403);
  const a=await current(tx,tenant),sku=a&&skuOf(c,a);
  if(!a||!sku||a.createdByUserId!==owner||!isResource(a.data.subscriptionId,'sub')||!isResource(a.data.customerId,'cus'))throw fail('V2_LIVE_EXISTING_CONTRACT');
  if(await provider.accountId()!==c.account)throw fail('V2_LIVE_ACCOUNT_MISMATCH',503);
  const sub=exactSubscription(await provider.subscription(a.data.subscriptionId),sku,a.id);
  if(!sub||sub.customerId!==a.data.customerId||sub.subscriptionId!==a.data.subscriptionId)throw fail('V2_LIVE_SUBSCRIPTION_BINDING_CONFLICT');
  if(!await localRow(tx,c,a,sub.subscriptionId,sku))throw fail('V2_LIVE_EXISTING_CONTRACT');
  const config=await provider.portalConfig(c.portalConfiguration!);
  if(!exactLivePortalConfig(config,c.portalConfiguration!))
    throw fail('V2_LIVE_PORTAL_CONFIGURATION_MISMATCH',503);
  return sub.customerId;
 });
 const p=await provider.createPortal(customer,c.portalConfiguration,c.origin+'/?page=billing#v2-subscriptions');
 const url=typeof p.url==='string'?new URL(p.url):null;
 if(!url||url.origin!=='https://billing.stripe.com'||url.username||url.password)throw fail('V2_LIVE_PORTAL_RESPONSE_INVALID',503);
 return {url:url.href};
}
