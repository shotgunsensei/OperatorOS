import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {listApprovedMilestoneCandidates,previewApprovedMilestoneGroup,applyApprovedMilestoneGroup,readApprovedMilestoneGroup,readTradeReceiving,writeTradeReceiving,readReceivingDiscrepancy,createReceivingDiscrepancy,receivingDiscrepancyCommand,applyApprovedCrewShift,reviewCombinedApprovedSchedule,applyCombinedApprovedSchedule,readCombinedApprovedSchedule,readApprovedCrewShiftReceipt,readActualCostGroup,reviewActualCostGroup,applyActualCostGroup,inspectApprovedTurnover,applyApprovedTurnover,inspectApprovedCrewImpact,listConstructionBidReviews,recordConstructionBidReview,closeConstructionCostReview,ConstructionCostError,inspectConstructionChangeComparison,listConstructionCostToComplete,listConstructionCosts,recordConstructionCost,reviewConstructionCostToComplete} from '../lib/industry/construction-cost-controls.js';

const slug='permit-warranty';
const base='/v1/modules/'+slug+'/projects/:projectId/estimates/:estimateId/cost-controls';
const uuid=z.string().uuid().transform(s=>s.toLowerCase());
const ids=z.object({projectId:uuid,estimateId:uuid}).strict();
const comparePath=ids.extend({planId:uuid});
const query=z.object({}).strict();
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>{
  const d=new Date(s+'T00:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===s&&s<=new Date().toISOString().slice(0,10);
});
const version=z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const cents=z.number().int().min(1).max(999_999_999);
const reference=z.string().trim().min(2).max(240);
const command=z.discriminatedUnion('action',[
  z.object({action:z.literal('approve_change'),requestId:uuid,planId:uuid,expectedPlanVersion:version,approvalReference:reference,
    approvedBy:z.string().trim().min(2).max(120),occurredOn:date,expectedComparisonSha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict(),
  z.object({action:z.literal('commit_cost'),requestId:uuid,trade:z.string().trim().min(1).max(120),description:z.string().trim().min(1).max(750),
    amountCents:cents,sourceReference:reference,occurredOn:date}).strict(),
  z.object({action:z.literal('commit_reviewed_bid'),requestId:uuid,reviewId:uuid,quoteReference:z.string().trim().min(2).max(80),sourceSha256:z.string().regex(/^[a-f0-9]{64}$/),sourceReference:reference,occurredOn:date,reason:z.string().trim().min(6).max(550),confirmWritten:z.literal(true)}).strict(),
  z.object({action:z.literal('release_commitment'),requestId:uuid,commitmentId:uuid,expectedCommitmentVersion:version,
    sourceSha256:z.string().regex(/^[a-f0-9]{64}$/),sourceReference:reference,occurredOn:date,reason:z.string().trim().min(6).max(550)}).strict(),
  z.object({action:z.literal('record_actual'),requestId:uuid,commitmentId:uuid,amountCents:cents,sourceReference:reference,occurredOn:date}).strict(),
]);
const worksheet=z.object({requestId:uuid,sourceSha256:z.string().regex(/^[a-f0-9]{64}$/),previousReviewId:uuid.nullable(),
  confirmCompleteness:z.literal(true),note:z.string().trim().min(4).max(750),uncommittedCents:z.number().int().min(0).max(999_999_999),
  lines:z.array(z.object({commitmentId:uuid,expectedVersion:version,remainingCents:z.number().int().min(0).max(999_999_999),
    receiptsReviewed:z.literal(true)}).strict()).max(60)}).strict();
const noStore=async (_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
const invalid=(reply:FastifyReply)=>reply.code(400).send({code:'PERMIT_COST_REQUEST_INVALID',error:'Check the cost ledger request.'});
const hide=(reply:FastifyReply)=>reply.code(404).send({code:'PERMIT_COST_NOT_FOUND',error:'Project, estimate, or cost record not found.'});
function failure(request:FastifyRequest,reply:FastifyReply,e:unknown){
  if(!(e instanceof ConstructionCostError)){
    request.log.error('Unexpected error in the protected Permit cost review.');
    return reply.code(500).send({code:'PERMIT_COST_UNAVAILABLE',error:'The cost review is temporarily unavailable.'});
  }
  return reply.code(e.status).send({code:'PERMIT_COST_REJECTED',error:e.message});
}
function scope(r:FastifyRequest,p:z.output<typeof ids>){
  const actor=r as unknown as {tenantContext:{tenantId:string};user:{id:string}};
  return {...p,tenantId:actor.tenantContext.tenantId,actorId:actor.user.id};
}
export function registerConstructionCostRoutes(app:FastifyInstance,manager:(r:unknown)=>boolean){
  const read=[requireTenantMember,requireTenantModuleAccess(slug)],write=[...read,requireTenantModuleWriteAccess];
  const actual=base+'/actual-cost-group';
  const actualGroup=z.object({sourceSha256:z.string().regex(/^[a-f0-9]{64}$/),lines:z.array(z.object({requestId:uuid,commitmentId:uuid,amountCents:cents,sourceReference:reference,occurredOn:date}).strict()).min(1).max(12)}).strict();
  const actualManager=(r:FastifyRequest)=>manager(r)&&!(r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole;
  const receivingPath=base+'/commitments/:commitmentId/receiving';
  const receivingDay=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>{const d=new Date(s+'T00:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===s;});
  const receivingBase=z.object({requestId:uuid,previousId:uuid.nullable(),sourceSha256:z.string().regex(/^[a-f0-9]{64}$/)});
  const receivingCommand=z.discriminatedUnion('action',[
   receivingBase.extend({action:z.literal('plan'),expectedOn:receivingDay,location:z.string().trim().min(2).max(200),lines:z.array(z.object({label:z.string().trim().min(2).max(140),unit:z.string().trim().min(1).max(40),expected:z.number().int().min(1).max(100000)}).strict()).min(1).max(12),confirmedInternalPlan:z.literal(true)}).strict(),
   receivingBase.extend({action:z.literal('revise_date'),expectedOn:receivingDay,reason:z.string().trim().min(6).max(300)}).strict(),
   receivingBase.extend({action:z.literal('receive'),receivedOn:date,reference:z.string().trim().min(3).max(160),lines:z.array(z.object({index:z.number().int().min(0).max(11),accepted:z.number().int().min(0).max(100000),rejected:z.number().int().min(0).max(100000),note:z.string().trim().max(300)}).strict()).min(1).max(12),confirmedPhysicalReceipt:z.literal(true)}).strict(),
   receivingBase.extend({action:z.literal('correct_receipt'),receiptId:uuid,countedOn:receivingDay,reference:z.string().trim().min(3).max(160),reason:z.string().trim().min(6).max(300),lines:z.array(z.object({index:z.number().int().min(0).max(11),accepted:z.number().int().min(0).max(100000),rejected:z.number().int().min(0).max(100000),note:z.string().trim().max(300)}).strict()).min(1).max(12),confirmedPhysicalRecount:z.literal(true)}).strict(),
   receivingBase.extend({action:z.literal('withdraw'),reason:z.string().trim().min(6).max(300)}).strict()
  ]);
  for(const method of ['GET','POST'] as const)app.route({method,url:receivingPath,onRequest:noStore,preHandler:method==='GET'?read:write,...(method==='POST'?{bodyLimit:16384}:{}),handler:async(r,reply)=>{
   if(!actualManager(r))return hide(reply);const p=ids.extend({commitmentId:uuid}).safeParse(r.params),c=method==='POST'?receivingCommand.safeParse(r.body):undefined;if(!p.success||!query.safeParse(r.query).success||c?.success===false)return invalid(reply);
   const {commitmentId,...selected}=p.data;try{return c?.success?await writeTradeReceiving(scope(r,selected),commitmentId,c.data):await readTradeReceiving(scope(r,selected),commitmentId);}catch(e){return failure(r,reply,e);}
  }});
  for(const method of ['GET','POST'] as const)app.route({method,url:receivingPath+'/discrepancy-task',onRequest:noStore,preHandler:method==='GET'?read:write,...(method==='POST'?{bodyLimit:4096}:{}),handler:async(r,reply)=>{
   if(!actualManager(r))return hide(reply);const p=ids.extend({commitmentId:uuid}).safeParse(r.params),c=method==='POST'?receivingDiscrepancyCommand.safeParse(r.body):undefined;if(!p.success||!query.safeParse(r.query).success||c?.success===false)return invalid(reply);
   const {commitmentId,...selected}=p.data;try{return c?.success?await createReceivingDiscrepancy(scope(r,selected),commitmentId,c.data):await readReceivingDiscrepancy(scope(r,selected),commitmentId);}catch(e){return failure(r,reply,e);}
  }});
  app.get(actual,{onRequest:noStore,preHandler:read},async(r,reply)=>{if(!actualManager(r))return hide(reply);const p=ids.safeParse(r.params);if(!p.success||!query.safeParse(r.query).success)return invalid(reply);try{return await readActualCostGroup(scope(r,p.data));}catch(e){return failure(r,reply,e);}});
  app.post(actual+'/review',{onRequest:noStore,preHandler:read,bodyLimit:16384},async(r,reply)=>{if(!actualManager(r))return hide(reply);const p=ids.safeParse(r.params),b=actualGroup.safeParse(r.body);if(!p.success||!b.success||!query.safeParse(r.query).success)return invalid(reply);try{return await reviewActualCostGroup(scope(r,p.data),b.data);}catch(e){return failure(r,reply,e);}});
  app.post(actual+'/apply',{onRequest:noStore,preHandler:write,bodyLimit:16384},async(r,reply)=>{if(!actualManager(r))return hide(reply);const p=ids.safeParse(r.params),b=actualGroup.extend({expectedSha256:z.string().regex(/^[a-f0-9]{64}$/),confirmedActualReferences:z.literal(true)}).strict().safeParse(r.body);if(!p.success||!b.success||!query.safeParse(r.query).success)return invalid(reply);try{const {confirmedActualReferences:_,...c}=b.data,result=await applyActualCostGroup(scope(r,p.data),c);return reply.code(result.replayed?200:201).send(result);}catch(e){return failure(r,reply,e);}});
  const bid=z.object({reference:z.string().trim().min(2).max(80),amountCents:cents,
    scope:z.string().trim().min(2).max(300),exclusions:z.string().trim().min(2).max(300)}).strict();
  const bidReview=z.object({requestId:uuid,estimateVersion:version,trade:z.string().trim().min(2).max(100),
    note:z.string().trim().min(6).max(500),bids:z.array(bid).min(2).max(4),confirmedReceived:z.literal(true)}).strict();
  app.get(base+'/bid-reviews',{onRequest:noStore,preHandler:read},async(r,reply)=>{
    if(!manager(r))return hide(reply);
    const p=ids.safeParse(r.params);if(!p.success||!query.safeParse(r.query).success)return invalid(reply);
    try{return reply.send(await listConstructionBidReviews(scope(r,p.data)));}catch(e){return failure(r,reply,e);}
  });
  app.post(base+'/bid-reviews',{onRequest:noStore,preHandler:write,bodyLimit:8192},async(r,reply)=>{
    if(!manager(r))return hide(reply);
    const p=ids.safeParse(r.params),body=bidReview.safeParse(r.body);
    if(!p.success||!body.success||!query.safeParse(r.query).success)return invalid(reply);
    try{const result=await recordConstructionBidReview(scope(r,p.data),body.data);return reply.code(result.replayed?200:201).send(result);}
    catch(e){return failure(r,reply,e);}
  });
  const turnoverPath=base+'/approvals/:approvalId/turnover-target';
  const turnoverIds=ids.extend({approvalId:uuid});
  app.get(turnoverPath,{onRequest:noStore,preHandler:read},async(r,reply)=>{
    if(!manager(r))return hide(reply);const p=turnoverIds.safeParse(r.params);if(!p.success||!query.safeParse(r.query).success)return invalid(reply);
    const {approvalId,...selected}=p.data;try{return await inspectApprovedTurnover(scope(r,selected),approvalId);}catch(e){return failure(r,reply,e);}
  });
  app.post(turnoverPath,{onRequest:noStore,preHandler:write,bodyLimit:2048},async(r,reply)=>{
    if(!manager(r))return hide(reply);const p=turnoverIds.safeParse(r.params),c=z.object({requestId:uuid,expectedSha256:z.string().regex(/^[a-f0-9]{64}$/),reason:z.string().trim().min(6).max(550),confirmApply:z.literal(true)}).strict().safeParse(r.body);
    if(!p.success||!c.success||!query.safeParse(r.query).success)return invalid(reply);const {approvalId,...selected}=p.data;
    try{const result=await applyApprovedTurnover(scope(r,selected),approvalId,c.data);return reply.code(result.replayed?200:201).send(result);}catch(e){return failure(r,reply,e);}
  });
  app.get(base+'/approvals/:approvalId/crew-impact',{onRequest:noStore,preHandler:read},async(r,reply)=>{
    if(!manager(r))return hide(reply);
    const path=ids.extend({approvalId:uuid}).safeParse(r.params);
    const wireVersion=z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(version.max(2147483647));
    const command=z.object({approvalVersion:wireVersion,appointmentId:uuid,appointmentVersion:wireVersion}).strict().safeParse(r.query);
    if(!path.success||!command.success)return invalid(reply);
    const {approvalId,...selected}=path.data;
    try{return reply.send(await inspectApprovedCrewImpact(scope(r,selected),approvalId,command.data));}catch(e){return failure(r,reply,e);}
  });
  const crewApplyPath=base+'/approvals/:approvalId/crew-impact/apply';
  app.get(crewApplyPath,{onRequest:noStore,preHandler:read},async(r,reply)=>{
    if(!manager(r))return hide(reply);const p=turnoverIds.safeParse(r.params);if(!p.success||!query.safeParse(r.query).success)return invalid(reply);
    const {approvalId,...selected}=p.data;try{return reply.send(await readApprovedCrewShiftReceipt(scope(r,selected),approvalId));}catch(e){return failure(r,reply,e);}
  });
  app.post(crewApplyPath,{onRequest:noStore,preHandler:write,bodyLimit:2048},async(r,reply)=>{
    if(!manager(r))return hide(reply);const p=turnoverIds.safeParse(r.params),c=z.object({approvalVersion:version,appointmentId:uuid,appointmentVersion:version,requestId:uuid,expectedReviewSha256:z.string().regex(/^[a-f0-9]{64}$/),reason:z.string().trim().min(6).max(550),confirmed:z.literal(true)}).strict().safeParse(r.body);
    if(!p.success||!c.success||!query.safeParse(r.query).success)return invalid(reply);
    const {approvalId,...selected}=p.data;try{const result=await applyApprovedCrewShift(scope(r,selected),approvalId,c.data);return reply.code(result.replayed?200:201).send(result);}catch(e){return failure(r,reply,e);}
  });
  const combined=base+'/approvals/:approvalId/combined-schedule';
  const selection=z.object({approvalVersion:version,appointmentId:uuid,appointmentVersion:version}).strict();
  const combinedCommand=selection.extend({requestId:uuid,crewRequestId:uuid,targetRequestId:uuid,expectedSha256:z.string().regex(/^[a-f0-9]{64}$/),reason:z.string().trim().min(6).max(550),confirmedBoth:z.literal(true)}).strict();
  const group=base+'/approvals/:approvalId/planned-dependency-group',groupChoice=z.object({approvalVersion:version,milestoneId:uuid,milestoneVersion:version}).strict();
  app.post(group+'/candidates',{onRequest:noStore,preHandler:read,bodyLimit:1024},async(r,reply)=>{if(!actualManager(r))return hide(reply);const p=turnoverIds.safeParse(r.params),c=z.object({approvalVersion:version}).strict().safeParse(r.body);if(!p.success||!c.success||!query.safeParse(r.query).success)return invalid(reply);const {approvalId,...selected}=p.data;try{return await listApprovedMilestoneCandidates(scope(r,selected),approvalId,c.data.approvalVersion);}catch(e){return failure(r,reply,e);}});
  app.post(group+'/review',{onRequest:noStore,preHandler:read,bodyLimit:1024},async(r,reply)=>{if(!actualManager(r))return hide(reply);const p=turnoverIds.safeParse(r.params),c=groupChoice.safeParse(r.body);if(!p.success||!c.success||!query.safeParse(r.query).success)return invalid(reply);const {approvalId,...selected}=p.data;try{return await previewApprovedMilestoneGroup(scope(r,selected),approvalId,c.data);}catch(e){return failure(r,reply,e);}});
  app.post(group+'/apply',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{if(!actualManager(r))return hide(reply);const p=turnoverIds.safeParse(r.params),c=groupChoice.extend({requestId:uuid,targetRequestId:uuid,moveRequestId:uuid,expectedSha256:z.string().regex(/^[a-f0-9]{64}$/),reason:z.string().trim().min(6).max(550),confirmedBoth:z.literal(true)}).strict().safeParse(r.body);if(!p.success||!c.success||!query.safeParse(r.query).success)return invalid(reply);const {approvalId,...selected}=p.data;try{return await applyApprovedMilestoneGroup(scope(r,selected),approvalId,c.data);}catch(e){return failure(r,reply,e);}});
  app.get(group+'/receipt',{onRequest:noStore,preHandler:read},async(r,reply)=>{if(!actualManager(r))return hide(reply);const p=turnoverIds.safeParse(r.params);if(!p.success||!query.safeParse(r.query).success)return invalid(reply);const {approvalId,...selected}=p.data;try{return await readApprovedMilestoneGroup(scope(r,selected),approvalId);}catch(e){return failure(r,reply,e);}});
  app.post(combined+'/review',{onRequest:noStore,preHandler:read,bodyLimit:2048},async(r,reply)=>{if(!actualManager(r))return hide(reply);const p=turnoverIds.safeParse(r.params),b=selection.safeParse(r.body);if(!p.success||!b.success||!query.safeParse(r.query).success)return invalid(reply);const {approvalId,...s}=p.data;try{return await reviewCombinedApprovedSchedule(scope(r,s),approvalId,b.data);}catch(e){return failure(r,reply,e);}});
  app.post(combined+'/apply',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{if(!actualManager(r))return hide(reply);const p=turnoverIds.safeParse(r.params),b=combinedCommand.safeParse(r.body);if(!p.success||!b.success||!query.safeParse(r.query).success)return invalid(reply);const {approvalId,...s}=p.data;try{const result=await applyCombinedApprovedSchedule(scope(r,s),approvalId,b.data);return reply.code(result.replayed?200:201).send(result);}catch(e){return failure(r,reply,e);}});
  app.get(combined+'/receipt',{onRequest:noStore,preHandler:read},async(r,reply)=>{if(!actualManager(r))return hide(reply);const p=turnoverIds.safeParse(r.params);if(!p.success||!query.safeParse(r.query).success)return invalid(reply);const {approvalId,...s}=p.data;try{return await readCombinedApprovedSchedule(scope(r,s),approvalId);}catch(e){return failure(r,reply,e);}});
  app.get(base+'/changes/:planId/comparison',{onRequest:noStore,preHandler:read},async(r,reply)=>{
    if(!manager(r))return hide(reply);
    const p=comparePath.safeParse(r.params);if(!p.success||!query.safeParse(r.query).success)return invalid(reply);
    const {planId,...ids}=p.data;
    try{return reply.send(await inspectConstructionChangeComparison(scope(r,ids),planId));}catch(e){return failure(r,reply,e);}
  });
  app.get(base+'/cost-to-complete',{onRequest:noStore,preHandler:read},async(r,reply)=>{
    if(!manager(r))return hide(reply);
    const p=ids.safeParse(r.params);if(!p.success||!query.safeParse(r.query).success)return invalid(reply);
    try{return reply.send(await listConstructionCostToComplete(scope(r,p.data)));}catch(e){return failure(r,reply,e);}
  });
  app.post(base+'/cost-to-complete',{onRequest:noStore,preHandler:write,bodyLimit:16384},async(r,reply)=>{
    if(!manager(r))return hide(reply);
    const p=ids.safeParse(r.params),body=worksheet.safeParse(r.body);
    if(!p.success||!body.success||!query.safeParse(r.query).success)return invalid(reply);
    try{const result=await reviewConstructionCostToComplete(scope(r,p.data),body.data);return reply.code(result.replayed?200:201).send(result);}
    catch(e){return failure(r,reply,e);}
  });
  app.post(base+'/cost-to-complete/close',{onRequest:noStore,preHandler:write,bodyLimit:2048},async(r,reply)=>{
    if(!manager(r))return hide(reply);
    const p=ids.safeParse(r.params),body=z.object({requestId:uuid,worksheetId:uuid,sourceSha256:z.string().regex(/^[a-f0-9]{64}$/),
      previousCloseId:uuid.nullable(),reason:z.string().trim().min(6).max(550),confirmClosed:z.literal(true)}).strict().safeParse(r.body);
    if(!p.success||!body.success||!query.safeParse(r.query).success)return invalid(reply);
    try{const result=await closeConstructionCostReview(scope(r,p.data),body.data);return reply.code(result.replayed?200:201).send(result);}
    catch(e){return failure(r,reply,e);}
  });
  app.get(base,{onRequest:noStore,preHandler:read},async(r,reply)=>{
    if(!manager(r))return hide(reply);
    const p=ids.safeParse(r.params);
    if(!p.success||!query.safeParse(r.query).success)return invalid(reply);
    try{return reply.send(await listConstructionCosts(scope(r,p.data)));}catch(e){return failure(r,reply,e);}
  });
  app.post(base,{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    if(!manager(r))return hide(reply);
    const p=ids.safeParse(r.params),c=command.safeParse(r.body);
    if(!p.success||!c.success||!query.safeParse(r.query).success)return invalid(reply);
    try{const result=await recordConstructionCost(scope(r,p.data),c.data);return reply.code(result.replayed?200:201).send(result);}
    catch(e){return failure(r,reply,e);}
  });
}
