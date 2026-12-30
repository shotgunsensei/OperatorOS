import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest,RouteShorthandOptions} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {moduleWorkflowItems as items} from '../schema.js';
import {canonicalPetHomeworkVideo} from '../lib/industry/pet-homework-policy.js';
import {hitsTrainingTarget} from '../lib/industry/pet-training-progress.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Item=typeof items.$inferSelect;
type Actor={tenantId:string;userId:string};
const slug='pet-service-manager',grantKind='industry_v1:private_owner_practice_release',ackKind='industry_v1:private_owner_practice_ack';
const id=z.string().uuid(),digest=z.string().regex(/^[a-f0-9]{64}$/),purpose=z.enum(['homework','progress']);
type Purpose=z.infer<typeof purpose>;
const instant=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const date=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const positive=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=1&&v<=2147483646;
const text=(v:unknown,max:number):v is string=>typeof v==='string'&&!!v.trim()&&v.length<=max;
const exact=z.object({releaseId:id,reportDigest:digest,purpose}).strict();
const command=z.discriminatedUnion('action',[
 exact.extend({action:z.literal('release'),sourceDigest:digest,confirmed:z.literal(true)}).strict(),
 exact.extend({action:z.literal('revoke'),grantId:id,sourceDigest:digest,confirmed:z.literal(true)}).strict(),
]);
const ack=exact.extend({grantId:id,sourceDigest:digest,confirmed:z.literal(true)}).strict();
const stored=exact.extend({sourceDigest:digest,recipientId:id,membershipId:id,accessId:id,issuedAt:z.string().refine(instant),expiresAt:z.string().refine(instant),revokedBy:id.optional(),revokedAt:z.string().refine(instant).optional()}).strict();
const receipt=exact.extend({grantId:id,sourceDigest:digest,membershipId:id,recordedAt:z.string().refine(instant)}).strict();
const feedbackKind='industry_v1:private_owner_homework_feedback',feedbackReviewKind='industry_v1:private_owner_homework_feedback_review',feedbackCorrectionKind='industry_v1:private_owner_homework_feedback_correction';
const feedbackPin=exact.extend({purpose:z.literal('homework'),grantId:id,sourceDigest:digest}).strict();
const dailyChoice=z.enum(['practiced','not_yet','need_help']);
const feedbackRecord=feedbackPin.extend({ackId:id,membershipId:id,day:z.string().refine(date),choice:dailyChoice,recordedAt:z.string().refine(instant)}).strict();
const correctionRecord=feedbackPin.extend({feedbackId:id,feedbackDay:z.string().refine(date),originalChoice:dailyChoice,choice:dailyChoice,ackId:id,membershipId:id,recordedAt:z.string().refine(instant)}).strict();
const feedbackCorrect=feedbackPin.extend({feedbackId:id,feedbackDay:z.string().refine(date),originalChoice:dailyChoice,choice:dailyChoice,confirmed:z.literal(true)}).strict();
const reviewRecord=feedbackPin.extend({feedbackId:id,feedbackDay:z.string().refine(date),correctionId:id.optional(),disposition:z.enum(['reviewed','follow_up_needed']),recordedAt:z.string().refine(instant)}).strict();
const feedbackWrite=feedbackPin.extend({day:z.string().refine(date),choice:dailyChoice,confirmed:z.literal(true)}).strict();
const feedbackReview=feedbackPin.extend({feedbackId:id,feedbackDay:z.string().refine(date),correctionId:id.optional(),disposition:z.enum(['reviewed','follow_up_needed']),confirmed:z.literal(true)}).strict();
const calendarKind='industry_v1:private_owner_homework_calendar',calendarAckKind='industry_v1:private_owner_homework_calendar_ack';
const calendarDates=z.array(z.string().refine(date)).min(1).max(5);
const calendarSchema=feedbackPin.extend({datesJson:z.string().max(100),recordedAt:z.string().refine(instant)}).strict();
const calendarCommand=feedbackPin.extend({dates:calendarDates,confirmed:z.literal(true)}).strict();
const calendarAction=feedbackPin.extend({calendarId:id,confirmed:z.literal(true)}).strict();


