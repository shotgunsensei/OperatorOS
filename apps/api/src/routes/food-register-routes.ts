import {foodPickupPilotTenant} from '../lib/industry/food-register-pickup-pilot.js';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { registerFoodCateringRoutes } from './food-catering-routes.js';
import { registerFoodPickupCapacityRoutes } from './food-pickup-capacity-routes.js';
import { registerFoodShiftDiscrepancyRoutes } from './food-shift-discrepancy-routes.js';
import { registerFoodRegisterStopLedgerRoutes } from './food-register-stop-ledger-routes.js';
import { registerFoodRegisterDiscountRoutes } from './food-register-discount-routes.js';
import { databasePool } from '../db.js';
import { createRegisterOrder, listPendingRegisterOrders, readRegisterOrder, registerOrderInput, readRegisterCorrection, replaceRegisterOrder, cancelRegisterCorrection, registerCorrectionInput, cancelCorrectionInput, RegisterOrderError } from '../lib/industry/food-register-orders.js';
import { readReceiptRepeatSelections, findStationReceipt, listRegisterReceipts, readRegisterReceipt, readSealedRegisterReceiptSuffix, searchStationReceipts, validReceiptHistoryRange, RegisterReceiptNotFound } from '../lib/industry/food-register-receipts.js';
import { readClosedRegisterShift, listClosedRegisterShifts, reviewBlindDrawerClose, closeRegisterDrawer, readRegisterDrawerClose, RegisterCloseError } from '../lib/industry/food-register-close.js';
import { listClosedRegisterMovements, listRegisterMovements, readOwnRegisterMovement, recordRegisterMovement, registerMovementInput, RegisterMovementError } from '../lib/industry/food-register-movements.js';
import { voidRegisterOrder, RegisterVoidError } from '../lib/industry/food-register-void.js';
import { registerCashInDatabase,readRegisterCashPosting,readPartialRegisterCash } from '../lib/industry/food-register-postgres.js';
import { RegisterSettlementError } from '../lib/industry/food-register-settlement.js';
import { disposablePilotDatabase, enrollOfflineDrawer, readOfflineDrawerSetup, RegisterOfflineError } from '../lib/industry/food-register-offline.js';
import { reconcileOfflineCash,readOfflineCashRecovery,findClosedOfflineRecoveryDrawers } from '../lib/industry/food-register-offline-cash.js';
import {readStationCloseDay,stationCloseDay} from '../lib/industry/food-register-station-day.js';
import {CashRefundSplitError,cashRefundSplitInput,readCashRefundSplit,recordCashRefundSplit,verifyFoodCashRefundSplit} from '../lib/industry/food-cash-refund-split.js';
import {readCashRefundAcknowledgment} from '../lib/industry/food-refund-acknowledgment.js';
import {readCashRefundRequest,readExactCashRefundRequest,createCashRefundRequest,decideCashRefundRequest,listStationCashRefundRequests,cashRefundRequestInput,cashRefundDecisionInput} from '../lib/industry/food-refund-request.js';
import { listRegisterCashRefunds, readOwnRegisterCashRefund, recordRegisterCashRefund, registerCashRefundInput, RegisterRefundError } from '../lib/industry/food-register-refunds.js';
import {
  requireTenantMember, requireTenantModuleAccess, requireTenantModuleWriteAccess,
  type TenantContext,
} from '../lib/tenant-auth.js';

const slug = 'food-truck-ops';
const drawerPath = `/v1/modules/${slug}/register/drawers/:drawerId`;
const orderListPath = drawerPath + '/orders';
const orderPath = orderListPath + '/:orderId';
const receiptListPath = drawerPath + '/receipts';
const closePath = drawerPath + '/close';
const id = z.string().uuid().transform(value => value.toLowerCase());
const drawerSchema = z.object({ drawerId: id }).strict();
const pathSchema = z.object({
  drawerId: id,
  orderId: id,
}).strict();
const querySchema = z.object({}).strict();
const bodySchema = z.object({
  operationId: z.string().regex(/^[A-Za-z0-9_-]{1,96}$/),
  receivedCents: z.number().int().min(1).max(999_999_999),
  expectedVersion: z.number().int().min(1).max(2_147_483_646),
}).strict();

const refusals = {
  REGISTER_ORDER_NOT_FOUND: [404, 'The order is not available on this drawer.'],
  CASH_REPLAY_CONFLICT: [409, 'This cash reference already has a different amount or version.'],
  REGISTER_DRAWER_CLOSED: [409, 'The drawer is closed.'],
  REGISTER_VERSION_CONFLICT: [409, 'The order changed. Reload it before posting cash.'],
  REGISTER_ORDER_VOIDED: [409, 'This ticket was voided. Do not take payment.'],
  REGISTER_ORDER_SETTLED: [409, 'The order is already paid.'],
  REGISTER_INVALID_CASH_COMMAND: [400, 'Check the cash amount and order version.'],
  REGISTER_DISCOUNT_REQUIRES_FULL_TENDER: [409, 'The adjusted ticket does not have a verified split-cash approval basis. Refresh or use one cash tender. No cash was posted.'],
} as const satisfies Record<RegisterSettlementError['code'], readonly [number, string]>;

