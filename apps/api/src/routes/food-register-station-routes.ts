import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  reassignRegisterCashier,reviewCashierReassignment,cashierReassignmentInput,reviewStationLabel,renameRegisterStation,stationLabelInput,reviewCashInputPresets,saveCashInputPresets,cashInputPresetInput,reviewOpeningFloatPlan,saveOpeningFloatPlan,openingFloatPlanInput,createRegisterStation, openRegisterDrawer, readRegisterCashiers, readRegisterStations, RegisterStationError,
} from '../lib/industry/food-register-stations.js';
import { publishRegisterMenu, readActiveRegisterMenu, registerMenuDefinition, RegisterMenuError,reviewRegisterMenuModifiers,registerPriceRevisionInput,publishRegisterPriceRevision } from '../lib/industry/food-register-menu.js';
import {readCurrentRegisterStop,PickupMenuError} from '../lib/industry/food-pickup-menu.js';
import {NativePosCapError} from '../lib/industry/food-native-pos-cap.js';
import {readRegisterNativeAvailability} from '../lib/industry/food-register-native-availability.js';
import { RegisterAvailabilityError, setRegisterAvailability,setRegisterAvailabilityBatch,registerAvailabilityBatchInput,setFleetAvailability,registerFleetAvailabilityInput } from '../lib/industry/food-register-availability.js';
import {packingInput,readPacking,recordPacking,PackingError} from '../lib/industry/food-kitchen-packing.js';
import {changeKitchenDelay,kitchenDelayInput,kitchenDelayReviewInput,reviewKitchenDelay,kitchenDelayReviewBatchInput,reviewKitchenDelayBatch} from '../lib/industry/food-kitchen-delay.js';
import {changeKitchenExpedite,KitchenExpediteError,kitchenExpediteInput,readKitchenExpedite} from '../lib/industry/food-kitchen-expedite.js';
import {assembleFoodExpo,assembleFoodExpoBatch,recordExpoWalkUpHandoff,readExpoWalkUpHandoff,expoWalkUpInput,readCashierWalkUpHandoff,readCashierWalkUpReceipt,recordCashierWalkUpHandoff,expoBatchInput,expoAssemblyInput,FoodExpoError,readFoodExpo} from '../lib/industry/food-kitchen-expo.js';
import { changeKitchenTicket, readKitchenActionReceipt,changeKitchenReadyBatch,kitchenReadyBatchInput } from '../lib/industry/food-register-kitchen-actions.js';
import {OfflineIncidentError,readOfflineIncident,recordOfflineIncident,offlineIncidentInput} from '../lib/industry/food-offline-incident.js';
import { registerFoodRegisterStockRoutes } from './food-register-stock-routes.js';
import { registerFoodRegisterPickupRoutes } from './food-register-pickup-routes.js';
import { foodPickupPilotTenant,pickupPilotAuthority,validPickupPilotTenant } from '../lib/industry/food-register-pickup-pilot.js';
import { KitchenAccessError, readKitchenAssignment, readKitchenLanes, readKitchenQueue, updateKitchenAssignment,reviewKitchenStaffSwap,swapKitchenStaff,kitchenStaffSwapInput } from '../lib/industry/food-register-kitchen-access.js';
import { requireTenantMember, requireTenantModuleAccess, requireTenantModuleWriteAccess, type TenantContext } from '../lib/tenant-auth.js';

const root = '/v1/modules/food-truck-ops/register/stations';
const identifier = z.string().uuid().transform(s => s.toLowerCase());
const stationPath = z.object({ stationId: identifier }).strict();
const drawerPath = stationPath.extend({ drawerId: identifier });
const menuPath = stationPath.extend({ menuId: identifier });
const availabilityPath=stationPath.extend({itemId:z.string().regex(/^[A-Za-z0-9_-]{1,48}$/)});
const availabilityBody=z.object({expectedMenuId:identifier,soldOut:z.boolean(),
  revision:z.number().int().min(0).max(2147483646),commandId:identifier,
  countedUnits:z.number().int().min(0).max(10000).optional()}).strict();
const availabilityFailures={
  REGISTER_DRAWER_OFFLINE_PENDING:[409,'Reconcile offline cash before changing item availability.'],
  REGISTER_AVAILABILITY_NOT_FOUND:[404,'This register item is not available.'],
  REGISTER_AVAILABILITY_MENU_CHANGED:[409,'The active menu changed. Reload before updating availability.'],
  REGISTER_AVAILABILITY_CHANGED:[409,'Item availability changed. Review its current status before trying again.'],
  REGISTER_AVAILABILITY_COMMAND_CONFLICT:[409,'This change reference already belongs to another action.'],
} as const satisfies Record<RegisterAvailabilityError['code'],readonly [number,string]>;
const emptyQuery = z.object({}).strict();
const publishQuery=z.object({base:z.union([z.literal('none'),identifier]).optional(),review:z.string().regex(/^[a-f0-9]{64}$/).optional()}).strict();
const modifierReviewQuery=z.object({base:z.union([z.literal('none'),identifier])}).strict();
const stationBody = z.object({ label: z.string().trim().min(1).max(100), cashierId: identifier }).strict();
const drawerBody = z.object({ floatCents: z.number().int().min(0).max(999_999_999) }).strict();
const pageQuery = z.object({ after: identifier.optional() }).strict();
const kitchenPath=stationPath.extend({lane:z.enum(['hot','cold'])});
const ticketPage=z.object({state:z.enum(['active','ready','offline-review']).default('active'),drawerId:identifier.optional(),orderId:identifier.optional(),ticketSuffix:z.string().regex(/^[0-9A-F]{6}$/).optional()})
  .strict().refine(value=>Boolean(value.drawerId)===Boolean(value.orderId)&&!(value.ticketSuffix&&value.drawerId));