type Original={row:{id:string};d:{recipientId:string;membershipId:string;accessId:string;reportDigest:string;visitId:string;visitVersion:number;petId:string;householdId:string;releasedAt:string}};
type Snapshot={content:{label:string;date:string;edition:number;instructions:string;publicVideo:string}|{label:string;date:string;successes:number;attempts:number};sourceDigest:string};
const duration=7*86_400_000;
const scope=(tenantId:string,kind:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,kind),isNull(items.deletedAt));
async function stamp(tx:Tx){
 const r=await tx.execute<{time:string}>(sql`SELECT floor(extract(epoch from clock_timestamp())*1000)::text AS time`);
 const t=Number(r.rows[0]?.time);if(!Number.isSafeInteger(t))throw Error('Database clock unavailable');return t;
}
async function source(tx:Tx,tenantId:string,original:Original,p:Purpose):Promise<Snapshot|null>{
 const d=original.d;
 const [visit]=await tx.select().from(items).where(and(scope(tenantId,'industry_v1:service_booking'),eq(items.id,d.visitId),eq(items.version,d.visitVersion),eq(items.status,'completed'))).limit(1);
 if(!visit||visit.data.petId!==d.petId||!date(visit.data.date)||!instant(visit.data.actualCompletedAt)||!id.safeParse(visit.data.actualCompletionWorkerId).success)return null;
 const v=visit.data,worker=v.actualCompletionWorkerId;
 const take=async(kind:string,rowId:unknown)=>{
  if(!id.safeParse(rowId).success)return null;
  return (await tx.select().from(items).where(and(scope(tenantId,'industry_v1:'+kind),eq(items.id,String(rowId)))).limit(1))[0]??null;
 };
 if(p==='homework'){
  const edition=await take('homework_edition',v.homeworkEditionId);
  if(!edition||edition.status!=='approved'||!positive(edition.version)||!positive(edition.data.revision)||!text(edition.data.topic,50)||
    !text(edition.data.label,100)||!text(edition.data.instructions,2000)||typeof edition.data.video!=='string'||canonicalPetHomeworkVideo(edition.data.video)!==edition.data.video)return null;
  const e=edition.data;
  if(v.homeworkLabelSnapshot!==e.label||v.homeworkRevisionSnapshot!==e.revision||v.homeworkInstructionsSnapshot!==e.instructions||v.homeworkVideoSnapshot!==e.video)return null;
  const latest=await tx.select().from(items).where(and(scope(tenantId,'industry_v1:homework_edition'),sql`${items.data}->>'topic'=${e.topic}`))
   .orderBy(sql`(${items.data}->>'revision')::int desc`).limit(2);
  if(latest[0]?.id!==edition.id||latest[0].status!=='approved'||latest[1]?.data.revision===e.revision)return null;
  const corrections=await tx.select({id:items.id}).from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:homework_correction'),sql`${items.data}->>'visitId'=${visit.id}`)).limit(1);
  if(corrections.length)return null;
  const handoffs=await tx.select().from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:homework_handoff'),sql`${items.data}->>'visitId'=${visit.id}`)).limit(51);
  if(!handoffs.length||handoffs.length>50||handoffs.some(h=>h.deletedAt||!positive(h.data.reviewRevision))||
    new Set(handoffs.map(h=>h.data.reviewRevision)).size!==handoffs.length||handoffs.filter(h=>h.status==='acknowledged').length!==1)return null;
  const h=handoffs.sort((a,b)=>Number(b.data.reviewRevision)-Number(a.data.reviewRevision))[0],x=h.data;
  if(h.status!=='acknowledged'||!positive(h.version)||x.visitVersion!==visit.version||x.visitDate!==v.date||x.homeworkEditionId!==edition.id||
    x.homeworkRevision!==e.revision||x.homeworkLabel!==e.label||x.practiceInstructions!==e.instructions||x.publicVideo!==e.video||
    !id.safeParse(x.acknowledgedBy).success||x.acknowledgedBy===worker||!instant(x.acknowledgedAt)||String(x.acknowledgedAt)<String(v.actualCompletedAt))return null;
  const content={label:e.label as string,date:v.date as string,edition:e.revision as number,instructions:e.instructions as string,publicVideo:e.video as string};
  return {content,sourceDigest:createHash('sha256').update(JSON.stringify([p,original.row.id,d.reportDigest,visit.id,visit.version,edition.id,edition.version,h.id,h.version,x.reviewRevision,x.acknowledgedBy,x.acknowledgedAt,content])).digest('hex')};
 }
 if(v.shareProgress!==true||!text(v.goalLabelSnapshot,100)||!positive(v.observedAttempts)||v.observedAttempts>100||
   typeof v.observedSuccesses!=='number'||!Number.isInteger(v.observedSuccesses)||v.observedSuccesses<0||v.observedSuccesses>v.observedAttempts)return null;
 const goal=await take('training_goal',v.trainingGoalId);
 if(!goal||goal.status!=='achieved'||goal.data.petId!==d.petId||goal.data.goalLabel!==v.goalLabelSnapshot||
   goal.data.targetPercent!==v.targetPercentSnapshot||goal.data.minimumTrials!==v.minimumTrialsSnapshot||
   typeof goal.data.targetPercent!=='number'||typeof goal.data.minimumTrials!=='number'||
   !hitsTrainingTarget(v.observedSuccesses,v.observedAttempts,goal.data.targetPercent,goal.data.minimumTrials))return null;
 const witnesses=await tx.select().from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:private_training_goal_achievement'),
   sql`${items.data}->>'goalId'=${goal.id}`)).limit(2);
 if(witnesses.length!==1)return null;
 const w=witnesses[0],x=w.data;
 if(w.deletedAt||w.status!=='recorded'||w.version!==1||w.createdByUserId===worker||!id.safeParse(w.createdByUserId).success||
  x.goalVersion!==goal.version||x.visitId!==visit.id||x.visitVersion!==visit.version||x.successes!==v.observedSuccesses||x.attempts!==v.observedAttempts||
  x.targetPercent!==goal.data.targetPercent||x.minimumTrials!==goal.data.minimumTrials)return null;
 const content={label:v.goalLabelSnapshot,date:v.date as string,successes:v.observedSuccesses,attempts:v.observedAttempts};
 return {content,sourceDigest:createHash('sha256').update(JSON.stringify([p,original.row.id,d.reportDigest,visit.id,visit.version,goal.id,goal.version,w.id,w.version,w.createdByUserId,content])).digest('hex')};
}
type Options={manager:RouteShorthandOptions;viewer:RouteShorthandOptions;managerActor:(req:FastifyRequest)=>Actor;viewerActor:(req:FastifyRequest)=>Promise<Actor>;
 verifyCurrentManager:(tx:Tx,tenantId:string,userId:string)=>Promise<void>;lock:(tx:Tx,tenantId:string)=>Promise<void>;
 currentOriginal:(tx:Tx,tenantId:string,input:{releaseId:string;reportDigest:string},actorId?:string)=>Promise<Original>;
 missing:()=>Error;conflict:()=>Error;failure:(reply:FastifyReply,request:FastifyRequest,error:unknown)=>Promise<unknown>};
