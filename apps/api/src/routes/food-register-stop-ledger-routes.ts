import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext } from '../lib/tenant-auth.js';
import {verifyFoodCashRefundSplit} from '../lib/industry/food-cash-refund-split.js';
import { compareFoodStops,compareFoodStationPair } from '../lib/industry/food-stop-comparison.js';
import { stopComparisonInput,stationPairInput } from '../lib/industry/food-stop-comparison-shape.js';
import { readStopItemTrace,readStopItemReceiptEvidence } from '../lib/industry/food-stop-item-trace.js';
import { listStopDrawerCandidates,readStopLedger,recordStopDrawer,reviewStopLedger,
  stopDrawerInput,stopReviewInput,RegisterStopLedgerError } from '../lib/industry/food-register-stop-ledger.js';

const slug='food-truck-ops',root='/v1/modules/'+slug+'/register/stop-ledgers/:stopId';
const id=z.string().uuid().transform(value=>value.toLowerCase());
const stop=z.object({stopId:id}).strict();
const link=stop.extend({drawerId:id,operationId:id});
const review=stop.extend({reviewId:id});
const empty=z.object({}).strict();
const page=empty.extend({after:id.optional()});
const itemId=z.string().regex(/^[A-Za-z0-9_-]{1,48}$/);
const itemEvidence=z.object({stationId:id,menuId:id,itemId,variantId:itemId}).strict();

