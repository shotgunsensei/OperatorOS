import Stripe from 'stripe';
import type { ProviderObject,V2OwnerTestConfig } from './v2-owner-test-checkout-policy.js';

export type ProviderList={has_more:boolean;data:ProviderObject[]};
/** All operations are read-only except creation of a single idempotent test Checkout session. */
export interface V2OwnerTestProvider {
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
}
export function stripeOwnerTestProvider(config:V2OwnerTestConfig):V2OwnerTestProvider{
 const client=new Stripe(config.key,{maxNetworkRetries:0,timeout:8000});
 return {
  accountId:async()=>(await client.accounts.retrieve()).id,
  price:id=>client.prices.retrieve(id),product:id=>client.products.retrieve(id),
  createSession:(data,key)=>client.checkout.sessions.create(data,{idempotencyKey:key}),
  session:id=>client.checkout.sessions.retrieve(id),subscription:id=>client.subscriptions.retrieve(id),
  invoice:id=>client.invoices.retrieve(id),invoicePayments:id=>client.invoicePayments.list({invoice:id,limit:2}),
  paymentsForIntent:id=>client.invoicePayments.list({payment:{type:'payment_intent',payment_intent:id},limit:2}),
  intent:id=>client.paymentIntents.retrieve(id),charge:id=>client.charges.retrieve(id),
 };
}
/** Stripe's SDK verifies exact raw bytes and timestamp tolerance; no provider network access. */
export function verifyOwnerTestEvent(config:V2OwnerTestConfig,raw:Buffer,signature:string){return new Stripe(config.key).webhooks.constructEvent(raw,signature,config.signingSecret);}
