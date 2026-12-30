import type {FastifyInstance,FastifyRequest,FastifyReply,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {activePetWorker} from '../lib/industry/pet-workers.js';
import {assertPetWorkerNotAbsent} from '../lib/industry/pet-worker-time-off.js';
import {assertPetEligibleOnDate} from '../lib/industry/pet-eligibility.js';
import type {TenantContext} from '../lib/tenant-auth.js';
const slug='pet-service-manager',kind='industry_v1:private_care_followup_visit_link',id=z.string().uuid(),version=z.number().int().min(1).max(2147483646);
const day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s);
const key=z.object({visitId:id,visitVersion:version}).strict(),query=key.extend({visitVersion:z.coerce.number().pipe(version)}).strict();
const command=key.extend({targetId:id,targetVersion:version,previousLinkId:id.nullable(),confirmed:z.literal(true)}).strict();
const observation=z.enum(['water','condition','water_and_condition']);
const record=command.omit({confirmed:true}).extend({petId:id,observation,sourceDate:day,targetDate:day,targetTime:z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),qualificationId:id,recordedAt:z.string().datetime()}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,k),isNull(items.deletedAt));
const missing=()=>new Refusal(404,'Exact completed care visit or manager authorization unavailable.'),changed=(m='Current care concern or follow-up appointment changed. Reopen the exact visits.')=>new Refusal(409,m);
export function registerPetCareFollowupVisit(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>){
 const opts={preHandler:guards,bodyLimit:1600,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 async function run(req:FastifyRequest,p:z.infer<typeof query>|z.infer<typeof command>){
  const r=req as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}},ctx=r.tenantContext,actor=r.user?.id;
  if(!canManage(req)||!ctx||ctx.status!=='active'||ctx.viaPlatformRole||!['owner','admin','member'].includes(String(ctx.membershipRole))||!actor||!id.safeParse(actor).success||!r.authTokenFingerprint||(r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();
  const t=ctx.tenantId;return db.transaction(async tx=>{
   await lock(tx,t);await verifyCurrentManager(tx,t,actor);
   const native=async(k:string,x:string)=> (await tx.select().from(items).where(and(scope(t,'industry_v1:'+k),eq(items.id,x))).limit(1).for('share'))[0];
   const source=await native('service_booking',p.visitId);
   const concern=source?.data.careWater==='needs_followup'?(source.data.careCondition==='needs_followup'?'water_and_condition':'water'):source?.data.careCondition==='needs_followup'?'condition':null;
   if(!source||source.version!==p.visitVersion||source.status!=='completed'||!concern||!id.safeParse(source.data.petId).success||!day.safeParse(source.data.date).success||!id.safeParse(source.data.actualCompletionWorkerId).success||source.data.careRecordedBy!==source.data.actualCompletionWorkerId||!z.string().datetime().safeParse(source.data.careRecordedAt).success||!z.string().datetime().safeParse(source.data.actualCompletedAt).success)throw missing();
   const pet=await native('pet_profile',String(source.data.petId)),house=pet&&await native('household',String(pet.data.householdId));
   if(!pet||pet.status!=='active'||!house||house.status!=='active')throw missing();
   const old=await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,kind),sql`${items.data}->>'visitId'=${source.id}`)).limit(7).for('share');
   if(old.length>6)throw changed();
   const parsed=old.map(row=>({row,data:record.parse(row.data)})),chain:typeof parsed=[];
   while(chain.length<parsed.length){
    const prior=chain.at(-1),next=parsed.filter(x=>x.data.previousLinkId===(prior?.row.id??null)&&!chain.includes(x));
    if(next.length!==1)throw changed();const x=next[0],d=x.data;
    if(x.row.deletedAt||x.row.status!=='recorded'||x.row.version!==1||!id.safeParse(x.row.createdByUserId).success||d.visitVersion!==source.version||d.petId!==pet.id||d.sourceDate!==source.data.date||d.observation!==concern||d.targetId===source.id||prior&&d.recordedAt<prior.data.recordedAt)throw changed();
    chain.push(x);
   }
   const latest=chain.at(-1),target=latest?await native('service_booking',latest.data.targetId):null;
   if(target&&target.data.petId!==pet.id)throw changed();
   const targetChanged=!!latest&&(!target||target.version!==latest.data.targetVersion||target.data.date!==latest.data.targetDate||target.data.startTime!==latest.data.targetTime||target.data.workerQualificationId!==latest.data.qualificationId);
   const canReplace=!!latest&&(!target||['cancelled','no_show'].includes(target.status)||target.status==='booked'&&targetChanged);
   const closes=await tx.select({id:items.id}).from(items).where(and(scope(t,'industry_v1:private_completed_care_followthrough_close'),sql`${items.data}->>'visitId'=${source.id}`)).limit(2).for('share');
   if(closes.length>1)throw changed();
   const base={tenantId:t,visitId:source.id,visitVersion:source.version,observation:concern,sourceDate:source.data.date,originalTaskClosureRecorded:closes.length===1};
   async function view(saved=latest,current:Row|null=target??null){
    return {...base,canLink:!closes.length&&chain.length<6&&(!saved||canReplace),link:saved?{id:saved.row.id,previousLinkId:saved.data.previousLinkId,targetId:saved.data.targetId,targetVersion:saved.data.targetVersion,targetDate:saved.data.targetDate,targetTime:saved.data.targetTime,recordedAt:saved.data.recordedAt,currentStatus:current?.status??'missing',currentVersion:current?.version??null,currentDate:current?.data.date??null,currentTime:current?.data.startTime??null}:null,historyCount:chain.length};
   }
   if(!('targetId' in p))return view();
   // Existing exact replay does not add another booking or receipt.
   if(latest&&latest.data.previousLinkId===p.previousLinkId&&latest.data.targetId===p.targetId&&latest.data.targetVersion===p.targetVersion)return view();
   if(closes.length||chain.length>=6||p.previousLinkId!==(latest?.row.id??null)||latest&&!canReplace)throw changed();
   const follow=await native('service_booking',p.targetId);
   const today=new Date().toISOString().slice(0,10);
   if(!follow||follow.id===source.id||follow.status!=='booked'||follow.version!==p.targetVersion||follow.data.petId!==pet.id||!day.safeParse(follow.data.date).success||String(follow.data.date)<=String(source.data.date)||String(follow.data.date)<today||!id.safeParse(follow.data.workerQualificationId).success)throw changed('Choose an exact booked later-date visit for the same pet with a current qualified worker.');
   const q=await native('worker_qualification',String(follow.data.workerQualificationId)),date=String(follow.data.date);
   if(!q||q.status!=='qualified'||!id.safeParse(q.data.workerId).success||typeof q.data.effectiveFrom!=='string'||typeof q.data.validThrough!=='string'||q.data.effectiveFrom>date||q.data.validThrough<date||!await activePetWorker(tx,t,{id:String(q.data.workerId)}))throw changed('The follow-up worker qualification is unavailable.');
   await assertPetEligibleOnDate(tx,t,pet.id,date,changed,follow.data.serviceType);
   await assertPetWorkerNotAbsent(tx,t,String(q.data.workerId),date,String(follow.data.startTime),Number(follow.data.duration),changed);
   const conflict=await tx.select({id:items.id}).from(items).where(and(scope(t,kind),sql`${items.data}->>'targetId'=${follow.id} and ${items.data}->>'visitId'<>${source.id}`)).limit(1).for('share');
   if(conflict.length)throw changed('This appointment already belongs to another recorded care follow-up.');
   const data=record.parse({visitId:source.id,visitVersion:source.version,targetId:follow.id,targetVersion:follow.version,previousLinkId:p.previousLinkId,petId:pet.id,observation:concern,sourceDate:source.data.date,targetDate:follow.data.date,targetTime:follow.data.startTime,qualificationId:q.id,recordedAt:new Date().toISOString()});
   const [saved]=await tx.insert(items).values({tenantId:t,moduleSlug:slug,itemType:kind,status:'recorded',title:'Private care follow-up appointment link',createdByUserId:actor,data}).returning();
   const added={row:saved,data};chain.push(added);
   return {...await view(added,follow),canLink:false};
  });
 }
 const fail=(reply:FastifyReply,e:unknown)=>e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Choose the exact completed concern and existing follow-up appointment.'}):reply.code(409).send({error:'Current exact follow-up link unavailable. Reopen the visits.'});
 app.get(path,opts,async(req,reply)=>{try{return await run(req,query.parse(req.query));}catch(e){return fail(reply,e);}});
 app.post(path,opts,async(req,reply)=>{try{return await run(req,command.parse(req.body));}catch(e){return fail(reply,e);}});
}
