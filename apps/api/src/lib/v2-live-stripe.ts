import Stripe from 'stripe';
import type { ProviderObject,V2LiveConfig } from './v2-live-checkout-policy.js';

export type ProviderList={has_more:boolean;data:ProviderObject[]};
/** All operations are read-only except creation of a single idempotent live Checkout session. */
export interface V2LiveProvider {
 accountId():Promise<string>;
 price(id:string):Promise<ProviderObject>;
 product(id:string):Promise<ProviderObject>;
 createSession(data:Stripe.Checkout.SessionCreateParams,key:string):Promise<ProviderObject>;
 session(id:string):Promise<ProviderObject>;
 subscription(id:string):Promise<ProviderObject>;
 invoice(id:string):Promise<ProviderObject>;
 invoicePayments(id:string):Promise<ProviderList>;
 paymentsForIntent(id:string):Promise<ProviderList>;
 intent(id:string):Promise<ProviderObject>;
 charge(id:string):Promise<ProviderObject>;
 webhookEndpoint(id:string):Promise<ProviderObject>;
 portalConfig(id:string):Promise<ProviderObject>;
 createPortal(customer:string,configuration:string,returnUrl:string):Promise<ProviderObject>;
}
export function stripeLiveProvider(config:V2LiveConfig):V2LiveProvider{
 const client=new Stripe(config.key,{maxNetworkRetries:0,timeout:8000});
 return {
  accountId:async()=>(await client.accounts.retrieve()).id,
  price:id=>client.prices.retrieve(id),product:id=>client.products.retrieve(id),
  createSession:(data,key)=>client.checkout.sessions.create(data,{idempotencyKey:key}),
  session:id=>client.checkout.sessions.retrieve(id),subscription:id=>client.subscriptions.retrieve(id),
  invoice:id=>client.invoices.retrieve(id),invoicePayments:id=>client.invoicePayments.list({invoice:id,limit:2}),
  paymentsForIntent:id=>client.invoicePayments.list({payment:{type:'payment_intent',payment_intent:id},limit:2}),
  intent:id=>client.paymentIntents.retrieve(id),charge:id=>client.charges.retrieve(id),
  webhookEndpoint:id=>client.webhookEndpoints.retrieve(id),
  portalConfig:id=>client.billingPortal.configurations.retrieve(id),
  createPortal:(customer,configuration,return_url)=>client.billingPortal.sessions.create({customer,configuration,return_url}),
 };
}
/** Stripe's SDK verifies exact raw bytes and timestamp tolerance; no provider network access. */
export function verifyLiveEvent(config:V2LiveConfig,raw:Buffer,signature:string){return new Stripe(config.key).webhooks.constructEvent(raw,signature,config.signingSecret);}
