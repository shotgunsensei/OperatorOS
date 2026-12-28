import {createHash} from 'node:crypto';
import {and,eq,isNull,ne,sql,desc} from 'drizzle-orm';
import {getV2PlanQuote} from '@operatoros/sdk';
import {db,databasePool} from '../db.js';
import {moduleWorkflowItems as items,subscriptionPlans,subscriptions} from '../schema.js';
import {V2_OWNER_TEST_SCOPE as lane,V2_OWNER_TEST_ATTEMPT as attemptType,V2_OWNER_TEST_EVENT as receiptType,V2_OWNER_TEST_INTEGRATION as integration,V2_OWNER_TEST_SUB_MARKER as markerPrefix,exactCatalogPrice,exactCatalogProduct,exactCheckoutBinding,exactCheckoutUrl,exactSubscription,exactInvoicePayment,exactPaidIntent,invoiceSubscription,isResource,isUuid,resourceId,ownerTestCheckoutConfig,ownerTestDatabaseName,planSlug,type ProviderObject,type Sku,type V2OwnerTestConfig} from './v2-owner-test-checkout-policy.js';
import type { V2OwnerTestProvider } from './v2-owner-test-stripe.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Executor=Pick<typeof db,'execute'|'select'>;
type Attempt=typeof items.$inferSelect;
type Data=Attempt['data'];
const digest=(v:string|Buffer)=>createHash('sha256').update(v).digest('hex');
const fail=(code:string,status=409)=>Object.assign(new Error(code),{code,statusCode:status});
const scope=(type:string)=>[eq(items.moduleSlug,lane),eq(items.itemType,type),isNull(items.deletedAt)];
const attempts=(tenant:string)=>[...scope(attemptType),eq(items.tenantId,tenant)];
const skuOf=(c:V2OwnerTestConfig,a:Attempt)=>c.skus.find(s=>s.quote.key===a.data.plan&&s.quote.interval===a.data.interval&&s.quote.amountCents===a.data.amountCents&&s.priceId===a.data.priceId&&s.productId===a.data.productId&&a.data.account===c.account);
const binding=(a:Attempt)=>({integration,attempt_id:a.id});
const markerOf=(account:string,subscription:string)=>markerPrefix+digest(account+'|'+subscription);
export function currentOwnerTestCheckoutConfig(){return ownerTestCheckoutConfig(process.env,databasePool.options.connectionString);}

