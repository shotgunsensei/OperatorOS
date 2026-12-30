import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import {authenticate} from '../lib/auth.js';
import {resolveTenantContext} from '../lib/tenant-auth.js';
import {currentLiveCheckoutConfig,liveCheckoutStatus,startLiveCheckout,processLiveEvent,createLivePortal,type LiveEvent} from '../lib/v2-live-checkout.js';
import {isUuid,type V2LiveConfig} from '../lib/v2-live-checkout-policy.js';
import {stripeLiveProvider,verifyLiveEvent,type V2LiveProvider} from '../lib/v2-live-stripe.js';

const root='/v1/billing/v2/live';
function safeError(reply:FastifyReply,error:unknown){const e=error as {code?:unknown;statusCode?:unknown};const code=typeof e?.code==='string'&&/^V2_LIVE_[A-Z_]+$/.test(e.code)?e.code:'V2_LIVE_PROVIDER_UNAVAILABLE';const status=typeof e?.statusCode==='number'&&[400,403,409,503].includes(e.statusCode)&&code!=='V2_LIVE_PROVIDER_UNAVAILABLE'?e.statusCode:503;return reply.code(status).send({code,error:'Subscription action could not be completed or verified. Refresh saved billing status before retrying.'});}
async function selectedOwner(request:FastifyRequest){const ctx=await resolveTenantContext(request),owner=(request as {user?:{id?:string}}).user?.id;
 return owner&&ctx&&ctx.role==='owner'&&ctx.membershipRole==='owner'&&!ctx.viaPlatformRole&&ctx.status==='active'&&request.headers['x-tenant-id']===ctx.tenantId?{tenant:ctx.tenantId,owner}:null;
}
/** Dedicated live checkout and signed exact-account webhook, never the owner-test or legacy destination. */
export function registerV2LiveCheckout(app:FastifyInstance,createProvider:(c:V2LiveConfig)=>V2LiveProvider=stripeLiveProvider){
 app.get(root+'/status',{preHandler:[authenticate]},async(req,reply)=>{reply.header('Cache-Control','private, no-store');const c=currentLiveCheckoutConfig();
  const who=await selectedOwner(req);if(!who)return reply.code(403).send({code:'V2_LIVE_OWNER_REQUIRED'});
  try{return await liveCheckoutStatus(c,who.tenant,who.owner);}catch(e){return safeError(reply,e);}
 });
 app.post(root+'/checkout',{preHandler:[authenticate],bodyLimit:2000},async(req,reply)=>{reply.header('Cache-Control','private, no-store');const c=currentLiveCheckoutConfig();if(!c)return reply.code(404).send({code:'V2_LIVE_DISABLED'});const who=await selectedOwner(req);if(!who)return reply.code(403).send({code:'V2_LIVE_OWNER_REQUIRED'});
  const body=req.body as Record<string,unknown>|null;
  if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==3||!['plan','interval','requestId'].every(k=>Object.hasOwn(body,k))||!isUuid(body.requestId))return reply.code(400).send({code:'V2_LIVE_REQUEST_INVALID'});
  const sku=c.skus.find(s=>s.quote.key===body.plan&&s.quote.interval===body.interval);if(!sku)return reply.code(400).send({code:'V2_LIVE_SKU_UNAVAILABLE'});
  try{return await startLiveCheckout(c,createProvider(c),who.tenant,who.owner,sku,body.requestId);}catch(e){return safeError(reply,e);}
 });
 app.post(root+'/portal',{preHandler:[authenticate]},async(req,reply)=>{reply.header('Cache-Control','private, no-store');const c=currentLiveCheckoutConfig();if(!c)return reply.code(503).send({code:'V2_LIVE_DISABLED'});const who=await selectedOwner(req);if(!who)return reply.code(403).send({code:'V2_LIVE_OWNER_REQUIRED'});try{return await createLivePortal(c,createProvider(c),who.tenant,who.owner);}catch(e){return safeError(reply,e);}});
 app.post(root+'/webhook',{bodyLimit:256000},async(req,reply)=>{reply.header('Cache-Control','no-store');const c=currentLiveCheckoutConfig();if(!c)return reply.code(404).send({code:'V2_LIVE_DISABLED'});const raw=(req as {rawBody?:unknown}).rawBody,signature=req.headers['stripe-signature'];
  if(!Buffer.isBuffer(raw)||typeof signature!=='string')return reply.code(400).send({code:'V2_LIVE_SIGNATURE_INVALID'});
  let event:LiveEvent;try{event=verifyLiveEvent(c,raw,signature) as unknown as LiveEvent;}catch{return reply.code(400).send({code:'V2_LIVE_SIGNATURE_INVALID'});}
  try{return await processLiveEvent(c,createProvider(c),event,raw);}catch(e){return safeError(reply,e);}
 });
}
