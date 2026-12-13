import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {PickupAllocationError,pickupAllocationInput,readPickupAllocations,recordPickupAllocation} from '../lib/industry/food-pickup-allocation.js';
import {readPickupMenuBoard} from '../lib/industry/food-pickup-menu-board.js';
import {confirmPickupMenu,PickupMenuError,pickupMenuReview,readPickupMenu} from '../lib/industry/food-pickup-menu.js';
import {PickupCapacityError,readPickupCapacity,reviewPickupCapacity} from '../lib/industry/food-pickup-capacity.js';
import {pickupCapacityId,pickupSlotPlan} from '../lib/industry/food-pickup-capacity-shape.js';

const slug='food-truck-ops',root='/v1/modules/'+slug+'/register/stops/:stopId/stations/:stationId/pickup-plan';
const path=z.object({stopId:pickupCapacityId,stationId:pickupCapacityId}).strict();
const command=path.extend({commandId:pickupCapacityId});
const allocation=command.extend({drawerId:pickupCapacityId,orderId:pickupCapacityId});
const empty=z.object({}).strict();
function scope(request:FastifyRequest,stop:string,station:string){
  const {user,tenantContext,tenantModuleAccessLevel}=request as FastifyRequest & {
    tenantContext:TenantContext;tenantModuleAccessLevel:string;user:{id:string};
  };
  if(tenantContext.viaPlatformRole)return null;
  return {tenant:tenantContext.tenantId,actor:user.id,stop,station,manager:tenantModuleAccessLevel==='manager'||
    (tenantModuleAccessLevel==='user'&&['owner','admin'].includes(tenantContext.membershipRole??''))};
}
const failures={
  PICKUP_PLAN_NOT_FOUND:[404,'This stop or station plan is not available.'],
  PICKUP_PLAN_CHANGED:[409,'A newer plan was reviewed. Reload before saving.'],
  PICKUP_PLAN_SCOPE_CHANGED:[409,'The stop changed or has ended. Reload and review the current date and start time.'],
  PICKUP_PLAN_SLOT_BEFORE_STOP:[409,'Every slot must start at or after the stop start.'],
  PICKUP_PLAN_COMMAND_CONFLICT:[409,'This review reference already belongs to another decision.'],
} as const satisfies Record<PickupCapacityError['code'],readonly [number,string]>;
const menuErrors={
  PICKUP_MENU_NOT_FOUND:[404,'This pickup menu review is not available.'],
  PICKUP_MENU_PLAN_CHANGED:[409,'Review the current pickup plan before confirming a menu.'],
  PICKUP_MENU_NOT_CANDIDATE:[409,'One published station menu must cover the entire future pickup window.'],
  PICKUP_MENU_ALREADY_REVIEWED:[409,'This plan already has a different menu review. Review a new capacity revision if needed.'],
} as const satisfies Record<PickupMenuError['code'],readonly [number,string]>;
const allocationErrors={
  PICKUP_ALLOCATION_NOT_FOUND:[404,'This held pickup ticket or station is not available.'],
  PICKUP_ALLOCATION_NOT_HELD:[409,'Only a fully unpaid, unvoided held ticket can change its slot.'],
  PICKUP_ALLOCATION_OFFLINE:[409,'Reconcile the drawer before assigning a pickup slot.'],
  PICKUP_ALLOCATION_CHANGED:[409,'The held ticket or allocation changed. Reload before changing the slot.'],
  PICKUP_ALLOCATION_CONFLICT:[409,'This ticket is tied to a different slot or reference. Release its prior stop allocation first.'],
  PICKUP_ALLOCATION_PLAN:[409,'Choose a current, unexpired slot on the reviewed pickup plan.'],
  PICKUP_ALLOCATION_MENU:[409,'This ticket’s immutable menu must match the current reviewed stop menu.'],
  PICKUP_ALLOCATION_FULL:[409,'This slot is at its planned limit. Choose another window.'],
} as const satisfies Record<PickupAllocationError['code'],readonly [number,string]>;
const invalid=(reply:FastifyReply)=>reply.code(400).send({code:'PICKUP_PLAN_INVALID',error:'Check the station, date, named time zone, time windows and slot limits.'});
function fail(request:FastifyRequest,reply:FastifyReply,error:unknown){
  if(error instanceof PickupAllocationError){const [status,message]=allocationErrors[error.code];return reply.code(status).send({code:error.code,error:message});}
  if(error instanceof PickupMenuError){const [status,message]=menuErrors[error.code];return reply.code(status).send({code:error.code,error:message});}
  if(error instanceof PickupCapacityError){const [status,message]=failures[error.code];return reply.code(status).send({code:error.code,error:message});}
  request.log.error('Food Truck private pickup plan could not be confirmed');
  return reply.code(503).send({code:'PICKUP_PLAN_RETRY',error:'Could not confirm the plan. Retry the same reference.'});
}
export async function registerFoodPickupCapacityRoutes(app:FastifyInstance){
  const read={onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug)]};
  const write={...read,preHandler:[...read.preHandler,requireTenantModuleWriteAccess],bodyLimit:8192};
  app.get(root+'/allocations',write,async(request,reply)=>{
    const p=path.safeParse(request.params);
    if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stopId,p.data.stationId);
    if(!s)return fail(request,reply,new PickupAllocationError('PICKUP_ALLOCATION_NOT_FOUND'));
    try{return await readPickupAllocations(s);}catch(e){return fail(request,reply,e);}
  });
  app.put(root+'/allocations/:drawerId/:orderId/:commandId',write,async(request,reply)=>{
    const p=allocation.safeParse(request.params),body=pickupAllocationInput.safeParse(request.body);
    if(!p.success||!body.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stopId,p.data.stationId);
    if(!s)return fail(request,reply,new PickupAllocationError('PICKUP_ALLOCATION_NOT_FOUND'));
    try{
      const out=await recordPickupAllocation(s,p.data.drawerId,p.data.orderId,p.data.commandId,body.data);
      return reply.code(out.created?201:200).send(out.value);
    }catch(e){return fail(request,reply,e);}
  });
  app.get(root+'/menu-board',read,async(request,reply)=>{
    const p=path.safeParse(request.params);
    if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stopId,p.data.stationId);
    if(!s)return fail(request,reply,new PickupMenuError('PICKUP_MENU_NOT_FOUND'));
    try{return await readPickupMenuBoard(s);}catch(e){return fail(request,reply,e);}
  });
  app.get(root+'/menu-review',read,async(request,reply)=>{
    const p=path.safeParse(request.params);
    if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stopId,p.data.stationId);
    if(!s)return fail(request,reply,new PickupMenuError('PICKUP_MENU_NOT_FOUND'));
    try{return await readPickupMenu(s);}catch(e){return fail(request,reply,e);}
  });
  app.put(root+'/menu-review/:commandId',write,async(request,reply)=>{
    const p=command.safeParse(request.params),body=pickupMenuReview.safeParse(request.body);
    if(!p.success||!body.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stopId,p.data.stationId);
    if(!s?.manager)return reply.code(403).send({code:'PICKUP_PLAN_MANAGER_REQUIRED',error:'Manager access is required to review the pickup menu.'});
    try{
      const out=await confirmPickupMenu(s,p.data.commandId,body.data);
      return reply.code(out.created?201:200).send(out.value);
    }catch(e){return fail(request,reply,e);}
  });
  app.get(root,read,async(request,reply)=>{
    const p=path.safeParse(request.params);
    if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stopId,p.data.stationId);
    if(!s)return fail(request,reply,new PickupCapacityError('PICKUP_PLAN_NOT_FOUND'));
    try{return await readPickupCapacity(s);}catch(e){return fail(request,reply,e);}
  });
  app.put(root+'/:commandId',write,async(request,reply)=>{
    const p=command.safeParse(request.params),body=pickupSlotPlan.safeParse(request.body);
    if(!p.success||!body.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stopId,p.data.stationId);
    if(!s?.manager)return reply.code(403).send({code:'PICKUP_PLAN_MANAGER_REQUIRED',error:'Manager access is required to review capacity.'});
    try{const out=await reviewPickupCapacity(s,p.data.commandId,body.data);return reply.code(out.created?201:200).send(out.value);}
    catch(e){return fail(request,reply,e);}
  });
}
