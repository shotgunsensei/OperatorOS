import type { FastifyInstance,FastifyReply,FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext } from '../lib/tenant-auth.js';
import { admitRegisterPickup,endRegisterPickup,readRegisterPickupBoard,readRegisterPickupStatus,readRegisterPickupDisposition,RegisterPickupError } from '../lib/industry/food-register-pickup.js';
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
export async function registerFoodRegisterPickupRoutes(app:FastifyInstance,options:{pilotTenantId?:string|null}={}) {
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
}