const orderRefusals = {
  REGISTER_DRAWER_OFFLINE_PENDING: [409, 'Reconcile offline cash before starting a new ticket.'],
  REGISTER_ORDER_NOT_FOUND: [404, 'The order or drawer is not available.'],
  REGISTER_ORDER_CONFLICT: [409, 'This ticket reference already has different details.'],
  REGISTER_DRAWER_CLOSED: [409, 'The drawer is closed.'],
  REGISTER_MENU_CHANGED: [409, 'The active menu changed. Refresh it before starting a new ticket.'],
  REGISTER_STOP_MENU_CHANGED:[409,'The reviewed stop or service window changed. Recheck it before holding a new ticket.'],
  REGISTER_NATIVE_CAPACITY:[409,'The manager’s native POS quantity limit is reached. Remove the unavailable quantity or review other items; no ticket or cash was posted.'],
  REGISTER_NATIVE_CAP_SCOPE:[409,'This item requires its exact reviewed stop. Recheck the reviewed stop before holding a ticket.'],
  REGISTER_ITEM_SOLD_OUT: [409, 'A menu item sold out. Remove unavailable items before holding this ticket.'],
  REGISTER_INVALID_ORDER: [400, 'Check the items, modifiers and amounts on the ticket.'],
  REGISTER_CORRECTION_UNAVAILABLE:[409,'Only an exact unpaid, un-discounted held ticket on the same active menu/stop can be corrected. Reload the original before continuing.'],
  REGISTER_CORRECTION_CONFLICT:[409,'The original correction command is different or no longer available. Check its saved outcome.'],
} as const satisfies Record<RegisterOrderError['code'], readonly [number,string]>;

function orderFailure(request: FastifyRequest, reply: FastifyReply, error: unknown) {
  if (error instanceof RegisterOrderError) {
    const [status,message] = orderRefusals[error.code];
    return reply.code(status).send({ code: error.code, error: message });
  }
  request.log.error('Food Truck order operation could not be confirmed');
  return reply.code(503).send({ code: 'REGISTER_ORDER_RETRY', error: 'Could not confirm the ticket. Retry with the same reference.' });
}

const noStore = async (_request: FastifyRequest, reply: FastifyReply) => { reply.header('Cache-Control', 'no-store'); };
const scope = (request: FastifyRequest, drawer: string) => {
  const actor = request as FastifyRequest & { tenantContext: TenantContext; user: { id: string } };
  return { tenant: actor.tenantContext.tenantId, actor: actor.user.id, drawer };
};

const registerReadScope = (request: FastifyRequest, drawer: string) => {
  const auth = request as FastifyRequest & { tenantContext: TenantContext; tenantModuleAccessLevel: string };
  const manager = auth.tenantModuleAccessLevel === 'manager' ||
    (auth.tenantModuleAccessLevel === 'user' && ['owner','admin'].includes(auth.tenantContext.role));
  return { ...scope(request,drawer), manager };
};

function receiptFailure(request: FastifyRequest, reply: FastifyReply, error: unknown) {
  if (error instanceof RegisterReceiptNotFound) {
    return reply.code(404).send({ code: 'REGISTER_RECEIPT_NOT_FOUND', error: 'The receipt is not available on this drawer.' });
  }
  request.log.error('Food Truck receipt lookup could not be confirmed');
  return reply.code(503).send({ code: 'REGISTER_RECEIPT_RETRY', error: 'Could not open the receipt. Try again.' });
}

const closeRefusals = {
  REGISTER_DRAWER_OFFLINE_PENDING: [409, 'Reconcile offline cash before closing the drawer.'],
  REGISTER_DRAWER_NOT_FOUND: [404,'The drawer is not available.'],
  REGISTER_DRAWER_CLOSE_NOT_FOUND: [404,'No closing count is available for this drawer.'],
  REGISTER_DRAWER_CLOSE_REVIEW_CHANGED:[409,'Drawer evidence changed after the blind count review. Review again and physically recount before closing.'],
  REGISTER_DRAWER_CLOSE_CONFLICT: [409,'This drawer already has a closing count.'],
  REGISTER_DRAWER_ORDERS_PENDING: [409,'Resolve the unfinished tickets before closing the drawer.'],
  REGISTER_DRAWER_PICKUPS_PENDING:[409,'Complete or record reviewed noncollection for active paid pickup codes before closing this drawer.'],
  REGISTER_DRAWER_REFUND_REQUESTS_PENDING:[409,'Have a different authorized manager resolve the pending cash refund requests before closing this drawer.'],
} as const satisfies Record<RegisterCloseError['code'],readonly [number,string]>;

function closeFailure(request: FastifyRequest, reply: FastifyReply, error: unknown) {
  if (error instanceof RegisterCloseError) {
    const [status,message] = closeRefusals[error.code];
    return reply.code(status).send({ code: error.code, error: message });
  }
  request.log.error('Food Truck close count could not be confirmed');
  return reply.code(503).send({ code: 'REGISTER_DRAWER_CLOSE_RETRY', error: 'Could not confirm the closing count. Retry with the original count.' });
}

const offlineRefusals = {
  REGISTER_NATIVE_CAP_ONLINE_ONLY:[409,'A native POS stock limit is active for this station. Keep using the online register.'],
  REGISTER_OFFLINE_UNAVAILABLE: [404, 'The offline register is not available on this drawer.'],
  REGISTER_OFFLINE_DEVICE_PROOF: [403, 'Return to the browser that prepared this drawer.'],
  REGISTER_OFFLINE_MENU_CHANGED: [409, 'Refresh the register menu before preparing this drawer.'],
  REGISTER_OFFLINE_GRANT_CONFLICT: [409, 'The offline session no longer matches this request.'],
  REGISTER_OFFLINE_BATCH_INVALID: [400, 'Keep the original journal and review the invalid cash entries.'],
  REGISTER_OFFLINE_BATCH_CONFLICT: [409, 'Keep the original journal and reconcile against the original reference.'],
  REGISTER_OFFLINE_TOTAL_MISMATCH: [409, 'The recorded cash does not match the pinned menu total. Keep the original journal.'],
  REGISTER_DRAWER_ORDERS_PENDING: [409, 'Resolve the unfinished tickets before preparing this drawer.'],
  REGISTER_DRAWER_OFFLINE_PENDING: [409, 'Reconcile the existing offline drawer session first.'],
  REGISTER_DRAWER_OFFLINE_ALREADY_USED: [409, 'This drawer has already reconciled an offline session. Keep using it online or close it before opening a new drawer.'],
} as const satisfies Record<RegisterOfflineError['code'], readonly [number, string]>;

