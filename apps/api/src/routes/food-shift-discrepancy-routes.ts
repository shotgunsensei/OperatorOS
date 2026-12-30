import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {readShiftDiscrepancy,recordShiftDiscrepancy,ShiftDiscrepancyError} from '../lib/industry/food-shift-discrepancy.js';
import {readShiftJournal,recordShiftJournal,shiftJournalInput,ShiftJournalError,readShiftHandoff,receiveShiftHandoff,shiftHandoffInput,receiveShiftHandoffBatch,shiftHandoffBatchInput,readShiftHandoffFollowups,recordShiftHandoffFollowup,shiftHandoffFollowupInput,readCashCustodyManifest,recordCashCustodyManifest,cashCustodyManifestInput,readCashDepositEvidence,recordCashDepositEvidence,cashDepositEvidenceInput} from '../lib/industry/food-shift-journal.js';
import {discrepancyReview} from '../lib/industry/food-shift-discrepancy-basis.js';

import {listFoodSafeDrops,readFoodSafeDropCommand,recordFoodSafeDrop,SafeDropError,safeDropInput,summarizeFoodSafeDropHandoffs} from '../lib/industry/food-safe-drop-receipt.js';

import {listFoodVoidReviews,recordFoodVoidReview,VoidReviewError,voidReviewInput} from '../lib/industry/food-void-review.js';

const slug='food-truck-ops',path='/v1/modules/'+slug+'/register/stations/:stationId/history/:drawerId/discrepancy';
const id=z.string().uuid().transform(value=>value.toLowerCase());
const base=z.object({stationId:id,drawerId:id}).strict(),review=base.extend({commandId:id});
const journal=path.replace(/discrepancy$/,'journal');
const drops=path.replace(/discrepancy$/,"safe-drops");
const voids=path.replace(/discrepancy$/,'void-review');
const voidCommand=base.extend({orderId:id,commandId:id});
const dropCommand=base.extend({movementId:id,commandId:id});
const empty=z.object({}).strict();
const errors={
  SHIFT_DISCREPANCY_NOT_FOUND:[404,'This sealed drawer close is not available.'],
  SHIFT_DISCREPANCY_BALANCED:[409,'This drawer was balanced. There is no discrepancy to review.'],
  SHIFT_DISCREPANCY_CHANGED:[409,'The selected close or review changed. Reload before adding an audit entry.'],
  SHIFT_DISCREPANCY_CONFLICT:[409,'This review reference is already associated with another decision.'],
} as const satisfies Record<ShiftDiscrepancyError['code'],readonly [number,string]>;
const invalid=(reply:FastifyReply)=>reply.code(400).send({code:'SHIFT_DISCREPANCY_INVALID',error:'Check the sealed close, reason and internal reference.'});
function fail(request:FastifyRequest,reply:FastifyReply,error:unknown){
  if(error instanceof ShiftJournalError){
    const info={SHIFT_JOURNAL_NOT_FOUND:[404,'This sealed shift is unavailable.'],SHIFT_JOURNAL_UNVERIFIED:[409,'Native settlement evidence could not be verified.'],
      SHIFT_JOURNAL_CHANGED:[409,'The journal evidence or latest review changed. Reload before recording.'],SHIFT_JOURNAL_INDEPENDENT:[403,'A different manager must review the cashier close.'],
      SHIFT_JOURNAL_CONFLICT:[409,'This review already exists or its reference conflicts.']} as const;
    const [status,message]=info[error.code];return reply.code(status).send({code:error.code,error:message});
  }
  if(error instanceof VoidReviewError){
    const mapping={VOID_REVIEW_NOT_FOUND:[404,'This sealed unpaid void is unavailable.'],VOID_REVIEW_CHANGED:[409,'The original void evidence changed.'],
      VOID_REVIEW_INDEPENDENT:[403,'A different manager must review the original void.'],VOID_REVIEW_CONFLICT:[409,'An immutable review already exists.']} as const;
    const [status,message]=mapping[error.code];return reply.code(status).send({code:error.code,error:message});
  }
  if(error instanceof SafeDropError){
    const info={DROP_NOT_FOUND:[404,'No matching safe drop on this closed drawer.'],DROP_INDEPENDENT_REQUIRED:[403,'A different manager must acknowledge this drop.'],
      DROP_BASIS_CHANGED:[409,'The amount or movement time does not match. Reload the sealed drawer.'],DROP_CONFLICT:[409,'This drop or command already has a different receipt.']} as const;
    const [status,message]=info[error.code];return reply.code(status).send({code:error.code,error:message});
  }
  if(error instanceof ShiftDiscrepancyError){const [status,message]=errors[error.code];return reply.code(status).send({code:error.code,error:message});}
  request.log.error('Food Truck blind-close review could not be confirmed');
  return reply.code(503).send({code:'SHIFT_DISCREPANCY_RETRY',error:'Could not confirm the audit entry. Retry the original reference.'});
}
function scope(r:FastifyRequest,station:string,drawer:string){
  const {tenantContext,user,tenantModuleAccessLevel}=r as FastifyRequest & {
    tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;
  };
  if(tenantContext.viaPlatformRole)return null;
  return {tenant:tenantContext.tenantId,actor:user.id,station,drawer,manager:tenantModuleAccessLevel==='manager'||
    (tenantModuleAccessLevel==='user'&&['admin','owner'].includes(tenantContext.membershipRole??''))};
}

