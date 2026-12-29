import type {FastifyInstance,FastifyRequest,FastifyReply,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {moduleWorkflowItems as items} from '../schema.js';
import {verifyCurrentManager,Refusal} from './pet-owner-report-routes.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import {arrivalIssueKind,arrivalReviewKind,arrivalResolutionKind,arrivalIssueReason,arrivalReviewDecision,readPetArrivalException,maxArrivalCycles} from '../lib/industry/pet-arrival-exception.js';
import type {TenantContext} from '../lib/tenant-auth.js';
const slug='pet-service-manager',id=z.string().uuid(),ver=z.number().int().min(1).max(2147483646);
const key=z.object({visitId:id,visitVersion:ver}).strict(),query=key.extend({visitVersion:z.coerce.number().int().min(1).max(2147483646)}).strict();
const command=z.discriminatedUnion('action',[key.extend({action:z.literal('report'),reason:arrivalIssueReason,confirmed:z.literal(true)}).strict(),key.extend({action:z.literal('reopen'),previousIssueId:id,previousResolutionId:id,reason:arrivalIssueReason,confirmed:z.literal(true)}).strict(),key.extend({action:z.literal('review'),issueId:id,decision:arrivalReviewDecision,confirmed:z.literal(true)}).strict(),key.extend({action:z.literal('resolve'),issueId:id,reviewId:id,confirmed:z.literal(true)}).strict()]);
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+k),isNull(items.deletedAt));
const missing=()=>new Refusal(404,'Exact assigned visit and pre-service exception unavailable.'),changed=()=>new Refusal(409,'Current visit or pre-service exception changed. Review again.');
export function registerPetArrivalException(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>){
 const opts={preHandler:guards,bodyLimit:2048,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 async function run(req:FastifyRequest,p:z.infer<typeof query>|z.infer<typeof command>){
  const r=req as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  const ctx=r.tenantContext,actorId=r.user?.id,manager=canManage(req);
  if(!ctx||ctx.status!=='active'||ctx.viaPlatformRole||!['owner','admin','member'].includes(String(ctx.membershipRole))||!actorId||!id.safeParse(actorId).success||!r.authTokenFingerprint||(r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();
  const t=ctx.tenantId;
  return db.transaction(async tx=>{
   await lock(tx,t);
   const [visit]=await tx.select().from(items).where(and(scope(t,'service_booking'),eq(items.id,p.visitId),eq(items.version,p.visitVersion),eq(items.status,'booked'))).limit(1).for('share');
   if(!visit||!id.safeParse(visit.data.workerQualificationId).success)throw missing();
   const [q]=await tx.select().from(items).where(and(scope(t,'worker_qualification'),eq(items.id,String(visit.data.workerQualificationId)),eq(items.status,'qualified'))).limit(1).for('share');
   const worker=q?.data.workerId,date=visit.data.date;
   const now=new Date(),today=now.toISOString().slice(0,10);
   if(!q||!id.safeParse(worker).success||typeof worker!=='string'||typeof date!=='string'||typeof q.data.effectiveFrom!=='string'||typeof q.data.validThrough!=='string'||q.data.effectiveFrom>today||q.data.effectiveFrom>date||q.data.validThrough<today||q.data.validThrough<date)throw missing();
   if(manager)await verifyCurrentManager(tx,t,actorId);else if(actorId!==worker)throw missing();
   const m=await tx.execute<{id:string}>(sql`select m.id from tenant_users m join users u on u.id=m.user_id where m.tenant_id=${t} and m.user_id=${worker} and m.role in ('owner','admin','member') and u.status='active' and u.deleted_at is null and u.platform_role='user' for share of m,u`);
   await tx.execute(sql`select a.id from tenant_user_module_access a join modules mod on mod.id=a.module_id where a.tenant_id=${t} and a.user_id=${worker} and mod.slug=${slug} for share of a`);
   const access=await resolveTenantModuleAccess(worker,t,slug);
   if(m.rows.length!==1||access.viaPlatformRole||!access.hasAccess||!['user','manager'].includes(access.accessLevel))throw missing();
   let state=await readPetArrivalException(tx,t,visit).catch(()=>{throw changed();});
   const pins={visitId:visit.id,visitVersion:visit.version,qualificationId:q.id,workerId:worker,membershipId:m.rows[0].id};
   if(state&&(state.issue.workerId!==worker||state.issue.membershipId!==pins.membershipId))throw changed();
   if('action' in p){
    if(p.action==='report'){
     if(actorId!==worker)throw missing();if(state){if(state.cycleCount!==1||state.issue.reason!==p.reason)throw changed();}
     else await tx.insert(items).values({tenantId:t,moduleSlug:slug,itemType:arrivalIssueKind,status:'recorded',title:'Internal pre-service exception',createdByUserId:actorId,data:{...pins,reason:p.reason,recordedAt:now.toISOString()}});
    }else if(p.action==='reopen'){
     if(actorId!==worker||!state)throw missing();
     // Lost response replay is bound to the exact previous resolution and new reason.
     if(state.issue.previousIssueId===p.previousIssueId&&state.issue.previousResolutionId===p.previousResolutionId){if(state.issue.reason!==p.reason)throw changed();}
     else{
      if(state.issue.id!==p.previousIssueId||state.resolution?.id!==p.previousResolutionId||state.cycleCount>=maxArrivalCycles)throw changed();
      await tx.insert(items).values({tenantId:t,moduleSlug:slug,itemType:arrivalIssueKind,status:'recorded',title:'Internal repeated pre-service exception',createdByUserId:actorId,data:{...pins,reason:p.reason,previousIssueId:p.previousIssueId,previousResolutionId:p.previousResolutionId,recordedAt:now.toISOString()}});
     }
    }else if(p.action==='review'){
     if(!manager||actorId===worker||!state||state.issue.id!==p.issueId)throw missing();
     if(state.cycleCount>=maxArrivalCycles&&p.decision!=='review_scheduling')throw changed();
     if(state.review){if(state.review.decision!==p.decision)throw changed();}
     else await tx.insert(items).values({tenantId:t,moduleSlug:slug,itemType:arrivalReviewKind,status:'recorded',title:'Independent pre-service exception direction',createdByUserId:actorId,data:{...pins,issueId:p.issueId,decision:p.decision,recordedAt:now.toISOString()}});
    }else{
     if(actorId!==worker||!state?.review||state.issue.id!==p.issueId||state.review.id!==p.reviewId||state.review.decision!=='retry_when_ready'||state.cycleCount>=maxArrivalCycles)throw missing();
     if(!state.resolution)await tx.insert(items).values({tenantId:t,moduleSlug:slug,itemType:arrivalResolutionKind,status:'recorded',title:'Assigned worker confirmed service access',createdByUserId:actorId,data:{...pins,issueId:p.issueId,reviewId:p.reviewId,recordedAt:now.toISOString()}});
    }
    state=await readPetArrivalException(tx,t,visit);
   }
   return {tenantId:t,visitId:visit.id,visitVersion:visit.version,issue:state?{id:state.issue.id,reason:state.issue.reason,recordedAt:state.issue.recordedAt,...(state.issue.previousIssueId?{previousIssueId:state.issue.previousIssueId,previousResolutionId:state.issue.previousResolutionId}:{})}:null,review:state?.review?{id:state.review.id,decision:state.review.decision,recordedAt:state.review.recordedAt}:null,resolution:state?.resolution?{id:state.resolution.id,recordedAt:state.resolution.recordedAt}:null,cycleCount:state?.cycleCount??0,cycleLimitReached:(state?.cycleCount??0)>=maxArrivalCycles,canReopen:!!state?.resolution&&state.cycleCount<maxArrivalCycles&&actorId===worker,canReport:!state&&actorId===worker,canReview:!!state&&!state.review&&manager&&actorId!==worker,canResolve:!!state?.review&&!state.resolution&&state.review.decision==='retry_when_ready'&&state.cycleCount<maxArrivalCycles&&actorId===worker};
  });
 }
 const fail=(reply:FastifyReply,e:unknown)=>e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Choose exact booked visit, action and confirmation.'}):reply.code(409).send({error:'Exact pre-service exception unavailable. Read back before another write.'});
 app.get(path,opts,async(req,reply)=>{try{return await run(req,query.parse(req.query));}catch(e){return fail(reply,e);}});
 app.post(path,opts,async(req,reply)=>{try{return await run(req,command.parse(req.body));}catch(e){return fail(reply,e);}});
}