function offlineFailure(request:FastifyRequest,reply:FastifyReply,error:unknown) {
  if(error instanceof RegisterOfflineError){
    const [status,message]=offlineRefusals[error.code];
    return reply.code(status).send({code:error.code,error:message});
  }
  request.log.error('Food Truck offline register result could not be confirmed');
  return reply.code(503).send({code:'REGISTER_OFFLINE_RETRY',error:'Keep and retry the original request. Do not collect cash again.'});
}

export async function registerFoodRegisterRoutes(app: FastifyInstance): Promise<void> {
  const pickupPilotTenantId=foodPickupPilotTenant();
  await registerFoodRegisterStopLedgerRoutes(app);
  await registerFoodShiftDiscrepancyRoutes(app);
  await registerFoodPickupCapacityRoutes(app);
  await registerFoodCateringRoutes(app);
  await registerFoodRegisterDiscountRoutes(app);
  const read = { onRequest: noStore, preHandler: [requireTenantMember, requireTenantModuleAccess(slug)] };
  const write = { ...read, preHandler: [...read.preHandler, requireTenantModuleWriteAccess] };
  // Only an explicitly bound disposable loopback database can mount these.
  // Each operation independently rechecks the actual DB, effective tenant,
  // membership and drawer; this is not production offline checkout.
  const pilotTenant = process.env.OPERATOROS_FOOD_REGISTER_OFFLINE_PILOT_TENANT_ID;
  if (pilotTenant && id.safeParse(pilotTenant).success && disposablePilotDatabase(pilotTenant)) {
    app.get(drawerPath+'/offline/setup',write,async(request,reply)=>{
      const path=drawerSchema.safeParse(request.params);
      if(!path.success||!querySchema.safeParse(request.query).success)
        return reply.code(400).send({code:'REGISTER_OFFLINE_REQUEST_INVALID',error:'Check the offline drawer request.'});
      const authorized=scope(request,path.data.drawerId);
      if(authorized.tenant!==pilotTenant)
        return offlineFailure(request,reply,new RegisterOfflineError('REGISTER_OFFLINE_UNAVAILABLE'));
      try{return await readOfflineDrawerSetup(authorized);}
      catch(error){return offlineFailure(request,reply,error);}
    });
    app.get(drawerPath+'/offline/recovery',write,async(request,reply)=>{
      const path=drawerSchema.safeParse(request.params);
      if(!path.success||!querySchema.safeParse(request.query).success)
        return reply.code(400).send({code:'REGISTER_OFFLINE_REQUEST_INVALID',error:'Check the original offline drawer reference.'});
      const s=scope(request,path.data.drawerId);
      if(s.tenant!==pilotTenant)return offlineFailure(request,reply,new RegisterOfflineError('REGISTER_OFFLINE_UNAVAILABLE'));
      try{return await readOfflineCashRecovery(s);}catch(error){return offlineFailure(request,reply,error);}
    });
    for (const [suffix,limit,processOffline] of [
      ['enrollment',2048,enrollOfflineDrawer],
      ['cash',131072,reconcileOfflineCash],
    ] as const) {
      app.put(drawerPath+'/offline/'+suffix, { ...write, bodyLimit:limit }, async (request,reply) => {
        const path = drawerSchema.safeParse(request.params);
        if (!path.success || !querySchema.safeParse(request.query).success)
          return reply.code(400).send({code:'REGISTER_OFFLINE_REQUEST_INVALID',error:'Check the offline drawer request.'});
        const authorized=scope(request,path.data.drawerId);
        if (authorized.tenant!==pilotTenant)
          return reply.code(404).send({code:'REGISTER_OFFLINE_UNAVAILABLE',error:offlineRefusals.REGISTER_OFFLINE_UNAVAILABLE[1]});
        try { return await processOffline(authorized,request.body); }
        catch (error) {return offlineFailure(request,reply,error);}
      });
    }
  }

  const listQuery = z.object({ after: id.optional() }).strict();
  app.get(orderListPath, read, async (request, reply) => {
    const path = drawerSchema.safeParse(request.params), query = listQuery.safeParse(request.query);
    if (!path.success || !query.success) return orderFailure(request,reply,new RegisterOrderError('REGISTER_INVALID_ORDER'));
    try { return await listPendingRegisterOrders(scope(request,path.data.drawerId),query.data.after); }
    catch (error) { return orderFailure(request,reply,error); }
  });
  app.get(orderPath, read, async (request, reply) => {
    const path = pathSchema.safeParse(request.params);
    if (!path.success || !querySchema.safeParse(request.query).success) {
      return orderFailure(request,reply,new RegisterOrderError('REGISTER_INVALID_ORDER'));
    }
    try { return await readRegisterOrder(scope(request,path.data.drawerId),path.data.orderId); }
    catch (error) { return orderFailure(request,reply,error); }
  });
  app.put(orderPath, { ...write, bodyLimit: 32768 }, async (request, reply) => {
    const path = pathSchema.safeParse(request.params), body = registerOrderInput.safeParse(request.body);
    if (!path.success || !body.success || !querySchema.safeParse(request.query).success) {
      return orderFailure(request,reply,new RegisterOrderError('REGISTER_INVALID_ORDER'));
    }
    try {
      const result = await createRegisterOrder(scope(request,path.data.drawerId),path.data.orderId,body.data);
      return reply.code(result.created ? 201 : 200).send(result.value);
    } catch (error) { return orderFailure(request,reply,error); }
  });
  const correctionQuery=z.object({commandId:id.optional()}).strict();
  const correctionPath=pathSchema.extend({commandId:id});
  const invalidCorrection=(reply:FastifyReply)=>reply.code(400).send({code:'REGISTER_INVALID_ORDER',error:'Check the original ticket, corrected draft and reviewed amount.'});
  const correctionDenied=(request:FastifyRequest)=>(request as FastifyRequest&{tenantContext:TenantContext}).tenantContext.viaPlatformRole;
  app.get(orderPath+'/correction',write,async(request,reply)=>{
    const p=pathSchema.safeParse(request.params),q=correctionQuery.safeParse(request.query);
    if(!p.success||!q.success)return invalidCorrection(reply);
    if(correctionDenied(request))return reply.code(403).send({code:'REGISTER_ORDER_NOT_FOUND',error:'Assigned cashier access is required.'});
    try{return await readRegisterCorrection(scope(request,p.data.drawerId),p.data.orderId,q.data.commandId);}catch(error){return orderFailure(request,reply,error);}
  });
  app.put(orderPath+'/correction/:commandId',{...write,bodyLimit:65536},async(request,reply)=>{
    const p=correctionPath.safeParse(request.params),b=registerCorrectionInput.safeParse(request.body);
    if(!p.success||!b.success||!querySchema.safeParse(request.query).success)return invalidCorrection(reply);
    if(correctionDenied(request))return reply.code(403).send({code:'REGISTER_ORDER_NOT_FOUND',error:'Assigned cashier access is required.'});
    try{const result=await replaceRegisterOrder(scope(request,p.data.drawerId),p.data.orderId,p.data.commandId,b.data);return reply.code(result.created?201:200).send(result.value);}
    catch(error){return orderFailure(request,reply,error);}
  });
  app.put(orderPath+'/correction/:commandId/cancel',write,async(request,reply)=>{
    const p=correctionPath.safeParse(request.params),b=cancelCorrectionInput.safeParse(request.body);
    if(!p.success||!b.success||!querySchema.safeParse(request.query).success)return invalidCorrection(reply);
    if(correctionDenied(request))return reply.code(403).send({code:'REGISTER_ORDER_NOT_FOUND',error:'Assigned cashier access is required.'});
    try{return await cancelRegisterCorrection(scope(request,p.data.drawerId),p.data.orderId,p.data.commandId,b.data.expectedVersion);}
    catch(error){return orderFailure(request,reply,error);}
  });
  const receiptQuery = z.object({ after: id.optional(), orderId: id.optional() }).strict();
  const receiptPath = drawerSchema.extend({ receiptId: id });
  const invalidReceipt = (reply: FastifyReply) => reply.code(400).send({ code: 'REGISTER_INVALID_RECEIPT', error: 'Check the receipt reference.' });
  const station = `/v1/modules/${slug}/register/stations/:stationId`;
  const stationSchema = z.object({ stationId: id }).strict();
  const historyDay=z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
  const receiptHistoryQuery=z.object({from:historyDay,through:historyDay,item:z.string().trim().min(1).max(100).optional(),drawerId:id.optional(),after:id.optional()}).strict()
    .refine(q=>validReceiptHistoryRange(q.from,q.through));
  app.get(station+'/receipt-history',read,async(request,reply)=>{
    const p=stationSchema.safeParse(request.params),q=receiptHistoryQuery.safeParse(request.query);
    if(!p.success||!q.success)return reply.code(400).send({code:'REGISTER_INVALID_RECEIPT',error:'Choose a valid UTC date range of up to 31 days.'});
    try{return await searchStationReceipts(registerReadScope(request,''),p.data.stationId,q.data);}
    catch(error){return receiptFailure(request,reply,error);}
  });
  const cashRefundSelector = z.literal('1').optional();
  const referenceQuery = z.union([z.object({ receiptId: id, cashRefund: cashRefundSelector }).strict(),
    z.object({ orderId: id, cashRefund: cashRefundSelector }).strict()]);
  app.get(station + '/receipt-lookup', read, async (request, reply) => {
    const path = stationSchema.safeParse(request.params), query = referenceQuery.safeParse(request.query);
    if (!path.success || !query.success) return invalidReceipt(reply);
    try { return await findStationReceipt(registerReadScope(request,''),path.data.stationId,query.data); }
    catch (error) { return receiptFailure(request,reply,error); }
  });
  app.get(station+'/history/daily-close',read,async(request,reply)=>{
    const p=stationSchema.safeParse(request.params),q=stationCloseDay.safeParse(request.query);
    if(!p.success||!q.success)return reply.code(400).send({code:'DAILY_CLOSE_INVALID',error:'Choose an exact calendar date and a valid named business time zone with unique day boundaries.'});
    const s=registerReadScope(request,'');
    if(!s.manager)return reply.code(403).send({code:'REGISTER_MANAGER_REQUIRED',error:'Manager access is required for station-level close comparison.'});
    try{
      const report=await readStationCloseDay(s,p.data.stationId,q.data.day,q.data.timezone);
      if(!report)return reply.code(404).send({code:'DAILY_CLOSE_UNAVAILABLE',error:'This station is not available.'});
      return report;
    }catch(error){return closeFailure(request,reply,error);}
  });
  app.get(station + '/history', read, async (request, reply) => {
    const path = stationSchema.safeParse(request.params), query = listQuery.safeParse(request.query);
    if (!path.success || !query.success) {
      return reply.code(400).send({ code:'REGISTER_INVALID_HISTORY', error:'Check the station or history reference.' });
    }
    try {
      const s=registerReadScope(request,''),page=await listClosedRegisterShifts(s,path.data.stationId,query.data.after);
      // Normal closed shift response unchanged unless the exact disposable
      // offline route was mounted and the current cashier has a matching batch.
      if(s.tenant!==pilotTenant||!disposablePilotDatabase(s.tenant))return page;
      const available=await findClosedOfflineRecoveryDrawers(s,path.data.stationId,page.shifts.map(r=>r.drawerId));
      return {...page,shifts:page.shifts.map(r=>available.has(r.drawerId)?{...r,offlineRecoveryAvailable:true as const}:r)};
    }
    catch (error) { return closeFailure(request,reply,error); }
  });
  app.get(station + '/history/:drawerId/close-export', read,async(request,reply)=>{
    const path=stationSchema.extend({drawerId:id}).safeParse(request.params);
    if(!path.success||!querySchema.safeParse(request.query).success)
      return reply.code(400).send({code:'REGISTER_INVALID_HISTORY',error:'Check the station or history reference.'});
    try{return await readClosedRegisterShift(registerReadScope(request,path.data.drawerId),path.data.stationId);}
    catch(error){return closeFailure(request,reply,error);}
  });
  app.get(receiptListPath, read, async (request, reply) => {
    const path = drawerSchema.safeParse(request.params), query = receiptQuery.safeParse(request.query);
    if (!path.success || !query.success) return invalidReceipt(reply);
    try { return await listRegisterReceipts(registerReadScope(request,path.data.drawerId),query.data); }
    catch (error) { return receiptFailure(request,reply,error); }
  });
  app.get(receiptListPath + '/:receiptId', read, async (request, reply) => {
    const path = drawerSchema.extend({receiptId:z.union([id,z.string().regex(/^sealed-[a-f0-9]{6}$/)])}).safeParse(request.params);
    if (!path.success || !querySchema.safeParse(request.query).success) return invalidReceipt(reply);
    const key=path.data.receiptId,scope=registerReadScope(request,path.data.drawerId);
    try { return key.startsWith('sealed-')?await readSealedRegisterReceiptSuffix(scope,key.slice(7)):await readRegisterReceipt(scope,key); }
    catch (error) { return receiptFailure(request,reply,error); }
  });
  app.get(receiptListPath+'/:receiptId/repeat-selections',write,async(request,reply)=>{
    const p=receiptPath.safeParse(request.params);if(!p.success||!querySchema.safeParse(request.query).success)return invalidReceipt(reply);
    try{return await readReceiptRepeatSelections(registerReadScope(request,p.data.drawerId),p.data.receiptId);}
    catch(error){return receiptFailure(request,reply,error);}
  });
  const refundPath=receiptListPath+'/:receiptId/cash-refunds';
  const refundRefusals = {
    REGISTER_REFUND_NOT_FOUND: [404,'The receipt is not available on this drawer.'],
    REGISTER_REFUND_MANAGER_REQUIRED: [403,'Only an authorized manager can record a cash refund.'],
    REGISTER_REFUND_REQUEST_PENDING:[409,'An assigned cashier requested a refund. A different manager must review that request before recording returned cash.'],
    REGISTER_REFUND_CONFLICT: [409,'This refund reference already has different details.'],
    REGISTER_REFUND_EXCEEDS_RECEIPT: [409,'This exceeds the remaining refundable amount on the receipt.'],
    REGISTER_REFUND_EXCEEDS_DRAWER_CASH: [409,'This drawer does not have enough cash for this refund.'],
    REGISTER_DRAWER_CLOSED: [409,'The original drawer is closed. No refund was recorded.'],
    REGISTER_DRAWER_OFFLINE_PENDING: [409,'Reconcile offline cash before recording a refund.'],
  } as const satisfies Record<RegisterRefundError['code'],readonly [number,string]>;
  function refundFailure(request:FastifyRequest,reply:FastifyReply,error:unknown) {
    if(error instanceof RegisterRefundError) {
      const [status,message]=refundRefusals[error.code];
      return reply.code(status).send({code:error.code,error:message});
    }
    request.log.error('Food Truck cash refund could not be confirmed');
    return reply.code(503).send({code:'REGISTER_REFUND_RETRY',error:'Keep the refund reference and retry it. Do not pay twice.'});
  }
  const invalidRefund=(reply:FastifyReply)=>reply.code(400).send({
    code:'REGISTER_INVALID_REFUND',error:'Check the receipt, amount and reason.',
  });
  let refundSplitEnabled=false;
  if(process.env.OPERATOROS_FOOD_CASH_REFUND_SPLIT_ENABLED==='1'){
    try{await verifyFoodCashRefundSplit();refundSplitEnabled=true;}
    catch{app.log.warn('Private refund split analysis unavailable until schema verification');}
  }
  const acknowledgement="/drawers/:drawerId/receipts/:receiptId/cash-refunds/:refundId/acknowledgment";
  app.get(station+acknowledgement,read,async(request,reply)=>{
    const p=stationSchema.extend({drawerId:id,receiptId:id,refundId:id}).safeParse(request.params);
    if(!p.success||!querySchema.safeParse(request.query).success)return invalidRefund(reply);
    try{
      const s=registerReadScope(request,p.data.drawerId);
      const record=await readCashRefundAcknowledgment(s,p.data.stationId,p.data.receiptId,p.data.refundId);
      if(!record)return reply.code(404).send({code:'REGISTER_REFUND_ACK_UNAVAILABLE',error:'This exact recorded refund cannot be verified.'});
      return record;
    }catch(error){return refundFailure(request,reply,error);}
  });
  if(refundSplitEnabled){
    const split=station+'/drawers/:drawerId/receipts/:receiptId/cash-refunds/:refundId/split-evidence';
    const ids=stationSchema.extend({drawerId:id,receiptId:id,refundId:id});
    const splitFailure=(request:FastifyRequest,reply:FastifyReply,error:unknown)=>{
      if(error instanceof CashRefundSplitError){
        const lookup={REFUND_SPLIT_NOT_FOUND:[404,'This exact refund is unavailable.'],REFUND_SPLIT_UNVERIFIED:[409,'The original cash or recorded split could not be verified.'],
          REFUND_SPLIT_CHANGED:[409,'The source date, refund amount or split does not match the original.'],REFUND_SPLIT_EXCEEDS:[409,'A category would exceed the original paid category.'],
          REFUND_SPLIT_CONFLICT:[409,'An immutable split or command already exists.']} as const;
        const [status,message]=lookup[error.code];return reply.code(status).send({code:error.code,error:message});
      }
      return refundFailure(request,reply,error);
    };
    const denied=(reply:FastifyReply)=>reply.code(403).send({code:'REGISTER_REFUND_MANAGER_REQUIRED',error:'Manager access is required for split evidence.'});
    app.get(split,read,async(request,reply)=>{
      const p=ids.safeParse(request.params);
      if(!p.success||!querySchema.safeParse(request.query).success)return invalidRefund(reply);
      const s=registerReadScope(request,p.data.drawerId);if(!s.manager)return denied(reply);
      try{return await readCashRefundSplit({...s,station:p.data.stationId},p.data.receiptId,p.data.refundId);}
      catch(e){return splitFailure(request,reply,e);}
    });
    app.put(split+'/:commandId',{...write,bodyLimit:2048},async(request,reply)=>{
      const p=ids.extend({commandId:id}).safeParse(request.params),b=cashRefundSplitInput.safeParse(request.body);
      if(!p.success||!b.success||!querySchema.safeParse(request.query).success)return invalidRefund(reply);
      const s=registerReadScope(request,p.data.drawerId);if(!s.manager)return denied(reply);
      try{const r=await recordCashRefundSplit({...s,station:p.data.stationId},p.data.receiptId,p.data.refundId,p.data.commandId,b.data);
        return reply.code(r.created?201:200).send(r.value);}
      catch(e){return splitFailure(request,reply,e);}
    });
  }
  app.get(refundPath,read,async(request,reply)=>{
    const path=receiptPath.safeParse(request.params),query=listQuery.safeParse(request.query);
    if(!path.success||!query.success)return invalidRefund(reply);
    try{
      const s=registerReadScope(request,path.data.drawerId);
      const list=await listRegisterCashRefunds(s,path.data.receiptId,query.data.after);
      return refundSplitEnabled&&s.manager?{...list,splitEvidenceAvailable:true}:list;
    }
    catch(error){return refundFailure(request,reply,error);}
  });
  app.get(station+'/cash-refund-requests',read,async(request,reply)=>{
    const p=stationSchema.safeParse(request.params);if(!p.success||!querySchema.safeParse(request.query).success)return invalidRefund(reply);
    try{return await listStationCashRefundRequests(registerReadScope(request,''),p.data.stationId);}catch(e){return refundFailure(request,reply,e);}
  });
  const refundRequestPath=refundPath.replace(/cash-refunds$/,'cash-refund-request');
  app.get(refundRequestPath,read,async(request,reply)=>{
    const p=receiptPath.safeParse(request.params);if(!p.success||!querySchema.safeParse(request.query).success)return invalidRefund(reply);
    try{return await readCashRefundRequest(registerReadScope(request,p.data.drawerId),p.data.receiptId);}catch(e){return refundFailure(request,reply,e);}
  });
  app.get(refundRequestPath+'/:commandId',read,async(request,reply)=>{
    const p=receiptPath.extend({commandId:id}).safeParse(request.params),q=z.object({kind:z.enum(['request','decision']),expectedActorId:id.optional()}).strict().safeParse(request.query);
    if(!p.success||!q.success)return invalidRefund(reply);
    try{return await readExactCashRefundRequest(registerReadScope(request,p.data.drawerId),p.data.receiptId,p.data.commandId,q.data.kind,q.data.expectedActorId);}catch(e){return refundFailure(request,reply,e);}
  });
  app.put(refundRequestPath+'/:commandId',{...write,bodyLimit:2048},async(request,reply)=>{
    const p=receiptPath.extend({commandId:id}).safeParse(request.params),b=cashRefundRequestInput.safeParse(request.body);
    if(!p.success||!b.success||!querySchema.safeParse(request.query).success)return invalidRefund(reply);
    try{const out=await createCashRefundRequest(registerReadScope(request,p.data.drawerId),p.data.receiptId,p.data.commandId,b.data);return reply.code(out.created?201:200).send(out.value);}catch(e){return refundFailure(request,reply,e);}
  });
  app.put(refundRequestPath+'/:commandId/decision',{...write,bodyLimit:2048},async(request,reply)=>{
    const p=receiptPath.extend({commandId:id}).safeParse(request.params),b=cashRefundDecisionInput.safeParse(request.body);
    if(!p.success||!b.success||!querySchema.safeParse(request.query).success)return invalidRefund(reply);
    try{const out=await decideCashRefundRequest(registerReadScope(request,p.data.drawerId),p.data.receiptId,p.data.commandId,b.data);return reply.code(out.created?201:200).send(out.value);}catch(e){return refundFailure(request,reply,e);}
  });
  const refundIdPath=receiptPath.extend({refundId:id});
  app.get(refundPath+'/:refundId',write,async(request,reply)=>{
    const path=refundIdPath.safeParse(request.params);
    if(!path.success||!querySchema.safeParse(request.query).success)return invalidRefund(reply);
    try{return await readOwnRegisterCashRefund(registerReadScope(request,path.data.drawerId),path.data.receiptId,path.data.refundId);}
    catch(error){return refundFailure(request,reply,error);}
  });
  app.put(refundPath+'/:refundId',{...write,bodyLimit:2048},async(request,reply)=>{
    const path=refundIdPath.safeParse(request.params),body=registerCashRefundInput.safeParse(request.body);
    if(!path.success||!body.success||!querySchema.safeParse(request.query).success)return invalidRefund(reply);
    try {
      const result=await recordRegisterCashRefund(registerReadScope(request,path.data.drawerId),path.data.receiptId,path.data.refundId,body.data);
      return reply.code(result.created?201:200).send(result.value);
    }catch(error){return refundFailure(request,reply,error);}
  });
  const closeBody = z.object({ countedCents: z.number().int().min(0).max(999_999_999),reviewBasis:z.string().regex(/^[a-f0-9]{64}$/).optional() }).strict();
  const invalidCount = (reply: FastifyReply) => reply.code(400).send({ code: 'REGISTER_INVALID_CLOSE', error: 'Enter counted cash as whole cents.' });
  app.get(closePath+'/review',write,async(request,reply)=>{
    const path=drawerSchema.safeParse(request.params);
    if(!path.success||!querySchema.safeParse(request.query).success)return invalidCount(reply);
    try{return await reviewBlindDrawerClose({...scope(request,path.data.drawerId),pickupPilotTenantId});}catch(error){return closeFailure(request,reply,error);}
  });
  app.put(closePath, { ...write, bodyLimit: 2048 }, async (request, reply) => {
    const path = drawerSchema.safeParse(request.params), count = closeBody.safeParse(request.body);
    if (!path.success || !count.success || !querySchema.safeParse(request.query).success) return invalidCount(reply);
    try {
      const result = await closeRegisterDrawer({...scope(request,path.data.drawerId),pickupPilotTenantId},count.data.countedCents,count.data.reviewBasis);
      return reply.code(result.created ? 201 : 200).send(result.value);
    } catch (error) { return closeFailure(request,reply,error); }
  });
  app.get(closePath, read, async (request, reply) => {
    const path = drawerSchema.safeParse(request.params);
    if (!path.success || !querySchema.safeParse(request.query).success) return invalidCount(reply);
    try { return await readRegisterDrawerClose(registerReadScope(request,path.data.drawerId)); }
    catch (error) { return closeFailure(request,reply,error); }
  });
  const movementPath = drawerPath + '/movements';
  const movementIdPath = drawerSchema.extend({ movementId: id });
  const movementRefusals = {
    REGISTER_DRAWER_NOT_FOUND: [404,'The drawer is not available.'],
    REGISTER_DRAWER_CLOSED: [409,'The drawer is closed.'],
    REGISTER_MOVEMENT_CONFLICT: [409,'This reference already has a different cash movement.'],
    REGISTER_MOVEMENT_EXCEEDS_CASH: [409,'Not enough cash for this movement. Check your amount.'],
    REGISTER_DRAWER_OFFLINE_PENDING: [409,'Reconcile offline cash before moving money in this drawer.'],
    REGISTER_MOVEMENT_LIMIT: [409,'Cash limit reached. Review the drawer.'],
  } as const satisfies Record<RegisterMovementError['code'], readonly [number,string]>;
  const invalidMovement = (reply: FastifyReply) => reply.code(400).send({
    code: 'REGISTER_INVALID_MOVEMENT', error: 'Check the movement reference, amount and reason.',
  });
  function movementFailure(request: FastifyRequest, reply: FastifyReply, error: unknown) {
    if (error instanceof RegisterMovementError) {
      const [status,message] = movementRefusals[error.code];
      return reply.code(status).send({ code: error.code, error: message });
    }
    request.log.error('Food Truck cash movement could not be confirmed');
    return reply.code(503).send({ code: 'REGISTER_MOVEMENT_RETRY', error: 'Could not confirm the movement. Retry using the same reference.' });
  }
  app.get(station + '/history/:drawerId/movements', read, async (request, reply) => {
    const path = stationSchema.extend({ drawerId:id }).safeParse(request.params), query = listQuery.safeParse(request.query);
    if (!path.success || !query.success) return invalidMovement(reply);
    try {
      return await listClosedRegisterMovements(registerReadScope(request,path.data.drawerId),path.data.stationId,query.data.after);
    } catch (error) { return movementFailure(request,reply,error); }
  });
  app.get(movementPath+'/:movementId',write,async(request,reply)=>{
    const path=movementIdPath.safeParse(request.params);
    if(!path.success||!querySchema.safeParse(request.query).success)return invalidMovement(reply);
    try{return await readOwnRegisterMovement(registerReadScope(request,path.data.drawerId),path.data.movementId);}
    catch(error){return movementFailure(request,reply,error);}
  });
  app.put(movementPath + '/:movementId', { ...write, bodyLimit: 2048 }, async (request, reply) => {
    const path = movementIdPath.safeParse(request.params), body = registerMovementInput.safeParse(request.body);
    if (!path.success || !body.success || !querySchema.safeParse(request.query).success) return invalidMovement(reply);
    try {
      const result = await recordRegisterMovement(registerReadScope(request,path.data.drawerId),path.data.movementId,body.data);
      return reply.code(result.created ? 201 : 200).send(result.value);
    } catch (error) { return movementFailure(request,reply,error); }
  });
  app.get(movementPath, read, async (request, reply) => {
    const path = drawerSchema.safeParse(request.params), query = listQuery.safeParse(request.query);
    if (!path.success || !query.success) return invalidMovement(reply);
    try { return await listRegisterMovements(registerReadScope(request,path.data.drawerId),query.data.after); }
    catch (error) { return movementFailure(request,reply,error); }
  });
  const voidBody = z.object({
    expectedVersion: z.number().int().min(1).max(2_147_483_646),
    reason: z.string().trim().min(1).max(240),
  }).strict();
  const voidRefusals = {
    REGISTER_ORDER_NOT_FOUND: [404,'The order is not available on this drawer.'],
    REGISTER_ORDER_HAS_TENDER: [409,'A ticket with tender cannot be voided here.'],
    REGISTER_DRAWER_CLOSED: [409,'The drawer is closed.'],
    REGISTER_VERSION_CONFLICT: [409,'The ticket changed. Reload it before voiding.'],
    REGISTER_VOID_CONFLICT: [409,'This ticket already has a different void.'],
  } as const satisfies Record<RegisterVoidError['code'], readonly [number,string]>;
  app.put(orderPath + '/void', { ...write, bodyLimit: 2048 }, async (request, reply) => {
    const path = pathSchema.safeParse(request.params), body = voidBody.safeParse(request.body);
    if (!path.success || !body.success || !querySchema.safeParse(request.query).success) {
      return reply.code(400).send({ code: 'REGISTER_INVALID_VOID', error: 'Enter a reason and check the order version.' });
    }
    try {
      const result = await voidRegisterOrder(registerReadScope(request,path.data.drawerId),path.data.orderId,body.data);
      return reply.code(result.created ? 201 : 200).send(result.value);
    } catch (error) {
      if (error instanceof RegisterVoidError) {
        const [status,message] = voidRefusals[error.code];
        return reply.code(status).send({ code: error.code, error: message });
      }
      request.log.error('Food Truck ticket void could not be confirmed');
      return reply.code(503).send({ code: 'REGISTER_VOID_RETRY', error: 'Could not confirm the void. Retry with the original reason.' });
    }
  });
  app.get(drawerPath+'/partial-cash',write,async(request,reply)=>{
    const path=drawerSchema.safeParse(request.params),query=z.object({orderId:id.optional()}).strict().safeParse(request.query);
    if(!path.success||!query.success)return reply.code(400).send({code:'REGISTER_INVALID_CASH_COMMAND',error:'Check the original partial cash ticket.'});
    const s=registerReadScope(request,path.data.drawerId);
    if((request as FastifyRequest&{tenantContext:TenantContext}).tenantContext.viaPlatformRole)
      return reply.code(403).send({code:'REGISTER_ORDER_NOT_FOUND',error:'Assigned tenant register access is required.'});
    try{return await readPartialRegisterCash(databasePool,{tenantId:s.tenant,drawerId:s.drawer,actorId:s.actor},s.manager,query.data.orderId);}
    catch(error){
      if(error instanceof RegisterSettlementError){const [status,guidance]=refusals[error.code];return reply.code(status).send({code:error.code,error:guidance});}
      request.log.error('Food Truck partial cash ledger could not be verified');
      return reply.code(503).send({code:'REGISTER_CASH_RETRY',error:'Partial cash could not be verified. Do not take cash again.'});
    }
  });
  app.get(orderPath + '/cash/:operationId', write, async (request,reply)=>{
    const path=pathSchema.extend({operationId:bodySchema.shape.operationId}).safeParse(request.params);
    if(!path.success||!querySchema.safeParse(request.query).success)
      return reply.code(400).send({code:'REGISTER_INVALID_CASH_COMMAND',error:'Check the original cash reference.'});
    const actor=request as typeof request & {tenantContext:TenantContext;user:{id:string}};
    const {drawerId,orderId,operationId}=path.data;
    try{return await readRegisterCashPosting(databasePool,{tenantId:actor.tenantContext.tenantId,
      actorId:actor.user.id,drawerId},orderId,operationId);}
    catch(error){
      if(error instanceof RegisterSettlementError){
        const [status,guidance]=refusals[error.code];return reply.code(status).send({code:error.code,error:guidance});
      }
      request.log.error('Food Truck original cash posting could not be read');
      return reply.code(503).send({code:'REGISTER_CASH_RETRY',error:'Original cash could not be verified. Do not take cash again.'});
    }
  });
  app.post(orderPath + '/cash', { ...write, bodyLimit: 2048 }, async (request, reply) => {
    const path = pathSchema.safeParse(request.params);
    const query = querySchema.safeParse(request.query);
    const body = bodySchema.safeParse(request.body);
    if (!path.success || !query.success || !body.success) {
      return reply.code(400).send({ code: 'REGISTER_INVALID_CASH_COMMAND', error: 'Check the order and cash details.' });
    }
    const actor = request as typeof request & { tenantContext: TenantContext; user: { id: string } };
    const { drawerId, orderId } = path.data;
    try {
      const result = await registerCashInDatabase(databasePool, {
        tenantId: actor.tenantContext.tenantId, actorId: actor.user.id, drawerId,
      }, { ...body.data, orderId });
      return reply.code(200).send({ ...result, drawerId, orderId, operationId: body.data.operationId });
    } catch (error) {
      if (error instanceof RegisterSettlementError) {
        const [status, guidance] = refusals[error.code];
        return reply.code(status).send({ code: error.code, error: guidance });
      }
      // No raw error, secret, cash command, or database statement is returned or logged.
      request.log.error('Food Truck cash settlement failed; retry with the same operation ID');
      return reply.code(503).send({ code: 'REGISTER_CASH_RETRY', error: 'Could not confirm cash. Retry with the same cash reference.' });
    }
  });
}
