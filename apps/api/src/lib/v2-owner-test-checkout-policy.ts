import { getV2PlanQuote, v2PlanContractSlug, V2_PLAN_KEYS } from '@operatoros/sdk';

export const V2_OWNER_TEST_SCOPE='operatoros-v2-owner-test-private';
export const V2_OWNER_TEST_ATTEMPT='checkout_attempt_v1';
export const V2_OWNER_TEST_EVENT='stripe_event_receipt_v1';
export const V2_OWNER_TEST_INTEGRATION='operatoros-v2-owner-test-v1';
export const V2_OWNER_TEST_SUB_MARKER='v2-owner-test:';
export type Quote=NonNullable<ReturnType<typeof getV2PlanQuote>>;
export type Sku={quote:Quote;priceId:string;productId:string};
export type V2OwnerTestConfig={account:string;key:string;signingSecret:string;origin:string;dbName:string;skus:Sku[]};
export type ProviderObject=Record<string,any>;
export function isResource(value:unknown,prefix:string):value is string{return typeof value==='string'&&new RegExp('^'+prefix+'_[A-Za-z0-9]+$').test(value);}
export function resourceId(value:unknown):string|null{return typeof value==='string'?value:value&&typeof value==='object'&&'id' in value&&typeof value.id==='string'?value.id:null;}
export function isUuid(value:unknown):value is string{return typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);}
export const planSlug=(q:Quote)=>v2PlanContractSlug(q);

/** Never enable in development, published production, common Stripe mode, or on a non-disposable database. */
export function ownerTestDatabaseName(env:Record<string,string|undefined>,capturedUrl?:string):string|null{
 if(env.NODE_ENV!=='test'||env.APP_ENV!=='test'||env.STRIPE_MODE!=='test'||env.STRIPE_SECRET_KEY||
    env.OPERATOROS_V2_OWNER_TEST_CHECKOUT!=='1'||env.OPERATOROS_V2_SUBSCRIPTION_ACCESS!=='1'||
    env.PARITY_DATABASE_IS_DISPOSABLE!=='1'||!env.DATABASE_URL||!capturedUrl||env.DATABASE_URL!==capturedUrl||env.OPERATOROS_V2_STRIPE_SANDBOX_CHECKOUT==='1'||env.OPERATOROS_V2_CHECKOUT_FIXTURE==='1')return null;
 try{const u=new URL(env.DATABASE_URL),name=u.pathname.slice(1);return ['postgres:','postgresql:'].includes(u.protocol)&&u.hostname==='127.0.0.1'&&!!u.port&&!u.search&&!u.hash&&/^[a-z0-9_-]{6,63}$/i.test(name)&&/(?:^|[_-])(?:test|phase21|ci|disposable)(?:[_-]|$)/i.test(name)?name:null;}catch{return null;}
}
export function ownerTestCheckoutConfig(env:Record<string,string|undefined>,capturedUrl:string|undefined):V2OwnerTestConfig|null{
 const dbName=ownerTestDatabaseName(env,capturedUrl),key=env.OPERATOROS_V2_OWNER_TEST_STRIPE_KEY,account=env.OPERATOROS_V2_OWNER_TEST_STRIPE_ACCOUNT,signingSecret=env.OPERATOROS_V2_OWNER_TEST_WEBHOOK_SECRET;
 if(!capturedUrl||!dbName||!key||!/^(rk|sk)_test_[A-Za-z0-9]+$/.test(key)||!isResource(account,'acct')||!signingSecret||!/^whsec_[A-Za-z0-9]{16,200}$/.test(signingSecret))return null;
 let origin:string;
 try{const u=new URL(env.OPERATOROS_V2_OWNER_TEST_RETURN_ORIGIN??'');if(u.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(u.hostname)||!u.port||u.username||u.password||u.pathname!=='/'||u.search||u.hash)return null;origin=u.origin;}catch{return null;}
 const skus:Sku[]=[];const usedPrice=new Set<string>(),usedProduct=new Map<string,string>();
 for(const plan of V2_PLAN_KEYS)for(const interval of ['month','year'] as const){const quote=getV2PlanQuote(plan,interval);if(!quote)continue;
  const productId=env[`OPERATOROS_V2_OWNER_TEST_PRODUCT_${plan.toUpperCase()}`],priceId=env[`OPERATOROS_V2_OWNER_TEST_PRICE_${plan.toUpperCase()}_${interval.toUpperCase()}`];
  // One explicitly configured pair is enough for an isolated test. Missing pairs are never offered.
  if(!priceId)continue;if(!isResource(priceId,'price')||!isResource(productId,'prod')||usedPrice.has(priceId)||usedProduct.has(productId)&&usedProduct.get(productId)!==plan)return null;
  usedPrice.add(priceId);usedProduct.set(productId,plan);skus.push({quote,priceId,productId});
 }
 return skus.length?{account,key,signingSecret,origin,dbName,skus}:null;
}

