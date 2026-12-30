import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {siteContactCommand,readSiteContacts,writeSiteContact,convertIntake,convertIntakeBatch,createIntake,reviewIntakeCaptureBatch,applyIntakeCaptureBatch,readIntakeCaptureBatch,reviewIntakeBatch,disposeIntake,IntakeError,listIntake,readIntakeDisposition,reviewIntake,recordIntakeFollowup,leadContactAttemptCommand,readIntakeContactAttempts,leadSiteAssessmentCommand,readLeadSiteAssessment,writeLeadSiteAssessment,leadSiteHandoffCommand,readLeadSiteHandoff,writeLeadSiteHandoff,readJobSiteAssessmentHandoffs,intakeKickoffCommand,convertIntakeWithKickoff,readIntakeKickoff} from '../lib/industry/construction-job-intake.js';

const base='/v1/modules/permit-warranty/job-intake';
const uuid=z.string().uuid().transform(s=>s.toLowerCase());
const id=z.object({id:uuid}).strict();
const query=z.object({}).strict();
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>{
  const d=new Date(s+'T00:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===s;
});
const intake=z.object({requestId:uuid,title:z.string().trim().min(2).max(160),site:z.string().trim().min(1).max(180),
  contact:z.string().trim().min(1).max(120),targetDate:date,scopeNote:z.string().trim().max(750)}).strict();
const conversion=z.object({requestId:uuid,reviewToken:z.string().regex(/^[a-f0-9]{64}$/),disposition:z.enum(['new_job','link_existing']),
  existingJobId:uuid.optional(),reason:z.string().trim().max(750)}).strict();