const failures={
  REGISTER_STOP_LEDGER_NOT_FOUND:[404,'The closed stop, drawer or review is not available.'],
  REGISTER_STOP_DRAWER_ALREADY_LINKED:[409,'This drawer already belongs to a stop; remove the original allocation first.'],
  REGISTER_STOP_DRAWER_NOT_CLOSED:[409,'Only a fully closed drawer can be linked.'],
  REGISTER_STOP_DRAWER_CHANGED:[409,'The drawer allocation changed. Reload before retrying.'],
  REGISTER_STOP_REVIEW_CHANGED:[409,'The figures changed or cannot be reconciled. Reload before confirmation.'],
  REGISTER_STOP_LEDGER_CONFLICT:[409,'This reference already has a different recorded action.'],
  REGISTER_STOP_DRAWER_LIMIT:[409,'This stop already has the maximum of 32 linked drawers.'],
} as const satisfies Record<RegisterStopLedgerError['code'],readonly [number,string]>;
const invalid=(reply:FastifyReply)=>reply.code(400).send({code:'REGISTER_INVALID_STOP_LEDGER',error:'Check the stop, drawer, and review details.'});
function fail(request:FastifyRequest,reply:FastifyReply,error:unknown){
  if(error instanceof RegisterStopLedgerError){
    const [status,message]=failures[error.code];return reply.code(status).send({code:error.code,error:message});
  }
  request.log.error('Food Truck stop register evidence could not be confirmed');
  return reply.code(503).send({code:'REGISTER_STOP_LEDGER_RETRY',error:'Could not confirm the stop report. Retry with the same reference.'});
}
type Scoped=FastifyRequest & {tenantContext:TenantContext;tenantModuleAccessLevel:string;user:{id:string}};
function managerScope(request:FastifyRequest){
  const {tenantContext,user,tenantModuleAccessLevel}=request as Scoped;
  if(tenantContext.viaPlatformRole||!(tenantModuleAccessLevel==='manager'||(tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(tenantContext.membershipRole??''))))return null;
  return {tenant:tenantContext.tenantId,actor:user.id};
}
function scope(request:FastifyRequest,stopId:string){
  const manager=managerScope(request);
  return manager?{...manager,stop:stopId}:null;
}
const forbidden=(reply:FastifyReply)=>reply.code(403).send({code:'REGISTER_MANAGER_REQUIRED',error:'Manager access is required for this stop report.'});
export async function registerFoodRegisterStopLedgerRoutes(app:FastifyInstance){
  let includeRefundCategories=false;
  if(process.env.OPERATOROS_FOOD_CASH_REFUND_SPLIT_ENABLED==='1'){
    try{await verifyFoodCashRefundSplit();includeRefundCategories=true;}
    catch{app.log.warn('Stop refund categories remain unknown until split schema verification');}
  }
  const guards={onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],
    bodyLimit:2048};
  app.get('/v1/modules/'+slug+'/register/stop-comparison',guards,async(request,reply)=>{
    const s=managerScope(request);if(!s)return forbidden(reply);
    const input=stopComparisonInput.safeParse(request.query);
    if(!input.success)return reply.code(400).send({code:'REGISTER_STOP_COMPARISON_FILTER',
      error:'Use one station, a maximum 31-date period, and two to eight distinct closed stops.'});
    try{return await compareFoodStops({...s,includeRefundCategories},input.data);}
    catch(error){return fail(request,reply,error);}
  });
  app.get('/v1/modules/'+slug+'/register/station-pair-comparison',guards,async(request,reply)=>{
    const s=managerScope(request);if(!s)return forbidden(reply);
    const input=stationPairInput.safeParse(request.query);
    if(!input.success)return reply.code(400).send({code:'REGISTER_STOP_COMPARISON_FILTER',
      error:'Choose two distinct stations, one 31-date window and one to four different stops per station.'});
    try{return await compareFoodStationPair({...s,includeRefundCategories},input.data);}
    catch(error){return fail(request,reply,error);}
  });
  app.get(root,guards,async(request,reply)=>{
    const path=stop.safeParse(request.params);
    if(!path.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,path.data.stopId);if(!s)return forbidden(reply);
    try{return await readStopLedger({...s,includeRefundCategories});}
    catch(error){return fail(request,reply,error);}
  });
  // Export is a current read of the same reviewed stop, never a receipt
  // replay, a bookkeeping posting or a way to download an old review.
  app.get(root+'/review-export',guards,async(request,reply)=>{
    const path=stop.safeParse(request.params),query=z.object({
      basisDigest:z.string().regex(/^[a-f0-9]{64}$/),reviewId:id,
    }).strict().safeParse(request.query);
    if(!path.success||!query.success)return invalid(reply);
    const s=scope(request,path.data.stopId);if(!s)return forbidden(reply);
    try{
      const report=await readStopLedger({...s,includeRefundCategories});
      if(report.state!=='reviewed'||report.basisDigest!==query.data.basisDigest||report.review?.id!==query.data.reviewId)
        throw new RegisterStopLedgerError('REGISTER_STOP_REVIEW_CHANGED');
      return {tenantId:s.tenant,stopId:s.stop,report};
    }catch(error){return fail(request,reply,error);}
  });
  app.get(root+'/item-trace',guards,async(request,reply)=>{
    const path=stop.safeParse(request.params);
    if(!path.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,path.data.stopId);if(!s)return forbidden(reply);
    try{return {stopId:s.stop,...await readStopItemTrace(s)};}
    catch(error){return fail(request,reply,error);}
  });
  app.get(root+'/item-trace/evidence',guards,async(request,reply)=>{
    const path=stop.safeParse(request.params),key=itemEvidence.safeParse(request.query);
    if(!path.success||!key.success)return invalid(reply);
    const s=scope(request,path.data.stopId);if(!s)return forbidden(reply);
    try{const result=await readStopItemTrace(s,key.data);return {stopId:s.stop,state:result.state,evidence:result.detail??null};}
    catch(error){return fail(request,reply,error);}
  });
  app.get(root+'/item-trace/evidence/:receiptId',guards,async(request,reply)=>{
    const path=stop.extend({receiptId:id}).safeParse(request.params),key=itemEvidence.safeParse(request.query);
    if(!path.success||!key.success)return invalid(reply);
    const s=scope(request,path.data.stopId);if(!s)return forbidden(reply);
    try{return await readStopItemReceiptEvidence({...s,includeRefundCategories},key.data,path.data.receiptId);}
    catch(error){return fail(request,reply,error);}
  });
  app.get(root+'/candidates',guards,async(request,reply)=>{
    const path=stop.safeParse(request.params),query=page.safeParse(request.query);
    if(!path.success||!query.success)return invalid(reply);
    const s=scope(request,path.data.stopId);if(!s)return forbidden(reply);
    try{return await listStopDrawerCandidates(s,query.data.after);}
    catch(error){return fail(request,reply,error);}
  });
  app.put(root+'/drawers/:drawerId/:operationId',guards,async(request,reply)=>{
    const path=link.safeParse(request.params),body=stopDrawerInput.safeParse(request.body);
    if(!path.success||!body.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,path.data.stopId);if(!s)return forbidden(reply);
    try{
      const out=await recordStopDrawer(s,path.data.drawerId,path.data.operationId,body.data);
      return reply.code(out.created?201:200).send(out.value);
    }catch(error){return fail(request,reply,error);}
  });
  app.put(root+'/reviews/:reviewId',guards,async(request,reply)=>{
    const path=review.safeParse(request.params),body=stopReviewInput.safeParse(request.body);
    if(!path.success||!body.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,path.data.stopId);if(!s)return forbidden(reply);
    try{
      const out=await reviewStopLedger({...s,includeRefundCategories},path.data.reviewId,body.data);
      return reply.code(out.created?201:200).send(out.value);
    }catch(error){return fail(request,reply,error);}
  });
}