export async function registerFoodShiftDiscrepancyRoutes(app:FastifyInstance){
  const read={onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug)]};
  const write={...read,preHandler:[...read.preHandler,requireTenantModuleWriteAccess],bodyLimit:2048};
  app.get(journal,read,async(request,reply)=>{
    const p=base.safeParse(request.params),q=empty.extend({after:id.optional()}).safeParse(request.query);if(!p.success||!q.success)return invalid(reply);
    const s=scope(request,p.data.stationId,p.data.drawerId);
    if(!s?.manager)return fail(request,reply,new ShiftJournalError('SHIFT_JOURNAL_NOT_FOUND'));
    try{return await readShiftJournal(s,q.data.after);}catch(e){return fail(request,reply,e);}
  });
  app.put(journal+'/:commandId',write,async(request,reply)=>{
    const p=review.safeParse(request.params),b=shiftJournalInput.safeParse(request.body);
    if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stationId,p.data.drawerId);
    if(!s?.manager)return reply.code(403).send({code:'REGISTER_MANAGER_REQUIRED',error:'Manager access is required to review the shift journal.'});
    try{const out=await recordShiftJournal(s,p.data.commandId,b.data);return reply.code(out.created?201:200).send(out.value);}catch(e){return fail(request,reply,e);}
  });
  const handoff=path.replace(/discrepancy$/,'drawer-handoff');
  app.get(handoff,read,async(request,reply)=>{
    const p=base.safeParse(request.params);if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stationId,p.data.drawerId);
    if(!s?.manager)return fail(request,reply,new ShiftJournalError('SHIFT_JOURNAL_NOT_FOUND'));
    try{return await readShiftHandoff(s);}catch(e){return fail(request,reply,e);}
  });
  app.put(handoff+'/:commandId',write,async(request,reply)=>{
    const p=review.safeParse(request.params),b=shiftHandoffInput.safeParse(request.body);
    if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stationId,p.data.drawerId);
    if(!s?.manager)return reply.code(403).send({code:'REGISTER_MANAGER_REQUIRED',error:'Manager access is required to receive sealed drawer cash.'});
    try{const out=await receiveShiftHandoff(s,p.data.commandId,b.data);return reply.code(out.created?201:200).send(out.value);}catch(e){return fail(request,reply,e);}
  });
  const manifest=path.replace(/discrepancy$/,'custody-manifest');
  app.get(manifest,read,async(request,reply)=>{
    const p=base.safeParse(request.params);if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stationId,p.data.drawerId);if(!s?.manager)return fail(request,reply,new ShiftJournalError('SHIFT_JOURNAL_NOT_FOUND'));
    try{return await readCashCustodyManifest(s);}catch(e){return fail(request,reply,e);}
  });
  app.put(manifest+'/:commandId',write,async(request,reply)=>{
    const p=review.safeParse(request.params),b=cashCustodyManifestInput.safeParse(request.body);if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stationId,p.data.drawerId);if(!s?.manager)return fail(request,reply,new ShiftJournalError('SHIFT_JOURNAL_NOT_FOUND'));
    try{const out=await recordCashCustodyManifest(s,p.data.commandId,b.data);return reply.code(out.created?201:200).send(out.value);}catch(e){return fail(request,reply,e);}
  });
  const deposits=manifest+'/external-deposit-evidence';
  app.get(deposits,read,async(request,reply)=>{
    const p=base.safeParse(request.params);if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stationId,p.data.drawerId);if(!s?.manager)return fail(request,reply,new ShiftJournalError('SHIFT_JOURNAL_NOT_FOUND'));
    try{return await readCashDepositEvidence(s);}catch(e){return fail(request,reply,e);}
  });
  app.put(deposits+'/:commandId',write,async(request,reply)=>{
    const p=review.safeParse(request.params),b=cashDepositEvidenceInput.safeParse(request.body);
    if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stationId,p.data.drawerId);if(!s?.manager)return fail(request,reply,new ShiftJournalError('SHIFT_JOURNAL_NOT_FOUND'));
    try{const out=await recordCashDepositEvidence(s,p.data.commandId,b.data);return reply.code(out.created?201:200).send(out.value);}catch(e){return fail(request,reply,e);}
  });
  app.put('/v1/modules/'+slug+'/register/stations/:stationId/history/drawer-handoff-batches/:commandId',{...write,bodyLimit:8192},async(request,reply)=>{
    const p=z.object({stationId:id,commandId:id}).strict().safeParse(request.params),b=shiftHandoffBatchInput.safeParse(request.body);
    if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stationId,b.data.entries[0].drawerId);
    if(!s?.manager)return reply.code(403).send({code:'REGISTER_MANAGER_REQUIRED',error:'Independent manager access is required to receive sealed drawers.'});
    try{const out=await receiveShiftHandoffBatch(s,p.data.commandId,b.data);return reply.code(out.created?201:200).send(out.value);}catch(e){return fail(request,reply,e);}
  });
  app.get(handoff+'/followups',read,async(request,reply)=>{
    const p=base.safeParse(request.params),q=empty.extend({after:id.optional()}).safeParse(request.query);
    if(!p.success||!q.success)return invalid(reply);
    const s=scope(request,p.data.stationId,p.data.drawerId);
    if(!s?.manager)return fail(request,reply,new ShiftJournalError('SHIFT_JOURNAL_NOT_FOUND'));
    try{return await readShiftHandoffFollowups(s,q.data.after);}catch(e){return fail(request,reply,e);}
  });
  app.put(handoff+'/followups/:commandId',write,async(request,reply)=>{
    const p=review.safeParse(request.params),b=shiftHandoffFollowupInput.safeParse(request.body);
    if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stationId,p.data.drawerId);
    if(!s?.manager)return reply.code(403).send({code:'REGISTER_MANAGER_REQUIRED',error:'Manager access is required to investigate the custody difference.'});
    try{const out=await recordShiftHandoffFollowup(s,p.data.commandId,b.data);return reply.code(out.created?201:200).send(out.value);}catch(e){return fail(request,reply,e);}
  });
  app.get(voids,read,async(request,reply)=>{
    const p=base.safeParse(request.params),q=empty.extend({after:id.optional()}).safeParse(request.query);
    if(!p.success||!q.success)return invalid(reply);
    const s=scope(request,p.data.stationId,p.data.drawerId);
    if(!s)return fail(request,reply,new VoidReviewError('VOID_REVIEW_NOT_FOUND'));
    try{return await listFoodVoidReviews(s,q.data.after);}catch(e){return fail(request,reply,e);}
  });
  app.put(voids+'/:orderId/:commandId',write,async(request,reply)=>{
    const p=voidCommand.safeParse(request.params),b=voidReviewInput.safeParse(request.body);
    if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stationId,p.data.drawerId);
    if(!s?.manager)return reply.code(403).send({code:'REGISTER_MANAGER_REQUIRED',error:'Manager access is required to seal a void review.'});
    try{const out=await recordFoodVoidReview(s,p.data.orderId,p.data.commandId,b.data);
      return reply.code(out.created?201:200).send(out.value);}catch(e){return fail(request,reply,e);}
  });
  app.get(drops,read,async(request,reply)=>{
    const p=base.safeParse(request.params),q=empty.extend({after:id.optional(),movementId:id.optional()}).safeParse(request.query);
    if(!p.success||!q.success||q.data.after&&q.data.movementId)return invalid(reply);
    const s=scope(request,p.data.stationId,p.data.drawerId);if(!s)return fail(request,reply,new SafeDropError('DROP_NOT_FOUND'));
    try{return await listFoodSafeDrops(s,q.data.after,q.data.movementId);}catch(e){return fail(request,reply,e);}
  });
  app.get(drops+'/handoff-summary',read,async(request,reply)=>{
    const p=base.safeParse(request.params);
    if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stationId,p.data.drawerId);
    if(!s)return fail(request,reply,new SafeDropError('DROP_NOT_FOUND'));
    if(!s.manager)return reply.code(403).send({code:'REGISTER_MANAGER_REQUIRED',error:'Manager access is required to review drawer handoffs.'});
    try{return await summarizeFoodSafeDropHandoffs(s);}
    catch(e){return fail(request,reply,e);}
  });
  app.get(drops+'/:movementId/:commandId',read,async(request,reply)=>{
    const p=dropCommand.safeParse(request.params);if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stationId,p.data.drawerId);
    if(!s?.manager)return fail(request,reply,new SafeDropError('DROP_NOT_FOUND'));
    try{return await readFoodSafeDropCommand(s,p.data.movementId,p.data.commandId);}catch(e){return fail(request,reply,e);}
  });
  app.put(drops+'/:movementId/:commandId',write,async(request,reply)=>{
    const p=dropCommand.safeParse(request.params),body=safeDropInput.safeParse(request.body);
    if(!p.success||!body.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stationId,p.data.drawerId);
    if(!s?.manager)return reply.code(403).send({code:'REGISTER_MANAGER_REQUIRED',error:'Manager access is required to receive a safe drop.'});
    try{const out=await recordFoodSafeDrop(s,p.data.movementId,p.data.commandId,body.data);return reply.code(out.created?201:200).send(out.value);}
    catch(e){return fail(request,reply,e);}
  });
  app.get(path,read,async(request,reply)=>{
    const p=base.safeParse(request.params);
    if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stationId,p.data.drawerId);
    if(!s)return fail(request,reply,new ShiftDiscrepancyError('SHIFT_DISCREPANCY_NOT_FOUND'));
    try{return await readShiftDiscrepancy(s);}catch(e){return fail(request,reply,e);}
  });
  app.put(path+'/:commandId',write,async(request,reply)=>{
    const p=review.safeParse(request.params),body=discrepancyReview.safeParse(request.body);
    if(!p.success||!body.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stationId,p.data.drawerId);
    if(!s?.manager)return reply.code(403).send({code:'REGISTER_MANAGER_REQUIRED',error:'Manager access is required to document the discrepancy.'});
    try{
      const out=await recordShiftDiscrepancy(s,p.data.commandId,body.data);
      return reply.code(out.created?201:200).send(out.value);
    }catch(e){return fail(request,reply,e);}
  });
}