const actionPath=kitchenPath.extend({drawerId:identifier,orderId:identifier});
const actionBody=z.object({action:z.enum(['ready','recall','send-offline-to-prep','mark-offline-fulfilled']),revision:z.number().int().min(0).max(2147483646),commandId:identifier,expectedActorId:identifier.optional()}).strict();
const actionReceiptQuery=actionBody.extend({revision:z.string().regex(/^(0|[1-9][0-9]{0,9})$/).transform(Number).pipe(z.number().int().min(0).max(2147483646))});
const assignmentBody=z.object({staffId:identifier.nullable(),revision:z.number().int().min(0).max(2147483646),commandId:identifier}).strict();

const failure = {
  REGISTER_STATION_NOT_FOUND: [404,'This register station is not available.'],
  REGISTER_CASHIER_NOT_FOUND: [404,'Choose an eligible cashier in this workspace.'],
  REGISTER_STATION_CONFLICT: [409,'This station reference is already in use.'],
  REGISTER_DRAWER_CONFLICT: [409,'This drawer reference is already in use.'],
  REGISTER_STATION_HAS_OPEN_DRAWER: [409,'Resume the open drawer for this station.'],
  REGISTER_STATION_LABEL_HISTORY: [409,'This station has drawer history. Its label is retained for accurate historical reporting.'],
} as const satisfies Record<RegisterStationError['code'], readonly [number, string]>;

const menuFailures = {
  REGISTER_MENU_NOT_FOUND: [404,'No active menu is available at this station.'],
  REGISTER_STATION_NOT_FOUND: [404,'This register station is not available.'],
  REGISTER_MENU_QUICK_PICK_READ_ONLY: [409,'Quick-pick markers are read-only until this workspace is enabled. No menu was changed.'],
  REGISTER_MENU_REVIEW_CHANGED: [409,'The reviewed modifier draft changed. Inspect the exact edition again.'],
  REGISTER_MENU_BASE_CHANGED: [409,'The active menu changed. Reload it before publishing this draft.'],
  REGISTER_MENU_CONFLICT: [409,'This menu revision was already published with different details.'],
  REGISTER_MENU_TIME_TAKEN: [409,'Another menu already starts at that time at this station.'],
  REGISTER_PRICE_REVISION_INVALID:[409,'The reviewed variant prices produce an invalid menu. Check the selected prices and modifier limits.'],
  REGISTER_MENU_TIME_IN_PAST: [409,'Schedule a future start or choose to publish now.'],
} as const satisfies Record<RegisterMenuError['code'], readonly [number, string]>;

const context = (request: FastifyRequest) => request as FastifyRequest & {
  tenantContext: TenantContext; user: { id: string }; tenantModuleAccessLevel: string;
};
function manager(request: FastifyRequest) {
  const { tenantContext, tenantModuleAccessLevel: level } = context(request);
  return level === 'manager' || (level === 'user' && ['owner','admin'].includes(tenantContext.role));
}

const expediteErrors={
  KITCHEN_EXPEDITE_NOT_FOUND:[404,'This lane ticket approval is not available.'],
  KITCHEN_EXPEDITE_TICKET_CHANGED:[409,'This active ticket changed. Reload before reviewing priority.'],
  KITCHEN_EXPEDITE_CONFLICT:[409,'This approval reference already belongs to a different decision.'],
  KITCHEN_EXPEDITE_REVIEWER_REQUIRED:[409,'Two different current managers must review an expedite.'],
  KITCHEN_EXPEDITE_LANE_BUSY:[409,'This lane already has one active expedited ticket.'],
} as const satisfies Record<KitchenExpediteError['code'],readonly [number,string]>;
function errorResponse(request: FastifyRequest, reply: FastifyReply, error: unknown) {
  if(error instanceof KitchenExpediteError){
    const [status,message]=expediteErrors[error.code];return reply.code(status).send({code:error.code,error:message});
  }
  if (error instanceof RegisterStationError) {
    const [status, guidance] = failure[error.code];
    return reply.code(status).send({ code: error.code, error: guidance });
  }
  if (error instanceof RegisterMenuError) {
    const [status, guidance] = menuFailures[error.code];
    return reply.code(status).send({ code: error.code, error: guidance });
  }
  if (error instanceof RegisterAvailabilityError) {
    const [status,guidance]=availabilityFailures[error.code];
    return reply.code(status).send({code:error.code,error:guidance});
  }
  if(error instanceof PackingError){
    return reply.code(error.code==='PACKING_NOT_FOUND'?404:409).send({code:error.code,error:error.code==='PACKING_NOT_FOUND'?'This paid order is not available for packing.':'The packing instruction changed or the order is no longer eligible. Review the original order.'});
  }
  if (error instanceof KitchenAccessError) {
    const status=['KITCHEN_ASSIGNMENT_CHANGED','KITCHEN_TICKET_CHANGED','KITCHEN_COMMAND_CONFLICT'].includes(error.code)?409:404;
    const guidance=error.code==='KITCHEN_ASSIGNMENT_CHANGED'?'Reload the lane assignment before editing it.':
      error.code==='KITCHEN_TICKET_CHANGED'?'This ticket changed. Refresh the prep queue.':
      error.code==='KITCHEN_COMMAND_CONFLICT'?'This action reference already belongs to a different change.':
      error.code==='KITCHEN_STAFF_NOT_AVAILABLE'?'Choose an eligible staff member in this workspace.':'This prep lane is not available.';
    return reply.code(status).send({code:error.code,error:guidance});
  }
  request.log.error('Food Truck station operation could not be confirmed');
  return reply.code(503).send({ code: 'REGISTER_STATION_RETRY', error: 'Could not confirm the register. Retry with the same reference.' });
}

function invalid(reply: FastifyReply) {
  return reply.code(400).send({ code: 'REGISTER_INVALID_STATION_COMMAND', error: 'Check the station or opening cash details.' });
}