async function onAccount<T>(c:V2OwnerTestConfig,operation:(tx:Tx)=>Promise<T>){return db.transaction(async tx=>{
 const r=await tx.execute(sql`SELECT current_database() AS db_name,host(inet_server_addr()) AS server_addr,host(inet_client_addr()) AS client_addr,pg_try_advisory_xact_lock(hashtext(${'operatoros-v2-owner-checkout:'+c.account})) AS locked`),target=r.rows[0];
 if(target?.db_name!==c.dbName||target.server_addr!=='127.0.0.1'||target.client_addr!=='127.0.0.1')throw fail('V2_TEST_DATABASE_REFUSED',503);
 if(target.locked!==true)throw fail('V2_TEST_CHECKOUT_BUSY',503);
 return operation(tx);
});}
async function seatLock(tx:Tx,tenant:string){await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'operatoros-v2-seat:'+tenant}))`);}
async function owned(tx:Tx,tenant:string,owner:string){const r=await tx.execute(sql`SELECT t.id FROM tenants t JOIN tenant_users membership ON membership.tenant_id=t.id AND membership.user_id=${owner} AND membership.role='owner' WHERE t.id=${tenant} AND t.owner_user_id=${owner} AND t.status='active' FOR SHARE OF t,membership`);return r.rows.length===1;}
async function countSeats(ex:Executor,tenant:string){const r=await ex.execute(sql`WITH occupied AS (SELECT lower(u.email) AS email FROM tenants t JOIN users u ON u.id=t.owner_user_id WHERE t.id=${tenant} UNION SELECT lower(u.email) FROM tenant_users m JOIN users u ON u.id=m.user_id WHERE m.tenant_id=${tenant} UNION SELECT lower(i.email) FROM tenant_invites i WHERE i.tenant_id=${tenant} AND i.accepted_at IS NULL AND i.declined_at IS NULL AND i.expires_at>NOW()) SELECT count(*)::int AS n FROM occupied`);return Number(r.rows[0]?.n);}
/** Invites use the same seat advisory lock. A pending purchase cannot silently acquire additional seats. */
export async function pendingOwnerTestSeatCap(ex:Executor,tenant:string):Promise<number|null>{
 if(!ownerTestDatabaseName(process.env,databasePool.options.connectionString))return null;
 const rows=await ex.select().from(items).where(and(...attempts(tenant),sql`${items.status} IN ('creating','pending','attention','risk_hold')`)).limit(2);
 if(!rows.length)return null;if(rows.length!==1)return 0;const a=rows[0],q=getV2PlanQuote(a.data.plan,a.data.interval);return q&&q.amountCents===a.data.amountCents?q.seatLimit:0;
}
async function newTenantOnly(tx:Tx,tenant:string){
 const r=await tx.execute(sql`SELECT 1 FROM subscriptions s JOIN subscription_plans p ON p.id=s.plan_id WHERE s.tenant_id=${tenant} AND (s.scope_type='operatoros-v2' OR s.stripe_subscription_id IS NOT NULL OR p.price>0) UNION ALL SELECT 1 FROM tenant_application_subscriptions WHERE tenant_id=${tenant} UNION ALL SELECT 1 FROM tenant_entitlements WHERE tenant_id=${tenant} AND active=TRUE AND source='stripe' LIMIT 1`);
 if(r.rows.length)throw fail('V2_TEST_NEW_TENANT_REQUIRED');
}
async function current(tx:Tx,tenant:string){const rows=await tx.select().from(items).where(and(...attempts(tenant),ne(items.status,'expired'))).limit(2);if(rows.length>1)throw fail('V2_TEST_ATTEMPT_AMBIGUOUS');return rows[0];}
async function byId(tx:Tx,id:string){const rows=await tx.select().from(items).where(and(...scope(attemptType),eq(items.id,id))).limit(2);if(rows.length>1)throw fail('V2_TEST_ATTEMPT_AMBIGUOUS');return rows[0];}
async function update(tx:Tx,a:Attempt,status:string,patch:Data={}){const result=await tx.update(items).set({status,data:{...a.data,...patch},version:a.version+1,updatedAt:new Date()}).where(and(...scope(attemptType),eq(items.id,a.id),eq(items.tenantId,a.tenantId),eq(items.version,a.version))).returning();if(result.length!==1)throw fail('V2_TEST_ATTEMPT_CHANGED');return result[0];}
function view(c:V2OwnerTestConfig,a:Attempt|undefined){if(!a)return null;const sku=skuOf(c,a);return {attemptId:a.id,requestId:a.data.requestId,status:a.status,quote:sku?.quote??getV2PlanQuote(a.data.plan,a.data.interval),paidThrough:typeof a.data.paidEnd==='number'?new Date(a.data.paidEnd*1000).toISOString():null,cancelAtPeriodEnd:a.data.cancelAtPeriodEnd===true};}
export async function ownerTestCheckoutStatus(c:V2OwnerTestConfig,tenant:string,owner:string){return onAccount(c,async tx=>{
 if(!await owned(tx,tenant,owner))throw fail('V2_TEST_OWNER_REQUIRED',403);
 const a=await current(tx,tenant)??(await tx.select().from(items).where(and(...attempts(tenant),eq(items.status,'expired'))).orderBy(desc(items.createdAt)).limit(1))[0];
 if(a&&a.createdByUserId!==owner)throw fail('V2_TEST_OWNER_CHANGED');
 return {mode:'v2_owner_stripe_test',livePayment:false,quotes:c.skus.map(s=>s.quote),attempt:view(c,a)};
});}
async function verifyCatalog(provider:V2OwnerTestProvider,c:V2OwnerTestConfig,sku:Sku){
 if(await provider.accountId()!==c.account)throw fail('V2_TEST_ACCOUNT_MISMATCH',503);
 if(!exactCatalogPrice(await provider.price(sku.priceId),sku)||!exactCatalogProduct(await provider.product(sku.productId),sku))throw fail('V2_TEST_PRICE_MISMATCH',503);
}
export async function startOwnerTestCheckout(c:V2OwnerTestConfig,provider:V2OwnerTestProvider,tenant:string,owner:string,sku:Sku,requestId:string){
 const a=await onAccount(c,async tx=>{
  await seatLock(tx,tenant);if(!await owned(tx,tenant,owner))throw fail('V2_TEST_OWNER_REQUIRED',403);
  const same=await tx.select().from(items).where(and(...attempts(tenant),sql`${items.data}->>'requestId'=${requestId}`)).limit(2);
  if(same.length>1)throw fail('V2_TEST_ATTEMPT_AMBIGUOUS');
  const prior=await current(tx,tenant);
  if(same.length){const existing=same[0];if(existing.createdByUserId!==owner||skuOf(c,existing)?.priceId!==sku.priceId||existing.data.plan!==sku.quote.key||existing.data.interval!==sku.quote.interval||prior&&prior.id!==existing.id)throw fail('V2_TEST_REQUEST_CONFLICT');return existing;}
  if(prior)throw fail('V2_TEST_RESUME_EXISTING_ATTEMPT');
  await newTenantOnly(tx,tenant);if(await countSeats(tx,tenant)>sku.quote.seatLimit)throw fail('V2_TEST_SEAT_LIMIT');
  const [saved]=await tx.insert(items).values({tenantId:tenant,createdByUserId:owner,moduleSlug:lane,itemType:attemptType,title:'V2 test plan checkout',status:'creating',data:{account:c.account,requestId,createdEpochSeconds:Math.floor(Date.now()/1000),plan:sku.quote.key,interval:sku.quote.interval,amountCents:sku.quote.amountCents,priceId:sku.priceId,productId:sku.productId,sessionId:null,subscriptionId:null,customerId:null}}).returning();
  return saved;
 });
 const result=(attempt:Attempt,url:string|null)=>({mode:'v2_owner_stripe_test',livePayment:false,entitlementChanged:false,attempt:view(c,attempt),checkoutUrl:url});
 if(!['creating','pending'].includes(a.status))return result(a,null);
 await verifyCatalog(provider,c,sku);
 let session:ProviderObject;
 if(typeof a.data.sessionId==='string')session=await provider.session(a.data.sessionId);
 else{
  // Stripe idempotency retention is finite. Never issue a late duplicate charge when the first create response was lost.
  if(typeof a.data.createdEpochSeconds!=='number'||!Number.isSafeInteger(a.data.createdEpochSeconds)||Math.floor(Date.now()/1000)-a.data.createdEpochSeconds>=23*3600||Math.floor(Date.now()/1000)<a.data.createdEpochSeconds)throw fail('V2_TEST_ATTEMPT_REVIEW_REQUIRED');
  session=await provider.createSession({mode:'subscription',client_reference_id:a.id,line_items:[{price:sku.priceId,quantity:1}],metadata:binding(a),subscription_data:{metadata:binding(a)},success_url:c.origin+'/app?page=tenant-settings&v2-owner-test=returned',cancel_url:c.origin+'/app?page=tenant-settings&v2-owner-test=canceled'},'operatoros-v2-owner-test:'+a.id);
 }
 if(!exactCheckoutBinding(session,a.id)||a.data.sessionId&&session.id!==a.data.sessionId)throw fail('V2_TEST_CHECKOUT_BINDING_INVALID',503);
 const url=session.status==='open'?exactCheckoutUrl(session.url):null;
 if(session.status==='open'&&!url)throw fail('V2_TEST_CHECKOUT_URL_INVALID',503);
 const confirmed=await onAccount(c,async tx=>{await seatLock(tx,tenant);if(!await owned(tx,tenant,owner))throw fail('V2_TEST_OWNER_REQUIRED',403);
  const actual=await byId(tx,a.id);if(!actual||actual.tenantId!==tenant||actual.createdByUserId!==owner||skuOf(c,actual)?.priceId!==sku.priceId||actual.data.sessionId&&actual.data.sessionId!==session.id)throw fail('V2_TEST_ATTEMPT_CHANGED');
  if(actual.status!=='creating'&&actual.status!=='pending')return actual;
  return actual.data.sessionId===session.id&&actual.status==='pending'?actual:update(tx,actual,'pending',{sessionId:String(session.id)});
 });
 return result(confirmed,confirmed.status==='pending'?url:null);
}

const checkoutTypes=new Set(['checkout.session.completed','checkout.session.async_payment_succeeded','checkout.session.async_payment_failed','checkout.session.expired']);
const invoiceTypes=new Set(['invoice.paid','invoice.payment_failed']);
const subscriptionTypes=new Set(['customer.subscription.created','customer.subscription.updated','customer.subscription.deleted','customer.subscription.paused','customer.subscription.resumed']);
const riskTypes=new Set(['charge.refunded','charge.dispute.created','radar.early_fraud_warning.created']);
export type OwnerTestEvent={id:string;livemode:boolean;account?:string;type:string;data:{object:ProviderObject}};
type ExactSub=NonNullable<ReturnType<typeof exactSubscription>>;
async function localRow(tx:Tx,c:V2OwnerTestConfig,a:Attempt,subId:string,sku:Sku){
 const marker=markerOf(c.account,subId);
 const owners=await tx.select({id:subscriptions.id,tenantId:subscriptions.tenantId}).from(subscriptions).where(eq(subscriptions.stripeSubscriptionId,marker)).limit(2);
 if(owners.length>1||owners[0]&&owners[0].tenantId!==a.tenantId)throw fail('V2_TEST_SUBSCRIPTION_BINDING_CONFLICT');
 const rows=await tx.select({sub:subscriptions,plan:subscriptionPlans}).from(subscriptions).innerJoin(subscriptionPlans,eq(subscriptionPlans.id,subscriptions.planId)).where(and(eq(subscriptions.tenantId,a.tenantId),eq(subscriptions.scopeType,'operatoros-v2'))).limit(2);
 if(rows.length>1)throw fail('V2_TEST_SUBSCRIPTION_AMBIGUOUS');const row=rows[0];
 if(row&&(row.sub.userId!==a.createdByUserId||row.sub.stripeSubscriptionId!==marker||row.plan.slug!==planSlug(sku.quote)||row.plan.price!==sku.quote.amountCents||row.plan.interval!==sku.quote.interval||row.plan.isActive!==true))throw fail('V2_TEST_SUBSCRIPTION_BINDING_CONFLICT');
 return row?.sub;
}
async function markLocal(tx:Tx,c:V2OwnerTestConfig,a:Attempt,sub:ExactSub,sku:Sku,status:'past_due'|'canceled'|'expired'){
 const row=await localRow(tx,c,a,sub.subscriptionId,sku);if(row&&row.status!=='canceled')await tx.update(subscriptions).set({status,cancelAtPeriodEnd:sub.cancelAtPeriodEnd,updatedAt:new Date()}).where(eq(subscriptions.id,row.id));
 return update(tx,a,status==='expired'?'period_expired':status,{subscriptionId:sub.subscriptionId,customerId:sub.customerId,cancelAtPeriodEnd:sub.cancelAtPeriodEnd});
}
async function grantPaid(tx:Tx,c:V2OwnerTestConfig,a:Attempt,sub:ExactSub,sku:Sku,invoiceId:string,intentId:string,chargeId:string){
 const row=await localRow(tx,c,a,sub.subscriptionId,sku);if(row?.status==='canceled')throw fail('V2_TEST_TERMINAL_SUBSCRIPTION');
 const previous=typeof a.data.paidEnd==='number'?a.data.paidEnd:null;
 if(previous!==null&&sub.end<previous)return a;
 if(previous!==null&&(sub.end===previous&&a.data.paidInvoiceId!==invoiceId||sub.end>previous&&sub.start!==previous))throw fail('V2_TEST_PERIOD_CONFLICT');
 if(await countSeats(tx,a.tenantId)>sku.quote.seatLimit)throw fail('V2_TEST_SEAT_LIMIT_SETTLEMENT');
 const period={status:'active' as const,currentPeriodStart:new Date(sub.start*1000),currentPeriodEnd:new Date(sub.end*1000),cancelAtPeriodEnd:sub.cancelAtPeriodEnd,updatedAt:new Date()};
 if(row)await tx.update(subscriptions).set(period).where(eq(subscriptions.id,row.id));
 else{
  // Plan rows stay disconnected from legacy Stripe billing. The provider SKU is pinned in the private attempt.
  await tx.insert(subscriptionPlans).values({name:'V2 '+sku.quote.label+' '+sku.quote.interval,slug:planSlug(sku.quote),price:sku.quote.amountCents,interval:sku.quote.interval,isActive:true}).onConflictDoNothing({target:subscriptionPlans.slug});
  const [plan]=await tx.select().from(subscriptionPlans).where(eq(subscriptionPlans.slug,planSlug(sku.quote))).limit(1);
  if(!plan||!plan.isActive||plan.price!==sku.quote.amountCents||plan.interval!==sku.quote.interval||plan.stripePriceId||plan.stripeProductId)throw fail('V2_TEST_PLAN_CONFLICT');
  await tx.insert(subscriptions).values({tenantId:a.tenantId,userId:a.createdByUserId,planId:plan.id,scopeType:'operatoros-v2',stripeSubscriptionId:markerOf(c.account,sub.subscriptionId),...period});
 }
 return update(tx,a,'active',{subscriptionId:sub.subscriptionId,customerId:sub.customerId,paidStart:sub.start,paidEnd:sub.end,paidInvoiceId:invoiceId,paymentIntentId:intentId,chargeId,cancelAtPeriodEnd:sub.cancelAtPeriodEnd});
}
async function matchedProviderObjects(provider:V2OwnerTestProvider,event:OwnerTestEvent){
 const obj=event.data.object;
 let session:ProviderObject|null=null,invoice:ProviderObject|null=null,sub:ProviderObject|null=null,charge:ProviderObject|null=null;
 if(checkoutTypes.has(event.type)){if(!isResource(obj.id,'cs_test'))throw fail('V2_TEST_EVENT_INVALID',400);session=await provider.session(obj.id);if(session.id!==obj.id||session.livemode!==false)throw fail('V2_TEST_EVENT_RESOURCE_MISMATCH');const sid=resourceId(session.subscription);if(sid){if(!isResource(sid,'sub'))throw fail('V2_TEST_EVENT_RESOURCE_MISMATCH');sub=await provider.subscription(sid);if(sub.id!==sid)throw fail('V2_TEST_EVENT_RESOURCE_MISMATCH');}}
 else if(invoiceTypes.has(event.type)){if(!isResource(obj.id,'in'))throw fail('V2_TEST_EVENT_INVALID',400);invoice=await provider.invoice(obj.id);if(invoice.id!==obj.id||invoice.livemode!==false)throw fail('V2_TEST_EVENT_RESOURCE_MISMATCH');const sid=invoiceSubscription(invoice);if(!sid)return null;if(!isResource(sid,'sub'))throw fail('V2_TEST_EVENT_RESOURCE_MISMATCH');sub=await provider.subscription(sid);if(sub.id!==sid)throw fail('V2_TEST_EVENT_RESOURCE_MISMATCH');}
 else if(subscriptionTypes.has(event.type)){if(!isResource(obj.id,'sub'))throw fail('V2_TEST_EVENT_INVALID',400);sub=await provider.subscription(obj.id);if(sub.id!==obj.id)throw fail('V2_TEST_EVENT_RESOURCE_MISMATCH');}
 else if(riskTypes.has(event.type)){
  const id=event.type==='charge.refunded'?obj.id:resourceId(obj.charge);if(!isResource(id,'ch'))throw fail('V2_TEST_EVENT_INVALID',400);charge=await provider.charge(id);
  if(charge.id!==id||charge.livemode!==false)throw fail('V2_TEST_EVENT_RESOURCE_MISMATCH');const pi=resourceId(charge.payment_intent);if(!isResource(pi,'pi'))return null;const payments=await provider.paymentsForIntent(pi);
  if(payments.has_more!==false||payments.data.length!==1)throw fail('V2_TEST_RISK_BINDING_AMBIGUOUS');const payment=payments.data[0];const iid=resourceId(payment.invoice);
  if(!isResource(iid,'in')||payment.livemode!==false||resourceId(payment.payment?.payment_intent)!==pi)throw fail('V2_TEST_EVENT_RESOURCE_MISMATCH');invoice=await provider.invoice(iid);if(invoice.id!==iid||invoice.livemode!==false)throw fail('V2_TEST_EVENT_RESOURCE_MISMATCH');const sid=invoiceSubscription(invoice);if(!sid)return null;if(!isResource(sid,'sub'))throw fail('V2_TEST_EVENT_RESOURCE_MISMATCH');sub=await provider.subscription(sid);if(sub.id!==sid)throw fail('V2_TEST_EVENT_RESOURCE_MISMATCH');
 }
 else return null;
 const source=session??sub;if(!source||source.metadata?.integration!==integration)return null;
 const attemptId=source.metadata?.attempt_id;if(!isUuid(attemptId)||sub&&sub.metadata?.attempt_id!==attemptId)throw fail('V2_TEST_EVENT_RESOURCE_MISMATCH');
 return {attemptId,session,invoice,sub,charge};
}
/** Signed event receipt is committed in the same transaction as the exact current entitlement. */
export async function processOwnerTestEvent(c:V2OwnerTestConfig,provider:V2OwnerTestProvider,event:OwnerTestEvent,raw:Buffer){
 if(!isResource(event.id,'evt')||event.livemode!==false||event.account&&event.account!==c.account||!event.data?.object)throw fail('V2_TEST_EVENT_INVALID',400);
 if(!checkoutTypes.has(event.type)&&!invoiceTypes.has(event.type)&&!subscriptionTypes.has(event.type)&&!riskTypes.has(event.type))return {outcome:'ignored'};
 const hash=digest(raw);
 return onAccount(c,async tx=>{
  const receipts=await tx.select().from(items).where(and(...scope(receiptType),sql`${items.data}->>'account'=${c.account}`,sql`${items.data}->>'eventId'=${event.id}`)).limit(2);
  if(receipts.length){if(receipts.length!==1||receipts[0].data.payloadHash!==hash)throw fail('V2_TEST_EVENT_REPLAY_CONFLICT');return {outcome:receipts[0].data.outcome,duplicate:true};}
  if(await provider.accountId()!==c.account)throw fail('V2_TEST_ACCOUNT_MISMATCH',503);
  const resolved=await matchedProviderObjects(provider,event);if(!resolved)return {outcome:'ignored'};
  const a=await byId(tx,resolved.attemptId);if(!a||a.data.account!==c.account)throw fail('V2_TEST_ATTEMPT_NOT_FOUND');
  await seatLock(tx,a.tenantId);if(!await owned(tx,a.tenantId,a.createdByUserId))throw fail('V2_TEST_OWNER_CHANGED');
  const sku=skuOf(c,a);if(!sku)throw fail('V2_TEST_PRICE_MISMATCH',503);
  const receipt=async(outcome:string)=>{await tx.insert(items).values({tenantId:a.tenantId,createdByUserId:a.createdByUserId,moduleSlug:lane,itemType:receiptType,title:'V2 test signed event receipt',status:'recorded',data:{account:c.account,attemptId:a.id,eventId:event.id,eventType:event.type,payloadHash:hash,outcome}});return {outcome,duplicate:false};};
  if(['canceled','risk_hold','expired'].includes(a.status))return receipt('terminal_ignored');
  if(!isResource(a.data.sessionId,'cs_test'))throw fail('V2_TEST_SESSION_NOT_SAVED',503);
  const session=resolved.session??await provider.session(a.data.sessionId);
  if(session.id!==a.data.sessionId||!exactCheckoutBinding(session,a.id))throw fail('V2_TEST_CHECKOUT_BINDING_INVALID');
  if(session.status==='expired'&&session.subscription==null&&a.data.subscriptionId==null){await update(tx,a,'expired');return receipt('expired_unpaid');}
  // A signed risk event may precede the successful checkout notification. Do not
  // record it as ordinary unpaid activity and later grant access. Hold the exact
  // test attempt once the provider invoice/charge/subscription relationship is
  // verified, even when the initial Checkout session has not yet completed.
  if(riskTypes.has(event.type)&&resolved.sub){
   const riskSub=exactSubscription(resolved.sub,sku,a.id),linkedSub=resourceId(session.subscription),linkedCustomer=resourceId(session.customer);
   if(!riskSub||linkedSub&&linkedSub!==riskSub.subscriptionId||linkedCustomer&&linkedCustomer!==riskSub.customerId||a.data.subscriptionId&&a.data.subscriptionId!==riskSub.subscriptionId||a.data.customerId&&a.data.customerId!==riskSub.customerId||!resolved.charge||!resolved.invoice||resourceId(resolved.charge.customer)!==riskSub.customerId||resourceId(resolved.invoice.customer)!==riskSub.customerId||invoiceSubscription(resolved.invoice)!==riskSub.subscriptionId||event.type==='charge.refunded'&&Number(resolved.charge.amount_refunded)<=0)throw fail('V2_TEST_RISK_BINDING_CONFLICT');
   await markLocal(tx,c,a,riskSub,sku,'past_due');const latest=await byId(tx,a.id);if(!latest)throw fail('V2_TEST_ATTEMPT_CHANGED');await update(tx,latest,'risk_hold',{riskEvent:event.type});return receipt('risk_hold');
  }
  if(session.status!=='complete'||session.payment_status!=='paid'){
   if(event.type==='invoice.paid'||event.type==='checkout.session.async_payment_succeeded')throw fail('V2_TEST_SETTLEMENT_NOT_READY',503);
   return receipt('awaiting_payment');
  }
  if(session.currency!=='usd'||session.amount_total!==sku.quote.amountCents)throw fail('V2_TEST_CHECKOUT_TOTAL_MISMATCH');
  const sid=resourceId(session.subscription);if(!isResource(sid,'sub'))throw fail('V2_TEST_SUBSCRIPTION_UNKNOWN');
  const subObj=resolved.sub??await provider.subscription(sid);if(subObj.id!==sid)throw fail('V2_TEST_SUBSCRIPTION_BINDING_CONFLICT');
  const sub=exactSubscription(subObj,sku,a.id);
  if(!sub||resourceId(session.customer)!==sub.customerId||a.data.subscriptionId&&a.data.subscriptionId!==sub.subscriptionId||a.data.customerId&&a.data.customerId!==sub.customerId)throw fail('V2_TEST_SUBSCRIPTION_BINDING_CONFLICT');

  if(['canceled','incomplete_expired'].includes(sub.status)){await markLocal(tx,c,a,sub,sku,'canceled');return receipt('canceled');}
  if(['past_due','unpaid','paused'].includes(sub.status)){await markLocal(tx,c,a,sub,sku,'past_due');return receipt('payment_required');}
  if(sub.status!=='active')return receipt('awaiting_payment');
  if(!isResource(sub.latestInvoiceId,'in'))throw fail('V2_TEST_INVOICE_UNKNOWN',503);
  if(resolved.invoice&&resolved.invoice.id!==sub.latestInvoiceId)return receipt('stale_invoice_ignored');
  const invoice=resolved.invoice??await provider.invoice(sub.latestInvoiceId);
  if(invoice.id!==sub.latestInvoiceId||invoiceSubscription(invoice)!==sub.subscriptionId||invoice.livemode!==false||resourceId(invoice.customer)!==sub.customerId)throw fail('V2_TEST_INVOICE_BINDING_CONFLICT');
  if(invoice.status!=='paid'){
   if(event.type==='invoice.payment_failed'){await markLocal(tx,c,a,sub,sku,'past_due');return receipt('payment_required');}
   if(event.type==='invoice.paid'||event.type==='checkout.session.async_payment_succeeded')throw fail('V2_TEST_SETTLEMENT_NOT_READY',503);
   return receipt('awaiting_payment');
  }
  if(!exactInvoicePayment(invoice,sub,sku))throw fail('V2_TEST_INVOICE_MISMATCH');
  const payments=await provider.invoicePayments(sub.latestInvoiceId);if(payments.has_more!==false||payments.data.length!==1)throw fail('V2_TEST_PAYMENT_AMBIGUOUS');const payment=payments.data[0],pi=resourceId(payment.payment?.payment_intent);
  if(!isResource(pi,'pi'))throw fail('V2_TEST_PAYMENT_UNVERIFIED',503);const intent=await provider.intent(pi),chargeId=resourceId(intent.latest_charge);
  if(intent.id!==pi||!isResource(chargeId,'ch'))throw fail('V2_TEST_PAYMENT_UNVERIFIED',503);const charge=await provider.charge(chargeId);
  if(charge.id!==chargeId||!exactPaidIntent(payment,sub.latestInvoiceId,intent,charge,sub.customerId,sku.quote.amountCents))throw fail('V2_TEST_PAYMENT_UNVERIFIED',503);
  const now=Math.floor(Date.now()/1000);if(sub.start>now||sub.end<=now){if(sub.end<=now&&a.data.paidEnd===sub.end){await markLocal(tx,c,a,sub,sku,'expired');return receipt('period_expired');}return receipt('outside_current_period');}
  // Out-of-order failure/update notifications cannot grant or extend access; only a signed success event may settle.
  const success=event.type==='invoice.paid'||event.type==='checkout.session.completed'||event.type==='checkout.session.async_payment_succeeded';
  if(!success){if(a.status==='active'&&a.data.paidInvoiceId===invoice.id&&a.data.paidEnd===sub.end){const row=await localRow(tx,c,a,sub.subscriptionId,sku);if(row?.status==='active'){await tx.update(subscriptions).set({cancelAtPeriodEnd:sub.cancelAtPeriodEnd,updatedAt:new Date()}).where(eq(subscriptions.id,row.id));await update(tx,a,'active',{cancelAtPeriodEnd:sub.cancelAtPeriodEnd});return receipt('paid_period_unchanged');}}return receipt('awaiting_signed_payment');}
  const saved=await grantPaid(tx,c,a,sub,sku,String(invoice.id),pi,chargeId);return receipt(saved===a?'stale_paid_period_ignored':'verified_test_payment');
 });
}
