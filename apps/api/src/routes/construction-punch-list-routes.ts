import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {discoverPunchGroup,readPunchDiscoveryGroup,discoverPunch,readPunchDiscovery,readPunchSchedule,writePunchSchedule,changePunch,createPunch,listPunch,PunchError,reviewPunchBatch,applyPunchBatch,readPunchBatchReceipt,listPunchBatchReceipts,reviewPunchWalkthrough,applyPunchWalkthrough,readPunchWalkthrough,listPunchAgenda,listPunchAgendaProof,submitPunchWorkerBatch,capturePunchAfterWork,readPunchCapture,capturePunchGroup,readPunchCaptureGroup,reviewPunchDailyBatch,applyPunchDailyBatch,reviewPunchDailyHandoff,applyPunchDailyHandoff,readPunchDailyHandoff} from '../lib/industry/construction-punch-list.js';

const base='/v1/modules/permit-warranty/projects/:projectId/punch-list';
const uuid=z.string().uuid().transform(s=>s.toLowerCase());
const project=z.object({projectId:uuid}).strict();
const item=project.extend({id:uuid});
const queries=z.object({}).strict();
const create=z.object({requestId:uuid,title:z.string().trim().min(2).max(160),location:z.string().trim().min(1).max(180),
  trade:z.string().trim().min(1).max(120),assigneeId:uuid,beforeEvidenceId:uuid,instructions:z.string().trim().min(1).max(750)}).strict();
