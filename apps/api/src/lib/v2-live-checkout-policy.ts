import { getV2PlanQuote, v2PlanContractSlug, v2LivePriceLookupKey, V2_PLAN_KEYS } from '@operatoros/sdk';
import { isResource, resourceId, isUuid, type ProviderObject } from './v2-owner-test-checkout-policy.js';
export { isResource, resourceId, isUuid, type ProviderObject };

// This lane never uses the owner-test fixture or legacy Stripe processor.
export const V2_LIVE_SCOPE='operatoros-v2-live-private';
export const V2_LIVE_ATTEMPT='checkout_attempt_v1';
export const V2_LIVE_EVENT='stripe_event_receipt_v1';
export const V2_LIVE_INTEGRATION='operatoros-v2-live-v1';
export const V2_LIVE_SUB_MARKER='v2-live:';
export const planSlug=v2PlanContractSlug;
export type Quote=NonNullable<ReturnType<typeof getV2PlanQuote>>;
export type Sku={quote:Quote;priceId:string;productId:string};
export type V2LiveConfig={account:string;key:string;signingSecret:string;origin:string;skus:Sku[];portalConfiguration:string|null;newSalesPaused:boolean};

export function liveCheckoutConfig(env:Record<string,string|undefined>):V2LiveConfig|null {
 if(env.NODE_ENV!=='production'||env.APP_ENV!=='production'||env.OPERATOROS_V2_LIVE_CHECKOUT!=='1'||
    env.OPERATOROS_V2_SUBSCRIPTION_ACCESS!=='1'||env.OPERATOROS_V2_OWNER_TEST_CHECKOUT==='1'||
    env.OPERATOROS_V2_STRIPE_SANDBOX_CHECKOUT==='1'||env.OPERATOROS_V2_CHECKOUT_FIXTURE==='1'||
    env.PARITY_DATABASE_IS_DISPOSABLE==='1'||env.OPERATOROS_DETERMINISTIC_PROVIDER_MODE==='1')return null;
 const key=env.OPERATOROS_V2_LIVE_STRIPE_KEY,account=env.OPERATOROS_V2_LIVE_STRIPE_ACCOUNT,signingSecret=env.OPERATOROS_V2_LIVE_WEBHOOK_SECRET;
 if(!key||!/^(rk|sk)_live_[A-Za-z0-9]+$/.test(key)||!isResource(account,'acct')||!signingSecret||
    !/^whsec_[A-Za-z0-9]{16,200}$/.test(signingSecret)||signingSecret===env.OPERATOROS_BILLING_WEBHOOK_SIGNING_SECRET||
    signingSecret===env.STRIPE_WEBHOOK_SECRET)return null;
 const origin='https://app.operatoros.net';
 const skus:Sku[]=[];const usedPrice=new Set<string>(),usedProduct=new Map<string,string>();
 for(const plan of V2_PLAN_KEYS)for(const interval of ['month','year'] as const){
  const quote=getV2PlanQuote(plan,interval);if(!quote)continue;
  const productId=env['OPERATOROS_V2_LIVE_PRODUCT_'+plan.toUpperCase()],priceId=env['OPERATOROS_V2_LIVE_PRICE_'+plan.toUpperCase()+'_'+interval.toUpperCase()];
  // Never derive a Stripe price from a legacy plan or a displayed USD amount.
  if(!priceId)continue;
  if(!isResource(priceId,'price')||!isResource(productId,'prod')||usedPrice.has(priceId)||
      usedProduct.has(productId)&&usedProduct.get(productId)!==plan)return null;
  usedPrice.add(priceId);usedProduct.set(productId,plan);skus.push({quote,priceId,productId});
 }
 const portal=env.OPERATOROS_V2_LIVE_PORTAL_CONFIGURATION;
 return skus.length?{account,key,signingSecret,origin,skus,portalConfiguration:isResource(portal,'bpc')?portal:null,
   newSalesPaused:env.OPERATOROS_V2_LIVE_NEW_SALES_PAUSED==='1'}:null;
}

