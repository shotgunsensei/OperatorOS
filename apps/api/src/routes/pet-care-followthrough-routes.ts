import {and,eq,inArray,sql} from 'drizzle-orm';
import {z} from 'zod';
import type {db} from '../db.js';
import {moduleWorkflowItems as rows} from '../schema.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';

const slug='pet-service-manager',attemptType='industry_v1:private_completed_care_followthrough',closeType='industry_v1:private_completed_care_followthrough_close';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const id=z.string().uuid(),version=z.number().int().min(1).max(2147483646);
const outcome=z.enum(['performed','unable','not_required']);
const evidence=z.enum(['water','condition','water_and_condition']);
const ts=z.string().refine(s=>Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s);
const pin=z.object({visitId:id,expectedVersion:version,handoffId:id}).strict();
export const followThroughQuery=pin.extend({expectedVersion:z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(version)}).strict();
export const followThroughCommand=z.discriminatedUnion('action',[
 pin.extend({action:z.literal('record'),commandId:id,previousAttemptId:id.nullable(),water:outcome,condition:outcome,confirmed:z.literal(true)}).strict(),
 pin.extend({action:z.literal('close'),commandId:id,attemptId:id,confirmed:z.literal(true)}).strict(),
]);
export type FollowThroughInput=z.infer<typeof followThroughQuery>|z.infer<typeof followThroughCommand>;
const basis=z.object({visitId:id,visitVersion:version,handoffId:id,ackId:id,qualificationId:id,observation:evidence,commandId:id,recordedAt:ts}).strict();
const attempt=basis.extend({previousAttemptId:id.nullable(),water:outcome,condition:outcome}).strict();
const closure=basis.extend({attemptId:id}).strict();
type Attempt=z.infer<typeof attempt>;
type Scope={tenantId:string;actorId:string;manager:boolean;assigned:string;eligible:boolean;assignedActor:boolean;visitId:string;visitVersion:number;
 date:string;observation:z.infer<typeof evidence>;qualificationId:string;handoffId:string;ackId:string;acknowledgedAt:string};
const missing=()=>new Refusal(404,'The exact completed care follow-through is not available.');
const changed=()=>new Refusal(409,'The exact staff follow-through changed or cannot be verified. Check the current handoff again.');
const validOutcomes=(o:Pick<Attempt,'water'|'condition'>,observation:Scope['observation'])=>
 (o.water==='not_required')===(observation==='condition')&&(o.condition==='not_required')===(observation==='water');
