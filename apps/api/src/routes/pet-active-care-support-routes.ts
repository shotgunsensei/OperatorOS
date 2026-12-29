import type {FastifyInstance,FastifyRequest,FastifyReply,preHandlerHookHandler} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {moduleWorkflowItems as items} from '../schema.js';
import {verifyCurrentManager,Refusal} from './pet-owner-report-routes.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import type {TenantContext} from '../lib/tenant-auth.js';
const slug='pet-service-manager',requestKind='industry_v1:private_in_service_support_request',responseKind='industry_v1:private_in_service_support_response',ackKind='industry_v1:private_in_service_support_ack';
const id=z.string().uuid(),ver=z.number().int().positive().max(2147483646),stamp=z.string().datetime(),pin=z.object({visitId:id,visitVersion:ver}).strict(),query=pin.extend({visitVersion:z.coerce.number().int().positive().max(2147483646)}).strict();
const reason=z.enum(['access_logistics','equipment_unavailable','schedule_conflict','procedure_clarification']);
const outcome=z.enum(['operational_support_arranged','additional_review_needed','existing_completion_workflow']);
const command=z.discriminatedUnion('action',[pin.extend({action:z.literal('request'),commandId:id,reason,confirmed:z.literal(true)}).strict(),pin.extend({action:z.literal('respond'),commandId:id,requestId:id,outcome,confirmed:z.literal(true)}).strict(),pin.extend({action:z.literal('acknowledge'),commandId:id,requestId:id,responseId:id,confirmed:z.literal(true)}).strict()]);
const base=z.object({visitId:id,arrivedVersion:ver,commandId:id,workerId:id,qualificationId:id,membershipId:id,arrivedAt:stamp,recordedAt:stamp}).strict();
const requestData=base.extend({reason,ordinal:z.number().int().min(1).max(6),previousRequestId:id.nullable()}).strict(),responseData=base.extend({requestId:id,outcome}).strict(),ackData=base.extend({requestId:id,responseId:id}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Item=typeof items.$inferSelect;
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+k),isNull(items.deletedAt));
const missing=()=>new Refusal(404,'Exact assigned in-service support unavailable.'),changed=()=>new Refusal(409,'Current in-service support evidence changed. Reload this exact visit.');
export function registerPetActiveCareSupport(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>){
 const opts={preHandler:guards,bodyLimit:2048,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 async function run(req:FastifyRequest,p:z.infer<typeof query>|z.infer<typeof command>){
  const r=req as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  const ctx=r.tenantContext,actor=r.user?.id,manager=canManage(req),write='action' in p;
  if(!ctx||ctx.status!=='active'||ctx.viaPlatformRole||!['owner','admin','member'].includes(String(ctx.membershipRole))||!actor||!id.safeParse(actor).success||!r.authTokenFingerprint||(r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();
  const t=ctx.tenantId;return db.transaction(async tx=>{
   await lock(tx,t);const [visit]=await tx.select().from(items).where(and(scope(t,'service_booking'),eq(items.id,p.visitId),eq(items.version,p.visitVersion))).limit(1).for('share');
   if(!visit||!['arrived','completed'].includes(visit.status)||!id.safeParse(visit.data.workerQualificationId).success||!stamp.safeParse(visit.data.actualArrivedAt).success)throw missing();
   const [q]=await tx.select().from(items).where(and(scope(t,'worker_qualification'),eq(items.id,String(visit.data.workerQualificationId)),eq(items.status,'qualified'))).limit(1).for('share');
   const worker=q?.data.workerId,arrivedAt=String(visit.data.actualArrivedAt),arrivedVersion=visit.status==='completed'?visit.version-1:visit.version;
   if(!q||typeof worker!=='string'||!id.safeParse(worker).success||visit.data.actualArrivalWorkerId!==worker||arrivedVersion<1||visit.status==='completed'&&(!stamp.safeParse(visit.data.actualCompletedAt).success||visit.data.actualCompletionWorkerId!==worker||String(visit.data.actualCompletedAt)<arrivedAt))throw missing();
   const clock=await tx.execute<{ms:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as ms`),ms=clock.rows[0]?.ms;if(!Number.isFinite(ms))throw changed();const at=new Date(Number(ms)).toISOString(),today=at.slice(0,10);
   if(typeof visit.data.date!=='string'||typeof q.data.effectiveFrom!=='string'||typeof q.data.validThrough!=='string'||q.data.effectiveFrom>today||q.data.effectiveFrom>visit.data.date||q.data.validThrough<today||q.data.validThrough<visit.data.date||arrivedAt>at)throw missing();
   if(manager)await verifyCurrentManager(tx,t,actor);else if(actor!==worker)throw missing();
   const m=await tx.execute<{id:string}>(sql`select m.id from tenant_users m join users u on u.id=m.user_id where m.tenant_id=${t} and m.user_id=${worker} and m.role in ('owner','admin','member') and u.status='active' and u.deleted_at is null and u.platform_role='user' for share of m,u`);
   await tx.execute(sql`select a.id from tenant_user_module_access a join modules mod on mod.id=a.module_id where a.tenant_id=${t} and a.user_id=${worker} and mod.slug=${slug} for share of a`);
   const access=await resolveTenantModuleAccess(worker,t,slug);if(m.rows.length!==1||access.viaPlatformRole||!access.hasAccess||!['user','manager'].includes(access.accessLevel))throw missing();
   const membershipId=m.rows[0].id,basis={visitId:visit.id,arrivedVersion,workerId:worker,qualificationId:q.id,membershipId,arrivedAt};
   const records=await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),inArray(items.itemType,[requestKind,responseKind,ackKind]),sql`${items.data}->>'visitId'=${visit.id}`)).limit(19).for('share');
   const exact=(row:Item,d:z.infer<typeof base>)=>{if(row.deletedAt||row.status!=='recorded'||row.version!==1||Object.entries(basis).some(([k,v])=>d[k as keyof typeof basis]!==v)||d.recordedAt<arrivedAt||d.recordedAt>at)throw changed();};
   if(records.length>18||new Set(records.map(row=>row.data.commandId)).size!==records.length)throw changed();
   const requests=records.filter(x=>x.itemType===requestKind).map(row=>{const d=requestData.parse(row.data);exact(row,d);if(row.createdByUserId!==worker||visit.status==='completed'&&d.recordedAt>String(visit.data.actualCompletedAt))throw changed();return {row,d};}).sort((a,b)=>a.d.ordinal-b.d.ordinal);
   const responses=records.filter(x=>x.itemType===responseKind).map(row=>{const d=responseData.parse(row.data);exact(row,d);if(!row.createdByUserId||row.createdByUserId===worker)throw changed();return {row,d};});
   const acks=records.filter(x=>x.itemType===ackKind).map(row=>{const d=ackData.parse(row.data);exact(row,d);if(row.createdByUserId!==worker)throw changed();return {row,d};});
   if(requests.length>6||responses.some(x=>!requests.some(y=>y.row.id===x.d.requestId))||acks.some(x=>!responses.some(y=>y.row.id===x.d.responseId&&y.d.requestId===x.d.requestId)))throw changed();
   const chain:{request:typeof requests[number];response:typeof responses[number]|null;ack:typeof acks[number]|null}[]=requests.map((req,i)=>{if(req.d.ordinal!==i+1||req.d.previousRequestId!==(requests[i-1]?.row.id??null))throw changed();const rr=responses.filter(x=>x.d.requestId===req.row.id),aa=acks.filter(x=>x.d.requestId===req.row.id);if(rr.length>1||aa.length>1||rr[0]&&rr[0].d.recordedAt<req.d.recordedAt||aa[0]&&(!rr[0]||aa[0].d.responseId!==rr[0].row.id||aa[0].d.recordedAt<rr[0].d.recordedAt)||i<requests.length-1&&(!aa[0]||aa[0].d.recordedAt>requests[i+1].d.recordedAt))throw changed();return {request:req,response:rr[0]??null,ack:aa[0]??null};});
   const last=chain.at(-1),canRequest=actor===worker&&visit.status==='arrived'&&(!last||!!last.ack)&&chain.length<6,canRespond=manager&&actor!==worker&&!!last&&!last.response,canAck=actor===worker&&!!last?.response&&!last.ack;
   if(write){
    const prior=records.find(x=>x.data.commandId===p.commandId);
    if(prior){if(prior.createdByUserId!==actor||p.action==='request'&&(prior.itemType!==requestKind||prior.data.reason!==p.reason)||p.action==='respond'&&(prior.itemType!==responseKind||prior.data.requestId!==p.requestId||prior.data.outcome!==p.outcome)||p.action==='acknowledge'&&(prior.itemType!==ackKind||prior.data.requestId!==p.requestId||prior.data.responseId!==p.responseId))throw changed();}
    else{
     const shared={...basis,commandId:p.commandId,recordedAt:at};
     if(p.action==='request'){if(!canRequest)throw changed();const d=requestData.parse({...shared,reason:p.reason,ordinal:chain.length+1,previousRequestId:last?.request.row.id??null});const [row]=await tx.insert(items).values({tenantId:t,moduleSlug:slug,itemType:requestKind,status:'recorded',title:'Private in-service operational support',createdByUserId:actor,data:d}).returning();chain.push({request:{row,d},response:null,ack:null});}
     if(p.action==='respond'){if(!canRespond||!last||last.request.row.id!==p.requestId)throw changed();const d=responseData.parse({...shared,requestId:p.requestId,outcome:p.outcome});const [row]=await tx.insert(items).values({tenantId:t,moduleSlug:slug,itemType:responseKind,status:'recorded',title:'Private in-service manager response',createdByUserId:actor,data:d}).returning();last.response={row,d};}
     if(p.action==='acknowledge'){if(!canAck||!last?.response||last.request.row.id!==p.requestId||last.response.row.id!==p.responseId)throw changed();const d=ackData.parse({...shared,requestId:p.requestId,responseId:p.responseId});const [row]=await tx.insert(items).values({tenantId:t,moduleSlug:slug,itemType:ackKind,status:'recorded',title:'Private in-service worker acknowledgment',createdByUserId:actor,data:d}).returning();last.ack={row,d};}
    }
   }
   const final=chain.at(-1);return {tenantId:t,visitId:visit.id,visitVersion:visit.version,visitStatus:visit.status,canRequest:actor===worker&&visit.status==='arrived'&&(!final||!!final.ack)&&chain.length<6,canRespond:manager&&actor!==worker&&!!final&&!final.response,canAcknowledge:actor===worker&&!!final?.response&&!final.ack,requests:chain.map(x=>({id:x.request.row.id,commandId:x.request.d.commandId,reason:x.request.d.reason,recordedAt:x.request.d.recordedAt,response:x.response?{id:x.response.row.id,commandId:x.response.d.commandId,outcome:x.response.d.outcome,recordedAt:x.response.d.recordedAt}:null,acknowledgment:x.ack?{id:x.ack.row.id,commandId:x.ack.d.commandId,recordedAt:x.ack.d.recordedAt}:null}))};
  });
 }
 const fail=(reply:FastifyReply,e:unknown)=>e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Review the exact visit and operational response.'}):reply.code(409).send({error:'Exact in-service support unavailable. Reload this visit.'});
 app.get(path,opts,async(req,reply)=>{try{return await run(req,query.parse(req.query));}catch(e){return fail(reply,e);}});app.post(path,opts,async(req,reply)=>{try{return await run(req,command.parse(req.body));}catch(e){return fail(reply,e);}});
}
