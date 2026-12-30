import type {FastifyInstance,FastifyRequest,FastifyReply,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal} from './pet-owner-report-routes.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import {enforcePetVisitDispatch} from '../lib/industry/pet-visit-dispatch.js';
import {petContract} from '../lib/industry/pet.js';
import type {TenantContext} from '../lib/tenant-auth.js';
const slug='pet-service-manager',kind='industry_v1:private_worker_dispatch_report',id=z.string().uuid(),version=z.number().int().min(1).max(2147483646);
const key=z.object({visitId:id,visitVersion:version}).strict(),query=key.extend({visitVersion:z.coerce.number().pipe(version)}).strict();
const reason=z.enum(['running_late','unable_to_arrive_as_scheduled']);
const command=key.extend({reason,previousReportId:id.optional(),confirmed:z.literal(true)}).strict();
const stored=key.extend({reason,previousReportId:id.optional(),dispatchId:id,workerId:id,qualificationId:id,membershipId:id,recordedAt:z.string().datetime()}).strict();
const notes={running_late:'Assigned worker reports expected late arrival.',unable_to_arrive_as_scheduled:'Assigned worker reports inability to arrive as scheduled; manager coverage review requested.'} as const;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,k),isNull(items.deletedAt));
const missing=()=>new Refusal(404,'Exact assigned appointment unavailable.'),changed=(m='Current appointment or dispatch report changed. Reopen the current visit.')=>new Refusal(409,m);
export function registerPetWorkerDispatch(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],lock:(tx:Tx,t:string)=>Promise<void>){
 const opts={preHandler:guards,bodyLimit:1024,onRequest:async(_req:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 async function run(req:FastifyRequest,p:z.infer<typeof query>|z.infer<typeof command>){
  const r=req as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  const ctx=r.tenantContext,actor=r.user?.id;
  if(!ctx||ctx.status!=='active'||ctx.viaPlatformRole||!['owner','admin','member'].includes(String(ctx.membershipRole))||!actor||!id.safeParse(actor).success||!r.authTokenFingerprint||(r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();
  const t=ctx.tenantId;return db.transaction(async tx=>{
   await lock(tx,t);
   const [visit]=await tx.select().from(items).where(and(scope(t,'industry_v1:service_booking'),eq(items.id,p.visitId),eq(items.version,p.visitVersion),eq(items.status,'booked'))).limit(1).for('share');
   if(!visit||!id.safeParse(visit.data.workerQualificationId).success)throw missing();
   const [q]=await tx.select().from(items).where(and(scope(t,'industry_v1:worker_qualification'),eq(items.id,String(visit.data.workerQualificationId)),eq(items.status,'qualified'))).limit(1).for('share');
   const today=new Date().toISOString().slice(0,10),date=visit.data.date;
   if(!q||q.data.workerId!==actor||typeof date!=='string'||typeof q.data.effectiveFrom!=='string'||typeof q.data.validThrough!=='string'||q.data.effectiveFrom>today||q.data.effectiveFrom>date||q.data.validThrough<today||q.data.validThrough<date)throw missing();
   const m=await tx.execute<{id:string}>(sql`select m.id from tenant_users m join users u on u.id=m.user_id where m.tenant_id=${t} and m.user_id=${actor} and m.role in ('owner','admin','member') and u.status='active' and u.deleted_at is null and u.platform_role='user' for share of m,u`);
   await tx.execute(sql`select a.id from tenant_user_module_access a join modules mod on mod.id=a.module_id where a.tenant_id=${t} and a.user_id=${actor} and mod.slug=${slug} for share of a`);
   const access=await resolveTenantModuleAccess(actor,t,slug);if(m.rows.length!==1||access.viaPlatformRole||!access.hasAccess||!['user','manager'].includes(access.accessLevel))throw missing();
   const pins={visitId:visit.id,visitVersion:visit.version,workerId:actor,qualificationId:q.id,membershipId:m.rows[0].id};
   const prior=await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,kind),sql`${items.data}->>'visitId'=${visit.id} and ${items.data}->>'visitVersion'=${String(visit.version)}`)).limit(3).for('share');
   const open=await tx.select().from(items).where(and(scope(t,'industry_v1:visit_dispatch'),eq(items.status,'open'),sql`${items.data}->>'visitId'=${visit.id}`)).limit(2).for('share');
   if(prior.length>2||open.length>1)throw changed();
   const base={tenantId:t,visitId:visit.id,visitVersion:visit.version};
   const reports=[];
   for(const row of prior){
    const v=stored.safeParse(row.data);
    if(!v.success||row.deletedAt||row.version!==1||row.status!=='recorded'||row.createdByUserId!==actor||Object.entries(pins).some(([k,x])=>v.data[k as keyof typeof pins]!==x))throw changed();
    const d=v.data;
    const [incident]=await tx.select().from(items).where(and(scope(t,'industry_v1:visit_dispatch'),eq(items.id,d.dispatchId))).limit(1).for('share');
    if(!incident||incident.createdByUserId!==actor||incident.data.visitId!==visit.id||incident.data.originalBookingVersion!==visit.version||incident.data.originalQualificationId!==q.id||incident.data.originalWorkerId!==actor||incident.data.incident!=='late'||incident.data.incidentNote!==notes[d.reason]||!['open','closed_no_change'].includes(incident.status))throw changed();
    reports.push({row,d,incident});
   }
   const first=reports.find(v=>!v.d.previousReportId),next=reports.find(v=>!!v.d.previousReportId);
   if(reports.length&&(!first||reports.length===2&&(!next||next.d.previousReportId!==first.row.id||first.d.reason!=='running_late'||first.incident.status!=='closed_no_change'||next.d.reason!=='unable_to_arrive_as_scheduled'||next.d.dispatchId===first.d.dispatchId||next.d.recordedAt<first.d.recordedAt)))throw changed();
   const latest=next??first;
   const canEscalate=!!first&&!next&&first.d.reason==='running_late'&&first.incident.status==='closed_no_change'&&!open.length;
   if(latest){
    const {row,d,incident}=latest;
    const exactReplay='reason' in p&&p.reason===d.reason&&p.previousReportId===d.previousReportId;
    const escalation='reason' in p&&canEscalate&&p.reason==='unable_to_arrive_as_scheduled'&&p.previousReportId===row.id;
    if('reason' in p&&!exactReplay&&!escalation)throw changed('A report already exists for this exact appointment. Ask dispatch to review it.');
    if(!escalation)return {...base,canReport:false,canEscalate,previousReportId:d.previousReportId??null,managerIncidentOpen:open.length===1,report:{id:row.id,reason:d.reason,recordedAt:d.recordedAt,dispatchStatus:incident.status}};
   }else{
    if(open.length){if('reason' in p)throw changed('Dispatch already has an open incident for this appointment.');return {...base,canReport:false,canEscalate:false,previousReportId:null,managerIncidentOpen:true,report:null};}
    if(!('reason' in p))return {...base,canReport:true,canEscalate:false,previousReportId:null,managerIncidentOpen:false,report:null};
    if(p.previousReportId)throw changed();
   }
   if(!('reason' in p))throw changed();
   // Only the existing manager-owned dispatch record is created through the
   // exact assigned-worker path. Generic create, reassignment and close remain manager-only.
   const data=petContract.visit_dispatch.parse({visitId:visit.id,incident:'late',incidentNote:notes[p.reason],expectedVisitVersion:visit.version});
   await enforcePetVisitDispatch({tx,tenantId:t,kind:'visit_dispatch',next:{status:'open',data},actorId:actor,badState:changed,notFound:missing});
   const [incident]=await tx.insert(items).values({tenantId:t,moduleSlug:slug,itemType:'industry_v1:visit_dispatch',status:'open',title:'Assigned worker delay report',createdByUserId:actor,data}).returning({id:items.id});
   const recordedAt=new Date().toISOString();
   const [receipt]=await tx.insert(items).values({tenantId:t,moduleSlug:slug,itemType:kind,status:'recorded',title:'Private assigned worker dispatch receipt',createdByUserId:actor,data:stored.parse({...pins,dispatchId:incident.id,reason:p.reason,recordedAt,...(p.previousReportId?{previousReportId:p.previousReportId}:{})})}).returning({id:items.id});
   await tx.insert(activityFeed).values({tenantId:t,userId:actor,action:slug+'_industry_created',entityType:'industry_v1:visit_dispatch',entityId:incident.id,metadata:{moduleSlug:slug,status:'open',source:'assigned_worker_delay_report'}});
   return {...base,canReport:false,canEscalate:false,previousReportId:p.previousReportId??null,managerIncidentOpen:true,report:{id:receipt.id,reason:p.reason,recordedAt,dispatchStatus:'open'}};
  });
 }
 const fail=(reply:FastifyReply,e:unknown)=>e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Choose exact appointment and confirm the actual delay.'}):reply.code(409).send({error:'Current dispatch report unavailable. Reopen the exact appointment.'});
 app.get(path,opts,async(req,reply)=>{try{return await run(req,query.parse(req.query));}catch(e){return fail(reply,e);}});
 app.post(path,opts,async(req,reply)=>{try{return await run(req,command.parse(req.body));}catch(e){return fail(reply,e);}});
}
