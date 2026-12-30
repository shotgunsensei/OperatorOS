import {RegisterVoidError} from '../lib/industry/food-register-void.js';
import {RegisterOrderError} from '../lib/industry/food-register-orders.js';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {activateNativePosCap,readNativePosCaps,readNativePosCapReceipt,nativePosCapInput,nativePosCapsEnabled,NativePosCapError,readNativePosCapAdjustment,adjustNativePosCap,nativePosCapAdjustmentInput,activateNativePosCapBatch,adjustNativePosCapBatch,nativePosCapBatchInput,nativePosAdjustmentBatchInput} from '../lib/industry/food-native-pos-cap.js';
import {cancelReservedPickup,pickupCancellationInput,createPickupPreorder,pickupPreorderInput,PickupAllocationError,pickupAllocationInput,readPickupAllocations,readPickupAllocationCommand,recordPickupAllocation,recordPickupAllocationBatch,pickupAllocationBatchInput} from '../lib/industry/food-pickup-allocation.js';
import {readStopStockReplan,readStopStockDesk,listStopStockCaps,reviewStopStockCap,writeStopStockClaim,StopStockCapError,stopStockCapInput,stopStockClaimInput,verifyFoodStopStockCap} from '../lib/industry/food-stop-stock-cap.js';
import {readUpcomingStopMenus,upcomingStopMenuWindow} from '../lib/industry/food-upcoming-stop-menus.js';
import {readPickupMenuBoard,readPickupMenuPreview} from '../lib/industry/food-pickup-menu-board.js';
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
  PICKUP_MENU_OVERLAP:[409,'Another current reviewed stop overlaps at this station. Adjust or pause the conflicting plan before confirming.'],
  PICKUP_MENU_NOT_CANDIDATE:[409,'One published station menu must cover the entire future pickup window.'],
  PICKUP_MENU_ALREADY_REVIEWED:[409,'This plan already has a different menu review. Review a new capacity revision if needed.'],
} as const satisfies Record<PickupMenuError['code'],readonly [number,string]>;
const allocationErrors={
  PICKUP_ALLOCATION_NOT_FOUND:[404,'This held pickup ticket or station is not available.'],
  PICKUP_ALLOCATION_NOT_HELD:[409,'Only a fully unpaid, unvoided held ticket can change its slot.'],
  PICKUP_ALLOCATION_OFFLINE:[409,'Reconcile the drawer before assigning a pickup slot.'],
  PICKUP_ALLOCATION_CHANGED:[409,'The held ticket or allocation changed. Reload before changing the slot.'],
  PICKUP_ALLOCATION_STOCK_CLAIM:[409,'Release this ticket’s private stock claim before moving or releasing its pickup slot.'],
  PICKUP_ALLOCATION_CONFLICT:[409,'This ticket is tied to a different slot or reference. Release its prior stop allocation first.'],
  PICKUP_ALLOCATION_PLAN:[409,'Choose a current, unexpired slot on the reviewed pickup plan.'],
  PICKUP_ALLOCATION_MENU:[409,'This ticket’s immutable menu must match the current reviewed stop menu.'],
  PICKUP_ALLOCATION_FULL:[409,'This slot is at its planned limit. Choose another window.'],
} as const satisfies Record<PickupAllocationError['code'],readonly [number,string]>;
const invalid=(reply:FastifyReply)=>reply.code(400).send({code:'PICKUP_PLAN_INVALID',error:'Check the station, date, named time zone, time windows and slot limits.'});
function fail(request:FastifyRequest,reply:FastifyReply,error:unknown){
  if(error instanceof NativePosCapError){
    const messages:Record<NativePosCapError['code'],string>={
      NATIVE_POS_CAP_CONFLICT:'A different native POS limit or command already covers this item and window.',
      NATIVE_POS_CAP_SCOPE:'Use the exact current reviewed menu and service window.',
      NATIVE_POS_CAP_PRIOR_ORDERS:'Earlier held tickets or sales need review before enabling this limit.',
      NATIVE_POS_CAP_OFFLINE:'Reconcile all existing offline grants before enabling this limit.',
      NATIVE_POS_CAP_DISABLED:'New native POS limits are not enabled.',
      NATIVE_POS_CAP_ADJUSTMENT_CHANGED:'This stock allowance or current reviewed window changed. Refresh before adjusting.',
      NATIVE_POS_CAP_ADJUSTMENT_LIMIT:'Removal cannot consume held or sold units; maximum allowance is 10,000 units.',
      REGISTER_NATIVE_CAP_SCOPE:'Use the exact reviewed stop.',
      REGISTER_NATIVE_CAPACITY:'The native POS limit is reached.',
    };
    return reply.code(error.code==='NATIVE_POS_CAP_DISABLED'?403:409).send({code:error.code,error:messages[error.code]});
  }
  if(error instanceof StopStockCapError){
    const map={STOP_STOCK_NOT_FOUND:[404,'The private stock plan or assigned held ticket is unavailable.'],STOP_STOCK_STALE:[409,'Stop, count, held ticket or allocation changed.'],
      STOP_STOCK_CONFLICT:[409,'This review or operation already belongs to different evidence.'],STOP_STOCK_TENDER:[409,'A tendered ticket cannot change a planning claim.'],
      STOP_STOCK_CAPACITY:[409,'Not enough reviewed units remain for this planning claim.']} as const;
    const [status,message]=map[error.code];return reply.code(status).send({code:error.code,error:message});
  }
  if(error instanceof RegisterVoidError){
    return reply.code(error.code==='REGISTER_ORDER_NOT_FOUND'?404:409).send({code:error.code,error:'This exact unpaid pickup can no longer be cancelled. Refresh the ticket.'});
  }
  if(error instanceof RegisterOrderError){
    return reply.code(error.code==='REGISTER_ORDER_NOT_FOUND'?404:error.code==='REGISTER_INVALID_ORDER'?400:409)
      .send({code:error.code,error:'The original native ticket could not be held. Refresh the exact menu, drawer, or capacity before retrying.'});
  }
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
  let stopStockEnabled=false;
  if(process.env.OPERATOROS_FOOD_STOP_STOCK_CAP_ENABLED==='1'){
    try{await verifyFoodStopStockCap();stopStockEnabled=true;}
    catch{app.log.warn('Private stop stock planning unavailable until schema verification');}
  }
  if(stopStockEnabled){
    app.get(root+'/stock-plans/:capId/replan-readiness',read,async(request,reply)=>{
      const p=path.extend({capId:pickupCapacityId}).safeParse(request.params);
      if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
      const s=scope(request,p.data.stopId,p.data.stationId);
      if(!s?.manager)return reply.code(403).send({code:'PICKUP_PLAN_MANAGER_REQUIRED',error:'Manager access is required for cap diagnostics.'});
      try{return await readStopStockReplan(s,p.data.capId);}catch(e){return fail(request,reply,e);}
    });
    app.get(root+'/stock-desk',read,async(request,reply)=>{
      const p=path.safeParse(request.params);
      if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
      const s=scope(request,p.data.stopId,p.data.stationId);
      if(!s)return fail(request,reply,new StopStockCapError('STOP_STOCK_NOT_FOUND'));
      try{return await readStopStockDesk(s);}catch(e){return fail(request,reply,e);}
    });
    app.get(root+'/stock-plans',read,async(request,reply)=>{
      const p=path.safeParse(request.params);
      if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
      const s=scope(request,p.data.stopId,p.data.stationId);
      if(!s)return fail(request,reply,new StopStockCapError('STOP_STOCK_NOT_FOUND'));
      try{return await listStopStockCaps(s);}catch(e){return fail(request,reply,e);}
    });
    app.put(root+'/stock-plans/:commandId',write,async(request,reply)=>{
      const p=command.safeParse(request.params),b=stopStockCapInput.safeParse(request.body);
      if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
      const s=scope(request,p.data.stopId,p.data.stationId);
      if(!s?.manager)return reply.code(403).send({code:'PICKUP_PLAN_MANAGER_REQUIRED',error:'Manager access is required to review a private stock plan.'});
      try{const r=await reviewStopStockCap(s,p.data.commandId,b.data);return reply.code(r.created?201:200).send(r.value);}
      catch(e){return fail(request,reply,e);}
    });
    app.put(root+'/stock-claims/:drawerId/:orderId/:commandId',write,async(request,reply)=>{
      const p=allocation.safeParse(request.params),b=stopStockClaimInput.safeParse(request.body);
      if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
      const s=scope(request,p.data.stopId,p.data.stationId);
      if(!s)return fail(request,reply,new StopStockCapError('STOP_STOCK_NOT_FOUND'));
      try{const r=await writeStopStockClaim({...s,manager:false},p.data.drawerId,p.data.orderId,p.data.commandId,b.data);
        return reply.code(r.created?201:200).send(r.value);}
      catch(e){return fail(request,reply,e);}
    });
  }
  app.get(root+'/native-stock-limits',read,async(request,reply)=>{
    const p=path.safeParse(request.params);
    if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stopId,p.data.stationId);
    if(!s?.manager)return reply.code(403).send({code:'PICKUP_PLAN_MANAGER_REQUIRED',error:'Manager access is required.'});
    try{return await readNativePosCaps(s);}catch(e){return fail(request,reply,e);}
  });
  app.put(root+'/native-stock-limits/batch/:commandId',write,async(request,reply)=>{
    const p=command.safeParse(request.params),b=nativePosCapBatchInput.safeParse(request.body);
    if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stopId,p.data.stationId);
    if(!s?.manager)return reply.code(403).send({code:'PICKUP_PLAN_MANAGER_REQUIRED',error:'Manager access is required.'});
    try{const r=await activateNativePosCapBatch(s,p.data.commandId,b.data);return reply.code(r.created?201:200).send(r.value);}
    catch(e){return fail(request,reply,e);}
  });
  app.put(root+'/native-stock-limits/adjustment-batch/:commandId',write,async(request,reply)=>{
    const p=command.safeParse(request.params),b=nativePosAdjustmentBatchInput.safeParse(request.body);
    if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stopId,p.data.stationId);
    if(!s?.manager)return reply.code(403).send({code:'PICKUP_PLAN_MANAGER_REQUIRED',error:'Manager access is required.'});
    try{const r=await adjustNativePosCapBatch(s,p.data.commandId,b.data);return reply.code(r.created?201:200).send(r.value);}
    catch(e){return fail(request,reply,e);}
  });
  app.get(root+'/native-stock-limits/:commandId/receipt',read,async(request,reply)=>{
    const p=command.safeParse(request.params);
    if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stopId,p.data.stationId);
    const missing=()=>reply.code(404).send({code:'NATIVE_POS_CAP_RECEIPT_NOT_FOUND',error:'The original native POS limit receipt is not available.'});
    if(!s?.manager)return missing();
    try{const receipt=await readNativePosCapReceipt(s,p.data.commandId);return receipt??missing();}catch(e){return fail(request,reply,e);}
  });
  app.put(root+'/native-stock-limits/:commandId',write,async(request,reply)=>{
    const p=command.safeParse(request.params),b=nativePosCapInput.safeParse(request.body);
    if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stopId,p.data.stationId);
    if(!s?.manager)return reply.code(403).send({code:'PICKUP_PLAN_MANAGER_REQUIRED',error:'Manager access is required.'});
    try{const r=await activateNativePosCap(s,p.data.commandId,b.data);return reply.code(r.created?201:200).send(r.value);}
    catch(e){return fail(request,reply,e);}
  });
  const capPath=path.extend({capId:pickupCapacityId});
  app.get(root+'/native-stock-limits/:capId/reconciliation',read,async(request,reply)=>{
    const p=capPath.safeParse(request.params);if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stopId,p.data.stationId);
    if(!s?.manager)return reply.code(403).send({code:'PICKUP_PLAN_MANAGER_REQUIRED',error:'Manager access is required.'});
    try{return await readNativePosCapAdjustment(s,p.data.capId);}catch(e){return fail(request,reply,e);}
  });
  app.put(root+'/native-stock-limits/:capId/adjustments/:commandId',write,async(request,reply)=>{
    const p=capPath.extend({commandId:pickupCapacityId}).safeParse(request.params),b=nativePosCapAdjustmentInput.safeParse(request.body);
    if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stopId,p.data.stationId);
    if(!s?.manager)return reply.code(403).send({code:'PICKUP_PLAN_MANAGER_REQUIRED',error:'Manager access is required to adjust native allowance.'});
    try{const r=await adjustNativePosCap(s,p.data.capId,p.data.commandId,b.data);return reply.code(r.created?201:200).send(r.value);}catch(e){return fail(request,reply,e);}
  });
  app.get(root+'/allocations',write,async(request,reply)=>{
    const p=path.safeParse(request.params);
    if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stopId,p.data.stationId);
    if(!s)return fail(request,reply,new PickupAllocationError('PICKUP_ALLOCATION_NOT_FOUND'));
    try{return await readPickupAllocations(s);}catch(e){return fail(request,reply,e);}
  });
  app.get(root+'/allocations/:drawerId/:orderId/:commandId',write,async(request,reply)=>{
    const p=allocation.safeParse(request.params);
    if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stopId,p.data.stationId);
    if(!s)return fail(request,reply,new PickupAllocationError('PICKUP_ALLOCATION_NOT_FOUND'));
    try{return await readPickupAllocationCommand(s,p.data.drawerId,p.data.orderId,p.data.commandId);}catch(e){return fail(request,reply,e);}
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
  app.put(root+'/preorders/:drawerId/:commandId',{...write,bodyLimit:32768},async(request,reply)=>{
    const p=command.extend({drawerId:pickupCapacityId}).safeParse(request.params),b=pickupPreorderInput.safeParse(request.body);
    if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stopId,p.data.stationId);
    if(!s)return fail(request,reply,new PickupAllocationError('PICKUP_ALLOCATION_NOT_FOUND'));
    try{const out=await createPickupPreorder(s,p.data.drawerId,p.data.commandId,b.data);return reply.code(out.created?201:200).send(out.value);}catch(e){return fail(request,reply,e);}
  });
  app.put(root+'/cancel-reservation/:drawerId/:orderId/:commandId',write,async(request,reply)=>{
    const p=allocation.safeParse(request.params),b=pickupCancellationInput.safeParse(request.body);
    if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stopId,p.data.stationId);
    if(!s)return fail(request,reply,new PickupAllocationError('PICKUP_ALLOCATION_NOT_FOUND'));
    try{const out=await cancelReservedPickup(s,p.data.drawerId,p.data.orderId,p.data.commandId,b.data);return reply.code(out.created?201:200).send(out.value);}catch(e){return fail(request,reply,e);}
  });
  app.put(root+'/allocation-batches/:commandId',write,async(request,reply)=>{
    const p=command.safeParse(request.params),b=pickupAllocationBatchInput.safeParse(request.body);
    if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stopId,p.data.stationId);
    if(!s)return fail(request,reply,new PickupAllocationError('PICKUP_ALLOCATION_NOT_FOUND'));
    try{const out=await recordPickupAllocationBatch(s,p.data.commandId,b.data);return reply.code(out.created?201:200).send(out.value);}catch(e){return fail(request,reply,e);}
  });
  app.get('/v1/modules/'+slug+'/register/stations/:stationId/upcoming-stop-menus',read,async(request,reply)=>{
    const p=path.pick({stationId:true}).safeParse(request.params),q=upcomingStopMenuWindow.safeParse(request.query);
    if(!p.success||!q.success)return invalid(reply);
    const s=scope(request,'',p.data.stationId);
    if(!s?.manager)return reply.code(403).send({code:'PICKUP_PLAN_MANAGER_REQUIRED',error:'Manager access is required to compare station menus.'});
    try{
      const result=await readUpcomingStopMenus(s,q.data);
      if(!result)return fail(request,reply,new PickupMenuError('PICKUP_MENU_NOT_FOUND'));
      return result;
    }catch(e){return fail(request,reply,e);}
  });
  app.get(root+'/menu-board',read,async(request,reply)=>{
    const p=path.safeParse(request.params);
    if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stopId,p.data.stationId);
    if(!s)return fail(request,reply,new PickupMenuError('PICKUP_MENU_NOT_FOUND'));
    try{return await readPickupMenuBoard(s);}catch(e){return fail(request,reply,e);}
  });
  app.get(root+'/menu-preview',read,async(request,reply)=>{
    const p=path.safeParse(request.params);
    if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stopId,p.data.stationId);
    if(!s)return fail(request,reply,new PickupMenuError('PICKUP_MENU_NOT_FOUND'));
    try{return await readPickupMenuPreview(s);}catch(e){return fail(request,reply,e);}
  });
  app.get(root+'/menu-review',read,async(request,reply)=>{
    const p=path.safeParse(request.params);
    if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stopId,p.data.stationId);
    if(!s)return fail(request,reply,new PickupMenuError('PICKUP_MENU_NOT_FOUND'));
    try{const r=await readPickupMenu(s);return nativePosCapsEnabled()?{...r,nativePosStockLimitsAvailable:true}:r;}catch(e){return fail(request,reply,e);}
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
    try{const view=await readPickupCapacity(s);return stopStockEnabled?{...view,stockPlanningAvailable:true}:view;}
    catch(e){return fail(request,reply,e);}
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