export function exactCatalogPrice(price:ProviderObject,sku:Sku,requireActive=true){const q=sku.quote;return price.id===sku.priceId&&(!requireActive||price.active===true)&&price.livemode===true&&price.lookup_key===v2LivePriceLookupKey(q)&&resourceId(price.product)===sku.productId&&price.type==='recurring'&&price.billing_scheme==='per_unit'&&price.transform_quantity==null&&price.custom_unit_amount==null&&price.currency==='usd'&&price.unit_amount===q.amountCents&&price.recurring?.interval===q.interval&&price.recurring?.interval_count===1&&price.recurring?.usage_type==='licensed';}
export function exactCatalogProduct(product:ProviderObject,sku:Sku){return product.id===sku.productId&&product.active===true&&product.livemode===true&&product.metadata?.operatoros_catalog==='operatoros-v2'&&product.metadata?.operatoros_plan===sku.quote.key;}
export function exactCheckoutBinding(s:ProviderObject,attemptId:string){return s.livemode===true&&s.mode==='subscription'&&s.client_reference_id===attemptId&&s.metadata?.integration===V2_LIVE_INTEGRATION&&s.metadata?.attempt_id===attemptId&&isResource(s.id,'cs_live');}
export function exactCheckoutUrl(url:unknown):string|null{try{if(typeof url!=='string'||url.length>3000)return null;const u=new URL(url);return u.origin==='https://checkout.stripe.com'&&!u.username&&!u.password&&u.pathname.startsWith('/c/pay/')?u.href:null;}catch{return null;}}
export function exactSubscription(s:ProviderObject,sku:Sku,attemptId:string){
 if(!isResource(s.id,'sub')||s.livemode!==true||s.metadata?.integration!==V2_LIVE_INTEGRATION||s.metadata?.attempt_id!==attemptId||s.items?.has_more!==false||!Array.isArray(s.items?.data)||s.items.data.length!==1||s.pending_update!=null||s.pause_collection!=null)return null;
 const customer=resourceId(s.customer),item=s.items.data[0],start=item?.current_period_start,end=item?.current_period_end,duration=Number(end)-Number(start);
 if(!isResource(customer,'cus')||!isResource(item?.id,'si')||item.quantity!==1||!item.price||!exactCatalogPrice(item.price,sku,false)||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<=0||duration<(sku.quote.interval==='month'?27:364)*86400||duration>(sku.quote.interval==='month'?32:367)*86400)return null;
 return {subscriptionId:String(s.id),customerId:customer,itemId:String(item.id),start:Number(start),end:Number(end),cancelAtPeriodEnd:s.cancel_at_period_end===true,latestInvoiceId:resourceId(s.latest_invoice),status:String(s.status)};
}
export function invoiceSubscription(invoice:ProviderObject):string|null{return invoice.parent?.type==='subscription_details'?resourceId(invoice.parent.subscription_details?.subscription):null;}
export function exactInvoicePayment(invoice:ProviderObject,sub:NonNullable<ReturnType<typeof exactSubscription>>,sku:Sku){
 const line=invoice.lines?.data?.[0],amount=sku.quote.amountCents;
 return isResource(invoice.id,'in')&&invoice.id===sub.latestInvoiceId&&invoice.livemode===true&&invoice.status==='paid'&&invoice.collection_method==='charge_automatically'&&['subscription_create','subscription_cycle'].includes(invoice.billing_reason)&&invoiceSubscription(invoice)===sub.subscriptionId&&resourceId(invoice.customer)===sub.customerId&&invoice.currency==='usd'&&invoice.amount_due===amount&&invoice.amount_paid===amount&&invoice.amount_remaining===0&&invoice.total===amount&&invoice.lines?.has_more===false&&Array.isArray(invoice.lines?.data)&&invoice.lines.data.length===1&&line?.quantity===1&&line?.currency==='usd'&&line?.amount===amount&&line.period?.start===sub.start&&line.period?.end===sub.end&&line.parent?.type==='subscription_item_details'&&line.parent.subscription_item_details?.subscription_item===sub.itemId&&line.parent.subscription_item_details?.proration===false&&line.pricing?.type==='price_details'&&resourceId(line.pricing.price_details?.price)===sku.priceId&&line.pricing.price_details?.product===sku.productId;
}
export function exactPaidIntent(payment:ProviderObject,invoiceId:string,intent:ProviderObject,charge:ProviderObject,customerId:string,amount:number){
 return payment.status==='paid'&&payment.livemode===true&&resourceId(payment.invoice)===invoiceId&&payment.amount_paid===amount&&payment.currency==='usd'&&payment.payment?.type==='payment_intent'&&resourceId(payment.payment.payment_intent)===intent.id&&isResource(intent.id,'pi')&&intent.livemode===true&&intent.status==='succeeded'&&intent.amount_received===amount&&intent.currency==='usd'&&resourceId(intent.customer)===customerId&&resourceId(intent.latest_charge)===charge.id&&isResource(charge.id,'ch')&&charge.livemode===true&&charge.status==='succeeded'&&charge.paid===true&&charge.refunded===false&&charge.amount_refunded===0&&charge.disputed===false&&charge.amount===amount&&charge.currency==='usd'&&resourceId(charge.customer)===customerId&&resourceId(charge.payment_intent)===intent.id;
}
