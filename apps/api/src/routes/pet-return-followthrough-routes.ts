import type {FastifyInstance,FastifyRequest,FastifyReply,preHandlerHookHandler} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {moduleWorkflowItems as items} from '../schema.js';
import {verifyCurrentManager,Refusal} from './pet-owner-report-routes.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import type {TenantContext} from '../lib/tenant-auth.js';
const slug='pet-service-manager',taskKind='industry_v1:private_return_followthrough_task',resultKind='industry_v1:private_return_followthrough_result',closeKind='industry_v1:private_return_followthrough_close';
const id=z.string().uuid(),ver=z.number().int().positive().max(2147483646),ts=z.string().datetime(),pin=z.object({visitId:id,visitVersion:ver}).strict();
const query=pin.extend({visitVersion:z.coerce.number().int().positive().max(2147483646)}).strict();
const result=z.enum(['verified_after_review','still_unverified','not_applicable']),results=z.object({pet:result,entry:result,equipment:result}).strict();
const command=z.discriminatedUnion('action',[
 pin.extend({action:z.literal('assign'),commandId:id,confirmed:z.literal(true)}).strict(),
 pin.extend({action:z.literal('record'),commandId:id,taskId:id,previousId:id.nullable(),results,confirmed:z.literal(true)}).strict(),
 pin.extend({action:z.literal('record_manager'),commandId:id,taskId:id,previousId:id,results,confirmed:z.literal(true)}).strict(),
 pin.extend({action:z.literal('close'),commandId:id,taskId:id,resultId:id,confirmed:z.literal(true)}).strict(),
]);
const basis=pin.extend({workerId:id,qualificationId:id,membershipId:id,sourceAt:ts,commandId:id,recordedAt:ts,mask:z.number().int().min(1).max(7)}).strict();
// Stored results use only primitive fields in the native workflow record.
const taskData=basis, resultData=basis.extend({taskId:id,previousId:id.nullable(),pet:result,entry:result,equipment:result,source:z.literal('manager_review').optional()}).strict(),closeData=basis.extend({taskId:id,resultId:id}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Item=typeof items.$inferSelect;type Result=z.infer<typeof results>;
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+k),isNull(items.deletedAt));
const missing=()=>new Refusal(404,'Exact internal service handback task unavailable.'),changed=()=>new Refusal(409,'Current handback follow-through changed. Review the exact service visit again.');
const flags=['pet','entry','equipment'] as const;
const valid=(r:Result,mask:number)=>flags.every((k,i)=>(r[k]==='not_applicable')===!(mask&(1<<i)));
const complete=(r:Result)=>flags.every(k=>r[k]!=='still_unverified');
export function registerPetReturnFollowthrough(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>){
 const opts={preHandler:guards,bodyLimit:2048,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 async function run(req:FastifyRequest,p:z.infer<typeof query>|z.infer<typeof command>){
  const r=req as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  const ctx=r.tenantContext,actor=r.user?.id,manager=canManage(req);
  if(!ctx||ctx.status!=='active'||ctx.viaPlatformRole||!actor||!id.safeParse(actor).success||!r.authTokenFingerprint||!['owner','admin','member'].includes(String(ctx.membershipRole))||(r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();
  const t=ctx.tenantId;return db.transaction(async tx=>{
   await lock(tx,t);const [visit]=await tx.select().from(items).where(and(scope(t,'service_booking'),eq(items.id,p.visitId),eq(items.version,p.visitVersion),eq(items.status,'completed'))).limit(1).for('share');
   if(!visit||!['walking','in_home'].includes(String(visit.data.serviceType))||!id.safeParse(visit.data.returnRecordedBy).success||visit.data.returnRecordedBy!==visit.data.actualCompletionWorkerId||!ts.safeParse(visit.data.returnRecordedAt).success||!ts.safeParse(visit.data.actualCompletedAt).success||String(visit.data.returnRecordedAt)>String(visit.data.actualCompletedAt)||!id.safeParse(visit.data.workerQualificationId).success)throw missing();
   const worker=String(visit.data.returnRecordedBy),sourceAt=String(visit.data.returnRecordedAt),sourceMask=['returnPet','returnEntry','returnEquipment'].reduce((m,k,i)=>m|(visit.data[k]==='not_verified'?1<<i:0),0);
   if(!sourceMask||typeof visit.data.returnFollowup!=='string'||!visit.data.returnFollowup.trim()||!['returned_as_instructed','handed_to_authorized_person','not_verified'].includes(String(visit.data.returnPet))||!['secured_as_instructed','not_applicable','not_verified'].includes(String(visit.data.returnEntry))||!['returned_as_instructed','not_applicable','not_verified'].includes(String(visit.data.returnEquipment)))throw missing();
   if(manager)await verifyCurrentManager(tx,t,actor);else if(actor!==worker)throw missing();
   const [q]=await tx.select().from(items).where(and(scope(t,'worker_qualification'),eq(items.id,String(visit.data.workerQualificationId)),eq(items.status,'qualified'))).limit(1).for('share');
   const times=await tx.execute<{ms:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as ms`),now=times.rows[0]?.ms;
   if(!Number.isFinite(now))throw changed();const at=new Date(now).toISOString(),today=at.slice(0,10);
   if(!q||q.data.workerId!==worker||typeof q.data.effectiveFrom!=='string'||typeof q.data.validThrough!=='string'||typeof visit.data.date!=='string'||q.data.effectiveFrom>visit.data.date||q.data.effectiveFrom>today||q.data.validThrough<visit.data.date||q.data.validThrough<today||sourceAt>at)throw missing();
   const m=await tx.execute<{id:string}>(sql`select m.id from tenant_users m join users u on u.id=m.user_id where m.tenant_id=${t} and m.user_id=${worker} and m.role in ('owner','admin','member') and u.status='active' and u.deleted_at is null and u.platform_role='user' for share of m,u`);
   await tx.execute(sql`select a.id from tenant_user_module_access a join modules mod on mod.id=a.module_id where a.tenant_id=${t} and a.user_id=${worker} and mod.slug=${slug} for share of a`);
   const access=await resolveTenantModuleAccess(worker,t,slug);if(m.rows.length!==1||access.viaPlatformRole||!access.hasAccess||!['user','manager'].includes(access.accessLevel))throw missing();
   const exactBasis={visitId:visit.id,visitVersion:visit.version,workerId:worker,qualificationId:q.id,membershipId:m.rows[0].id,sourceAt,mask:sourceMask};
   const history=await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),inArray(items.itemType,[taskKind,resultKind,closeKind]),sql`${items.data}->>'visitId'=${visit.id}`)).limit(8).for('share');
   if(history.length>7||new Set(history.map(x=>x.data.commandId)).size!==history.length)throw changed();
   function exact(row:Item,d:z.infer<typeof basis>){if(row.deletedAt||row.status!=='recorded'||row.version!==1||Object.entries(exactBasis).some(([k,v])=>d[k as keyof typeof exactBasis]!==v)||d.recordedAt<sourceAt||d.recordedAt>at)throw changed();}
   const tasks=history.filter(x=>x.itemType===taskKind),closed=history.filter(x=>x.itemType===closeKind);
   if(tasks.length>1||closed.length>1||!tasks.length&&history.length)throw changed();
   let task=tasks[0]?{row:tasks[0],d:taskData.parse(tasks[0].data)}:null;
   if(task){exact(task.row,task.d);if(!task.row.createdByUserId||task.row.createdByUserId===worker)throw changed();}
   const all=history.filter(x=>x.itemType===resultKind).map(row=>{const d=resultData.parse(row.data);exact(row,d);if(!task||d.taskId!==task.row.id||(!row.createdByUserId||(d.source==='manager_review'?row.createdByUserId===worker:row.createdByUserId!==worker))||!valid(d,sourceMask))throw changed();return {row,d};});
   if(all.length>5)throw changed();
   const chain:typeof all=[];while(chain.length<all.length){const prev=chain.at(-1),next=all.filter(x=>x.d.previousId===(prev?.row.id??null)&&!chain.some(y=>y.row.id===x.row.id));if(next.length!==1||next[0].d.recordedAt<(prev?.d.recordedAt??task!.d.recordedAt)||next[0].d.source==='manager_review'&&!prev||prev?.d.source==='manager_review'&&next[0].d.source!=='manager_review'||prev&&(complete(prev.d)||flags.some(k=>prev.d[k]==='verified_after_review'&&next[0].d[k]!=='verified_after_review')))throw changed();chain.push(next[0]);}
   let close=closed[0]?{row:closed[0],d:closeData.parse(closed[0].data)}:null;const last=chain.at(-1);
   if(close){exact(close.row,close.d);if(!task||close.d.taskId!==task.row.id||!last||close.d.resultId!==last.row.id||!complete(last.d)||close.d.recordedAt<last.d.recordedAt||!close.row.createdByUserId||close.row.createdByUserId===worker||chain.some(x=>x.d.source==='manager_review'&&x.row.createdByUserId===close!.row.createdByUserId))throw changed();}
   const managerAction=manager&&actor!==worker,managerHasRecorded=()=>chain.some(x=>x.d.source==='manager_review'&&x.row.createdByUserId===actor),managerTookOver=()=>chain.some(x=>x.d.source==='manager_review');
   const view=()=>({tenantId:t,visitId:visit.id,visitVersion:visit.version,mask:sourceMask,task:task?{id:task.row.id,recordedAt:task.d.recordedAt,commandId:task.row.createdByUserId===actor?task.d.commandId:null}:null,results:chain.map(x=>({id:x.row.id,commandId:x.row.createdByUserId===actor?x.d.commandId:null,recordedAt:x.d.recordedAt,...(x.d.source?{source:x.d.source}:{}),pet:x.d.pet,entry:x.d.entry,equipment:x.d.equipment})),closure:close?{id:close.row.id,recordedAt:close.d.recordedAt,commandId:close.row.createdByUserId===actor?close.d.commandId:null}:null,canAssign:managerAction&&!task,canRecord:actor===worker&&!managerTookOver()&&!!task&&!close&&chain.length<5&&(!chain.length||!complete(chain.at(-1)!.d)),canRecordManager:managerAction&&!!task&&!close&&chain.length>0&&chain.length<5&&!complete(chain.at(-1)!.d),canClose:managerAction&&!managerHasRecorded()&&!!task&&!close&&!!chain.length&&complete(chain.at(-1)!.d)});
   if(!('action'in p))return view();
   const prior=history.find(x=>x.data.commandId===p.commandId);
   if(prior){if(prior.createdByUserId!==actor||p.action==='assign'&&prior.itemType!==taskKind||(p.action==='record'||p.action==='record_manager')&&(prior.itemType!==resultKind||prior.data.taskId!==p.taskId||prior.data.previousId!==p.previousId||(prior.data.source==='manager_review')!==(p.action==='record_manager')||flags.some(k=>prior.data[k]!==p.results[k]))||p.action==='close'&&(prior.itemType!==closeKind||prior.data.taskId!==p.taskId||prior.data.resultId!==p.resultId))throw changed();return view();}
   const reuse=await tx.select({id:items.id}).from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),inArray(items.itemType,[taskKind,resultKind,closeKind]),sql`${items.data}->>'commandId'=${p.commandId}`)).limit(1);if(reuse.length)throw changed();
   const base={...exactBasis,commandId:p.commandId,recordedAt:at};
   if(p.action==='assign'){if(!view().canAssign)throw missing();const d=taskData.parse(base);const [row]=await tx.insert(items).values({tenantId:t,moduleSlug:slug,itemType:taskKind,status:'recorded',title:'Private service handback follow-up task',createdByUserId:actor,data:d}).returning();task={row,d};}
   else if(p.action==='record'||p.action==='record_manager'){if(!(p.action==='record_manager'?view().canRecordManager:view().canRecord)||!task||task.row.id!==p.taskId||p.previousId!==(last?.row.id??null)||!valid(p.results,sourceMask)||last&&flags.some(k=>last.d[k]==='verified_after_review'&&p.results[k]!=='verified_after_review'))throw changed();const d=resultData.parse({...base,taskId:p.taskId,previousId:p.previousId,...p.results,...(p.action==='record_manager'?{source:'manager_review'}:{})});const [row]=await tx.insert(items).values({tenantId:t,moduleSlug:slug,itemType:resultKind,status:'recorded',title:'Private service handback follow-up result',createdByUserId:actor,data:d}).returning();chain.push({row,d});}
   else{if(!view().canClose||!task||!last||task.row.id!==p.taskId||last.row.id!==p.resultId)throw changed();const d=closeData.parse({...base,taskId:p.taskId,resultId:p.resultId});const [row]=await tx.insert(items).values({tenantId:t,moduleSlug:slug,itemType:closeKind,status:'recorded',title:'Private independent service handback closure',createdByUserId:actor,data:d}).returning();close={row,d};}
   return view();
  });
 }
 const fail=(reply:FastifyReply,e:unknown)=>e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Review exact service handback and confirmed action.'}):reply.code(409).send({error:'Exact service handback task unavailable. Review again.'});
 app.get(path,opts,async(req,reply)=>{try{return await run(req,query.parse(req.query));}catch(e){return fail(reply,e);}});app.post(path,opts,async(req,reply)=>{try{return await run(req,command.parse(req.body));}catch(e){return fail(reply,e);}});
}