const version=z.number().int().positive().max(2147483646);
const dispositionBase=z.object({requestId:uuid,expectedVersion:version,confirmed:z.literal(true),reason:z.string().trim().min(6).max(750)});
const disposition=z.discriminatedUnion('action',[
  dispositionBase.extend({action:z.literal('not_proceeding')}).strict(),
  dispositionBase.extend({action:z.literal('correct'),correction:intake.omit({requestId:true})}).strict(),
]);
const followupBase=z.object({requestId:uuid,expectedVersion:version,expectedEventId:uuid.nullable(),note:z.string().trim().min(4).max(750)});
const followup=z.discriminatedUnion('action',[followupBase.extend({action:z.literal('plan'),due:date}).strict(),followupBase.extend({action:z.literal('complete')}).strict(),leadContactAttemptCommand]);
const dispositionQuery=z.object({requestId:uuid,expectedVersion:z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(version)}).strict();
const invalid=(reply:FastifyReply)=>reply.code(400).send({code:'PERMIT_INTAKE_INVALID',error:'Check the job intake request.'});
const hidden=(reply:FastifyReply)=>reply.code(404).send({code:'PERMIT_INTAKE_NOT_FOUND',error:'Job intake record not found.'});
const onRequest=async (_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
function scope(r:FastifyRequest) {
  const request=r as unknown as {tenantContext:{tenantId:string};user:{id:string}};
  return {tenantId:request.tenantContext.tenantId,userId:request.user.id};
}
function fail(reply:FastifyReply,e:unknown) {
  if(!(e instanceof IntakeError))throw e;
  return reply.code(e.status).send({code:e.status===404?'PERMIT_INTAKE_NOT_FOUND':'PERMIT_INTAKE_STALE',error:e.message});
}
export function registerConstructionIntakeRoutes(app:FastifyInstance,manager:(r:unknown)=>boolean){
  const read=[requireTenantMember,requireTenantModuleAccess('permit-warranty')];
  const write=[...read,requireTenantModuleWriteAccess];
  app.get(base,{onRequest,preHandler:read},async(r,reply)=>{
    if(!manager(r))return hidden(reply);
    if(!query.safeParse(r.query).success)return invalid(reply);
    return reply.send(await listIntake(scope(r)));
  });
  app.get(base+'/:id',{onRequest,preHandler:read},async(r,reply)=>{
    if(!manager(r))return hidden(reply);
    const p=id.safeParse(r.params);
    if(!p.success||!query.safeParse(r.query).success)return invalid(reply);
    try{return reply.send(await reviewIntake(scope(r),p.data.id));}catch(e){return fail(reply,e);}
  });
  app.post(base,{onRequest,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    if(!manager(r))return hidden(reply);
    const b=intake.safeParse(r.body);
    if(!b.success||!query.safeParse(r.query).success)return invalid(reply);
    try{const result=await createIntake(scope(r),b.data);return reply.code(result.replayed?200:201).send(result);}
    catch(e){return fail(reply,e);}
  });
  app.get(base+'/:id/disposition',{onRequest,preHandler:read},async(r,reply)=>{
    if(!manager(r))return hidden(reply);
    const p=id.safeParse(r.params),q=dispositionQuery.safeParse(r.query);
    if(!p.success||!q.success)return invalid(reply);
    try{return reply.send(await readIntakeDisposition(scope(r),p.data.id,q.data.requestId,q.data.expectedVersion));}catch(e){return fail(reply,e);}
  });
  app.post(base+'/:id/disposition',{onRequest,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    if(!manager(r))return hidden(reply);
    const p=id.safeParse(r.params),b=disposition.safeParse(r.body);
    if(!p.success||!b.success||!query.safeParse(r.query).success)return invalid(reply);
    try{const result=await disposeIntake(scope(r),p.data.id,b.data);return reply.code(result.replayed?200:201).send(result);}catch(e){return fail(reply,e);}
  });
  const capture=z.object({requestId:uuid,leads:z.array(intake).min(2).max(12)}).strict();
  const privateManager=(r:FastifyRequest)=>manager(r)&&!(r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole;
  const contactsPath='/v1/modules/permit-warranty/projects/:projectId/site-contacts';
  for(const method of ['GET','POST'] as const)app.route({method,url:contactsPath,onRequest,preHandler:method==='GET'?read:write,...(method==='POST'?{bodyLimit:4096}:{}),handler:async(r,reply)=>{
   if(!privateManager(r))return hidden(reply);const p=z.object({projectId:uuid}).strict().safeParse(r.params),c=method==='POST'?siteContactCommand.safeParse(r.body):undefined;if(!p.success||!query.safeParse(r.query).success||c?.success===false)return invalid(reply);
   try{return c?.success?await writeSiteContact(scope(r),p.data.projectId,c.data):await readSiteContacts(scope(r),p.data.projectId);}catch(e){return fail(reply,e);}
  }});
  app.post(base+'/capture-group/review',{onRequest,preHandler:read,bodyLimit:32768},async(r,reply)=>{if(!privateManager(r))return hidden(reply);const b=capture.safeParse(r.body);if(!b.success||!query.safeParse(r.query).success)return invalid(reply);try{return await reviewIntakeCaptureBatch(scope(r),b.data);}catch(e){return fail(reply,e);}});
  app.post(base+'/capture-group/apply',{onRequest,preHandler:write,bodyLimit:32768},async(r,reply)=>{if(!privateManager(r))return hidden(reply);const b=z.object({input:capture,expectedSha256:z.string().regex(/^[a-f0-9]{64}$/),confirmedActualRequests:z.literal(true)}).strict().safeParse(r.body);if(!b.success||!query.safeParse(r.query).success)return invalid(reply);try{const result=await applyIntakeCaptureBatch(scope(r),b.data.input,b.data.expectedSha256);return reply.code(result.replayed?200:201).send(result);}catch(e){return fail(reply,e);}});
  app.get(base+'/capture-group/receipts/:requestId',{onRequest,preHandler:read},async(r,reply)=>{if(!privateManager(r))return hidden(reply);const p=z.object({requestId:uuid}).strict().safeParse(r.params);if(!p.success||!query.safeParse(r.query).success)return invalid(reply);try{return await readIntakeCaptureBatch(scope(r),p.data.requestId);}catch(e){return fail(reply,e);}});
  app.post(base+'/batch-review',{onRequest,preHandler:read,bodyLimit:4096},async(r,reply)=>{
    if(!manager(r)||(r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole)return hidden(reply);
    const v=z.object({ids:z.array(uuid).min(2).max(10)}).strict().safeParse(r.body);
    if(!v.success||!query.safeParse(r.query).success)return invalid(reply);
    try{return await reviewIntakeBatch(scope(r),v.data.ids);}catch(e){return fail(reply,e);}
  });
  app.post(base+'/batch-convert',{onRequest,preHandler:write,bodyLimit:32768},async(r,reply)=>{
    if(!manager(r)||(r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole)return hidden(reply);
    const v=z.object({items:z.array(id.extend({command:conversion}).strict()).min(2).max(10)}).strict().safeParse(r.body);
    if(!v.success||!query.safeParse(r.query).success)return invalid(reply);
    try{const result=await convertIntakeBatch(scope(r),v.data.items);return reply.code(result.replayed?200:201).send(result);}catch(e){return fail(reply,e);}
  });
  for(const method of ['GET','POST'] as const)app.route({method,url:base+'/:id/site-assessment',onRequest,preHandler:method==='POST'?write:read,...(method==='POST'?{bodyLimit:4096}:{}),handler:async(r,reply)=>{
    if(!privateManager(r))return hidden(reply);const p=id.safeParse(r.params),c=method==='POST'?leadSiteAssessmentCommand.safeParse(r.body):undefined;if(!p.success||!query.safeParse(r.query).success||c?.success===false)return invalid(reply);
    try{return c?.success?await writeLeadSiteAssessment(scope(r),p.data.id,c.data):await readLeadSiteAssessment(scope(r),p.data.id);}catch(e){return fail(reply,e);}
  }});
  for(const method of ['GET','POST'] as const)app.route({method,url:base+'/:id/site-assessment-handoff',onRequest,preHandler:method==='POST'?write:read,...(method==='POST'?{bodyLimit:4096}:{}),handler:async(r,reply)=>{
    if(!privateManager(r))return hidden(reply);const p=id.safeParse(r.params),c=method==='POST'?leadSiteHandoffCommand.safeParse(r.body):undefined;if(!p.success||!query.safeParse(r.query).success||c?.success===false)return invalid(reply);
    try{return c?.success?await writeLeadSiteHandoff(scope(r),p.data.id,c.data):await readLeadSiteHandoff(scope(r),p.data.id);}catch(e){return fail(reply,e);}
  }});
  app.get('/v1/modules/permit-warranty/projects/:id/intake-site-assessments',{onRequest,preHandler:read},async(r,reply)=>{
    if(!privateManager(r))return hidden(reply);const p=id.safeParse(r.params);if(!p.success||!query.safeParse(r.query).success)return invalid(reply);
    try{return await readJobSiteAssessmentHandoffs(scope(r),p.data.id);}catch(e){return fail(reply,e);}
  });
  app.get(base+'/:id/contact-attempts',{onRequest,preHandler:read},async(r,reply)=>{
    if(!manager(r)||(r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole)return hidden(reply);
    const p=id.safeParse(r.params);if(!p.success||!query.safeParse(r.query).success)return invalid(reply);
    try{return await readIntakeContactAttempts(scope(r),p.data.id);}catch(e){return fail(reply,e);}
  });
  app.post(base+'/:id/followup',{onRequest,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    if(!manager(r)||(r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole)return hidden(reply);
    const p=id.safeParse(r.params),b=followup.safeParse(r.body);
    if(!p.success||!b.success||!query.safeParse(r.query).success)return invalid(reply);
    try{const result=await recordIntakeFollowup(scope(r),p.data.id,b.data);return reply.code(result.replayed?200:201).send(result);}catch(e){return fail(reply,e);}
  });
  app.post(base+'/:id/kickoff',{onRequest,preHandler:write,bodyLimit:16384},async(r,reply)=>{if(!privateManager(r))return hidden(reply);const p=id.safeParse(r.params),c=intakeKickoffCommand.safeParse(r.body);if(!p.success||!c.success||!query.safeParse(r.query).success)return invalid(reply);try{return await convertIntakeWithKickoff(scope(r),p.data.id,c.data);}catch(e){return fail(reply,e);}});
  app.get(base+'/:id/kickoff/:requestId',{onRequest,preHandler:read},async(r,reply)=>{if(!privateManager(r))return hidden(reply);const p=id.extend({requestId:uuid}).safeParse(r.params);if(!p.success||!query.safeParse(r.query).success)return invalid(reply);try{return await readIntakeKickoff(scope(r),p.data.id,p.data.requestId);}catch(e){return fail(reply,e);}});
  app.post(base+'/:id/convert',{onRequest,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    if(!manager(r))return hidden(reply);
    const p=id.safeParse(r.params),b=conversion.safeParse(r.body);
    if(!p.success||!b.success||!query.safeParse(r.query).success)return invalid(reply);
    try{const result=await convertIntake(scope(r),p.data.id,b.data);return reply.code(result.replayed?200:201).send(result);}
    catch(e){return fail(reply,e);}
  });
}
