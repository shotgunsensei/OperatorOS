import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest,preHandlerHookHandler} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {petContract} from '../lib/industry/pet.js';
import type {TenantContext} from '../lib/tenant-auth.js';
const slug='pet-service-manager',prefix='industry_v1:',kind=prefix+'staff_request_intake',receiptKind=prefix+'private_stale_request_batch';
const id=z.string().uuid(),ver=z.number().int().min(1).max(2147483646),digest=z.string().regex(/^[a-f0-9]{64}$/);
const pin=z.object({requestId:id,requestVersion:ver,visitId:id,visitVersion:ver}).strict(),batch=z.object({selected:z.array(pin).min(2).max(8)}).strict();
const command=batch.extend({commandId:id,reviewDigest:digest,confirmed:z.literal(true)}).strict(),entry=pin.extend({closedVersion:ver}).strict();
const stored=z.object({commandId:id,reviewDigest:digest,entriesJson:z.string().max(4000),recordedAt:z.string().datetime()}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;type Data=Record<string,string|number|boolean|null>;
type Actor={tenantId:string;userId:string};type Pin=z.infer<typeof pin>;type Command=z.infer<typeof command>;
type Guard=(tx:Tx,t:string,a:string,next:{status:string;data:Data},current:Row)=>Promise<void>;
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,k),isNull(items.deletedAt));
const missing=()=>new Refusal(404,'Exact staff request or manager authorization unavailable.');
const changed=(m='Current request or terminal appointment evidence changed. Review again.')=>new Refusal(409,m);
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const stable=(r:Row)=>[r.id,r.status,r.version,Object.entries(r.data).sort(([a],[b])=>a.localeCompare(b))];
const terminal=['cancelled','completed','no_show'];
const canonical=(selected:Pin[])=>{if(new Set(selected.map(r=>r.requestId)).size!==selected.length)throw changed();return [...selected].sort((a,b)=>a.requestId.localeCompare(b.requestId));};
async function get(tx:Tx,t:string,k:string,rowId:string){const [r]=await tx.select().from(items).where(and(scope(t,k),eq(items.id,rowId))).limit(1).for('share');if(!r)throw missing();return r;}
async function review(tx:Tx,a:Actor,p:Pin,guard:Guard){
 const request=await get(tx,a.tenantId,kind,p.requestId),visit=await get(tx,a.tenantId,prefix+'service_booking',p.visitId);
 if(request.status!=='pending'||request.version!==p.requestVersion||request.version!==1||request.data.visitId!==visit.id||visit.version!==p.visitVersion||
  !terminal.includes(visit.status)||!ver.safeParse(request.data.visitVersion).success||Number(request.data.visitVersion)>=visit.version||request.data.source!=='in_person_verified')
  throw changed('Select only ordinary verified in-person pending requests for an exact terminal visit.');
 if(!id.safeParse(request.data.petId).success||!id.safeParse(request.data.householdId).success||typeof request.data.originalDate!=='string'||typeof request.data.originalTime!=='string'||request.data.reviewedBy!==undefined)throw changed();
 const pet=await get(tx,a.tenantId,prefix+'pet_profile',String(request.data.petId)),house=await get(tx,a.tenantId,prefix+'household',String(request.data.householdId));
 if(visit.data.petId!==pet.id||pet.data.householdId!==house.id)throw changed();
 // No generic stale closure may erase a specific timing comparison/move or
 // household-pilot result. Include deleted or unexpected linked evidence.
 const linked=await tx.select({id:items.id}).from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),
  inArray(items.itemType,[prefix+'request_slot_review',prefix+'request_slot_apply_receipt',prefix+'private_owner_timing_verification',prefix+'private_owner_timing_move_result']),
  sql`(${items.data}->>'requestId'=${request.id} or ${items.data}->>'staffIntakeId'=${request.id})`)).limit(1);
 if(linked.length)throw changed('A linked comparison, move or household verification needs its individual review.');
 const data=petContract.staff_request_intake.parse({...request.data,reviewReason:'booking_changed'});
 await guard(tx,a.tenantId,a.userId,{status:'closed_stale',data},request);
 const view={...p,petLabel:pet.title,requestType:String(request.data.requestType),originalDate:String(request.data.originalDate),originalTime:String(request.data.originalTime),visitStatus:visit.status};
 return {request,view,proof:hash([stable(request),stable(visit),stable(pet),stable(house)])};
}
async function plan(tx:Tx,a:Actor,selected:Pin[],guard:Guard){
 const rows=[];for(const p of canonical(selected))rows.push(await review(tx,a,p,guard));
 return {rows,view:{tenantId:a.tenantId,entries:rows.map(r=>r.view),reviewDigest:hash(['stale-request-batch-v1',a.userId,rows.map(r=>[r.view,r.proof])])}};
}
async function receipt(tx:Tx,a:Actor,commandId:string,expected?:Command){
 const rows=await tx.select().from(items).where(and(scope(a.tenantId,receiptKind),sql`${items.data}->>'commandId'=${commandId}`)).limit(2);
 if(!rows.length)return null;
 const [r]=rows;const d=stored.safeParse(r.data);if(rows.length!==1||!d.success||r.status!=='recorded'||r.version!==1||r.createdByUserId!==a.userId)throw changed();
 const entries=z.array(entry).min(2).max(8).parse(JSON.parse(d.data.entriesJson));
 if(new Set(entries.map(e=>e.requestId)).size!==entries.length||expected&&(expected.reviewDigest!==d.data.reviewDigest||JSON.stringify(canonical(expected.selected))!==JSON.stringify(entries.map(({closedVersion:_closed,...p})=>p))))throw changed();
 for(const e of entries){const row=await get(tx,a.tenantId,kind,e.requestId);if(row.status!=='closed_stale'||row.version!==e.closedVersion||row.version!==e.requestVersion+1||row.data.visitId!==e.visitId||row.data.reviewedBy!==a.userId||row.data.reviewReason!=='booking_changed'||row.data.timingAppliedReceiptId!==undefined)throw changed();}
 return {receiptId:r.id,commandId,reviewDigest:d.data.reviewDigest,recordedAt:d.data.recordedAt,entries};
}
export function registerPetStaleRequestBatch(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>,guard:Guard){
 const opts={preHandler:guards,bodyLimit:4096,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(request:FastifyRequest):Actor{const r=request as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  const c=r.tenantContext;if(!canManage(request)||!c||c.status!=='active'||c.viaPlatformRole||!['owner','admin','member'].includes(String(c.membershipRole))||!r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||
  (r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();return {tenantId:c.tenantId,userId:r.user.id};}
 async function authorized(tx:Tx,a:Actor){await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);}
 const fail=(reply:FastifyReply,e:unknown)=>e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Select 2–8 exact terminal visit requests.'}):reply.code(503).send({error:'Exact stale request closure unavailable. Reopen receipt before retrying.'});
 app.post(path+'/preview',opts,async(req,reply)=>{try{const a=actor(req),p=batch.parse(req.body);return await db.transaction(async tx=>{await authorized(tx,a);return (await plan(tx,a,p.selected,guard)).view;});}catch(e){return fail(reply,e);}});
 app.get(path+'/receipt',opts,async(req,reply)=>{try{const a=actor(req),p=z.object({commandId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await authorized(tx,a);return {tenantId:a.tenantId,receipt:await receipt(tx,a,p.commandId)};});}catch(e){return fail(reply,e);}});
 app.post(path,opts,async(req,reply)=>{try{const a=actor(req),p=command.parse(req.body);return await db.transaction(async tx=>{await authorized(tx,a);
  const old=await receipt(tx,a,p.commandId,p);if(old)return {tenantId:a.tenantId,receipt:old};
  const exact=await plan(tx,a,p.selected,guard);if(exact.view.reviewDigest!==p.reviewDigest)throw changed();
  const entries=[];
  for(const x of exact.rows){const r=x.request,data=petContract.staff_request_intake.parse({...r.data,reviewReason:'booking_changed'});await guard(tx,a.tenantId,a.userId,{status:'closed_stale',data},r);
   const [saved]=await tx.update(items).set({status:'closed_stale',version:r.version+1,data,updatedAt:new Date()}).where(and(scope(a.tenantId,kind),eq(items.id,r.id),eq(items.version,r.version),eq(items.status,'pending'))).returning();
   if(!saved)throw changed();const v=x.view;entries.push(entry.parse({requestId:v.requestId,requestVersion:v.requestVersion,visitId:v.visitId,visitVersion:v.visitVersion,closedVersion:saved.version}));
   await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_updated',entityType:kind,entityId:r.id,metadata:{moduleSlug:slug,from:'pending',status:'closed_stale',version:saved.version,source:'stale_request_batch'}});
  }
  await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:receiptKind,status:'recorded',title:'Private terminal visit stale-request batch receipt',createdByUserId:a.userId,data:stored.parse({commandId:p.commandId,reviewDigest:p.reviewDigest,entriesJson:JSON.stringify(entries),recordedAt:new Date().toISOString()})});
  const saved=await receipt(tx,a,p.commandId,p);if(!saved)throw changed();return {tenantId:a.tenantId,receipt:saved};
 });}catch(e){return fail(reply,e);}});
}
