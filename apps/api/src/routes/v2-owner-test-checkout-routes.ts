import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import {authenticate} from '../lib/auth.js';
import {resolveTenantContext} from '../lib/tenant-auth.js';
import {currentOwnerTestCheckoutConfig,ownerTestCheckoutStatus,startOwnerTestCheckout,processOwnerTestEvent,type OwnerTestEvent} from '../lib/v2-owner-test-checkout.js';
import {isUuid,type V2OwnerTestConfig} from '../lib/v2-owner-test-checkout-policy.js';
import {stripeOwnerTestProvider,verifyOwnerTestEvent,type V2OwnerTestProvider} from '../lib/v2-owner-test-stripe.js';

const root='/v1/billing/v2/owner-test';
function safeError(reply:FastifyReply,error:unknown){const e=error as {code?:unknown;statusCode?:unknown};const code=typeof e?.code==='string'&&/^V2_TEST_[A-Z_]+$/.test(e.code)?e.code:'V2_TEST_PROVIDER_UNAVAILABLE';const status=typeof e?.statusCode==='number'&&[400,403,409,503].includes(e.statusCode)&&code!=='V2_TEST_PROVIDER_UNAVAILABLE'?e.statusCode:503;return reply.code(status).send({code,error:'Test checkout could not be completed or verified. No live payment was authorized.'});}
async function selectedOwner(request:FastifyRequest){const ctx=await resolveTenantContext(request),owner=(request as {user?:{id?:string}}).user?.id;
 return owner&&ctx&&ctx.role==='owner'&&ctx.membershipRole==='owner'&&!ctx.viaPlatformRole&&ctx.status==='active'&&request.headers['x-tenant-id']===ctx.tenantId?{tenant:ctx.tenantId,owner}:null;
}
/** This is a dedicated Stripe test-account webhook, never the legacy or production destination. */
export function registerV2OwnerTestCheckout(app:FastifyInstance,createProvider:(c:V2OwnerTestConfig)=>V2OwnerTestProvider=stripeOwnerTestProvider){
 if(!currentOwnerTestCheckoutConfig())return;
 app.get(root+'/status',{preHandler:[authenticate]},async(req,reply)=>{reply.header('Cache-Control','private, no-store');const c=currentOwnerTestCheckoutConfig();if(!c)return reply.code(404).send({code:'V2_TEST_DISABLED'});
  const who=await selectedOwner(req);if(!who)return reply.code(403).send({code:'V2_TEST_OWNER_REQUIRED'});
  try{return await ownerTestCheckoutStatus(c,who.tenant,who.owner);}catch(e){return safeError(reply,e);}
 });
 app.post(root+'/checkout',{preHandler:[authenticate],bodyLimit:2000},async(req,reply)=>{reply.header('Cache-Control','private, no-store');const c=currentOwnerTestCheckoutConfig();if(!c)return reply.code(404).send({code:'V2_TEST_DISABLED'});const who=await selectedOwner(req);if(!who)return reply.code(403).send({code:'V2_TEST_OWNER_REQUIRED'});
  const body=req.body as Record<string,unknown>|null;
  if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==3||!['plan','interval','requestId'].every(k=>Object.hasOwn(body,k))||!isUuid(body.requestId))return reply.code(400).send({code:'V2_TEST_REQUEST_INVALID'});
  const sku=c.skus.find(s=>s.quote.key===body.plan&&s.quote.interval===body.interval);if(!sku)return reply.code(400).send({code:'V2_TEST_SKU_UNAVAILABLE'});
  try{return await startOwnerTestCheckout(c,createProvider(c),who.tenant,who.owner,sku,body.requestId);}catch(e){return safeError(reply,e);}
 });
 app.post(root+'/webhook',{bodyLimit:256000},async(req,reply)=>{reply.header('Cache-Control','no-store');const c=currentOwnerTestCheckoutConfig();if(!c)return reply.code(404).send({code:'V2_TEST_DISABLED'});const raw=(req as {rawBody?:unknown}).rawBody,signature=req.headers['stripe-signature'];
  if(!Buffer.isBuffer(raw)||typeof signature!=='string')return reply.code(400).send({code:'V2_TEST_SIGNATURE_INVALID'});
  let event:OwnerTestEvent;try{event=verifyOwnerTestEvent(c,raw,signature) as unknown as OwnerTestEvent;}catch{return reply.code(400).send({code:'V2_TEST_SIGNATURE_INVALID'});}
  try{return await processOwnerTestEvent(c,createProvider(c),event,raw);}catch(e){return safeError(reply,e);}
 });
}
