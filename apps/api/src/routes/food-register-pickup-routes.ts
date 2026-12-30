import type { FastifyInstance,FastifyReply,FastifyRequest } from 'fastify';
import { z } from 'zod';
import { createHmac } from 'node:crypto';
import { checkPersistentAuthRateLimit } from '../lib/auth-request-limits.js';
import { requireSessionSecret } from '../lib/session-secret.js';
import { getRequestHostRole,getRequestPublicOrigin } from '../lib/public-url.js';
import { requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext } from '../lib/tenant-auth.js';
import { admitRegisterPickup,endRegisterPickup,readRegisterPickupBoard,readRegisterPickupStaffQueue,readUnadmittedRegisterPickups,readRegisterPickupStatus,readRegisterPickupDisposition,RegisterPickupError,readCustomerPickupGrant,issueCustomerPickupGrant,
  verifyCustomerPickupGrant,revokeCustomerPickupGrant,verifyCustomerPickupRevoked,readCustomerPickupStatus,endRegisterPickupBatch,pickupDispositionBatchInput,removeReviewedPickup,reviewedPickupRemovalInput,readReviewedPickupRemoval } from '../lib/industry/food-register-pickup.js';
import { isSelectedPickupPilotTenant,pickupPilotAuthority,validPickupPilotTenant } from '../lib/industry/food-register-pickup-pilot.js';

const slug='food-truck-ops';
const root='/v1/modules/'+slug+'/register/stations/:stationId/pickup-display';
const id=z.string().uuid().transform(text=>text.toLowerCase());
const station=z.object({stationId:id}).strict();
const receipt=station.extend({receiptId:id});
const admission=z.object({current:z.literal('1').optional()}).strict();
const entry=station.extend({code:z.string().regex(/^[2-9A-HJKMNP-Z]{6}$/)});
const terminal=z.object({commandId:id,action:z.enum(['collected','dismissed']),expectedActorId:id.optional()}).strict();
const empty=z.object({}).strict();

const failures={
  REGISTER_PICKUP_NOT_FOUND:[404,'This pickup or station is not available.'],
  REGISTER_PICKUP_NOT_READY:[409,'Pickup is not ready for handoff. Refresh the board or check with prep staff.'],
  REGISTER_PICKUP_CONFLICT:[409,'This pickup reference already has a different disposition.'],
  REGISTER_PICKUP_BOARD_FULL:[409,'The board already has 30 pickups. Finish or dismiss one before adding another.'],
} as const satisfies Record<RegisterPickupError['code'],readonly [number,string]>;
function fail(request:FastifyRequest,reply:FastifyReply,error:unknown){
  if(error instanceof RegisterPickupError){
    const [status,message]=failures[error.code];
    return reply.code(status).send({code:error.code,error:message});
  }
  request.log.error('Food Truck pickup display could not be confirmed');
  return reply.code(503).send({code:'REGISTER_PICKUP_RETRY',error:'Could not confirm the pickup. Retry the same reference.'});
}
const invalid=(reply:FastifyReply)=>reply.code(400).send({code:'REGISTER_INVALID_PICKUP',error:'Check the pickup and station references.'});
type PickupRequest=FastifyRequest & {user:{id:string};tenantContext:TenantContext;tenantModuleAccessLevel:string};