export async function registerFoodRegisterStationRoutes(app: FastifyInstance,env:NodeJS.ProcessEnv=process.env): Promise<void> {
  await registerFoodRegisterStockRoutes(app);
  const pickupTenantId=foodPickupPilotTenant(env);
  const customerStatusEnabled=pickupTenantId!==null&&env.OPERATOROS_FOOD_REGISTER_CUSTOMER_STATUS_PILOT_ENABLED==='1';
  const quickPickTenantId=validPickupPilotTenant(env.OPERATOROS_FOOD_QUICK_PICK_WRITES_TENANT_ID);
  const canWriteQuickPick=(request:FastifyRequest)=>{
    const {tenantContext,tenantModuleAccessLevel}=context(request);
    return pickupPilotAuthority(tenantContext,tenantModuleAccessLevel,quickPickTenantId)?.manager===true;
  };
  await registerFoodRegisterPickupRoutes(app,{pilotTenantId:pickupTenantId,customerStatusEnabled});
  const noStore = async (_request: FastifyRequest, reply: FastifyReply) => { reply.header('Cache-Control','no-store'); };
  const read = { onRequest: noStore, preHandler: [requireTenantMember, requireTenantModuleAccess('food-truck-ops')] };
  const write = { ...read, preHandler: [...read.preHandler, requireTenantModuleWriteAccess], bodyLimit: 2048 };
  const kitchenScope=(request:FastifyRequest)=>{
    const {tenantContext,user}=context(request);
    return {tenantId:tenantContext.tenantId,actorId:user.id,manager:manager(request)};
  };
  const incidentPath=root+'/:stationId/drawers/:drawerId/offline-incident';
  const incidentScope=(request:FastifyRequest,station:string,drawer:string)=>{
    const {tenantContext,user}=context(request);
    return manager(request)&&!tenantContext.viaPlatformRole?{tenant:tenantContext.tenantId,actor:user.id,station,drawer}:null;
  };
  const incidentFailure=(reply:FastifyReply,error:unknown)=>{
    const unavailable=error instanceof OfflineIncidentError&&error.code==='OFFLINE_INCIDENT_NOT_FOUND';
    return reply.code(unavailable?404:error instanceof OfflineIncidentError?409:503).send({code:unavailable?'OFFLINE_INCIDENT_NOT_FOUND':'OFFLINE_INCIDENT_UNCONFIRMED',
      error:unavailable?'The selected offline recovery review is unavailable.':'The exact recovery review was not confirmed. Recheck the original reference.'});
  };
  app.get(incidentPath,read,async(request,reply)=>{
    const p=drawerPath.safeParse(request.params);if(!p.success||!emptyQuery.safeParse(request.query).success)return reply.code(400).send({code:'OFFLINE_INCIDENT_INVALID'});
    const s=incidentScope(request,p.data.stationId,p.data.drawerId);
    if(!s)return incidentFailure(reply,new OfflineIncidentError('OFFLINE_INCIDENT_NOT_FOUND'));
    try{return await readOfflineIncident(s);}catch(e){return incidentFailure(reply,e);}
  });
  app.put(incidentPath+'/:commandId',write,async(request,reply)=>{
    const p=drawerPath.extend({commandId:identifier}).safeParse(request.params),b=offlineIncidentInput.safeParse(request.body);
    if(!p.success||!b.success||!emptyQuery.safeParse(request.query).success)return reply.code(400).send({code:'OFFLINE_INCIDENT_INVALID'});
    const s=incidentScope(request,p.data.stationId,p.data.drawerId);
    if(!s)return incidentFailure(reply,new OfflineIncidentError('OFFLINE_INCIDENT_NOT_FOUND'));
    try{const out=await recordOfflineIncident(s,p.data.commandId,b.data);return reply.code(out.created?201:200).send(out.value);}catch(e){return incidentFailure(reply,e);}
  });
  const managerRequired=(reply:FastifyReply)=>reply.code(403).send({code:'REGISTER_MANAGER_REQUIRED',error:'Manager access is required to assign prep staff.'});
  app.get(root+'/kitchen',write,async (request,reply)=>{
    const query=pageQuery.extend({station:identifier.optional()}).refine(q=>!q.station||!q.after).safeParse(request.query);
    if(!query.success)return invalid(reply);
    try{return await readKitchenLanes(kitchenScope(request),query.data.after,query.data.station);}
    catch(error){return errorResponse(request,reply,error);}
  });
  app.get(root+'/:stationId/kitchen/:lane',write,async (request,reply)=>{
    const path=kitchenPath.safeParse(request.params),query=ticketPage.safeParse(request.query);
    if(!path.success||!query.success)return invalid(reply);
    try{return await readKitchenQueue(kitchenScope(request),path.data.stationId,path.data.lane,query.data.state,
      query.data.drawerId&&query.data.orderId?{drawerId:query.data.drawerId,orderId:query.data.orderId}:undefined,query.data.ticketSuffix);}
    catch(error){return errorResponse(request,reply,error);}
  });
  app.get(root+'/:stationId/kitchen/:lane/delay-review-batch',write,async(request,reply)=>{
    if(context(request).tenantContext.viaPlatformRole)return reply.code(404).send({code:'KITCHEN_LANE_NOT_FOUND',error:'This prep lane is not available.'});
    const p=kitchenPath.safeParse(request.params);if(!p.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    const s=kitchenScope(request);if(!s.manager)return reply.code(403).send({code:'KITCHEN_MANAGER_REQUIRED',error:'Manager review required.'});
    try{await readKitchenQueue(s,p.data.stationId,p.data.lane,'active');return {actorId:s.actorId,stationId:p.data.stationId,lane:p.data.lane};}catch(error){return errorResponse(request,reply,error);}
  });
  app.put(root+'/:stationId/kitchen/:lane/delay-review-batch',{...write,bodyLimit:8192},async(request,reply)=>{
    if(context(request).tenantContext.viaPlatformRole)return reply.code(404).send({code:'KITCHEN_LANE_NOT_FOUND',error:'This prep lane is not available.'});
    const p=kitchenPath.safeParse(request.params),b=kitchenDelayReviewBatchInput.safeParse(request.body);if(!p.success||!b.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    const s=kitchenScope(request);if(!s.manager)return reply.code(403).send({code:'KITCHEN_MANAGER_REQUIRED',error:'Manager review required.'});
    try{const saved=await reviewKitchenDelayBatch(s,p.data.stationId,p.data.lane,b.data);return reply.code(saved.created?201:200).send(saved.value);}catch(error){return errorResponse(request,reply,error);}
  });
  app.put(root+'/:stationId/kitchen/:lane/tickets/:drawerId/:orderId/delay-review',write,async(request,reply)=>{
    if(context(request).tenantContext.viaPlatformRole)return reply.code(404).send({code:'KITCHEN_LANE_NOT_FOUND',error:'This prep lane is not available.'});
    const p=actionPath.safeParse(request.params),b=kitchenDelayReviewInput.safeParse(request.body);if(!p.success||!b.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    const {stationId,lane,drawerId,orderId}=p.data,s=kitchenScope(request);if(!s.manager)return reply.code(403).send({code:'KITCHEN_MANAGER_REQUIRED',error:'Manager review required.'});
    try{const saved=await reviewKitchenDelay(s,stationId,lane,drawerId,orderId,b.data);return reply.code(saved.created?201:200).send(saved.value);}catch(error){return errorResponse(request,reply,error);}
  });
  app.put(root+'/:stationId/kitchen/:lane/tickets/:drawerId/:orderId/delay',write,async(request,reply)=>{
    if(context(request).tenantContext.viaPlatformRole)return reply.code(404).send({code:'KITCHEN_LANE_NOT_FOUND',error:'This prep lane is not available.'});
    const p=actionPath.safeParse(request.params),b=kitchenDelayInput.safeParse(request.body);if(!p.success||!b.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    const {stationId,lane,drawerId,orderId}=p.data;
    try{const saved=await changeKitchenDelay(kitchenScope(request),stationId,lane,drawerId,orderId,b.data);return reply.code(saved.created?201:200).send(saved.value);}
    catch(error){return errorResponse(request,reply,error);}
  });
  app.get(root+'/:stationId/kitchen/:lane/tickets/:drawerId/:orderId/action-receipt',write,async(request,reply)=>{
    const p=actionPath.safeParse(request.params),q=actionReceiptQuery.safeParse(request.query);
    if(!p.success||!q.success)return invalid(reply);
    const {stationId,lane,drawerId,orderId}=p.data;
    try{return await readKitchenActionReceipt(kitchenScope(request),stationId,lane,drawerId,orderId,q.data);}
    catch(error){return errorResponse(request,reply,error);}
  });
  app.put(root+'/:stationId/kitchen/:lane/tickets/:drawerId/:orderId/action',write,async(request,reply)=>{
    const path=actionPath.safeParse(request.params),body=actionBody.safeParse(request.body);
    if(!path.success||!body.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    const {stationId,lane,drawerId,orderId}=path.data;
    try{
      const scope=kitchenScope(request);
      const saved=await changeKitchenTicket(scope,stationId,lane,drawerId,orderId,body.data);
      // Bind both commit and replay acknowledgments to the exact authorized command.
      return {...saved,stationId,lane,drawerId,orderId,action:body.data.action,commandId:body.data.commandId,
        ...(body.data.expectedActorId?{actorId:scope.actorId}:{})};
    }
    catch(error){return errorResponse(request,reply,error);}
  });
  app.put(root+'/:stationId/kitchen/:lane/ready-batches/:commandId',write,async(request,reply)=>{
    const p=kitchenPath.extend({commandId:identifier}).safeParse(request.params),b=kitchenReadyBatchInput.safeParse(request.body);
    if(!p.success||!b.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    try{const out=await changeKitchenReadyBatch(kitchenScope(request),p.data.stationId,p.data.lane,p.data.commandId,b.data);return reply.code(out.created?201:200).send(out.value);}
    catch(error){return errorResponse(request,reply,error);}
  });
  const privateExpedite=(request:FastifyRequest)=>!context(request).tenantContext.viaPlatformRole&&manager(request);
  const expoPath=stationPath.extend({drawerId:identifier,orderId:identifier,commandId:identifier});
  const expoFailure=(request:FastifyRequest,reply:FastifyReply,error:unknown)=>{
    if(error instanceof FoodExpoError){const missing=error.code==='EXPO_NOT_FOUND';return reply.code(missing?404:409).send({code:error.code,
      error:missing?'This exact expo order is unavailable.':'The expo order or its original confirmation changed. Refresh the board before proceeding.'});}
    request.log.error('Food Truck expo evidence could not be confirmed');return reply.code(503).send({code:'EXPO_RETRY',error:'Could not confirm assembly. Refresh the exact order before proceeding.'});
  };
  app.get(root+'/:stationId/expo',write,async(request,reply)=>{
    if(!privateExpedite(request))return reply.code(403).send({code:'REGISTER_MANAGER_REQUIRED',error:'Manager access is required for assembly coordination.'});
    const p=stationPath.safeParse(request.params),q=pageQuery.safeParse(request.query);if(!p.success||!q.success)return invalid(reply);
    const {tenantContext,user}=context(request);
    try{return await readFoodExpo({tenant:tenantContext.tenantId,actor:user.id,station:p.data.stationId},q.data.after);}
    catch(error){return expoFailure(request,reply,error);}
  });
  app.put(root+'/:stationId/expo/:drawerId/:orderId/:commandId',write,async(request,reply)=>{
    if(!privateExpedite(request))return reply.code(403).send({code:'REGISTER_MANAGER_REQUIRED',error:'Manager access is required for assembly coordination.'});
    const p=expoPath.safeParse(request.params),b=expoAssemblyInput.safeParse(request.body);
    if(!p.success||!b.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    const {tenantContext,user}=context(request);
    try{const result=await assembleFoodExpo({tenant:tenantContext.tenantId,actor:user.id,station:p.data.stationId},p.data.drawerId,p.data.orderId,p.data.commandId,b.data);
      return reply.code(result.created?201:200).send(result.value);}
    catch(error){return expoFailure(request,reply,error);}
  });
  app.get(root+'/:stationId/expo/:drawerId/:orderId/:commandId/walk-up-handoff',write,async(request,reply)=>{
    if(!privateExpedite(request))return reply.code(404).send({code:'EXPO_NOT_FOUND',error:'This exact walk-up handoff is unavailable.'});
    const p=expoPath.safeParse(request.params);if(!p.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    const {tenantContext,user}=context(request);
    try{return await readExpoWalkUpHandoff({tenant:tenantContext.tenantId,actor:user.id,station:p.data.stationId},p.data.drawerId,p.data.orderId,p.data.commandId);}
    catch(error){return expoFailure(request,reply,error);}
  });
  app.put(root+'/:stationId/expo/:drawerId/:orderId/:commandId/walk-up-handoff',write,async(request,reply)=>{
    if(!privateExpedite(request))return reply.code(403).send({code:'REGISTER_MANAGER_REQUIRED',error:'Manager access is required for physical walk-up handoff.'});
    const p=expoPath.safeParse(request.params),b=expoWalkUpInput.safeParse(request.body);if(!p.success||!b.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    const {tenantContext,user}=context(request);
    try{const result=await recordExpoWalkUpHandoff({tenant:tenantContext.tenantId,actor:user.id,station:p.data.stationId},p.data.drawerId,p.data.orderId,p.data.commandId,b.data);
      return reply.code(result.created?201:200).send(result.value);}
    catch(error){return expoFailure(request,reply,error);}
  });
  app.put(root+'/:stationId/expo/batches/:commandId',write,async(request,reply)=>{
    if(!privateExpedite(request))return reply.code(403).send({code:'REGISTER_MANAGER_REQUIRED',error:'Manager access is required for assembly coordination.'});
    const p=stationPath.extend({commandId:identifier}).safeParse(request.params),b=expoBatchInput.safeParse(request.body);
    if(!p.success||!b.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    const {tenantContext,user}=context(request);
    try{const result=await assembleFoodExpoBatch({tenant:tenantContext.tenantId,actor:user.id,station:p.data.stationId},p.data.commandId,b.data);
      return reply.code(result.created?201:200).send(result.value);}
    catch(error){return expoFailure(request,reply,error);}
  });
  app.get(root+'/:stationId/kitchen/:lane/tickets/:drawerId/:orderId/expedite',write,async(request,reply)=>{
    if(!privateExpedite(request))return reply.code(403).send({code:'REGISTER_MANAGER_REQUIRED',error:'Manager access is required for expedite decisions.'});
    const p=actionPath.safeParse(request.params);
    if(!p.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    const {tenantContext,user}=context(request),{stationId,lane,drawerId,orderId}=p.data;
    try{return await readKitchenExpedite({tenant:tenantContext.tenantId,actor:user.id,station:stationId,lane,drawer:drawerId,order:orderId});}
    catch(error){return errorResponse(request,reply,error);}
  });
  app.put(root+'/:stationId/kitchen/:lane/tickets/:drawerId/:orderId/expedite',write,async(request,reply)=>{
    if(!privateExpedite(request))return reply.code(403).send({code:'REGISTER_MANAGER_REQUIRED',error:'Manager access is required for expedite decisions.'});
    const p=actionPath.safeParse(request.params),body=kitchenExpediteInput.safeParse(request.body);
    if(!p.success||!body.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    const {tenantContext,user}=context(request),{stationId,lane,drawerId,orderId}=p.data;
    try{
      const result=await changeKitchenExpedite({tenant:tenantContext.tenantId,actor:user.id,station:stationId,lane,drawer:drawerId,order:orderId},body.data);
      return reply.code(result.created?201:200).send(result.value);
    }catch(error){return errorResponse(request,reply,error);}
  });
  const packingPath=stationPath.extend({drawerId:identifier,receiptId:identifier});
  const cashierWalkUpScope=(request:FastifyRequest,p:z.infer<typeof packingPath>)=>{
    const {tenantContext,user}=context(request);
    return {tenant:tenantContext.tenantId,actor:user.id,station:p.stationId,drawer:p.drawerId,receipt:p.receiptId};
  };
  const cashierWalkupRoot=root+'/:stationId/drawers/:drawerId/receipts/:receiptId/walk-up-handoff';
  app.get(cashierWalkupRoot,write,async(request,reply)=>{
    if(context(request).tenantContext.viaPlatformRole)return reply.code(404).send({code:'EXPO_NOT_FOUND',error:'This exact paid receipt is unavailable.'});
    const p=packingPath.safeParse(request.params);if(!p.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    try{return await readCashierWalkUpHandoff(cashierWalkUpScope(request,p.data));}catch(error){return expoFailure(request,reply,error);}
  });
  app.get(cashierWalkupRoot+'/:commandId',write,async(request,reply)=>{
    if(context(request).tenantContext.viaPlatformRole)return reply.code(404).send({code:'EXPO_NOT_FOUND',error:'This exact paid receipt is unavailable.'});
    const p=packingPath.extend({commandId:identifier}).safeParse(request.params);if(!p.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    try{return await readCashierWalkUpReceipt(cashierWalkUpScope(request,p.data),p.data.commandId);}catch(error){return expoFailure(request,reply,error);}
  });
  app.put(cashierWalkupRoot+'/:commandId',write,async(request,reply)=>{
    if(context(request).tenantContext.viaPlatformRole)return reply.code(404).send({code:'EXPO_NOT_FOUND',error:'This exact paid receipt is unavailable.'});
    const p=packingPath.extend({commandId:identifier}).safeParse(request.params),b=expoWalkUpInput.safeParse(request.body);if(!p.success||!b.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    try{const r=await recordCashierWalkUpHandoff(cashierWalkUpScope(request,p.data),p.data.commandId,b.data);return reply.code(r.created?201:200).send(r.value);}catch(error){return expoFailure(request,reply,error);}
  });
  app.get(root+'/:stationId/drawers/:drawerId/receipts/:receiptId/packing',write,async(request,reply)=>{
    if(context(request).tenantContext.viaPlatformRole)return reply.code(404).send({code:'PACKING_NOT_FOUND',error:'This paid order is not available for packing.'});
    const p=packingPath.safeParse(request.params);if(!p.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    const {tenantContext,user}=context(request);
    try{return await readPacking({tenant:tenantContext.tenantId,actor:user.id,station:p.data.stationId,drawer:p.data.drawerId,receipt:p.data.receiptId});}catch(error){return errorResponse(request,reply,error);}
  });
  app.put(root+'/:stationId/drawers/:drawerId/receipts/:receiptId/packing/:commandId',write,async(request,reply)=>{
    if(context(request).tenantContext.viaPlatformRole)return reply.code(404).send({code:'PACKING_NOT_FOUND',error:'This paid order is not available for packing.'});
    const p=packingPath.extend({commandId:identifier}).safeParse(request.params),b=packingInput.safeParse(request.body);if(!p.success||!b.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    const {tenantContext,user}=context(request);
    try{const r=await recordPacking({tenant:tenantContext.tenantId,actor:user.id,station:p.data.stationId,drawer:p.data.drawerId,receipt:p.data.receiptId},p.data.commandId,b.data);return reply.code(r.created?201:200).send(r.value);}catch(error){return errorResponse(request,reply,error);}
  });
  app.get(root+'/:stationId/kitchen-staff-swap',write,async(request,reply)=>{
    if(!manager(request)||context(request).tenantContext.viaPlatformRole)return managerRequired(reply);
    const p=stationPath.safeParse(request.params);if(!p.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    try{return await reviewKitchenStaffSwap(kitchenScope(request),p.data.stationId);}catch(error){return errorResponse(request,reply,error);}
  });
  app.put(root+'/:stationId/kitchen-staff-swap/:commandId',write,async(request,reply)=>{
    if(!manager(request)||context(request).tenantContext.viaPlatformRole)return managerRequired(reply);
    const p=stationPath.extend({commandId:identifier}).safeParse(request.params),b=kitchenStaffSwapInput.safeParse(request.body);
    if(!p.success||!b.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    try{const r=await swapKitchenStaff(kitchenScope(request),p.data.stationId,p.data.commandId,b.data);return reply.code(r.created?201:200).send(r.value);}catch(error){return errorResponse(request,reply,error);}
  });
  app.get(root+'/:stationId/kitchen/:lane/assignment',write,async (request,reply)=>{
    if(!manager(request))return managerRequired(reply);
    const path=kitchenPath.safeParse(request.params);
    if(!path.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    try{return await readKitchenAssignment(kitchenScope(request).tenantId,path.data.stationId,path.data.lane);}
    catch(error){return errorResponse(request,reply,error);}
  });
  app.put(root+'/:stationId/kitchen/:lane/assignment',write,async (request,reply)=>{
    if(!manager(request))return managerRequired(reply);
    const path=kitchenPath.safeParse(request.params),body=assignmentBody.safeParse(request.body);
    if(!path.success||!body.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    try{return await updateKitchenAssignment(kitchenScope(request).tenantId,path.data.stationId,path.data.lane,body.data);}
    catch(error){return errorResponse(request,reply,error);}
  });
  app.get(root, read, async (request, reply) => {
    const input = pageQuery.safeParse(request.query);
    if (!input.success) return invalid(reply);
    const { tenantContext,user,tenantModuleAccessLevel }=context(request);
    try {
      const result=await readRegisterStations(tenantContext.tenantId,user.id,manager(request),input.data.after);
      const access=pickupPilotAuthority(tenantContext,tenantModuleAccessLevel,pickupTenantId);
      const quickPick=canWriteQuickPick(request);
      if(!access&&!quickPick)return result;
      return {...result,stations:result.stations.map(station=>({...station,
        ...(access&&(access.manager||station.assignedToYou)?{pickupDisplayAvailable:true as const,...(customerStatusEnabled?{customerStatusAvailable:true as const}:{})}:{}),
        ...(quickPick?{quickPickWritesAvailable:true as const}:{})}))};
    } catch(error){return errorResponse(request,reply,error);}
  });
  app.get(root + '/cashiers', read, async (request, reply) => {
    if (!manager(request)) return reply.code(403).send({code:'REGISTER_MANAGER_REQUIRED',error:'Manager access is required to list cashiers.'});
    const input=pageQuery.safeParse(request.query);
    if(!input.success)return invalid(reply);
    try{return await readRegisterCashiers(context(request).tenantContext.tenantId,input.data.after);}
    catch(error){return errorResponse(request,reply,error);}
  });
  app.put(root + '/:stationId', write, async (request, reply) => {
    if (!manager(request)) return reply.code(403).send({ code: 'REGISTER_MANAGER_REQUIRED', error: 'Manager access is required to set up registers.' });
    const path = stationPath.safeParse(request.params), data = stationBody.safeParse(request.body);
    if (!path.success || !data.success || !emptyQuery.safeParse(request.query).success) return invalid(reply);
    const { tenantContext } = context(request);
    try {
      const result = await createRegisterStation(tenantContext.tenantId, path.data.stationId, data.data);
      return reply.code(result.created ? 201 : 200).send(result.value);
    } catch (error) { return errorResponse(request,reply,error); }
  });
  app.get(root+'/:stationId/cash-input-presets',write,async(request,reply)=>{
    if(context(request).tenantContext.viaPlatformRole)return reply.code(404).send({code:'REGISTER_STATION_NOT_FOUND',error:'This register station is not available.'});
    const p=stationPath.safeParse(request.params);if(!p.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    const {tenantContext,user}=context(request);
    try{return await reviewCashInputPresets(tenantContext.tenantId,user.id,p.data.stationId,manager(request));}catch(error){return errorResponse(request,reply,error);}
  });
  app.put(root+'/:stationId/cash-input-presets/:commandId',write,async(request,reply)=>{
    if(!manager(request)||context(request).tenantContext.viaPlatformRole)return managerRequired(reply);
    const p=stationPath.extend({commandId:identifier}).safeParse(request.params),b=cashInputPresetInput.safeParse(request.body);
    if(!p.success||!b.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    const {tenantContext,user}=context(request);
    try{const r=await saveCashInputPresets(tenantContext.tenantId,user.id,p.data.stationId,p.data.commandId,b.data);return reply.code(r.created?201:200).send(r.value);}catch(error){return errorResponse(request,reply,error);}
  });
  app.get(root+'/:stationId/opening-float-plan',write,async(request,reply)=>{
    if(context(request).tenantContext.viaPlatformRole)return reply.code(404).send({code:'REGISTER_STATION_NOT_FOUND',error:'This register station is not available.'});
    const p=stationPath.safeParse(request.params);if(!p.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    const {tenantContext,user}=context(request);
    try{return await reviewOpeningFloatPlan(tenantContext.tenantId,user.id,p.data.stationId,manager(request));}catch(error){return errorResponse(request,reply,error);}
  });
  app.put(root+'/:stationId/opening-float-plan/:commandId',write,async(request,reply)=>{
    if(!manager(request)||context(request).tenantContext.viaPlatformRole)return managerRequired(reply);
    const p=stationPath.extend({commandId:identifier}).safeParse(request.params),b=openingFloatPlanInput.safeParse(request.body);
    if(!p.success||!b.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    const {tenantContext,user}=context(request);
    try{const r=await saveOpeningFloatPlan(tenantContext.tenantId,user.id,p.data.stationId,p.data.commandId,b.data);return reply.code(r.created?201:200).send(r.value);}catch(error){return errorResponse(request,reply,error);}
  });
  app.get(root+'/:stationId/label-review',write,async(request,reply)=>{
    if(!manager(request)||context(request).tenantContext.viaPlatformRole)return managerRequired(reply);
    const p=stationPath.safeParse(request.params);if(!p.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    const {tenantContext,user}=context(request);
    try{return await reviewStationLabel(tenantContext.tenantId,user.id,p.data.stationId);}catch(error){return errorResponse(request,reply,error);}
  });
  app.put(root+'/:stationId/label-review/:commandId',write,async(request,reply)=>{
    if(!manager(request)||context(request).tenantContext.viaPlatformRole)return managerRequired(reply);
    const p=stationPath.extend({commandId:identifier}).safeParse(request.params),b=stationLabelInput.safeParse(request.body);
    if(!p.success||!b.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    const {tenantContext,user}=context(request);
    try{const r=await renameRegisterStation(tenantContext.tenantId,user.id,p.data.stationId,p.data.commandId,b.data);return reply.code(r.created?201:200).send(r.value);}catch(error){return errorResponse(request,reply,error);}
  });
  app.get(root+'/:stationId/cashier-assignment',write,async(request,reply)=>{
    if(!manager(request)||context(request).tenantContext.viaPlatformRole)return managerRequired(reply);
    const p=stationPath.safeParse(request.params);if(!p.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    try{return await reviewCashierReassignment(context(request).tenantContext.tenantId,p.data.stationId);}catch(error){return errorResponse(request,reply,error);}
  });
  app.put(root+'/:stationId/cashier-assignment/:commandId',write,async(request,reply)=>{
    if(!manager(request)||context(request).tenantContext.viaPlatformRole)return managerRequired(reply);
    const p=stationPath.extend({commandId:identifier}).safeParse(request.params),b=cashierReassignmentInput.safeParse(request.body);
    if(!p.success||!b.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    const {tenantContext,user}=context(request);
    try{const r=await reassignRegisterCashier(tenantContext.tenantId,user.id,p.data.stationId,p.data.commandId,b.data);
      return reply.code(r.created?201:200).send(r.value);}catch(error){return errorResponse(request,reply,error);}
  });
  app.put(root + '/:stationId/drawers/:drawerId', write, async (request, reply) => {
    const path = drawerPath.safeParse(request.params), data = drawerBody.safeParse(request.body);
    if (!path.success || !data.success || !emptyQuery.safeParse(request.query).success) return invalid(reply);
    const { tenantContext, user } = context(request);
    try {
      const result = await openRegisterDrawer(tenantContext.tenantId,user.id,path.data.stationId,path.data.drawerId,data.data.floatCents);
      return reply.code(result.created ? 201 : 200).send(result.value);
    } catch (error) { return errorResponse(request,reply,error); }
  });
  app.post(root+'/:stationId/menus/:menuId/modifier-review',{...write,bodyLimit:65536},async(request,reply)=>{
    if(!manager(request))return reply.code(403).send({code:'REGISTER_MANAGER_REQUIRED',error:'Manager access is required to review menu drafts.'});
    const path=menuPath.safeParse(request.params),body=registerMenuDefinition.safeParse(request.body),query=modifierReviewQuery.safeParse(request.query);
    if(!path.success||!body.success||!query.success)return reply.code(400).send({code:'REGISTER_INVALID_MENU',error:'Check item IDs, prices, favorites, and modifier limits.'});
    const {tenantContext,user}=context(request);
    try{return await reviewRegisterMenuModifiers({tenant:tenantContext.tenantId,actor:user.id,station:path.data.stationId,
      command:path.data.menuId,base:query.data.base==='none'?null:query.data.base},body.data,canWriteQuickPick(request));}
    catch(error){return errorResponse(request,reply,error);}
  });
  app.put(root+'/:stationId/price-revisions/:menuId',{...write,bodyLimit:16384},async(request,reply)=>{
    if(!manager(request))return reply.code(403).send({code:'REGISTER_MANAGER_REQUIRED',error:'Manager access is required to publish menu prices.'});
    const p=menuPath.safeParse(request.params),b=registerPriceRevisionInput.safeParse(request.body);
    if(!p.success||!b.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    const {tenantContext,user,tenantModuleAccessLevel}=context(request);
    if(tenantContext.viaPlatformRole)return reply.code(403).send({code:'REGISTER_MANAGER_REQUIRED',error:'Native manager access is required.'});
    try{const result=await publishRegisterPriceRevision(tenantContext.tenantId,user.id,p.data.stationId,p.data.menuId,b.data,canWriteQuickPick(request),tenantModuleAccessLevel==='manager');
      return reply.code(result.created?201:200).send(result.value);}catch(error){return errorResponse(request,reply,error);}
  });
  app.put(root + '/:stationId/menus/:menuId', { ...write, bodyLimit: 65536 }, async (request, reply) => {
    if (!manager(request)) return reply.code(403).send({ code: 'REGISTER_MANAGER_REQUIRED', error: 'Manager access is required to publish menus.' });
    const path = menuPath.safeParse(request.params), data = registerMenuDefinition.safeParse(request.body);
    const query=publishQuery.safeParse(request.query);
    if (!path.success || !data.success || !query.success) {
      return reply.code(400).send({ code: 'REGISTER_INVALID_MENU', error: 'Check item IDs, prices, favorites, and modifier limits.' });
    }
    const { tenantContext, user } = context(request);
    try {
      const result = await publishRegisterMenu(tenantContext.tenantId,user.id,path.data.stationId,path.data.menuId,data.data,query.data.base==='none'?null:query.data.base,query.data.review,canWriteQuickPick(request));
      return reply.code(result.created ? 201 : 200).send(result.value);
    } catch (error) { return errorResponse(request,reply,error); }
  });
  app.put(root+'/fleet-availability/:commandId',{...write,bodyLimit:12288},async(request,reply)=>{
    if(!manager(request))return reply.code(403).send({code:'REGISTER_MANAGER_REQUIRED',error:'Manager access is required to change fleet item availability.'});
    const p=z.object({commandId:identifier}).strict().safeParse(request.params),b=registerFleetAvailabilityInput.safeParse(request.body);
    if(!p.success||!b.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    const {tenantContext,user,tenantModuleAccessLevel}=context(request);
    if(tenantContext.viaPlatformRole)return reply.code(403).send({code:'REGISTER_MANAGER_REQUIRED',error:'Native manager access is required.'});
    try{const out=await setFleetAvailability(tenantContext.tenantId,user.id,p.data.commandId,b.data,tenantModuleAccessLevel==='manager');return reply.code(out.created?201:200).send(out.value);}
    catch(error){return errorResponse(request,reply,error);}
  });
  app.put(root+'/:stationId/availability-batches/:commandId',{...write,bodyLimit:8192},async(request,reply)=>{
    if(!manager(request))return reply.code(403).send({code:'REGISTER_MANAGER_REQUIRED',error:'Manager access is required to change item availability.'});
    const p=stationPath.extend({commandId:identifier}).safeParse(request.params),b=registerAvailabilityBatchInput.safeParse(request.body);
    if(!p.success||!b.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    const {tenantContext,user,tenantModuleAccessLevel}=context(request);
    if(tenantContext.viaPlatformRole)return reply.code(403).send({code:'REGISTER_MANAGER_REQUIRED',error:'Native manager access is required.'});
    try{const out=await setRegisterAvailabilityBatch(tenantContext.tenantId,user.id,p.data.stationId,p.data.commandId,b.data,tenantModuleAccessLevel==='manager');return reply.code(out.created?201:200).send(out.value);}
    catch(error){return errorResponse(request,reply,error);}
  });
  app.put(root+'/:stationId/availability/:itemId',write,async(request,reply)=>{
    if (!manager(request)) return reply.code(403).send({code:'REGISTER_MANAGER_REQUIRED',error:'Manager access is required to change item availability.'});
    const path=availabilityPath.safeParse(request.params),body=availabilityBody.safeParse(request.body);
    if (!path.success||!body.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    const {tenantContext,user,tenantModuleAccessLevel}=context(request);
    try {
      return await setRegisterAvailability(tenantContext.tenantId,user.id,path.data.stationId,path.data.itemId,body.data,
        tenantModuleAccessLevel==='manager');
    } catch(error){return errorResponse(request,reply,error);}
  });
  app.get(root+'/:stationId/native-availability',write,async(request,reply)=>{
    const p=stationPath.safeParse(request.params);if(!p.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    const {tenantContext,user}=context(request);if(tenantContext.viaPlatformRole)return reply.code(404).send({code:'REGISTER_STATION_NOT_FOUND'});
    try{return await readRegisterNativeAvailability({tenant:tenantContext.tenantId,actor:user.id,station:p.data.stationId});}
    catch(error){if(error instanceof PickupMenuError||error instanceof NativePosCapError)return reply.code(409).send({code:'REGISTER_NATIVE_AVAILABILITY_UNCONFIRMED',error:'The exact stop or native capacity could not be confirmed.'});
      return errorResponse(request,reply,error);}
  });
  app.get(root+'/:stationId/reviewed-stop',read,async(request,reply)=>{
    const path=stationPath.safeParse(request.params);
    if(!path.success||!emptyQuery.safeParse(request.query).success)return invalid(reply);
    const {tenantContext,user}=context(request);reply.header('Cache-Control','private, no-store');
    try{return {stationId:path.data.stationId,stop:await readCurrentRegisterStop({tenant:tenantContext.tenantId,actor:user.id,station:path.data.stationId})};}
    catch(error){if(error instanceof PickupMenuError)return reply.code(404).send({code:'REGISTER_STATION_NOT_FOUND',error:'This register station is not available.'});return errorResponse(request,reply,error);}
  });
  app.get(root + '/:stationId/menus/active', read, async (request, reply) => {
    const path = stationPath.safeParse(request.params);
    if (!path.success || !emptyQuery.safeParse(request.query).success) return invalid(reply);
    const { tenantContext, user } = context(request);
    try { return await readActiveRegisterMenu(tenantContext.tenantId,user.id,manager(request),path.data.stationId); }
    catch (error) { return errorResponse(request,reply,error); }
  });

}