const revision=z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const actualCapture=z.object({requestId:uuid,expectedVersion:revision,observed:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),category:z.enum(['photo_reference','report_reference','correction']),title:z.string().trim().min(2).max(160),reference:z.string().trim().min(1).max(240),observation:z.string().trim().min(1).max(750)}).strict();
const change=z.discriminatedUnion('action',[
  z.object({action:z.literal('report_blocker'),expectedVersion:revision,reason:z.string().trim().min(4).max(750)}).strict(),
  z.object({action:z.literal('resolve_blocker'),expectedVersion:revision,expectedBlockerId:uuid,reason:z.string().trim().min(4).max(750)}).strict(),
  z.object({action:z.literal('reassign'),expectedVersion:revision,expectedAssigneeId:uuid,assigneeId:uuid,reason:z.string().trim().min(4).max(750)}).strict(),
  z.object({action:z.literal('reopen'),expectedVersion:revision,expectedAcceptanceId:uuid,reason:z.string().trim().min(4).max(750)}).strict(),
  z.object({action:z.literal('submit'),expectedVersion:revision,afterEvidenceId:uuid}).strict(),
  z.object({action:z.literal('accept'),expectedVersion:revision,acceptance:z.string().trim().min(1).max(750)}).strict(),
  z.object({action:z.literal('return'),expectedVersion:revision,reason:z.string().trim().min(1).max(750)}).strict(),
]);
const noStore=async (_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
const invalid=(reply:FastifyReply)=>reply.code(400).send({code:'PERMIT_PUNCH_INVALID',error:'Check the punch list request.'});
function failure(reply:FastifyReply,e:unknown) {
  if(!(e instanceof PunchError))throw e;
  return reply.code(e.status).send({code:'PERMIT_PUNCH_REJECTED',error:e.message});
}
export function registerConstructionPunchRoutes(app:FastifyInstance,hasManager:(r:unknown)=>boolean){
  const read=[requireTenantMember,requireTenantModuleAccess('permit-warranty')],write=[...read,requireTenantModuleWriteAccess];
  function scope(r:FastifyRequest,projectId:string){
    const identity=r as unknown as {user:{id:string};tenantContext:{tenantId:string}};
    return {tenantId:identity.tenantContext.tenantId,actorId:identity.user.id,manager:hasManager(r),projectId};
  }
  app.get('/v1/modules/permit-warranty/punch-agenda',{onRequest:noStore,preHandler:read},async(r,reply)=>{
    if(!queries.safeParse(r.query).success)return invalid(reply);
    return await listPunchAgenda(scope(r,''));
  });
  const dailyReview=z.object({requestId:uuid,items:z.array(item.extend({expectedVersion:revision,expectedAssigneeId:uuid,decision:z.enum(['accept','return']),note:z.string().trim().min(4).max(750)}).strict()).min(2).max(20)}).strict();
  app.post('/v1/modules/permit-warranty/punch-agenda/manager-review',{onRequest:noStore,preHandler:read,bodyLimit:32768},async(r,reply)=>{
    if(!hasManager(r)||(r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole)return reply.code(403).send({error:'Independent punch review not available.'});
    const b=dailyReview.safeParse(r.body);if(!b.success||!queries.safeParse(r.query).success)return invalid(reply);
    try{return await reviewPunchDailyBatch(scope(r,''),b.data);}catch(e){return failure(reply,e);}
  });
  app.post('/v1/modules/permit-warranty/punch-agenda/manager-apply',{onRequest:noStore,preHandler:write,bodyLimit:32768},async(r,reply)=>{
    if(!hasManager(r)||(r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole)return reply.code(403).send({error:'Independent punch review not available.'});
    const b=z.object({input:dailyReview,expectedSha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict().safeParse(r.body);if(!b.success||!queries.safeParse(r.query).success)return invalid(reply);
    try{const result=await applyPunchDailyBatch(scope(r,''),b.data.input,b.data.expectedSha256);return reply.code(result.replayed?200:201).send(result);}catch(e){return failure(reply,e);}
  });
  const handoff=z.object({requestId:uuid,assigneeId:uuid,reason:z.string().trim().min(4).max(750),items:z.array(item.extend({expectedVersion:revision,expectedAssigneeId:uuid}).strict()).min(2).max(20)}).strict();
  const dailyHandoff='/v1/modules/permit-warranty/punch-agenda/crew-handoff';
  const allowed=(r:FastifyRequest)=>hasManager(r)&&!(r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole;
  app.post(dailyHandoff+'/review',{onRequest:noStore,preHandler:read,bodyLimit:32768},async(r,reply)=>{
    if(!allowed(r))return reply.code(403).send({error:'Crew handoff not available.'});const b=handoff.safeParse(r.body);if(!b.success||!queries.safeParse(r.query).success)return invalid(reply);
    try{return await reviewPunchDailyHandoff(scope(r,''),b.data);}catch(e){return failure(reply,e);}
  });
  app.post(dailyHandoff+'/apply',{onRequest:noStore,preHandler:write,bodyLimit:32768},async(r,reply)=>{
    if(!allowed(r))return reply.code(403).send({error:'Crew handoff not available.'});const b=z.object({input:handoff,expectedSha256:z.string().regex(/^[a-f0-9]{64}$/),confirmedHandoffs:z.literal(true)}).strict().safeParse(r.body);if(!b.success||!queries.safeParse(r.query).success)return invalid(reply);
    try{const result=await applyPunchDailyHandoff(scope(r,''),b.data.input,b.data.expectedSha256);return reply.code(result.replayed?200:201).send(result);}catch(e){return failure(reply,e);}
  });
  app.get(dailyHandoff+'/receipts/:requestId',{onRequest:noStore,preHandler:read},async(r,reply)=>{
    if(!allowed(r))return reply.code(403).send({error:'Crew handoff not available.'});const p=z.object({requestId:uuid}).strict().safeParse(r.params);if(!p.success||!queries.safeParse(r.query).success)return invalid(reply);
    try{return await readPunchDailyHandoff(scope(r,''),p.data.requestId);}catch(e){return failure(reply,e);}
  });
  app.post('/v1/modules/permit-warranty/punch-agenda/worker-batch',{onRequest:noStore,preHandler:write,bodyLimit:32768},async(r,reply)=>{
    if((r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole)return reply.code(404).send({error:'Assigned punch work not available.'});
    const b=z.object({requestId:uuid,items:z.array(item.extend({expectedVersion:revision,afterEvidenceId:uuid}).strict()).min(2).max(20)}).strict().safeParse(r.body);
    if(!b.success||!queries.safeParse(r.query).success)return invalid(reply);
    try{const result=await submitPunchWorkerBatch(scope(r,''),b.data);return reply.code(result.replayed?200:201).send(result);}catch(e){return failure(reply,e);}
  });
  app.post(base+'/:id/capture-after-work',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    if((r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole)return reply.code(404).send({error:'Assigned punch work not available.'});
    const p=item.safeParse(r.params),b=actualCapture.extend({confirmedActualReference:z.literal(true)}).strict().safeParse(r.body);
    if(!p.success||!b.success||!queries.safeParse(r.query).success)return invalid(reply);
    try{const {confirmedActualReference:_,...input}=b.data;const result=await capturePunchAfterWork(scope(r,p.data.projectId),p.data.id,input);return reply.code(result.replayed?200:201).send(result);}catch(e){return failure(reply,e);}
  });
  app.post('/v1/modules/permit-warranty/punch-agenda/capture-group',{onRequest:noStore,preHandler:write,bodyLimit:32768},async(r,reply)=>{
    if((r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole)return reply.code(404).send({error:'Assigned punch work not available.'});
    const b=z.object({requestId:uuid,items:z.array(item.extend({capture:actualCapture})).min(2).max(12),confirmedActualReferences:z.literal(true)}).strict().safeParse(r.body);if(!b.success||!queries.safeParse(r.query).success)return invalid(reply);
    try{const {confirmedActualReferences:_,...input}=b.data;const result=await capturePunchGroup(scope(r,''),input);return reply.code(result.replayed?200:201).send(result);}catch(e){return failure(reply,e);}
  });
  app.get('/v1/modules/permit-warranty/punch-agenda/capture-group/receipts/:requestId',{onRequest:noStore,preHandler:read},async(r,reply)=>{
    if((r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole)return reply.code(404).send({error:'Assigned punch work not available.'});
    const p=z.object({requestId:uuid}).strict().safeParse(r.params);if(!p.success||!queries.safeParse(r.query).success)return invalid(reply);
    try{return await readPunchCaptureGroup(scope(r,''),p.data.requestId);}catch(e){return failure(reply,e);}
  });
  app.get(base+'/:id/capture-receipts/:requestId',{onRequest:noStore,preHandler:read},async(r,reply)=>{
    if((r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole)return reply.code(404).send({error:'Assigned punch work not available.'});
    const p=item.extend({requestId:uuid}).safeParse(r.params);if(!p.success||!queries.safeParse(r.query).success)return invalid(reply);
    try{return await readPunchCapture(scope(r,p.data.projectId),p.data.id,p.data.requestId);}catch(e){return failure(reply,e);}
  });
  app.get(base+'/:id/agenda-proof',{onRequest:noStore,preHandler:read},async(r,reply)=>{
    const p=item.safeParse(r.params),q=z.object({version:z.coerce.number().int().positive().max(2147483647)}).strict().safeParse(r.query);
    if(!p.success||!q.success)return invalid(reply);
    try{return await listPunchAgendaProof(scope(r,p.data.projectId),p.data.id,q.data.version);}catch(e){return failure(reply,e);}
  });
  const discovery=create.omit({beforeEvidenceId:true}).extend({inspectionId:uuid,inspectionVersion:revision,permitVersion:revision,observed:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),category:z.enum(['photo_reference','report_reference','correction']),reference:z.string().trim().min(1).max(240),observation:z.string().trim().min(1).max(750),confirmedActualReference:z.literal(true)}).strict();
  app.post(base+'/discover-and-assign',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    if(!allowed(r))return reply.code(404).send({error:'Field discovery unavailable.'});const p=project.safeParse(r.params),b=discovery.safeParse(r.body);if(!p.success||!b.success||!queries.safeParse(r.query).success)return invalid(reply);
    try{const result=await discoverPunch(scope(r,p.data.projectId),b.data);return reply.code(result.replayed?200:201).send(result);}catch(e){return failure(reply,e);}
  });
  app.get(base+'/discovery-receipts/:requestId',{onRequest:noStore,preHandler:read},async(r,reply)=>{
    if(!allowed(r))return reply.code(404).send({error:'Field discovery unavailable.'});const p=project.extend({requestId:uuid}).safeParse(r.params);if(!p.success||!queries.safeParse(r.query).success)return invalid(reply);
    try{return await readPunchDiscovery(scope(r,p.data.projectId),p.data.requestId);}catch(e){return failure(reply,e);}
  });
  const discoveryGroup=discovery.omit({title:true,trade:true,category:true,reference:true,observation:true,instructions:true,confirmedActualReference:true}).extend({items:z.array(discovery.omit({inspectionId:true,inspectionVersion:true,permitVersion:true,location:true,observed:true,assigneeId:true,confirmedActualReference:true})).min(2).max(8),confirmedActualReferences:z.literal(true)}).strict();
  app.post(base+'/discover-group',{onRequest:noStore,preHandler:write,bodyLimit:32768},async(r,reply)=>{if(!allowed(r))return reply.code(404).send({error:'Field discovery unavailable.'});const p=project.safeParse(r.params),b=discoveryGroup.safeParse(r.body);if(!p.success||!b.success||!queries.safeParse(r.query).success)return invalid(reply);try{const result=await discoverPunchGroup(scope(r,p.data.projectId),b.data);return reply.code(result.replayed?200:201).send(result);}catch(e){return failure(reply,e);}});
  app.get(base+'/discovery-group-receipts/:requestId',{onRequest:noStore,preHandler:read},async(r,reply)=>{if(!allowed(r))return reply.code(404).send({error:'Field discovery unavailable.'});const p=project.extend({requestId:uuid}).safeParse(r.params);if(!p.success||!queries.safeParse(r.query).success)return invalid(reply);try{return await readPunchDiscoveryGroup(scope(r,p.data.projectId),p.data.requestId);}catch(e){return failure(reply,e);}});
  const walk=z.object({location:z.string().trim().min(1).max(180),items:z.array(create.omit({requestId:true,location:true})).min(2).max(20)}).strict();
  app.post(base+'/walkthrough-review',{onRequest:noStore,preHandler:read,bodyLimit:32768},async(r,reply)=>{
    const p=project.safeParse(r.params),b=walk.safeParse(r.body);if(!p.success||!b.success||!queries.safeParse(r.query).success)return invalid(reply);
    try{return await reviewPunchWalkthrough(scope(r,p.data.projectId),b.data);}catch(e){return failure(reply,e);}
  });
  app.post(base+'/walkthrough-apply',{onRequest:noStore,preHandler:write,bodyLimit:32768},async(r,reply)=>{
    const p=project.safeParse(r.params),b=z.object({input:walk,requestId:uuid,expectedSha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict().safeParse(r.body);
    if(!p.success||!b.success||!queries.safeParse(r.query).success)return invalid(reply);
    try{const result=await applyPunchWalkthrough(scope(r,p.data.projectId),b.data.input,b.data.requestId,b.data.expectedSha256);return reply.code(result.replayed?200:201).send(result);}catch(e){return failure(reply,e);}
  });
  app.get(base+'/walkthrough-receipts/:requestId',{onRequest:noStore,preHandler:read},async(r,reply)=>{
    const p=project.extend({requestId:uuid}).safeParse(r.params);if(!p.success||!queries.safeParse(r.query).success)return invalid(reply);
    try{return await readPunchWalkthrough(scope(r,p.data.projectId),p.data.requestId);}catch(e){return failure(reply,e);}
  });
  const selections=z.array(z.object({id:uuid,expectedVersion:revision,expectedAssigneeId:uuid}).strict()).min(2).max(20);
  const note=z.string().trim().min(4).max(750);
  const bulk=z.discriminatedUnion('action',[z.object({action:z.literal('reassign'),items:selections,assigneeId:uuid,note}).strict(),z.object({action:z.literal('accept'),items:selections,note}).strict()]);
  app.post(base+'/batch-review',{onRequest:noStore,preHandler:read,bodyLimit:8192},async(r,reply)=>{
    const p=project.safeParse(r.params),b=bulk.safeParse(r.body);if(!p.success||!b.success||!queries.safeParse(r.query).success)return invalid(reply);
    try{return await reviewPunchBatch(scope(r,p.data.projectId),b.data);}catch(e){return failure(reply,e);}
  });
  app.post(base+'/batch-apply',{onRequest:noStore,preHandler:write,bodyLimit:8192},async(r,reply)=>{
    const p=project.safeParse(r.params),b=z.object({batch:bulk,requestId:uuid,expectedSha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict().safeParse(r.body);
    if(!p.success||!b.success||!queries.safeParse(r.query).success)return invalid(reply);
    try{const result=await applyPunchBatch(scope(r,p.data.projectId),b.data.batch,b.data.requestId,b.data.expectedSha256);return reply.code(result.replayed?200:201).send(result);}catch(e){return failure(reply,e);}
  });
  app.get(base+'/batch-receipts',{onRequest:noStore,preHandler:read},async(r,reply)=>{const p=project.safeParse(r.params);if(!p.success||!queries.safeParse(r.query).success)return invalid(reply);try{return await listPunchBatchReceipts(scope(r,p.data.projectId));}catch(e){return failure(reply,e);}});
  app.get(base+'/batch-receipts/:requestId',{onRequest:noStore,preHandler:read},async(r,reply)=>{
    const p=project.extend({requestId:uuid}).safeParse(r.params);if(!p.success||!queries.safeParse(r.query).success)return invalid(reply);
    try{return await readPunchBatchReceipt(scope(r,p.data.projectId),p.data.requestId);}catch(e){return failure(reply,e);}
  });
  app.get(base,{onRequest:noStore,preHandler:read},async(r,reply)=>{
    const p=project.safeParse(r.params);
    if(!p.success||!queries.safeParse(r.query).success)return invalid(reply);
    try{return reply.send({records:await listPunch(scope(r,p.data.projectId))});}
    catch(e){return failure(reply,e);}
  });
  app.post(base,{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    const p=project.safeParse(r.params),c=create.safeParse(r.body);
    if(!p.success||!c.success||!queries.safeParse(r.query).success)return invalid(reply);
    try{const result=await createPunch(scope(r,p.data.projectId),c.data);return reply.code(result.replayed?200:201).send(result);}
    catch(e){return failure(reply,e);}
  });
  const planBase=z.object({requestId:uuid,expectedVersion:revision,expectedPlanId:uuid.nullable(),note:z.string().trim().min(4).max(400),confirmedInternal:z.literal(true)});
  const planCommand=z.discriminatedUnion('action',[planBase.extend({action:z.literal('plan'),dueOn:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),priority:z.enum(['routine','urgent'])}).strict(),planBase.extend({action:z.literal('respond'),decision:z.enum(['can_meet','needs_coordination'])}).strict()]);
  for(const method of ['GET','POST'] as const)app.route({method,url:base+'/:id/work-schedule',onRequest:noStore,preHandler:method==='GET'?read:write,...(method==='POST'?{bodyLimit:4096}:{}),handler:async(r,reply)=>{
   if((r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole)return reply.code(404).send({error:'Current assigned punch schedule unavailable.'});
   const p=item.safeParse(r.params),c=method==='POST'?planCommand.safeParse(r.body):undefined;if(!p.success||!queries.safeParse(r.query).success||c?.success===false)return invalid(reply);
   try{return c?.success?await writePunchSchedule(scope(r,p.data.projectId),p.data.id,c.data):await readPunchSchedule(scope(r,p.data.projectId),p.data.id);}catch(e){return failure(reply,e);}
  }});
  app.patch(base+'/:id',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    const p=item.safeParse(r.params),c=change.safeParse(r.body);
    if(!p.success||!c.success||!queries.safeParse(r.query).success)return invalid(reply);
    if((c.data.action==='report_blocker'||c.data.action==='resolve_blocker')&&(r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole)return reply.code(403).send({error:'Assigned punch blocker work not available.'});
    try{return reply.send({record:await changePunch(scope(r,p.data.projectId),p.data.id,c.data)});}
    catch(e){return failure(reply,e);}
  });
}