/** Deliberately unmounted unless a single validated workspace was selected. */
export async function registerFoodRegisterPickupRoutes(app:FastifyInstance,options:{pilotTenantId?:string|null;customerStatusEnabled?:boolean}={}) {
  const pilotTenantId=validPickupPilotTenant(options.pilotTenantId);
  if(pilotTenantId===null)return;
  function scope(request:FastifyRequest,stationId:string){
    const {user,tenantContext,tenantModuleAccessLevel}=request as PickupRequest;
    const access=pickupPilotAuthority(tenantContext,tenantModuleAccessLevel,pilotTenantId);
    if(!access)throw new RegisterPickupError('REGISTER_PICKUP_NOT_FOUND');
    return {tenant:tenantContext.tenantId,actor:user.id,manager:access.manager,station:stationId};
  }
  const selectedTenant=async(request:FastifyRequest,reply:FastifyReply)=>{
    const {tenantContext}=request as PickupRequest;
    if(!isSelectedPickupPilotTenant(tenantContext,pilotTenantId)){
      return fail(request,reply,new RegisterPickupError('REGISTER_PICKUP_NOT_FOUND'));
    }
  };
  const guard={
    onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{
      reply.header('Cache-Control','no-store');
      reply.header('Referrer-Policy','no-referrer');
    },
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug),selectedTenant,requireTenantModuleWriteAccess],
    bodyLimit:2048,
  };
  app.get(root+'/board',guard,async(request,reply)=>{
    const path=station.safeParse(request.params);
    if(!path.success||!empty.safeParse(request.query).success)return invalid(reply);
    try{return await readRegisterPickupBoard(scope(request,path.data.stationId));}
    catch(error){return fail(request,reply,error);}
  });
  app.get(root+'/staff-queue',guard,async(request,reply)=>{
    const path=station.safeParse(request.params);
    if(!path.success||!empty.safeParse(request.query).success)return invalid(reply);
    try{return await readRegisterPickupStaffQueue(scope(request,path.data.stationId));}
    catch(error){return fail(request,reply,error);}
  });
  app.get(root+'/unadmitted-paid',guard,async(request,reply)=>{
    const path=station.safeParse(request.params);
    if(!path.success||!empty.safeParse(request.query).success)return invalid(reply);
    try{return await readUnadmittedRegisterPickups(scope(request,path.data.stationId));}
    catch(error){return fail(request,reply,error);}
  });
  app.put(root+'/receipts/:receiptId',guard,async(request,reply)=>{
    const path=receipt.safeParse(request.params),query=admission.safeParse(request.query);
    if(!path.success||!query.success||!empty.safeParse(request.body).success)return invalid(reply);
    try{
      const result=await admitRegisterPickup(scope(request,path.data.stationId),path.data.receiptId,query.data.current==='1');
      return reply.code(result.created?201:200).send(result.value);
    }catch(error){return fail(request,reply,error);}
  });
  app.get(root+'/entries/:code',guard,async(request,reply)=>{
    const path=entry.safeParse(request.params);
    if(!path.success||!empty.safeParse(request.query).success)return invalid(reply);
    try{return await readRegisterPickupStatus(scope(request,path.data.stationId),path.data.code);}
    catch(error){return fail(request,reply,error);}
  });
  app.get(root+'/entries/:code/disposition',guard,async(request,reply)=>{
    const path=entry.safeParse(request.params),query=terminal.safeParse(request.query);
    if(!path.success||!query.success)return invalid(reply);
    try{return await readRegisterPickupDisposition(scope(request,path.data.stationId),path.data.code,query.data);}
    catch(error){return fail(request,reply,error);}
  });
  app.put(root+'/entries/:code',guard,async(request,reply)=>{
    const path=entry.safeParse(request.params),body=terminal.safeParse(request.body);
    if(!path.success||!body.success||!empty.safeParse(request.query).success)return invalid(reply);
    try{
      const result=await endRegisterPickup(scope(request,path.data.stationId),path.data.code,body.data);
      return reply.code(result.created?201:200).send(result.value);
    }catch(error){return fail(request,reply,error);}
  });
  app.get(root+'/entries/:code/reviewed-removal/:commandId',guard,async(request,reply)=>{
    const p=entry.extend({commandId:id}).safeParse(request.params),q=z.object({expectedActorId:id,expectedState:z.enum(['ready','preparing','refunded','drawer-closed','expired'])}).strict().safeParse(request.query);
    if(!p.success||!q.success)return invalid(reply);
    try{return await readReviewedPickupRemoval(scope(request,p.data.stationId),p.data.code,p.data.commandId,q.data);}catch(e){return fail(request,reply,e);}
  });
  app.put(root+'/entries/:code/reviewed-removal/:commandId',guard,async(request,reply)=>{
    const p=entry.extend({commandId:id}).safeParse(request.params),b=reviewedPickupRemovalInput.safeParse(request.body);
    if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    try{const out=await removeReviewedPickup(scope(request,p.data.stationId),p.data.code,p.data.commandId,b.data);return reply.code(out.created?201:200).send(out.value);}catch(e){return fail(request,reply,e);}
  });
  app.put(root+'/disposition-batches/:batchId',guard,async(request,reply)=>{
    const p=station.extend({batchId:id}).safeParse(request.params),b=pickupDispositionBatchInput.safeParse(request.body);
    if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    try{const out=await endRegisterPickupBatch(scope(request,p.data.stationId),p.data.batchId,b.data);return reply.code(out.created?201:200).send(out.value);}catch(e){return fail(request,reply,e);}
  });
  // The public route is not registered at all except for this exact opted-in
  // paid-pickup pilot tenant. The existing staff pickup display is independent.
  if(options.customerStatusEnabled!==true)return;
  const grantPath=root+'/receipts/:receiptId/customer-status';
  const grantIdentity=z.object({grantId:z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)}).strict();
  const grantIssue=grantIdentity.extend({tokenHash:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
  app.get(grantPath,guard,async(request,reply)=>{
    const p=receipt.safeParse(request.params);
    if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
    try{return await readCustomerPickupGrant(scope(request,p.data.stationId),p.data.receiptId);}
    catch(error){return fail(request,reply,error);}
  });
  app.post(grantPath+'/issue',guard,async(request,reply)=>{
    const p=receipt.safeParse(request.params),body=grantIssue.safeParse(request.body);
    if(!p.success||!body.success||!empty.safeParse(request.query).success)return invalid(reply);
    try{
      const saved=await issueCustomerPickupGrant(scope(request,p.data.stationId),p.data.receiptId,body.data);
      return reply.code(saved.created?201:200).send(saved.value);
    }catch(error){return fail(request,reply,error);}
  });
  app.post(grantPath+'/verify',guard,async(request,reply)=>{
    const p=receipt.safeParse(request.params),body=grantIssue.safeParse(request.body);
    if(!p.success||!body.success||!empty.safeParse(request.query).success)return invalid(reply);
    try{return await verifyCustomerPickupGrant(scope(request,p.data.stationId),p.data.receiptId,body.data);}
    catch(error){return fail(request,reply,error);}
  });
  app.post(grantPath+'/revoke',guard,async(request,reply)=>{
    const p=receipt.safeParse(request.params),body=grantIdentity.safeParse(request.body);
    if(!p.success||!body.success||!empty.safeParse(request.query).success)return invalid(reply);
    try{return await revokeCustomerPickupGrant(scope(request,p.data.stationId),p.data.receiptId,body.data.grantId);}
    catch(error){return fail(request,reply,error);}
  });
  app.post(grantPath+'/verify-revoked',guard,async(request,reply)=>{
    const p=receipt.safeParse(request.params),body=grantIdentity.safeParse(request.body);
    if(!p.success||!body.success||!empty.safeParse(request.query).success)return invalid(reply);
    try{return await verifyCustomerPickupRevoked(scope(request,p.data.stationId),p.data.receiptId,body.data.grantId);}
    catch(error){return fail(request,reply,error);}
  });
  const keySecret=requireSessionSecret();
  const publicBody=z.object({token:z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.[0-9a-f]{64}$/)}).strict();
  const unavailable=(reply:FastifyReply)=>reply.code(404).send({error:'Pickup status unavailable. Please check with staff.'});
  app.post('/v1/public/food-pickup/status',{
    bodyLimit:256,
    onRequest:async(_request,reply)=>{
      reply.header('Cache-Control','private, no-store');reply.header('Pragma','no-cache');
      reply.header('Referrer-Policy','no-referrer');reply.header('X-Robots-Tag','noindex, nofollow');
      reply.header('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'");
    },
  },async(request,reply)=>{
    if(request.headers.origin!=='https://operatoros.net'||getRequestHostRole(request)!=='root'||
      getRequestPublicOrigin(request)!=='https://operatoros.net')return unavailable(reply);
    try{
      // First limit by pseudonymous client (not a stored raw IP), then a
      // tenant-wide ceiling. Counters are shared by all API instances. This
      // only writes abuse-control counters, never pickup or customer records.
      const bucket=createHmac('sha256',keySecret).update('food-pickup-status:'+request.ip).digest('hex');
      if(!await checkPersistentAuthRateLimit('food-pickup-status:client:'+bucket,24,60_000)||
         !await checkPersistentAuthRateLimit('food-pickup-status:pilot:'+pilotTenantId,900,60_000)){
        reply.header('Retry-After','60');
        return reply.code(429).send({error:'Pickup status unavailable. Please check again later or with staff.'});
      }
      const body=publicBody.safeParse(request.body);
      if(!body.success||!empty.safeParse(request.query).success)return unavailable(reply);
      const [grantId,secret]=body.data.token.split('.');
      return await readCustomerPickupStatus(pilotTenantId,grantId,secret);
    }catch(error){
      if(error instanceof RegisterPickupError)return unavailable(reply);
      // Never log the request, body, digest, token or database exception.
      request.log.error('Customer pickup status could not be confirmed');
      return reply.code(503).send({error:'Pickup status unavailable. Please check with staff.'});
    }
  });

}