export function registerPetOwnerPractice(app:FastifyInstance,path:string,o:Options){
 async function find(tx:Tx,tenantId:string,input:z.infer<typeof exact>,original:Original){
  const rows=await tx.select().from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,grantKind),
   sql`${items.data}->>'releaseId'=${input.releaseId}`,sql`${items.data}->>'purpose'=${input.purpose}`)).limit(2);
  if(rows.length>1)throw o.conflict();
  if(!rows.length)return null;
  const row=rows[0],p=stored.safeParse(row.data);
  if(!p.success||row.deletedAt||!id.safeParse(row.createdByUserId).success||!['active','revoked'].includes(row.status)||
    row.version!==(row.status==='active'?1:2)||(row.status==='revoked'?(!p.data.revokedBy||!p.data.revokedAt||p.data.revokedAt<p.data.issuedAt):!!p.data.revokedBy||!!p.data.revokedAt)||p.data.reportDigest!==input.reportDigest||p.data.recipientId!==original.d.recipientId||
    p.data.membershipId!==original.d.membershipId||p.data.accessId!==original.d.accessId||p.data.issuedAt<original.d.releasedAt||
    Date.parse(p.data.expiresAt)-Date.parse(p.data.issuedAt)!==duration)throw o.conflict();
  const a=await tx.select().from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,ackKind),sql`${items.data}->>'grantId'=${row.id}`)).limit(2);
  let ownerReceipt:{id:string;recordedAt:string}|null=null;
  if(a.length){
   const y=a[0],r=receipt.safeParse(y.data);
   if(a.length!==1||y.deletedAt||y.version!==1||y.status!=='recorded'||y.createdByUserId!==original.d.recipientId||!r.success||
    r.data.releaseId!==input.releaseId||r.data.reportDigest!==input.reportDigest||r.data.purpose!==input.purpose||r.data.grantId!==row.id||
    r.data.sourceDigest!==p.data.sourceDigest||r.data.membershipId!==p.data.membershipId||r.data.recordedAt<p.data.issuedAt||r.data.recordedAt>=p.data.expiresAt)throw o.conflict();
   ownerReceipt={id:y.id,recordedAt:r.data.recordedAt};
  }
  return {row,data:p.data,ownerReceipt};
 }
 const exactView=(i:z.infer<typeof exact>)=>({releaseId:i.releaseId,reportDigest:i.reportDigest,purpose:i.purpose});
 async function view(tx:Tx,tenantId:string,i:z.infer<typeof exact>,original:Original,manager:boolean){
  const g=await find(tx,tenantId,i,original),base=exactView(i);
  if(!g&&!manager)return {...base,state:'none'};
  const s=await source(tx,tenantId,original,i.purpose);
  if(!g)return s?{...base,state:'available',...s}:{...base,state:'none'};
  const meta={grantId:g.row.id,sourceDigest:g.data.sourceDigest,expiresAt:g.data.expiresAt,receipt:g.ownerReceipt};
  const state=g.row.status==='revoked'?'revoked':Date.parse(g.data.expiresAt)<=await stamp(tx)?'expired':!s||s.sourceDigest!==g.data.sourceDigest?'stale':'released';
  if(state!=='released'){if(!manager)throw o.missing();return {...base,...meta,state};}
  if(!s)throw o.conflict();
  return {...base,...meta,state,content:s.content};
 }
 // A household self-report is separate from all clinical/worker goal measurements.
 // Require the exact currently acknowledged approved edition and existing grant.
 type FeedbackPin=z.infer<typeof feedbackPin>;
 async function feedbackState(tx:Tx,actor:Actor,i:FeedbackPin,manager:boolean){
  const original=await o.currentOriginal(tx,actor.tenantId,i,manager?undefined:actor.userId),g=await find(tx,actor.tenantId,i,original);
  if(!g||g.row.id!==i.grantId||g.data.sourceDigest!==i.sourceDigest||g.row.status!=='active'||!g.ownerReceipt)throw o.missing();
  const current=await view(tx,actor.tenantId,i,original,manager);
  if(current.state!=='released')throw o.missing();
  const now=await stamp(tx),today=new Date(now).toISOString().slice(0,10),pin=feedbackPin.parse(i);
  const rows=await tx.select().from(items).where(and(eq(items.tenantId,actor.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,feedbackKind),
   sql`${items.data}->>'grantId'=${g.row.id}`)).limit(9);
  if(rows.length>8)throw o.conflict();
  const entries=[];const days=new Set<string>();
  for(const row of rows){
   const r=feedbackRecord.safeParse(row.data);
   if(!r.success||row.deletedAt||row.status!=='recorded'||row.version!==1||row.createdByUserId!==original.d.recipientId||
    Object.entries(pin).some(([k,v])=>r.data[k as keyof FeedbackPin]!==v)||r.data.ackId!==g.ownerReceipt.id||r.data.membershipId!==g.data.membershipId||
    r.data.recordedAt<g.ownerReceipt.recordedAt||r.data.recordedAt>=g.data.expiresAt||r.data.day!==r.data.recordedAt.slice(0,10)||days.has(r.data.day))throw o.conflict();
   days.add(r.data.day);
   const corrections=await tx.select().from(items).where(and(eq(items.tenantId,actor.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,feedbackCorrectionKind),sql`${items.data}->>'feedbackId'=${row.id}`)).limit(2);
   if(corrections.length>1)throw o.conflict();
   let correction:null|{id:string;originalChoice:z.infer<typeof dailyChoice>;choice:z.infer<typeof dailyChoice>;recordedAt:string}=null;
   if(corrections.length){
    const cr=corrections[0],d=correctionRecord.safeParse(cr.data);
    if(!d.success||cr.deletedAt||cr.status!=='recorded'||cr.version!==1||cr.createdByUserId!==original.d.recipientId||
      Object.entries(pin).some(([k,v])=>d.data[k as keyof FeedbackPin]!==v)||d.data.feedbackId!==row.id||d.data.feedbackDay!==r.data.day||d.data.originalChoice!==r.data.choice||d.data.choice===r.data.choice||d.data.ackId!==g.ownerReceipt.id||d.data.membershipId!==g.data.membershipId||d.data.recordedAt<r.data.recordedAt||d.data.recordedAt>=g.data.expiresAt||d.data.recordedAt.slice(0,10)!==r.data.day)throw o.conflict();
    correction={id:cr.id,originalChoice:d.data.originalChoice,choice:d.data.choice,recordedAt:d.data.recordedAt};
   }
   const reviews=await tx.select().from(items).where(and(eq(items.tenantId,actor.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,feedbackReviewKind),
    sql`${items.data}->>'feedbackId'=${row.id}`)).limit(2);
   if(reviews.length>1)throw o.conflict();
   let review=null;
   if(reviews.length){
    const rr=reviews[0],d=reviewRecord.safeParse(rr.data);
    if(!d.success||rr.deletedAt||rr.status!=='recorded'||rr.version!==1||!id.safeParse(rr.createdByUserId).success||rr.createdByUserId===original.d.recipientId||
      Object.entries(pin).some(([k,v])=>d.data[k as keyof FeedbackPin]!==v)||d.data.feedbackId!==row.id||d.data.feedbackDay!==r.data.day||d.data.correctionId!==(correction?.id??undefined)||d.data.recordedAt<(correction?.recordedAt??r.data.recordedAt)||d.data.recordedAt>=g.data.expiresAt)throw o.conflict();
    review={id:rr.id,disposition:d.data.disposition,recordedAt:d.data.recordedAt};
   }
   entries.push({id:row.id,day:r.data.day,choice:correction?.choice??r.data.choice,recordedAt:r.data.recordedAt,...(correction?{correction}:{}),review});
  }
  return {g,original,now,result:{...pin,today,entries:entries.sort((a,b)=>a.day.localeCompare(b.day)),expiresAt:g.data.expiresAt}};
 }
 for(const manager of [false,true]){
  const route=path+(manager?'/admin/practice-feedback':'/practice-feedback'),options=manager?o.manager:o.viewer;
  app.get(route,options,async(req,reply)=>{try{const actor=manager?o.managerActor(req):await o.viewerActor(req),i=feedbackPin.parse(req.query);
   return await db.transaction(async tx=>{await o.lock(tx,actor.tenantId);if(manager)await o.verifyCurrentManager(tx,actor.tenantId,actor.userId);return (await feedbackState(tx,actor,i,manager)).result;});
  }catch(e){return o.failure(reply,req,e);}});
 }
 app.post(path+'/practice-feedback',o.viewer,async(req,reply)=>{try{const actor=await o.viewerActor(req),i=feedbackWrite.parse(req.body),{day,choice,confirmed,...p}=i;void confirmed;
  return await db.transaction(async tx=>{await o.lock(tx,actor.tenantId);const state=await feedbackState(tx,actor,p,false);
   const existing=state.result.entries.find(e=>e.day===day);if(existing){if((existing.correction?.originalChoice??existing.choice)!==choice)throw o.conflict();return state.result;}
   if(day!==state.result.today||state.now>=Date.parse(state.g.data.expiresAt))throw o.conflict();
   await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:feedbackKind,status:'recorded',createdByUserId:actor.userId,title:'Private household daily practice self-report',
    data:feedbackRecord.parse({...p,day,choice,ackId:state.g.ownerReceipt!.id,membershipId:state.g.data.membershipId,recordedAt:new Date(state.now).toISOString()})});
   return (await feedbackState(tx,actor,p,false)).result;
  });
 }catch(e){return o.failure(reply,req,e);}});
 app.post(path+'/practice-feedback/correct',o.viewer,async(req,reply)=>{try{const actor=await o.viewerActor(req),i=feedbackCorrect.parse(req.body),{feedbackId,feedbackDay,originalChoice,choice,confirmed,...p}=i;void confirmed;
  return await db.transaction(async tx=>{await o.lock(tx,actor.tenantId);const state=await feedbackState(tx,actor,p,false);
   const e=state.result.entries.find(e=>e.id===feedbackId&&e.day===feedbackDay);if(!e)throw o.missing();
   if(e.correction){if(e.correction.originalChoice!==originalChoice||e.correction.choice!==choice)throw o.conflict();return state.result;}
   if(e.review||e.day!==state.result.today||e.choice!==originalChoice||choice===originalChoice||state.now>=Date.parse(state.g.data.expiresAt))throw o.conflict();
   await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:feedbackCorrectionKind,status:'recorded',createdByUserId:actor.userId,title:'Private daily practice self-report correction',
     data:correctionRecord.parse({...p,feedbackId,feedbackDay,originalChoice,choice,ackId:state.g.ownerReceipt!.id,membershipId:state.g.data.membershipId,recordedAt:new Date(state.now).toISOString()})});
   return (await feedbackState(tx,actor,p,false)).result;
  });
 }catch(e){return o.failure(reply,req,e);}});
 app.post(path+'/admin/practice-feedback',o.manager,async(req,reply)=>{try{const actor=o.managerActor(req),i=feedbackReview.parse(req.body),{feedbackId,feedbackDay,correctionId,disposition,confirmed,...p}=i;void confirmed;
  return await db.transaction(async tx=>{await o.lock(tx,actor.tenantId);await o.verifyCurrentManager(tx,actor.tenantId,actor.userId);const state=await feedbackState(tx,actor,p,true);
   const e=state.result.entries.find(e=>e.id===feedbackId&&e.day===feedbackDay);if(!e||actor.userId===state.original.d.recipientId)throw o.missing();
   if(correctionId!==(e.correction?.id??undefined))throw o.conflict();
   if(e.review){if(e.review.disposition!==disposition)throw o.conflict();return state.result;}
   if(state.now>=Date.parse(state.g.data.expiresAt))throw o.missing();
   await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:feedbackReviewKind,status:'recorded',title:'Private daily practice review',createdByUserId:actor.userId,
    data:reviewRecord.parse({...p,feedbackId,feedbackDay,...(correctionId?{correctionId}:{}),disposition,recordedAt:new Date(state.now).toISOString()})});
   return (await feedbackState(tx,actor,p,true)).result;
  });
 }catch(e){return o.failure(reply,req,e);}});


 // A manager's finite practice cadence is distinct from the approved homework
 // edition and independent of each household-reported daily outcome. It never
 // creates training measurements or substitutes a missed entry.
 async function calendarState(tx:Tx,actor:Actor,p:FeedbackPin,manager:boolean){
  const f=await feedbackState(tx,actor,p,manager),rows=await tx.select().from(items).where(and(eq(items.tenantId,actor.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,calendarKind),sql`${items.data}->>'grantId'=${p.grantId}`)).limit(2);
  if(rows.length>1)throw o.conflict();if(!rows.length)return {f,calendar:null};
  const row=rows[0],d=calendarSchema.safeParse(row.data);if(!d.success||row.deletedAt||!['recorded','withdrawn'].includes(row.status)||row.version!==(row.status==='recorded'?1:2)||row.createdByUserId===f.original.d.recipientId||Object.entries(p).some(([k,v])=>d.data[k as keyof FeedbackPin]!==v))throw o.conflict();
  const dates=calendarDates.parse(JSON.parse(d.data.datesJson));if(new Set(dates).size!==dates.length||dates.some(day=>day<d.data.recordedAt.slice(0,10)||day>=f.g.data.expiresAt.slice(0,10)))throw o.conflict();
  const ack=await tx.select().from(items).where(and(scope(actor.tenantId,calendarAckKind),sql`${items.data}->>'calendarId'=${row.id}`)).limit(2);
  if(ack.length>1||ack[0]&&(ack[0].status!=='recorded'||ack[0].version!==1||ack[0].createdByUserId!==f.original.d.recipientId||ack[0].data.grantId!==p.grantId||ack[0].data.sourceDigest!==p.sourceDigest))throw o.conflict();
  const sessions=dates.map(day=>{const e=f.result.entries.find(e=>e.day===day);return {day,reported:e?.choice??null,review:e?.review?.disposition??null};});
  return {f,calendar:{id:row.id,status:row.status,acknowledged:!!ack.length,sessions,attempted:sessions.filter(x=>x.reported==='practiced').length}};
 }
 for(const manager of [false,true]){
  app.get(path+(manager?'/admin/practice-calendar':'/practice-calendar'),manager?o.manager:o.viewer,async(req,reply)=>{try{const actor=manager?o.managerActor(req):await o.viewerActor(req),p=feedbackPin.parse(req.query);return await db.transaction(async tx=>{await o.lock(tx,actor.tenantId);if(manager)await o.verifyCurrentManager(tx,actor.tenantId,actor.userId);const state=await calendarState(tx,actor,p,manager);return {...p,today:state.f.result.today,expiresAt:state.f.g.data.expiresAt,calendar:state.calendar};});}catch(e){return o.failure(reply,req,e);}});
 }
 app.post(path+'/admin/practice-calendar',o.manager,async(req,reply)=>{try{const actor=o.managerActor(req),{dates,confirmed:_,...p}=calendarCommand.parse(req.body);return await db.transaction(async tx=>{await o.lock(tx,actor.tenantId);await o.verifyCurrentManager(tx,actor.tenantId,actor.userId);const s=await calendarState(tx,actor,p,true);if(s.calendar||new Set(dates).size!==dates.length||dates.some(day=>day<s.f.result.today||day>=s.f.g.data.expiresAt.slice(0,10)||s.f.result.entries.some(e=>e.day===day)))throw o.conflict();await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:calendarKind,title:'Approved finite home practice cadence',status:'recorded',createdByUserId:actor.userId,data:calendarSchema.parse({...p,datesJson:JSON.stringify(dates.slice().sort()),recordedAt:new Date(s.f.now).toISOString()})});return (await calendarState(tx,actor,p,true)).calendar;});}catch(e){return o.failure(reply,req,e);}});
 app.post(path+'/practice-calendar/acknowledge',o.viewer,async(req,reply)=>{try{const actor=await o.viewerActor(req),{calendarId,confirmed:_,...p}=calendarAction.parse(req.body);return await db.transaction(async tx=>{await o.lock(tx,actor.tenantId);const s=await calendarState(tx,actor,p,false);if(!s.calendar||s.calendar.id!==calendarId||s.calendar.status!=='recorded')throw o.missing();if(!s.calendar.acknowledged)await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:calendarAckKind,title:'Household practice cadence acknowledgment',status:'recorded',createdByUserId:actor.userId,data:{calendarId,grantId:p.grantId,sourceDigest:p.sourceDigest,recordedAt:new Date(s.f.now).toISOString()}});return (await calendarState(tx,actor,p,false)).calendar;});}catch(e){return o.failure(reply,req,e);}});
 app.post(path+'/admin/practice-calendar/withdraw',o.manager,async(req,reply)=>{try{const actor=o.managerActor(req),{calendarId,confirmed:_,...p}=calendarAction.parse(req.body);return await db.transaction(async tx=>{await o.lock(tx,actor.tenantId);await o.verifyCurrentManager(tx,actor.tenantId,actor.userId);const s=await calendarState(tx,actor,p,true);if(!s.calendar||s.calendar.id!==calendarId||s.calendar.status!=='recorded')throw o.missing();await tx.update(items).set({status:'withdrawn',version:2,updatedAt:new Date()}).where(and(scope(actor.tenantId,calendarKind),eq(items.id,calendarId),eq(items.version,1)));return (await calendarState(tx,actor,p,true)).calendar;});}catch(e){return o.failure(reply,req,e);}});
 app.get(path+'/admin/practice',o.manager,async(req,reply)=>{
  try{const actor=o.managerActor(req),i=exact.parse(req.query);return await db.transaction(async tx=>{
   await o.lock(tx,actor.tenantId);await o.verifyCurrentManager(tx,actor.tenantId,actor.userId);
   const original=await o.currentOriginal(tx,actor.tenantId,i);return view(tx,actor.tenantId,i,original,true);
  });}catch(e){return o.failure(reply,req,e);}
 });
 app.post(path+'/admin/practice',o.manager,async(req,reply)=>{
  try{const actor=o.managerActor(req),i=command.parse(req.body);return await db.transaction(async tx=>{
   await o.lock(tx,actor.tenantId);await o.verifyCurrentManager(tx,actor.tenantId,actor.userId);
   const original=await o.currentOriginal(tx,actor.tenantId,i),prior=await find(tx,actor.tenantId,i,original);
   if(i.action==='revoke'){
    if(!prior||prior.row.id!==i.grantId||prior.data.sourceDigest!==i.sourceDigest)throw o.missing();
    if(prior.row.status==='active'){
     const revokedAt=new Date(await stamp(tx)).toISOString();
     await tx.update(items).set({status:'revoked',version:2,updatedAt:new Date(revokedAt),data:{...prior.row.data,revokedBy:actor.userId,revokedAt}}).where(eq(items.id,prior.row.id));
    }
    return view(tx,actor.tenantId,i,original,true);
   }
   const s=await source(tx,actor.tenantId,original,i.purpose);
   if(!s||s.sourceDigest!==i.sourceDigest)throw o.conflict();
   if(prior){
    if(prior.row.status!=='active'||prior.data.sourceDigest!==i.sourceDigest||Date.parse(prior.data.expiresAt)<=await stamp(tx))throw o.conflict();
    return view(tx,actor.tenantId,i,original,true);
   }
   const now=await stamp(tx);
   await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:grantKind,status:'active',createdByUserId:actor.userId,
    title:'Private household '+i.purpose+' release',data:{...exactView(i),sourceDigest:s.sourceDigest,recipientId:original.d.recipientId,
     membershipId:original.d.membershipId,accessId:original.d.accessId,issuedAt:new Date(now).toISOString(),expiresAt:new Date(now+duration).toISOString()}});
   return view(tx,actor.tenantId,i,original,true);
  });}catch(e){return o.failure(reply,req,e);}
 });
 app.get(path+'/practice',o.viewer,async(req,reply)=>{
  try{const actor=await o.viewerActor(req),i=exact.parse(req.query);return await db.transaction(async tx=>{
   await o.lock(tx,actor.tenantId);const original=await o.currentOriginal(tx,actor.tenantId,i,actor.userId);return view(tx,actor.tenantId,i,original,false);
  });}catch(e){return o.failure(reply,req,e);}
 });
 app.post(path+'/practice',o.viewer,async(req,reply)=>{
  try{const actor=await o.viewerActor(req),i=ack.parse(req.body);return await db.transaction(async tx=>{
   await o.lock(tx,actor.tenantId);const original=await o.currentOriginal(tx,actor.tenantId,i,actor.userId);
   const g=await find(tx,actor.tenantId,i,original);
   if(!g||g.row.status!=='active'||g.row.id!==i.grantId)throw o.missing();
   const current=await view(tx,actor.tenantId,i,original,false);
   if(current.state!=='released'||g.data.sourceDigest!==i.sourceDigest)throw o.conflict();
   if(g.ownerReceipt)return current;
   const now=await stamp(tx);if(now>=Date.parse(g.data.expiresAt))throw o.missing();
   const recordedAt=new Date(now).toISOString();
   await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:ackKind,status:'recorded',createdByUserId:actor.userId,
    title:'Private household '+i.purpose+' acknowledgment',data:{...exactView(i),grantId:g.row.id,sourceDigest:g.data.sourceDigest,
      membershipId:g.data.membershipId,recordedAt}});
   return view(tx,actor.tenantId,i,original,false);
  });}catch(e){return o.failure(reply,req,e);}
 });
}
