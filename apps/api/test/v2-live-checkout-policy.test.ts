import {test} from 'node:test';
import assert from 'node:assert/strict';
import {getV2PlanQuote,getV2ContractQuote,v2PlanContractSlug,v2LivePriceLookupKey} from '@operatoros/sdk';
import {liveCheckoutConfig,exactCatalogPrice,exactCatalogProduct,exactCheckoutBinding,exactLiveWebhookEndpoint,V2_LIVE_WEBHOOK_URL,V2_LIVE_WEBHOOK_EVENTS,exactLivePortalConfig} from '../src/lib/v2-live-checkout-policy.js';

test('discounted annual quotes do not reprice historical paid annual subscriptions',()=>{
 const plans=[['tenant10',5000,50000,60000],['tenant25',10000,100000,120000],['tenant50',20000,200000,240000]] as const;
 for(const [plan,month,year,prior] of plans){
  assert.equal(getV2PlanQuote(plan,'month')?.amountCents,month);
  const quote=getV2PlanQuote(plan,'year')!;
  assert.equal(quote.amountCents,year);
  assert.equal(v2PlanContractSlug(quote),'operatoros-v2-'+plan+'-year-v2');
  assert.equal(getV2ContractQuote(v2PlanContractSlug(quote),'year',year)?.amountCents,year);
  assert.equal(getV2ContractQuote('operatoros-v2-'+plan+'-year','year',prior)?.amountCents,prior);
  assert.equal(getV2ContractQuote('operatoros-v2-'+plan+'-year','year',year),null);
  assert.equal(getV2ContractQuote(v2PlanContractSlug(quote),'year',prior),null);
 }
 assert.equal(getV2PlanQuote('solo','month')?.amountCents,1000);
 assert.equal(getV2PlanQuote('solo','year'),null);
});
test('live checkout is default-off and verifies exact provider account mode/catalog pins',()=>{
 const env={NODE_ENV:'production',APP_ENV:'production',OPERATOROS_V2_LIVE_CHECKOUT:'1',OPERATOROS_V2_SUBSCRIPTION_ACCESS:'1',
  OPERATOROS_V2_LIVE_STRIPE_KEY:'sk_live_NotActualFixture',OPERATOROS_V2_LIVE_STRIPE_ACCOUNT:'acct_Fixture',
  OPERATOROS_V2_LIVE_WEBHOOK_SECRET:'whsec_NotActualFixtureSecret',OPERATOROS_V2_LIVE_WEBHOOK_ENDPOINT:'we_Fixture',OPERATOROS_V2_LIVE_PORTAL_CONFIGURATION:'bpc_Fixture',OPERATOROS_V2_LIVE_PRODUCT_TENANT10:'prod_Fixture',
  OPERATOROS_V2_LIVE_PRICE_TENANT10_YEAR:'price_Fixture'};
 assert.equal(liveCheckoutConfig({...env,OPERATOROS_V2_LIVE_CHECKOUT:'0'}),null);
 assert.equal(liveCheckoutConfig({...env,NODE_ENV:'test'}),null);
 assert.equal(liveCheckoutConfig({...env,OPERATOROS_V2_LIVE_STRIPE_KEY:'sk_test_NotActualFixture'}),null);
 assert.equal(liveCheckoutConfig({...env,OPERATOROS_V2_OWNER_TEST_CHECKOUT:'1'}),null);
 assert.equal(liveCheckoutConfig({...env,OPERATOROS_BILLING_WEBHOOK_SIGNING_SECRET:env.OPERATOROS_V2_LIVE_WEBHOOK_SECRET}),null);
 assert.equal(liveCheckoutConfig({...env,OPERATOROS_V2_LIVE_PRICE_TENANT10_YEAR:''}),null);
 const config=liveCheckoutConfig(env)!;assert.equal(config.skus.length,1);assert.equal(config.origin,'https://app.operatoros.net');
 const endpoint={id:'we_Fixture',livemode:true,status:'enabled',url:V2_LIVE_WEBHOOK_URL,enabled_events:[...V2_LIVE_WEBHOOK_EVENTS]};
 assert.equal(exactLiveWebhookEndpoint(endpoint,config),true);
 assert.equal(exactLiveWebhookEndpoint({...endpoint,url:'https://api.operatoros.net/v1/billing/webhook'},config),false);
 assert.equal(exactLiveWebhookEndpoint({...endpoint,enabled_events:['*']},config),false);
 const portal={id:'bpc_Fixture',livemode:true,active:true,features:{subscription_update:{enabled:false},subscription_cancel:{enabled:true,mode:'at_period_end'},payment_method_update:{enabled:true},invoice_history:{enabled:true}}};
 assert.equal(exactLivePortalConfig(portal,'bpc_Fixture'),true);
 assert.equal(exactLivePortalConfig({...portal,features:{...portal.features,subscription_update:{enabled:true}}},'bpc_Fixture'),false);
 const sku=config.skus[0];
 const price={id:sku.priceId,active:true,livemode:true,lookup_key:v2LivePriceLookupKey(sku.quote),product:sku.productId,type:'recurring',billing_scheme:'per_unit',currency:'usd',unit_amount:50000,recurring:{interval:'year',interval_count:1,usage_type:'licensed'}};
 const product={id:sku.productId,active:true,livemode:true,metadata:{operatoros_catalog:'operatoros-v2',operatoros_plan:'tenant10'}};
 assert.equal(exactCatalogPrice(price,sku),true);assert.equal(exactCatalogProduct(product,sku),true);
 for(const invalid of [{unit_amount:60000},{livemode:false},{currency:'eur'},{lookup_key:'legacy_price'},{recurring:{interval:'month',interval_count:1,usage_type:'licensed'}},{transform_quantity:{divide_by:10,round:'up'}}])assert.equal(exactCatalogPrice({...price,...invalid},sku),false);
 const bound={id:'cs_live_Fixture',livemode:true,mode:'subscription',client_reference_id:'attempt',metadata:{integration:'operatoros-v2-live-v1',attempt_id:'attempt'}};
 assert.equal(exactCheckoutBinding(bound,'attempt'),true);
 assert.equal(exactCheckoutBinding({...bound,id:'cs_test_Fixture',livemode:false},'attempt'),false);
 assert.equal(exactCheckoutBinding(bound,'different'),false);
});