const complete=(o:Pick<Attempt,'water'|'condition'>)=>o.water!=='unable'&&o.condition!=='unable';
const scoped=(s:Scope)=>and(eq(rows.tenantId,s.tenantId),eq(rows.moduleSlug,slug),inArray(rows.itemType,[attemptType,closeType]));
function sameBasis(d:z.infer<typeof basis>,s:Scope){
 return d.visitId===s.visitId&&d.visitVersion===s.visitVersion&&d.handoffId===s.handoffId&&d.ackId===s.ackId&&
 d.qualificationId===s.qualificationId&&d.observation===s.observation&&d.recordedAt>=s.acknowledgedAt;
}
export async function completedCareFollowThrough(tx:Tx,s:Scope,input:FollowThroughInput){
 if(input.visitId!==s.visitId||input.expectedVersion!==s.visitVersion||input.handoffId!==s.handoffId)throw changed();
 if(s.manager)await verifyCurrentManager(tx,s.tenantId,s.actorId);
 if(!s.manager&&!s.assignedActor)throw missing();
 // Hold real membership and qualification authority until the native transaction finishes.
 if(s.assignedActor||('action' in input&&input.action==='close')){
  const q=await tx.execute<{role:string}>(sql`SELECT m.role FROM tenant_users m JOIN users u ON u.id=m.user_id
   WHERE m.tenant_id=${s.tenantId} AND m.user_id=${s.assigned} AND m.role IN ('owner','admin','member')
   AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user' FOR SHARE OF m,u`);
  if(q.rows.length!==1)throw missing();
  await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a JOIN modules m ON m.id=a.module_id
   WHERE a.tenant_id=${s.tenantId} AND a.user_id=${s.assigned} AND m.slug=${slug} FOR SHARE OF a`);
  const access=await resolveTenantModuleAccess(s.assigned,s.tenantId,slug);
  if(!access.hasAccess||access.viaPlatformRole||!['user','manager'].includes(access.accessLevel))throw missing();
 }
 const stored=await tx.select().from(rows).where(and(scoped(s),sql`${rows.data}->>'visitId'=${s.visitId}`)).limit(14);
 if(stored.length>13||stored.some(r=>r.deletedAt||r.version!==1||r.status!=='recorded'))throw changed();
 const attempts=stored.filter(r=>r.itemType===attemptType).map(r=>{
  const parsed=attempt.safeParse(r.data);if(!parsed.success||!sameBasis(parsed.data,s)||r.createdByUserId!==s.assigned||!validOutcomes(parsed.data,s.observation))throw changed();
  return {id:r.id,actor:r.createdByUserId,d:parsed.data};
 });
 const closed=stored.filter(r=>r.itemType===closeType);
 if(attempts.length>12||closed.length>1)throw changed();
 const chain:typeof attempts=[];let previous:typeof attempts[number]|undefined;
 while(chain.length<attempts.length){
  const next=attempts.filter(r=>r.d.previousAttemptId===(previous?.id??null)&&!chain.some(c=>c.id===r.id));
  if(next.length!==1||previous&&(complete(previous.d)||next[0].d.recordedAt<previous.d.recordedAt||
   previous.d.water==='performed'&&next[0].d.water!=='performed'||previous.d.condition==='performed'&&next[0].d.condition!=='performed'))throw changed();
  chain.push(next[0]);previous=next[0];
 }
 let final: {id:string;actor:string|null;d:z.infer<typeof closure>}|null=null;
 if(closed.length){
  const r=closed[0],p=closure.safeParse(r.data);
  if(!p.success||!sameBasis(p.data,s)||!r.createdByUserId||r.createdByUserId===s.assigned||!previous||!complete(previous.d)||
   p.data.attemptId!==previous.id||p.data.recordedAt<previous.d.recordedAt)throw changed();
  final={id:r.id,actor:r.createdByUserId,d:p.data};
 }
 if(new Set([...chain.map(r=>r.d.commandId),...(final?[final.d.commandId]:[])]).size!==stored.length)throw changed();
 const canRecord=s.assignedActor&&!final&&chain.length<12&&(!previous||!complete(previous.d));
 const canClose=s.manager&&s.actorId!==s.assigned&&s.eligible&&!final&&!!previous&&complete(previous.d);
 const visible=(r:typeof chain[number])=>({id:r.id,previousAttemptId:r.d.previousAttemptId,water:r.d.water,condition:r.d.condition,recordedAt:r.d.recordedAt,
  commandId:r.actor===s.actorId?r.d.commandId:null,mine:r.actor===s.actorId});
 const view=()=>({tenantId:s.tenantId,visitId:s.visitId,visitVersion:s.visitVersion,handoffId:s.handoffId,date:s.date,observation:s.observation,
  acknowledgedAt:s.acknowledgedAt,state:final?'closed':!previous?'awaiting_followthrough':complete(previous.d)?'awaiting_manager':'unable_open',
  attempts:chain.map(visible),closure:final?{id:final.id,attemptId:final.d.attemptId,recordedAt:final.d.recordedAt,
   commandId:final.actor===s.actorId?final.d.commandId:null,mine:final.actor===s.actorId}:null,
  canRecord:s.assignedActor&&!final&&chain.length<12&&(!previous||!complete(previous.d)),
  canClose:s.manager&&s.actorId!==s.assigned&&s.eligible&&!final&&!!previous&&complete(previous.d)});
 if(!('action' in input))return {status:200,body:view()};
 const replay=chain.find(r=>r.d.commandId===input.commandId);
 if(replay){
  if(input.action!=='record'||replay.actor!==s.actorId||replay.d.previousAttemptId!==input.previousAttemptId||replay.d.water!==input.water||replay.d.condition!==input.condition)throw changed();
  return {status:200,body:view()};
 }
 if(final?.d.commandId===input.commandId){
  if(input.action!=='close'||final.actor!==s.actorId||final.d.attemptId!==input.attemptId)throw changed();
  return {status:200,body:view()};
 }
 const [reuse]=await tx.select({id:rows.id}).from(rows).where(and(scoped(s),sql`${rows.data}->>'commandId'=${input.commandId}`)).limit(1);
 if(reuse)throw changed();
 const clock=await tx.execute<{stamp:string}>(sql`select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as stamp`);
 const recordedAt=clock.rows[0]?.stamp;if(!ts.safeParse(recordedAt).success||recordedAt<s.acknowledgedAt||previous&&recordedAt<previous.d.recordedAt)throw changed();
 const d={visitId:s.visitId,visitVersion:s.visitVersion,handoffId:s.handoffId,ackId:s.ackId,qualificationId:s.qualificationId,observation:s.observation,commandId:input.commandId,recordedAt};
 if(input.action==='record'){
  if(!canRecord)throw missing();
  if(input.previousAttemptId!==(previous?.id??null)||!validOutcomes(input,s.observation)||
   previous&&(previous.d.water==='performed'&&input.water!=='performed'||previous.d.condition==='performed'&&input.condition!=='performed'))throw changed();
  const data=attempt.parse({...d,previousAttemptId:input.previousAttemptId,water:input.water,condition:input.condition});
  const [row]=await tx.insert(rows).values({tenantId:s.tenantId,moduleSlug:slug,itemType:attemptType,status:'recorded',
   title:'Private staff care follow-through',createdByUserId:s.actorId,data}).returning({id:rows.id});
  const next={id:row.id,actor:s.actorId,d:data};chain.push(next);previous=next;
 }else{
  if(!canClose)throw missing();
  if(!previous||input.attemptId!==previous.id)throw changed();
  const data=closure.parse({...d,attemptId:previous.id});
  const [row]=await tx.insert(rows).values({tenantId:s.tenantId,moduleSlug:slug,itemType:closeType,status:'recorded',
   title:'Private staff care task closure',createdByUserId:s.actorId,data}).returning({id:rows.id});
  final={id:row.id,actor:s.actorId,d:data};
 }
 return {status:201,body:view()};
}
