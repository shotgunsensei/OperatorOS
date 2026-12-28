import {createHash} from 'node:crypto';
import type { FastifyInstance,FastifyReply } from 'fastify';
import { and,desc,eq,inArray,isNull,sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db.js';
import { moduleWorkflowItems as items,tenantUsers,users } from '../schema.js';
import { requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess } from '../lib/tenant-auth.js';
import {churchContract} from '../lib/industry/church.js';
import {enforceChurchResourceReservation} from '../lib/industry/church-resource-reservations.js';
import {churchCivilInstants} from '@operatoros/sdk/church-campus-civil';
import {churchResourceWindow} from '@operatoros/sdk/church-resource-window';
import { tenantHasModuleEntitlement } from '../lib/tenant-entitlements.js';
import { churchProducerControl,producerControlKind,producerEvidenceKind,producerField,producerScope,
  type ChurchProducerTx as Tx } from '../lib/industry/church-producer-integrity.js';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/producer-control';
type Actor={tenantId:string;userId:string};
type Row=typeof items.$inferSelect;
const id=z.string().uuid(),version=z.number().int().positive().max(2_147_483_646);
const key=z.object({serviceId:id});
const holdReasons=z.enum(['technical-check','crew-not-ready','safety-check']);
const resumeReasons=z.enum(['checks-complete','crew-ready']);
const clearReasons=z.enum(['manager-verified-safe','operator-unavailable']);
const assignment=z.discriminatedUnion('action',[
  z.object({action:z.literal('assign'),operatorUserId:id,expectedVersion:version.nullable()}).strict(),
  z.object({action:z.literal('release'),expectedVersion:version}).strict(),
  z.object({action:z.literal('clear-hold'),expectedVersion:version,serviceVersion:version,cueId:id,cueVersion:version,
    reason:clearReasons,confirmed:z.literal(true)}).strict(),
]);
const stepKeys={serviceVersion:version,controlVersion:version,requestKey:id};
const step=z.discriminatedUnion('action',[
  z.object({...stepKeys,action:z.literal('acknowledge')}).strict(),
  z.object({...stepKeys,action:z.literal('advance'),cueId:id,cueVersion:version}).strict(),
  z.object({...stepKeys,action:z.literal('skip'),cueId:id,cueVersion:version,
    reason:z.enum(['program-item-cancelled','planned-segment-omitted','duplicate-program-item']),confirmed:z.literal(true)}).strict(),
  z.object({...stepKeys,action:z.literal('reopen'),cueId:id,cueVersion:version,completionReceiptId:id,
    reason:z.enum(['accidental-completion','cue-still-in-progress']),confirmed:z.literal(true)}).strict(),
  z.object({...stepKeys,action:z.literal('hold'),cueId:id,cueVersion:version,reason:holdReasons}).strict(),
  z.object({...stepKeys,action:z.literal('resume'),cueId:id,cueVersion:version,reason:resumeReasons}).strict(),
]);
const auth=(request:unknown):Actor=>{
  const {tenantContext,user}=request as {tenantContext:{tenantId:string};user:{id:string}};
  return {tenantId:tenantContext.tenantId,userId:user.id};
};
const lock=(tx:Tx,id:string)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+id+':'+slug}, 0))`);
class Refusal extends Error {constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'No matching assigned producer service was found.');
const conflict=(message:string)=>new Refusal(409,message);
function fail(reply:FastifyReply,e:unknown) {
  if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
  if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the producer action and exact version fields.'});
  throw e;
}
async function member(tx:Tx,actor:Actor) {
  const [row]=await tx.select({id:tenantUsers.userId}).from(tenantUsers).where(and(eq(tenantUsers.tenantId,actor.tenantId),
    eq(tenantUsers.userId,actor.userId),inArray(tenantUsers.role,['owner','admin','member']))).limit(1);
  if(!row)throw missing();
}
async function service(tx:Tx,actor:Actor,serviceId:string) {
  const [row]=await tx.select().from(items).where(and(...producerScope(actor.tenantId,'service'),eq(items.id,serviceId))).limit(1);
  if(!row)throw missing();
  return row;
}
async function requireControl(tx:Tx,actor:Actor,serviceId:string) {
  const control=await churchProducerControl(tx,actor.tenantId,serviceId);
  if(!control||control.data.operatorUserId!==actor.userId||!['offered','active'].includes(control.status))throw missing();
  return control;
}
const cmp=(a:string,b:string)=>a<b?-1:a>b?1:0;
async function cuesFor(tx:Tx,actor:Actor,serviceId:string) {
  const cues=await tx.select().from(items).where(and(...producerScope(actor.tenantId,'service_cue'),
    eq(producerField('serviceId'),serviceId),inArray(items.status,['waiting','done','skipped']))).limit(1001);
  if(cues.length>1000)throw conflict('The run sheet is too large to verify exact cue order.');
  return cues.sort((a,b)=>cmp(String(a.data.time),String(b.data.time))||cmp(a.title,b.title)||cmp(a.id,b.id));
}
function cue(row:Row|undefined) {
  return row?{id:row.id,title:row.title,version:row.version,time:row.data.time,lead:row.data.owner,instruction:row.data.instruction,...(row.data.durationMinutes?{durationMinutes:Number(row.data.durationMinutes)}:{})}:null;
}
async function evidence(tx:Tx,actor:Actor,serviceId:string,data:Row['data']) {
  const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
    itemType:'industry_v1:'+producerEvidenceKind,title:'Producer control evidence',status:'recorded',data:{serviceId,...data}}).returning();
  return saved;
}
function storedHold(row:Row|undefined|null){
  if(!row||!row.data.heldCueId&&!row.data.heldCueVersion&&!row.data.holdReason&&!row.data.heldByUserId)return null;
  const cueId=id.safeParse(row.data.heldCueId),cueVersion=version.safeParse(row.data.heldCueVersion),
    reason=holdReasons.safeParse(row.data.holdReason),actor=id.safeParse(row.data.heldByUserId);
  if(!cueId.success||!cueVersion.success||!reason.success||!actor.success)throw conflict('The stored hold needs manager review.');
  return {cueId:cueId.data,cueVersion:cueVersion.data,reason:reason.data,actorId:actor.data};
}
const holdView=(held:ReturnType<typeof storedHold>)=>held?{cueId:held.cueId,cueVersion:held.cueVersion,reason:held.reason}:null;
const clearData=(data:Row['data'])=>({...data,heldCueId:null,heldCueVersion:null,holdReason:null,heldByUserId:null,holdReceiptId:null});
async function activeHoldReceipt(tx:Tx,actor:Actor,serviceId:string,control:Row,held:ReturnType<typeof storedHold>,current:Row|undefined){
  const pin=id.safeParse(control.data.holdReceiptId);
  if(control.status!=='active'||!held||!pin.success||!current||current.id!==held.cueId||current.version!==held.cueVersion)return null;
  const [saved]=await tx.select().from(items).where(and(...producerScope(actor.tenantId,producerEvidenceKind),
    eq(producerField('serviceId'),serviceId),eq(items.id,pin.data),eq(items.createdByUserId,held.actorId),eq(items.status,'recorded'))).limit(1);
  const recordedVersion=version.safeParse(saved?.data.resultVersion);
  if(!saved||saved.data.action!=='hold'||saved.data.cueId!==held.cueId||saved.data.cueVersion!==held.cueVersion||
    saved.data.reason!==held.reason||!recordedVersion.success||recordedVersion.data>control.version)return null;
  return {id:saved.id,recordedAt:saved.createdAt.toISOString()};
}
async function exactCue(tx:Tx,actor:Actor,serviceId:string,command:{cueId:string;cueVersion:number}){
  const current=(await cuesFor(tx,actor,serviceId)).find(row=>row.status==='waiting');
  if(!current||current.id!==command.cueId||current.version!==command.cueVersion)
    throw conflict('The current cue changed. Reload before continuing; only the first unfinished cue is actionable.');
  return current;
}

const planLine=z.object({id,version,time:z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),durationMinutes:z.number().int().min(1).max(180)}).strict();
const planCommand=z.object({...stepKeys,sheetDigest:z.string().regex(/^[a-f0-9]{64}$/),entries:z.array(planLine).min(1).max(60).refine(v=>new Set(v.map(e=>e.id)).size===v.length),confirmed:z.literal(true)}).strict();
const receiptLine=planLine.extend({priorTime:z.string(),priorDurationMinutes:z.number().int().nullable(),resultVersion:version,title:z.string()}).strict();
const planReceipt=z.object({serviceId:id,serviceVersion:version,controlVersion:version,resultControlVersion:version,requestKey:id,sheetDigest:z.string().regex(/^[a-f0-9]{64}$/),membershipId:id,actorId:id,controlEra:z.number().int().positive(),entries:z.array(receiptLine).min(1).max(60)}).strict();
const sha=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
function minute(time:unknown){if(typeof time!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(time))throw conflict('A stored cue time requires coordinator review.');const [h,m]=time.split(':').map(Number);return h*60+m;}
function duration(row:Row){const d=row.data.durationMinutes;if(d===undefined||d===null||d==='')return null;if(typeof d!=='string'||!/^([1-9]\d{0,2})$/.test(d)||Number(d)>180)throw conflict('A stored cue duration requires coordinator review.');return Number(d);}
async function planMembership(tx:Tx,actor:Actor){const rows=await tx.select({id:tenantUsers.id}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(eq(tenantUsers.tenantId,actor.tenantId),eq(tenantUsers.userId,actor.userId),inArray(tenantUsers.role,['owner','admin','member']),eq(users.status,'active'),isNull(users.deletedAt))).limit(2).for('share');if(rows.length!==1)throw missing();return rows[0].id;}
async function sheet(tx:Tx,actor:Actor,serviceId:string){
 const control=await requireControl(tx,actor,serviceId),planned=await service(tx,actor,serviceId);
 if(planned.status!=='planned'||control.status!=='active')throw missing();if(storedHold(control))throw conflict('A current hold must be cleared using the existing exact hold process before retiming the remaining run sheet.');
 const cues=await cuesFor(tx,actor,serviceId),waiting=cues.filter(c=>c.status==='waiting'),done=cues.filter(c=>c.status==='done');
 if(!waiting.length||waiting.length>60)throw conflict('Live retiming supports 1 to 60 unfinished cues. Contact the coordinator for a larger or complete sheet.');
 const earliest=cues.filter(c=>c.status!=='waiting').reduce((n,c)=>Math.max(n,minute(c.data.time)+(duration(c)??0)),0);
 const facts={tenantId:actor.tenantId,actorId:actor.userId,serviceId,serviceTitle:planned.title,serviceVersion:planned.version,controlVersion:control.version,
  earliestMinute:earliest,completed:done.length,...(cues.some(c=>c.status==='skipped')?{skipped:cues.filter(c=>c.status==='skipped').length}:{}),entries:waiting.map(c=>({id:c.id,version:c.version,title:c.title,time:String(c.data.time),durationMinutes:duration(c),lead:String(c.data.owner)}))};
 const sheetDigest=sha([facts,control.data.controlEra,cues.map(c=>[c.id,c.version,c.status,c.title,c.data])]);return {control,planned,cues,waiting,facts,sheetDigest};
}
function receiptView(row:Row){const d=planReceipt.parse(JSON.parse(String(row.data.plan)));return {id:row.id,recordedAt:row.createdAt.toISOString(),...d};}
async function savedPlan(tx:Tx,actor:Actor,serviceId:string,requestKey:string,membershipId:string,control:Row){
 const rows=await tx.select().from(items).where(and(...producerScope(actor.tenantId,producerEvidenceKind),eq(producerField('serviceId'),serviceId),eq(items.createdByUserId,actor.userId),eq(producerField('requestKey'),requestKey))).limit(2);
 if(rows.length>1)throw conflict('The producer request reference is ambiguous.');if(!rows.length)return null;
 if(rows[0].data.action!=='retime-plan'||rows[0].data.controlEra!==control.data.controlEra)throw conflict('This request belongs to a different or superseded producer action.');
 const v=receiptView(rows[0]);if(v.membershipId!==membershipId||v.actorId!==actor.userId||v.controlEra!==control.data.controlEra)throw missing();return v;
}
const cueResourceKind='church_producer_cue_resource',cueResourceLog='church_producer_cue_resource_evidence';
const pinCommand=z.discriminatedUnion('action',[
 z.object({action:z.literal('pin'),serviceVersion:version,cueId:id,cueVersion:version,reservationId:id,reservationVersion:version,resourceId:id,resourceVersion:version,priorId:id.nullable(),priorVersion:version.nullable(),requestKey:id,confirmed:z.literal(true)}).strict(),
 z.object({action:z.literal('withdraw'),serviceVersion:version,cueId:id,cueVersion:version,priorId:id,priorVersion:version,requestKey:id,confirmed:z.literal(true)}).strict()
]);
const ackResource=z.object({serviceVersion:version,controlVersion:version,cueId:id,cueVersion:version,bindingId:id,bindingVersion:version,requestKey:id,confirmed:z.literal(true)}).strict();
async function pinRow(tx:Tx,a:Actor,k:string,key:string){return (await tx.select().from(items).where(and(...producerScope(a.tenantId,k),eq(items.id,key))).limit(1))[0];}
async function currentPin(tx:Tx,a:Actor,serviceId:string,cueId:string){
 const rows=await tx.select().from(items).where(and(...producerScope(a.tenantId,cueResourceKind),eq(producerField('serviceId'),serviceId),sql`${items.data}->>'cueId'=${cueId}`,eq(items.status,'active'))).limit(2);
 if(rows.length>1)throw conflict('Cue resource requirements are ambiguous; manager review is required.');return rows[0];
}
async function resourceProof(tx:Tx,a:Actor,planned:Row,requirement:Row['data']){
 const hold=await pinRow(tx,a,'resource_reservation',String(requirement.reservationId)),resource=await pinRow(tx,a,'church_resource',String(requirement.resourceId));
 if(!hold||!resource||hold.status!=='approved'||resource.status!=='active'||hold.version!==Number(requirement.reservationVersion)||resource.version!==Number(requirement.resourceVersion)||hold.data.resourceId!==resource.id||hold.data.serviceId!==planned.id||Number(hold.data.serviceVersion)!==planned.version||planned.status!=='planned'||!planned.data.recurringCampusId)
  throw conflict('The exact approved service resource changed. Ask a manager to review the pin.');
 await enforceChurchResourceReservation({tx,tenantId:a.tenantId,slug,kind:'resource_reservation',next:{status:'approved',data:hold.data},current:{id:hold.id,status:hold.status,data:hold.data},canManage:true,badState:()=>conflict('The exact approved service resource is no longer verified.'),notFound:()=>conflict('The exact approved service resource is no longer available.'),managerRequired:missing});
 return {resource,hold};
}
function checkCueResourceWindow(planned:Row,cueRow:Row,resource:Row,hold:Row){
 const zone=resource.data.campusTimeZone;if(typeof zone!=='string')throw conflict('The cue resource has no verified campus clock.');
 const cueStarts=churchCivilInstants(String(planned.data.date),String(cueRow.data.time),zone),window=churchResourceWindow(hold.data,zone),minutes=Number(cueRow.data.durationMinutes||0);
 if(cueStarts.length!==1||!Number.isInteger(minutes)||minutes<0||minutes>180||cueStarts[0]<window.useStart||cueStarts[0]>=window.useEnd||cueStarts[0]+minutes*60000>window.useEnd)throw conflict('The exact cue falls outside the approved resource use window.');
}
async function readyPin(tx:Tx,a:Actor,planned:Row,cueRow:Row,pin:Row){
 if(pin.data.cueId!==cueRow.id||Number(pin.data.cueVersion)!==cueRow.version||Number(pin.data.serviceVersion)!==planned.version)throw conflict('The cue or service revision changed. Ask the manager to re-pin the exact resource.');
 const result=await resourceProof(tx,a,planned,pin.data);checkCueResourceWindow(planned,cueRow,result.resource,result.hold);return result;
}
async function acknowledgedPin(tx:Tx,a:Actor,serviceId:string,pin:Row,control:Row,membershipId:string){
 const rows=await tx.select({id:items.id}).from(items).where(and(...producerScope(a.tenantId,cueResourceLog),eq(producerField('serviceId'),serviceId),eq(items.status,'recorded'),eq(items.createdByUserId,a.userId),
  sql`${items.data}->>'action'='ack-resource'`,sql`${items.data}->>'bindingId'=${pin.id}`,sql`${items.data}->>'bindingVersion'=${String(pin.version)}`,sql`${items.data}->>'controlEra'=${String(control.data.controlEra)}`,sql`${items.data}->>'membershipId'=${membershipId}`)).limit(1);
 return rows[0]?.id??null;
}
async function resourceLog(tx:Tx,a:Actor,serviceId:string,data:Row['data']){
 const [saved]=await tx.insert(items).values({tenantId:a.tenantId,createdByUserId:a.userId,moduleSlug:slug,itemType:'industry_v1:'+cueResourceLog,title:'Producer cue resource evidence',status:'recorded',data:{serviceId,...data}}).returning();
 return saved;
}
async function priorResourceLog(tx:Tx,a:Actor,serviceId:string,requestKey:string){
 const rows=await tx.select().from(items).where(and(...producerScope(a.tenantId,cueResourceLog),eq(producerField('serviceId'),serviceId),eq(items.createdByUserId,a.userId),eq(producerField('requestKey'),requestKey),eq(items.status,'recorded'))).limit(2);
 if(rows.length>1)throw conflict('Ambiguous resource receipt; review before retrying.');return rows[0];
}
const pinView=(r:Row)=>({id:r.id,version:r.version,cueId:String(r.data.cueId),cueVersion:Number(r.data.cueVersion),serviceVersion:Number(r.data.serviceVersion),reservationId:String(r.data.reservationId),reservationVersion:Number(r.data.reservationVersion),resourceId:String(r.data.resourceId),resourceVersion:Number(r.data.resourceVersion),resource:String(r.data.resourceLabel),status:r.status});
// Correct only the immediately preceding exact advance by the still-active
// producer. This is a run-sheet correction, never a physical replay command.
async function reversibleAdvance(tx:Tx,actor:Actor,planned:Row,control:Row,cues:Row[]){
 if(control.status!=='active'||storedHold(control))return null;
 const originals=await tx.select().from(items).where(and(...producerScope(actor.tenantId,producerEvidenceKind),
  eq(producerField('serviceId'),planned.id),eq(items.status,'recorded'),eq(items.createdByUserId,actor.userId),
  sql`${items.data}->>'resultVersion'=${String(control.version)}`)).limit(2);
 if(originals.length!==1)return null;
 const original=originals[0];
 if(original.data.action!=='advance'||original.data.controlEra!==control.data.controlEra||original.data.serviceVersion!==planned.version||
  original.data.operatorUserId!==actor.userId||original.data.cueToStatus!=='done')return null;
 const index=cues.findIndex(row=>row.id===original.data.cueId),row=cues[index];
 if(!row||row.status!=='done'||row.version!==original.data.cueResultVersion||
  !cues.slice(0,index).every(c=>['done','skipped'].includes(c.status))||!cues.slice(index+1).every(c=>c.status==='waiting')||
  await currentPin(tx,actor,planned.id,row.id))return null;
 return {row,original};
}
/** Exact private controller snapshot. A stable token covers control era, service
 * revision, actual cue states and current resource binding. No provider call. */
async function producerView(tx:Tx,actor:Actor,serviceId:string){
 const control=await requireControl(tx,actor,serviceId),planned=await service(tx,actor,serviceId);
 if(planned.status!=='planned')throw missing();
 const held=storedHold(control),cues=await cuesFor(tx,actor,serviceId),waiting=cues.filter(r=>r.status==='waiting');
 const correction=await reversibleAdvance(tx,actor,planned,control,cues);
 const pin=waiting[0]&&control.status==='active'?await currentPin(tx,actor,serviceId,waiting[0].id):null;
 const facts={service:{id:planned.id,title:planned.title,version:planned.version,date:planned.data.date,time:planned.data.time},
  ...(control.status==='active'&&waiting[0]&&!held&&!pin?{canSkip:true}:{}),
  ...(correction?{reopen:{cueId:correction.row.id,cueVersion:correction.row.version,title:correction.row.title,completionReceiptId:correction.original.id}}:{}),
  control:{status:control.status,version:control.version,hold:holdView(held),holdReceipt:await activeHoldReceipt(tx,actor,serviceId,control,held,waiting[0])},
  complete:cues.filter(r=>r.status==='done').length,total:cues.length,
  ...(cues.some(r=>r.status==='skipped')?{skipped:cues.filter(r=>r.status==='skipped').length}:{}),
  current:control.status==='active'?cue(waiting[0]):null,next:control.status==='active'?cue(waiting[1]):null};
 return {...facts,syncToken:sha([actor.tenantId,actor.userId,control.data.controlEra,facts,
  cues.map(r=>[r.id,r.version,r.status]),pin?[pin.id,pin.version]:null])};
}
export async function registerChurchProducerRoutes(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean) {
  const gate=async(request:unknown,reply:FastifyReply)=>{
    const {authSession}=request as {authSession?:{sessionType:string;moduleId?:string}};
    if(authSession?.sessionType==='module'&&authSession.moduleId!==slug)
      return reply.code(403).send({error:'This session is bound to a different module.'});
    if(!await tenantHasModuleEntitlement(auth(request).tenantId,slug))
      return reply.code(404).send({error:'Organization producer workspace is unavailable.'});
  };
  const opts={onRequest:async (_:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,gate],bodyLimit:4096};
  const managers={...opts,preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess]};
  function managerOnly(request:unknown) {if(!hasManagerAccess(request))throw missing();}

  app.get(base+'/manager/:serviceId',managers,async(request,reply)=>{
    try {
      managerOnly(request);
      const actor=auth(request),{serviceId}=key.parse(request.params);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);const planned=await service(tx,actor,serviceId);
        const current=await churchProducerControl(tx,actor.tenantId,serviceId);
        const logs=await tx.select().from(items).where(and(...producerScope(actor.tenantId,producerEvidenceKind),
          eq(producerField('serviceId'),serviceId))).orderBy(desc(sql`(${items.data} ->> 'resultVersion')::integer`),desc(items.id)).limit(200);
        const held=storedHold(current),heldView=holdView(held);
        return {control:current?{status:current.status,version:current.version,operatorUserId:current.data.operatorUserId,
            hold:heldView,serviceVersion:planned.version,
            mayClearHold:!!held&&held.actorId!==actor.userId}:null,
          history:logs.map(row=>({id:row.id,action:row.data.action,actorId:row.createdByUserId,operatorUserId:row.data.operatorUserId,
            previousOperatorUserId:row.data.previousOperatorUserId,cueTitle:row.data.cueTitle,reason:row.data.reason??null,controlVersion:row.data.resultVersion,at:row.createdAt,...(row.data.action==='retime-plan'?{planChanges:receiptView(row).entries.map(e=>({title:e.title,priorTime:e.priorTime,priorDurationMinutes:e.priorDurationMinutes,time:e.time,durationMinutes:e.durationMinutes,resultVersion:e.resultVersion}))}:{})}))};
      });
    }catch(e){return fail(reply,e);}
  });
  app.post(base+'/manager/:serviceId',managers,async(request,reply)=>{
    try {
      managerOnly(request);
      const actor=auth(request),{serviceId}=key.parse(request.params),input=assignment.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const planned=await service(tx,actor,serviceId);
        if(planned.status!=='planned'&&input.action!=='clear-hold')throw conflict('Only a planned service can assign or release producer control.');
        const current=await churchProducerControl(tx,actor.tenantId,serviceId);
        if((current?.version??null)!==input.expectedVersion)throw conflict('Producer control changed. Reload before assigning or releasing it.');
        const hold=storedHold(current);
        if(input.action==='clear-hold'){
          const {tenantContext}=request as unknown as {tenantContext:{membershipRole:string|null;viaPlatformRole:boolean}};
          if(tenantContext.viaPlatformRole||!['owner','admin','member'].includes(tenantContext.membershipRole??''))throw missing();
          if(!current||!hold||planned.version!==input.serviceVersion||
            hold.cueId!==input.cueId||hold.cueVersion!==input.cueVersion)throw conflict('The exact held cue or service changed.');
          if(hold.actorId===actor.userId)throw conflict('A different authorized manager must review this hold.');
          if(hold.reason==='safety-check'&&input.reason!=='manager-verified-safe')
            throw conflict('A safety hold requires explicit independent verification. Operator absence cannot clear it.');
          const held=await exactCue(tx,actor,serviceId,input);
          const [saved]=await tx.update(items).set({data:clearData(current.data),version:current.version+1,updatedAt:new Date()})
            .where(eq(items.id,current.id)).returning();
          await evidence(tx,actor,serviceId,{action:input.action,reason:input.reason,priorHoldReason:hold.reason,
            operatorUserId:current.data.operatorUserId??null,cueId:held.id,cueTitle:held.title,cueVersion:held.version,resultVersion:saved.version});
          return {control:{status:saved.status,version:saved.version,operatorUserId:saved.data.operatorUserId,hold:null}};
        }
        if(hold&&input.action==='release')throw conflict('Clear the exact hold before releasing this desk to normal editing.');
        if(input.action==='release'&&(!current||current.status==='released'))throw conflict('There is no active or offered producer to release.');
        if(input.action==='assign') {
          await member(tx,{...actor,userId:input.operatorUserId});
          if(current?.status!=='released'&&current?.data.operatorUserId===input.operatorUserId)
            throw conflict('This exact account already holds the open handoff.');
        }
        const operatorUserId=input.action==='assign'?input.operatorUserId:null;
        const status=input.action==='assign'?'offered':'released';
        const data={...current?.data,serviceId,operatorUserId,controlEra:(Number(current?.data.controlEra??0)+1)};
        let saved:Row;
        if(current) {
          [saved]=await tx.update(items).set({status,data,version:current.version+1,updatedAt:new Date()}).where(eq(items.id,current.id)).returning();
        } else {
          [saved]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
            itemType:'industry_v1:'+producerControlKind,title:'Named producer control',status,data}).returning();
        }
        await evidence(tx,actor,serviceId,{action:input.action,operatorUserId,previousOperatorUserId:current?.data.operatorUserId??null,
          resultVersion:saved.version});
        return {control:{status:saved.status,version:saved.version,operatorUserId:saved.data.operatorUserId}};
      });
    }catch(e){return fail(reply,e);}
  });

  app.get(base+'/mine',opts,async(request,reply)=>{
    try{
      const actor=auth(request);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await member(tx,actor);
        const assigned=tx.select({id:producerField('serviceId')}).from(items).where(and(...producerScope(actor.tenantId,producerControlKind),
          eq(producerField('operatorUserId'),actor.userId),inArray(items.status,['offered','active'])));
        const rows=await tx.select().from(items).where(and(...producerScope(actor.tenantId,'service'),eq(items.status,'planned'),
          sql`${items.id} in (${assigned})`)).limit(201);
        if(rows.length>200)throw conflict('Too many assigned producer services to load.');
        return {services:rows.map(row=>({id:row.id,title:row.title,date:row.data.date,time:row.data.time}))
          .sort((a,b)=>cmp(String(a.date),String(b.date))||cmp(String(a.time),String(b.time)))};
      });
    }catch(e){return fail(reply,e);}
  });

  app.get(base+'/mine/:serviceId',opts,async(request,reply)=>{
    try{
      const actor=auth(request),{serviceId}=key.parse(request.params);
      return await db.transaction(async tx=>{await lock(tx,actor.tenantId);await member(tx,actor);return producerView(tx,actor,serviceId);});
    }catch(e){return fail(reply,e);}
  });
  app.get(base+'/mine/:serviceId/control-sync',opts,async(request,reply)=>{
    try{
      const actor=auth(request),{serviceId}=key.parse(request.params),{syncToken}=z.object({syncToken:z.string().regex(/^[a-f0-9]{64}$/)}).strict().parse(request.query);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await member(tx,actor);
        const snapshot=await producerView(tx,actor,serviceId);
        if(snapshot.control.status!=='active')throw missing();
        const facts={serviceId,serviceRevision:snapshot.service.version,controlRevision:snapshot.control.version,syncToken:snapshot.syncToken,
          verifiedAt:new Date().toISOString()};
        return snapshot.syncToken===syncToken?{...facts,unchanged:true}:{...facts,unchanged:false,view:snapshot};
      });
    }catch(e){return fail(reply,e);}
  });

  app.get(base+'/mine/:serviceId/monitor',opts,async(request,reply)=>{
    try {
      const actor=auth(request),{serviceId}=key.parse(request.params);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await member(tx,actor);
        const control=await requireControl(tx,actor,serviceId);
        if(control.status!=='active')throw missing();
        const planned=await service(tx,actor,serviceId);
        if(planned.status!=='planned')throw missing();
        const [current,next]= (await cuesFor(tx,actor,serviceId)).filter(row=>row.status==='waiting');
        if(!current)throw missing();
        const held=storedHold(control);
        if(held&&(held.cueId!==current.id||held.cueVersion!==current.version))
          throw conflict('The exact current cue or hold could not be verified.');
        const pause=held?await activeHoldReceipt(tx,actor,serviceId,control,held,current):null;
        const minimal=(row:Row)=>({id:row.id,revision:row.version,title:row.title});
        // No planned firing time, notes, owner, receipt ID, instructions, or public token.
        return {serviceId,serviceRevision:planned.version,controlRevision:control.version,verifiedAt:new Date().toISOString(),
          current:minimal(current),next:next?minimal(next):null,held:!!held,
          ...(held&&pause?{hold:{cueId:held.cueId,cueRevision:held.cueVersion,reason:held.reason,recordedAt:pause.recordedAt}}:{})};
      });
    }catch(e){return fail(reply,e);}
  });

  // Live retiming is an actual native cue mutation, scoped to the acknowledged producer. It updates all reviewed unfinished durations/order atomically and advances the control revision; no playback or completion is inferred.
  const planOpts={...opts,bodyLimit:16384};
  function signedPlanActor(request:unknown){const r=request as {authTokenFingerprint?:string;tenantContext:{viaPlatformRole?:boolean;status:string}};if(!r.authTokenFingerprint||r.tenantContext.viaPlatformRole||r.tenantContext.status!=='active')throw missing();return auth(request);}
  app.get(base+'/mine/:serviceId/plan',planOpts,async(request,reply)=>{try{const actor=signedPlanActor(request),{serviceId}=key.parse(request.params);return await db.transaction(async tx=>{await lock(tx,actor.tenantId);await planMembership(tx,actor);const v=await sheet(tx,actor,serviceId);return {...v.facts,sheetDigest:v.sheetDigest};});}catch(e){return fail(reply,e);}});
  app.post(base+'/mine/:serviceId/plan',planOpts,async(request,reply)=>{try{const actor=signedPlanActor(request),{serviceId}=key.parse(request.params),input=planCommand.parse(request.body);return await db.transaction(async tx=>{await lock(tx,actor.tenantId);const membershipId=await planMembership(tx,actor),control=await requireControl(tx,actor,serviceId);if(control.status!=='active')throw missing();
   const prior=await savedPlan(tx,actor,serviceId,input.requestKey,membershipId,control);
   if(prior){if(prior.serviceVersion!==input.serviceVersion||prior.controlVersion!==input.controlVersion||prior.sheetDigest!==input.sheetDigest||sha(prior.entries.map(e=>({id:e.id,version:e.version,time:e.time,durationMinutes:e.durationMinutes})))!==sha(input.entries))throw conflict('The saved plan belongs to another exact request.');return {receipt:prior};}
   const v=await sheet(tx,actor,serviceId);if(v.control.version!==input.controlVersion||v.planned.version!==input.serviceVersion||v.sheetDigest!==input.sheetDigest||input.entries.length!==v.waiting.length||input.entries.some(e=>!v.waiting.some(row=>row.id===e.id&&row.version===e.version)))throw conflict('The exact remaining plan changed. Refresh before editing from this device.');
   const ordered=[...input.entries].sort((a,b)=>minute(a.time)-minute(b.time));let end=v.facts.earliestMinute;
   for(const e of ordered){const start=minute(e.time);if(start<end||start+e.durationMinutes>1440)throw conflict('Use non-overlapping planned times and positive durations after completed cues on the same civil day. Midnight rollover is not inferred.');end=start+e.durationMinutes;}
   if(input.entries.every(e=>{const row=v.waiting.find(c=>c.id===e.id)!;return row.data.time===e.time&&duration(row)===e.durationMinutes;}))throw conflict('No timing or duration changed.');
   const receiptEntries=[];
   for(const entry of input.entries){const row=v.waiting.find(c=>c.id===entry.id)!;const changed=row.data.time!==entry.time||duration(row)!==entry.durationMinutes;const resultVersion=row.version+Number(changed);
    if(changed){const data=churchContract.service_cue.parse({...row.data,time:entry.time,durationMinutes:String(entry.durationMinutes)});const [saved]=await tx.update(items).set({data,version:resultVersion,updatedAt:new Date()}).where(and(...producerScope(actor.tenantId,'service_cue'),eq(items.id,row.id),eq(items.status,'waiting'),eq(items.version,row.version))).returning({id:items.id});if(!saved)throw conflict('A cue changed. No planned changes were saved.');}
    receiptEntries.push({...entry,priorTime:String(row.data.time),priorDurationMinutes:duration(row),resultVersion,title:row.title});
   }
   const resultControlVersion=control.version+1;const [updated]=await tx.update(items).set({version:resultControlVersion,updatedAt:new Date()}).where(and(eq(items.id,control.id),eq(items.version,control.version),eq(items.status,'active'))).returning({id:items.id});if(!updated)throw conflict('Producer control changed.');
   const fact=planReceipt.parse({serviceId,serviceVersion:input.serviceVersion,controlVersion:input.controlVersion,resultControlVersion,requestKey:input.requestKey,sheetDigest:input.sheetDigest,membershipId,actorId:actor.userId,controlEra:control.data.controlEra,entries:receiptEntries});
   const saved=await evidence(tx,actor,serviceId,{action:'retime-plan',requestKey:input.requestKey,operatorUserId:actor.userId,controlEra:control.data.controlEra,resultVersion:resultControlVersion,plan:JSON.stringify(fact)});return {receipt:receiptView(saved)};
  });}catch(e){return fail(reply,e);}});
  app.get(base+'/mine/:serviceId/plan/receipt/:requestKey',planOpts,async(request,reply)=>{try{const actor=signedPlanActor(request),{serviceId,requestKey}=key.extend({requestKey:id}).parse(request.params);return await db.transaction(async tx=>{await lock(tx,actor.tenantId);const membershipId=await planMembership(tx,actor),control=await requireControl(tx,actor,serviceId);if(control.status!=='active')throw missing();const saved=await savedPlan(tx,actor,serviceId,requestKey,membershipId,control);if(!saved)throw missing();return {receipt:saved};});}catch(e){return fail(reply,e);}});

  // Explicitly loaded resource references are restricted to the manager or current active named producer.
  app.get(base+'/manager/:serviceId/resources',managers,async(req,reply)=>{try{
    managerOnly(req);const a=signedPlanActor(req),{serviceId}=key.parse(req.params);
    return await db.transaction(async tx=>{await lock(tx,a.tenantId);await planMembership(tx,a);const planned=await service(tx,a,serviceId);
      const cues=(await cuesFor(tx,a,serviceId)).filter(c=>c.status==='waiting');
      const pins=await tx.select().from(items).where(and(...producerScope(a.tenantId,cueResourceKind),eq(producerField('serviceId'),serviceId))).orderBy(desc(items.createdAt),desc(items.id)).limit(201);
      if(pins.length>200)throw conflict('Too many resource bindings to review safely.');
      const holds=await tx.select().from(items).where(and(...producerScope(a.tenantId,'resource_reservation'),eq(producerField('serviceId'),serviceId),eq(items.status,'approved'))).limit(101);
      if(holds.length>100)throw conflict('Too many approved resource reservations to review safely.');
      const choices=[];for(const hold of holds){const resource=await pinRow(tx,a,'church_resource',String(hold.data.resourceId));if(!resource)continue;
        const ref={reservationId:hold.id,reservationVersion:hold.version,resourceId:resource.id,resourceVersion:resource.version};
        try{await resourceProof(tx,a,planned,ref);choices.push({...ref,resource:resource.title});}catch{/* unverified choice is withheld */}
      }
      const bindings=[];for(const pin of pins){const c=cues.find(x=>x.id===pin.data.cueId);let current=false;if(c&&pin.status==='active')try{await readyPin(tx,a,planned,c,pin);current=true;}catch{/* stale */}
        bindings.push({...pinView(pin),current,cue:c?.title??String(pin.data.cueLabel)});}
      return {serviceId,serviceVersion:planned.version,cues:cues.map(c=>({id:c.id,version:c.version,title:c.title})),choices,bindings};
    });
  }catch(e){return fail(reply,e);}});
  app.post(base+'/manager/:serviceId/resources',managers,async(req,reply)=>{try{
    managerOnly(req);const a=signedPlanActor(req),{serviceId}=key.parse(req.params),input=pinCommand.parse(req.body);
    return await db.transaction(async tx=>{await lock(tx,a.tenantId);const membershipId=await planMembership(tx,a),planned=await service(tx,a,serviceId);
      const commandHash=sha(input),prior=await priorResourceLog(tx,a,serviceId,input.requestKey);
      if(prior){if(prior.data.commandHash!==commandHash||prior.data.membershipId!==membershipId)throw conflict('The resource request belongs to a different exact command.');return {receiptId:prior.id,action:input.action,bindingId:prior.data.bindingId};}
      if(planned.status!=='planned'||planned.version!==input.serviceVersion)throw conflict('Service changed; reload the resource desk.');
      const c=await pinRow(tx,a,'service_cue',input.cueId);
      if(!c||c.data.serviceId!==serviceId||c.status!=='waiting'||c.version!==input.cueVersion)throw conflict('Choose the current unfinished cue version.');
      const active=await currentPin(tx,a,serviceId,c.id);
      if((active?.id??null)!==input.priorId||(active?.version??null)!==input.priorVersion)throw conflict('The current cue resource changed; review again.');
      let bindingId=active?.id??null;
      if(input.action==='pin'){
        const {resource,hold}=await resourceProof(tx,a,planned,input);checkCueResourceWindow(planned,c,resource,hold);
        if(active&&active.data.reservationId===hold.id&&active.data.reservationVersion===hold.version&&active.data.resourceVersion===resource.version&&active.data.cueVersion===c.version&&active.data.serviceVersion===planned.version)throw conflict('This exact resource is already pinned.');
        if(active)await tx.update(items).set({status:'replaced',version:active.version+1,updatedAt:new Date()}).where(eq(items.id,active.id));
        const [created]=await tx.insert(items).values({tenantId:a.tenantId,createdByUserId:a.userId,moduleSlug:slug,itemType:'industry_v1:'+cueResourceKind,title:'Pinned cue resource',status:'active',data:{serviceId,serviceVersion:planned.version,cueId:c.id,cueVersion:c.version,cueLabel:c.title,reservationId:hold.id,reservationVersion:hold.version,resourceId:resource.id,resourceVersion:resource.version,resourceLabel:resource.title}}).returning();
        bindingId=created.id;
      }else{
        if(!active)throw conflict('No active pin to withdraw.');
        await tx.update(items).set({status:'withdrawn',version:active.version+1,updatedAt:new Date()}).where(eq(items.id,active.id));
      }
      const receipt=await resourceLog(tx,a,serviceId,{requestKey:input.requestKey,commandHash,membershipId,action:input.action,bindingId,previousBindingId:active?.id??null,cueId:c.id,cueVersion:c.version});
      return {receiptId:receipt.id,action:input.action,bindingId};
    });
  }catch(e){return fail(reply,e);}});
  app.get(base+'/mine/:serviceId/resources',planOpts,async(req,reply)=>{try{const a=signedPlanActor(req),{serviceId}=key.parse(req.params);return await db.transaction(async tx=>{
    await lock(tx,a.tenantId);const membershipId=await planMembership(tx,a),control=await requireControl(tx,a,serviceId),planned=await service(tx,a,serviceId);
    if(control.status!=='active'||planned.status!=='planned')throw missing();
    const c=(await cuesFor(tx,a,serviceId)).find(row=>row.status==='waiting');
    const pin=c?await currentPin(tx,a,serviceId,c.id):null;
    let binding=null;if(c&&pin){let current=false;try{await readyPin(tx,a,planned,c,pin);current=true;}catch{/* stale pin is displayed but cannot be acknowledged */}
      binding={...pinView(pin),current,acknowledgement:current?await acknowledgedPin(tx,a,serviceId,pin,control,membershipId):null};}
    return {serviceId,serviceVersion:planned.version,controlVersion:control.version,cue:c?{id:c.id,version:c.version,title:c.title}:null,binding};
  });}catch(e){return fail(reply,e);}});
  app.post(base+'/mine/:serviceId/resources',planOpts,async(req,reply)=>{try{const a=signedPlanActor(req),{serviceId}=key.parse(req.params),input=ackResource.parse(req.body);return await db.transaction(async tx=>{
    await lock(tx,a.tenantId);const membershipId=await planMembership(tx,a),control=await requireControl(tx,a,serviceId),planned=await service(tx,a,serviceId);
    if(control.status!=='active'||planned.status!=='planned'||planned.version!==input.serviceVersion||control.version!==input.controlVersion)throw conflict('Producer or service changed; review the resource again.');
    const c=await exactCue(tx,a,serviceId,input),pin=await currentPin(tx,a,serviceId,c.id);
    if(!pin||pin.id!==input.bindingId||pin.version!==input.bindingVersion)throw conflict('The exact cue resource changed.');
    await readyPin(tx,a,planned,c,pin);
    const commandHash=sha(input),prior=await priorResourceLog(tx,a,serviceId,input.requestKey);
    if(prior){if(prior.data.commandHash!==commandHash||prior.data.membershipId!==membershipId||prior.data.controlEra!==control.data.controlEra)throw conflict('The resource acknowledgement reference changed.');return {receiptId:prior.id,bindingId:pin.id,bindingVersion:pin.version};}
    const known=await acknowledgedPin(tx,a,serviceId,pin,control,membershipId);if(known)return {receiptId:known,bindingId:pin.id,bindingVersion:pin.version};
    const saved=await resourceLog(tx,a,serviceId,{requestKey:input.requestKey,commandHash,membershipId,action:'ack-resource',bindingId:pin.id,bindingVersion:pin.version,controlEra:control.data.controlEra??null,cueId:c.id,cueVersion:c.version});
    return {receiptId:saved.id,bindingId:pin.id,bindingVersion:pin.version};
  });}catch(e){return fail(reply,e);}});

  app.post(base+'/mine/:serviceId',opts,async(request,reply)=>{
    try {
      const actor=auth(request),{serviceId}=key.parse(request.params),input=step.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await member(tx,actor);
        const control=await requireControl(tx,actor,serviceId);
        const planned=await service(tx,actor,serviceId);
        if(planned.status!=='planned')throw missing();
        const [prior]=await tx.select().from(items).where(and(...producerScope(actor.tenantId,producerEvidenceKind),
          eq(producerField('serviceId'),serviceId),eq(items.createdByUserId,actor.userId),eq(producerField('requestKey'),input.requestKey))).limit(1);
        if(prior) {
          if(prior.data.controlEra!==control.data.controlEra||Object.entries(input).some(([key,value])=>prior.data[key]!==value))
            throw conflict('This producer request reference was used for a different or superseded action.');
          return {receiptId:prior.id,action:input.action};
        }
        if(control.version!==input.controlVersion||planned.version!==input.serviceVersion)
          throw conflict('Producer control or service changed. Reload this device before continuing.');
        let cueEvidence:Row['data']={},controlData=control.data;
        if(input.action==='acknowledge') {
          if(control.status!=='offered')throw conflict('This handoff is no longer awaiting acknowledgement.');
        } else {
          if(control.status!=='active')throw conflict('Acknowledge this named handoff before using cue controls.');
          if(input.action==='reopen'){
            const candidate=await reversibleAdvance(tx,actor,planned,control,await cuesFor(tx,actor,serviceId));
            if(!candidate||candidate.row.id!==input.cueId||candidate.row.version!==input.cueVersion||
              candidate.original.id!==input.completionReceiptId)throw conflict('Only your immediately preceding unpinned completion can be corrected. Reload or ask the manager.');
            const current=candidate.row;
            const [saved]=await tx.update(items).set({status:'waiting',version:current.version+1,updatedAt:new Date()}).where(and(
              ...producerScope(actor.tenantId,'service_cue'),eq(items.id,current.id),eq(items.version,current.version),eq(items.status,'done'))).returning({id:items.id});
            if(!saved)throw conflict('The exact completed cue changed.');
            cueEvidence={cueTitle:current.title,cueTime:current.data.time,cueFromStatus:'done',cueToStatus:'waiting',
              cueResultVersion:current.version+1,originalCompletionReceiptId:candidate.original.id};
          }else{
          const current=await exactCue(tx,actor,serviceId,input),held=storedHold(control);
          const isSameHold=held?.cueId===current.id&&held?.cueVersion===current.version;
          const facts={cueTitle:current.title,cueTime:current.data.time,cueFromStatus:current.status};
          if(input.action==='hold'){
            if(held)throw conflict('The current exact cue already has a hold.');
            controlData={...control.data,heldCueId:current.id,heldCueVersion:current.version,holdReason:input.reason,heldByUserId:actor.userId};
            cueEvidence={...facts,cueToStatus:'waiting',cueResultVersion:current.version};
          }else if(input.action==='resume'){
            if(!held||!isSameHold)throw conflict('There is no exact active hold on the current cue.');
            if(held.reason==='safety-check')throw conflict('This safety hold requires a different authorized manager to verify clearance.');
            controlData=clearData(control.data);
            cueEvidence={...facts,priorHoldReason:held.reason,cueToStatus:'waiting',cueResultVersion:current.version};
          }else if(input.action==='skip'){
            if(held||await currentPin(tx,actor,serviceId,current.id))
              throw conflict('Held or resource-bound cues cannot be omitted by the producer. Ask the authorized manager.');
            const [saved]=await tx.update(items).set({status:'skipped',version:current.version+1,updatedAt:new Date()}).where(and(
              ...producerScope(actor.tenantId,'service_cue'),eq(items.id,current.id),eq(items.version,current.version),eq(items.status,'waiting'))).returning({id:items.id});
            if(!saved)throw conflict('The exact current cue changed.');
            cueEvidence={...facts,cueToStatus:'skipped',cueResultVersion:current.version+1};
          }else{
            if(held)throw conflict('The cue is held. Clear or resume the exact hold before completing it.');
            const pin=await currentPin(tx,actor,serviceId,current.id);
            if(pin){signedPlanActor(request);const membershipId=await planMembership(tx,actor);await readyPin(tx,actor,planned,current,pin);
              if(!await acknowledgedPin(tx,actor,serviceId,pin,control,membershipId))throw conflict('Review and acknowledge this exact pinned cue resource before completing the cue.');}
            await tx.update(items).set({status:'done',version:current.version+1,updatedAt:new Date()}).where(eq(items.id,current.id));
            cueEvidence={...facts,cueToStatus:'done',cueResultVersion:current.version+1};
          }
          }
        }
        const nextVersion=control.version+1;
        const receipt=await evidence(tx,actor,serviceId,{...input,...cueEvidence,operatorUserId:actor.userId,
          controlEra:control.data.controlEra,resultVersion:nextVersion});
        if(input.action==='hold')controlData={...controlData,holdReceiptId:receipt.id};
        await tx.update(items).set({status:'active',data:controlData,version:nextVersion,updatedAt:new Date()}).where(eq(items.id,control.id));
        return {receiptId:receipt.id,action:input.action};
      });
    }catch(e){return fail(reply,e);}
  });
}
