import type {FastifyInstance,FastifyRequest,FastifyReply,preHandlerHookHandler} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import {petTimeDisputeKind,petTimeDecisionKind,disputeReason,disputeDecision,disputeBasis,disputeData,timeDecisionData,verifiedVisitTimeDispute} from '../lib/industry/pet-visit-time-dispute.js';
import type {TenantContext} from '../lib/tenant-auth.js';
const slug='pet-service-manager',id=z.string().uuid(),ver=z.number().int().positive().max(2147483646),pin=z.object({visitId:id,visitVersion:ver}).strict(),query=pin.extend({visitVersion:z.coerce.number().int().positive().max(2147483646)}).strict();
const command=z.discriminatedUnion('action',[pin.extend({action:z.literal('flag'),commandId:id,reason:disputeReason,confirmed:z.literal(true)}).strict(),pin.extend({action:z.literal('review'),commandId:id,disputeId:id,decision:disputeDecision,confirmed:z.literal(true)}).strict()]);
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const missing=()=>new Refusal(404,'Exact assigned visit time review unavailable.'),changed=()=>new Refusal(409,'Exact visit time evidence changed. Review again.');
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+k),isNull(items.deletedAt));
export function registerPetVisitTimeDispute(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>){
 const opts={preHandler:guards,bodyLimit:2048,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 async function run(req:FastifyRequest,p:z.infer<typeof query>|z.infer<typeof command>){
  const r=req as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  const ctx=r.tenantContext,actor=r.user?.id,manager=canManage(req);if(!ctx||ctx.status!=='active'||ctx.viaPlatformRole||!actor||!id.safeParse(actor).success||!r.authTokenFingerprint||!['owner','admin','member'].includes(String(ctx.membershipRole))||(r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();
  const t=ctx.tenantId;return db.transaction(async tx=>{
   await lock(tx,t);const [visit]=await tx.select().from(items).where(and(scope(t,'service_booking'),eq(items.id,p.visitId),eq(items.version,p.visitVersion),eq(items.status,'completed'))).limit(1).for('share');
   if(!visit||!id.safeParse(visit.data.actualCompletionWorkerId).success||visit.data.actualArrivalWorkerId!==visit.data.actualCompletionWorkerId||!id.safeParse(visit.data.workerQualificationId).success)throw missing();
   const worker=String(visit.data.actualCompletionWorkerId);if(manager)await verifyCurrentManager(tx,t,actor);else if(actor!==worker)throw missing();
   const [q]=await tx.select().from(items).where(and(scope(t,'worker_qualification'),eq(items.id,String(visit.data.workerQualificationId)))).limit(1).for('share');if(!q||q.data.workerId!==worker)throw missing();
   const source=disputeBasis.omit({membershipId:true}).safeParse({visitId:visit.id,visitVersion:visit.version,workerId:worker,qualificationId:q.id,opened:visit.data.actualArrivedAt,closed:visit.data.actualCompletedAt});if(!source.success||source.data.closed<source.data.opened)throw missing();
   const clock=await tx.execute<{ms:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as ms`);if(!Number.isFinite(clock.rows[0]?.ms))throw changed();const at=new Date(clock.rows[0].ms).toISOString(),today=at.slice(0,10);if(source.data.closed>at)throw changed();
   const m=await tx.execute<{id:string}>(sql`select m.id from tenant_users m join users u on u.id=m.user_id where m.tenant_id=${t} and m.user_id=${worker} and m.role in ('owner','admin','member') and u.status='active' and u.deleted_at is null and u.platform_role='user' for share of m,u`);
   await tx.execute(sql`select a.id from tenant_user_module_access a join modules mod on mod.id=a.module_id where a.tenant_id=${t} and a.user_id=${worker} and mod.slug=${slug} for share of a`);const access=await resolveTenantModuleAccess(worker,t,slug);
   const current=m.rows.length===1&&access.hasAccess&&!access.viaPlatformRole&&['user','manager'].includes(access.accessLevel)&&q.status==='qualified'&&typeof q.data.effectiveFrom==='string'&&typeof q.data.validThrough==='string'&&typeof visit.data.date==='string'&&q.data.effectiveFrom<=today&&q.data.effectiveFrom<=visit.data.date&&q.data.validThrough>=today&&q.data.validThrough>=visit.data.date;
   if(!manager&&!current)throw missing();
   const rows=await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),inArray(items.itemType,[petTimeDisputeKind,petTimeDecisionKind]),sql`${items.data}->>'visitId'=${visit.id}`)).limit(3).for('share');let state=verifiedVisitTimeDispute(rows,source.data,at);if(!state.valid)throw changed();
   const view=()=>({tenantId:t,visitId:visit.id,visitVersion:visit.version,opened:source.data.opened,closed:source.data.closed,excludedFromCurrentTimeReview:state.excluded,dispute:state.dispute?{id:state.dispute.row.id,reason:state.dispute.data.reason,recordedAt:state.dispute.data.recordedAt,commandId:state.dispute.row.createdByUserId===actor?state.dispute.data.commandId:null}:null,decision:state.decision?{id:state.decision.row.id,decision:state.decision.data.decision,recordedAt:state.decision.data.recordedAt,commandId:state.decision.row.createdByUserId===actor?state.decision.data.commandId:null}:null,canFlag:current&&actor===worker&&!state.dispute,canReview:current&&manager&&actor!==worker&&!!state.dispute&&!state.decision&&state.dispute.data.membershipId===m.rows[0]?.id});
   if(!('action'in p))return view();
   const prior=rows.find(x=>x.data.commandId===p.commandId);if(prior){if(prior.createdByUserId!==actor||p.action==='flag'&&(prior.itemType!==petTimeDisputeKind||prior.data.reason!==p.reason)||p.action==='review'&&(prior.itemType!==petTimeDecisionKind||prior.data.disputeId!==p.disputeId||prior.data.decision!==p.decision))throw changed();return view();}
   const reuse=await tx.select({id:items.id}).from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),inArray(items.itemType,[petTimeDisputeKind,petTimeDecisionKind]),sql`${items.data}->>'commandId'=${p.commandId}`)).limit(1);if(reuse.length)throw changed();
   const base={...source.data,membershipId:m.rows[0]?.id,commandId:p.commandId,recordedAt:at};
   if(p.action==='flag'){if(!view().canFlag)throw missing();const d=disputeData.parse({...base,reason:p.reason});const [row]=await tx.insert(items).values({tenantId:t,moduleSlug:slug,itemType:petTimeDisputeKind,title:'Private observed visit clock question',status:'recorded',createdByUserId:actor,data:d}).returning();rows.push(row);}
   else{if(!view().canReview||state.dispute?.row.id!==p.disputeId)throw missing();const d=timeDecisionData.parse({...base,disputeId:p.disputeId,decision:p.decision});const [row]=await tx.insert(items).values({tenantId:t,moduleSlug:slug,itemType:petTimeDecisionKind,title:'Private independent visit time evidence decision',status:'recorded',createdByUserId:actor,data:d}).returning();rows.push(row);}
   state=verifiedVisitTimeDispute(rows,source.data,at);if(!state.valid)throw changed();return view();
  });
 }
 const fail=(reply:FastifyReply,e:unknown)=>e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Confirm exact visit clock review action.'}):reply.code(409).send({error:'Exact observed time review unavailable.'});
 app.get(path,opts,async(req,reply)=>{try{return await run(req,query.parse(req.query));}catch(e){return fail(reply,e);}});app.post(path,opts,async(req,reply)=>{try{return await run(req,command.parse(req.body));}catch(e){return fail(reply,e);}});
}