export function exactCatalogPrice(price:ProviderObject,sku:Sku){const q=sku.quote;return price.id===sku.priceId&&price.active===true&&price.livemode===false&&price.lookup_key===planSlug(q)&&resourceId(price.product)===sku.productId&&price.type==='recurring'&&price.billing_scheme==='per_unit'&&price.currency==='usd'&&price.unit_amount===q.amountCents&&price.recurring?.interval===q.interval&&price.recurring?.interval_count===1&&price.recurring?.usage_type==='licensed';}
export function exactCatalogProduct(product:ProviderObject,sku:Sku){return product.id===sku.productId&&product.active===true&&product.livemode===false&&product.metadata?.operatoros_catalog==='operatoros-v2'&&product.metadata?.operatoros_plan===sku.quote.key;}
export function exactCheckoutBinding(s:ProviderObject,attemptId:string){return s.livemode===false&&s.mode==='subscription'&&s.client_reference_id===attemptId&&s.metadata?.integration===V2_OWNER_TEST_INTEGRATION&&s.metadata?.attempt_id===attemptId&&isResource(s.id,'cs_test');}
export function exactCheckoutUrl(url:unknown):string|null{try{if(typeof url!=='string'||url.length>3000)return null;const u=new URL(url);return u.origin==='https://checkout.stripe.com'&&!u.username&&!u.password&&u.pathname.startsWith('/c/pay/')?u.href:null;}catch{return null;}}
export function exactSubscription(s:ProviderObject,sku:Sku,attemptId:string){
 if(!isResource(s.id,'sub')||s.livemode!==false||s.metadata?.integration!==V2_OWNER_TEST_INTEGRATION||s.metadata?.attempt_id!==attemptId||s.items?.has_more!==false||!Array.isArray(s.items?.data)||s.items.data.length!==1||s.pending_update!=null||s.pause_collection!=null)return null;
 const customer=resourceId(s.customer),item=s.items.data[0],start=item?.current_period_start,end=item?.current_period_end,duration=Number(end)-Number(start);
 if(!isResource(customer,'cus')||!isResource(item?.id,'si')||item.quantity!==1||!item.price||!exactCatalogPrice(item.price,sku)||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<=0||duration<(sku.quote.interval==='month'?27:364)*86400||duration>(sku.quote.interval==='month'?32:367)*86400)return null;
 return {subscriptionId:String(s.id),customerId:customer,itemId:String(item.id),start:Number(start),end:Number(end),cancelAtPeriodEnd:s.cancel_at_period_end===true,latestInvoiceId:resourceId(s.latest_invoice),status:String(s.status)};
}
export function invoiceSubscription(invoice:ProviderObject):string|null{return invoice.parent?.type==='subscription_details'?resourceId(invoice.parent.subscription_details?.subscription):null;}
export function exactInvoicePayment(invoice:ProviderObject,sub:NonNullable<ReturnType<typeof exactSubscription>>,sku:Sku){
 const line=invoice.lines?.data?.[0],amount=sku.quote.amountCents;
 return isResource(invoice.id,'in')&&invoice.id===sub.latestInvoiceId&&invoice.livemode===false&&invoice.status==='paid'&&invoice.collection_method==='charge_automatically'&&['subscription_create','subscription_cycle'].includes(invoice.billing_reason)&&invoiceSubscription(invoice)===sub.subscriptionId&&resourceId(invoice.customer)===sub.customerId&&invoice.currency==='usd'&&invoice.amount_due===amount&&invoice.amount_paid===amount&&invoice.amount_remaining===0&&invoice.total===amount&&invoice.lines?.has_more===false&&Array.isArray(invoice.lines?.data)&&invoice.lines.data.length===1&&line?.quantity===1&&line?.currency==='usd'&&line?.amount===amount&&line.period?.start===sub.start&&line.period?.end===sub.end&&line.parent?.type==='subscription_item_details'&&line.parent.subscription_item_details?.subscription_item===sub.itemId&&line.parent.subscription_item_details?.proration===false&&line.pricing?.type==='price_details'&&resourceId(line.pricing.price_details?.price)===sku.priceId&&line.pricing.price_details?.product===sku.productId;
}
export function exactPaidIntent(payment:ProviderObject,invoiceId:string,intent:ProviderObject,charge:ProviderObject,customerId:string,amount:number){
 return payment.status==='paid'&&payment.livemode===false&&resourceId(payment.invoice)===invoiceId&&payment.amount_paid===amount&&payment.currency==='usd'&&payment.payment?.type==='payment_intent'&&resourceId(payment.payment.payment_intent)===intent.id&&isResource(intent.id,'pi')&&intent.livemode===false&&intent.status==='succeeded'&&intent.amount_received===amount&&intent.currency==='usd'&&resourceId(intent.customer)===customerId&&resourceId(intent.latest_charge)===charge.id&&isResource(charge.id,'ch')&&charge.livemode===false&&charge.status==='succeeded'&&charge.paid===true&&charge.refunded===false&&charge.amount_refunded===0&&charge.disputed===false&&charge.amount===amount&&charge.currency==='usd'&&resourceId(charge.customer)===customerId&&resourceId(charge.payment_intent)===intent.id;
}
