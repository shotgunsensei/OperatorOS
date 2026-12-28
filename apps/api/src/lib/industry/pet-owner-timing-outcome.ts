import {and,eq,sql} from 'drizzle-orm';
import {z} from 'zod';
import {moduleWorkflowItems as items} from '../../schema.js';
import {slug,granted,verified,staffKind,id,version,date,time,iso,digest,hash,Refusal,missing,conflict,scope,now,
 boundGrant,currentGrant,getRequest,getVerification,verifyCurrentManager,type Tx,type Item,type Recipient} from './pet-owner-timing-proof.js';

const resultKind='industry_v1:private_owner_timing_move_result';
const moveKind='industry_v1:request_slot_apply_receipt',reviewKind='industry_v1:request_slot_review';
const resultSchema=z.object({grantId:id,recipientId:id,staffIntakeId:id,requestId:id,moveReceiptId:id,proofDigest:digest,recordedAt:iso}).strict();
const nativeReceipt=z.object({visitId:id,requestId:id,requestVersion:version,slotReviewId:id,slotReviewVersion:version,previousVisitVersion:version,
 appliedVisitVersion:version,originalDate:date,originalTime:time,newDate:date,newTime:time,appliedAt:iso,appliedBy:id}).strict();
export const timingResultEnabled=(t:string)=>process.env.OPERATOROS_PET_OWNER_TIMING_RESULT_ENABLED==='1'&&
 process.env.OPERATOROS_PET_OWNER_TIMING_REQUEST_ENABLED==='1'&&process.env.OPERATOROS_PET_OWNER_TIMING_PILOT_TENANT_ID===t;

async function linked(tx:Tx,t:string,staffId:string,original:boolean,who?:Recipient){
 const verification=await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,verified),
  sql`${items.data}->>'staffIntakeId'=${staffId}`)).limit(2);
 if(!verification.length)return null; // Native staff-only path remains independent.
 if(verification.length!==1||verification[0].deletedAt||!id.safeParse(verification[0].data.grantId).success)throw conflict();
 const row=(await tx.select().from(items).where(and(scope(t,granted),eq(items.id,String(verification[0].data.grantId)),eq(items.status,'active'))).limit(1))[0];
 if(!row)throw missing();
 const {g,who:recipient}=original?await currentGrant(tx,t,row,who):await boundGrant(tx,t,row,who);
 const req=await getRequest(tx,t,row,g);if(!req)throw conflict();
 const receipt=await getVerification(tx,t,row.id,req,g);
 if(!receipt||receipt.id!==verification[0].id||receipt.staffIntakeId!==staffId)throw conflict();
 const staff=(await tx.select().from(items).where(and(scope(t,staffKind),eq(items.id,staffId))).limit(1))[0];
 if(!staff)throw conflict();
 return {row,g,recipient,req,receipt,staff};
}

/** For exact owner-sourced timing applies only, preserve the original viewer
 * grant and request proof inside the existing native booking transaction.
 * No separate scheduling action or credit/payment changes. */
export async function enforceOwnerTimingMove(tx:Tx,t:string,staff:Item,actorId:string,badState:(s:string)=>Error){
 if(!timingResultEnabled(t))return;
 try{
  const p=await linked(tx,t,staff.id,true);
  if(p){await verifyCurrentManager(tx,t,actorId);if(p.staff.version!==staff.version||p.staff.status!=='pending')throw conflict();}
 }catch(e){if(e instanceof Refusal)throw badState('The exact household timing authorization is stale, revoked or unavailable. No appointment was moved.');throw e;}
}

const minute=(s:string)=>Number(s.slice(0,2))*60+Number(s.slice(3,5));
const inWindow=(w:string,s:string)=>{const bounds:Record<string,[number,number]>={morning:[0,720],afternoon:[720,1020],evening:[1020,1440],any:[0,1440]};
 const b=bounds[w];return !!b&&minute(s)>=b[0]&&minute(s)<b[1];};
async function resultSource(tx:Tx,t:string,staffId:string,who?:Recipient){
 const base=await linked(tx,t,staffId,false,who);if(!base)return null;
 const {row,g,req,receipt,staff,recipient}=base;
 const moves=await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,moveKind),
  sql`${items.data}->>'requestId'=${staffId}`)).limit(2);
 if(!moves.length)return {base,proof:null};
 const move=moves[0],d=nativeReceipt.safeParse(move.data);
 if(moves.length!==1||move.deletedAt||move.status!=='recorded'||move.version!==1||!d.success)throw conflict();
 const m=d.data;
 if(m.requestId!==staff.id||!(staff.status==='pending'&&staff.version===m.requestVersion||staff.status==='closed_stale'&&staff.version===m.requestVersion+1&&staff.data.reviewReason==='booking_changed')||m.visitId!==g.visitId||
   m.previousVisitVersion!==g.visitVersion||m.appliedVisitVersion!==m.previousVisitVersion+1||m.originalDate!==staff.data.originalDate||
   m.originalTime!==staff.data.originalTime||m.newDate!==req.data.preferredDate||!inWindow(req.data.preferredWindow,m.newTime)||
   m.originalDate===m.newDate&&m.originalTime===m.newTime||m.appliedBy!==move.createdByUserId||m.appliedAt<receipt.recordedAt||m.appliedAt>=g.expiresAt)throw conflict();
 const [review]=await tx.select().from(items).where(and(scope(t,reviewKind),eq(items.id,m.slotReviewId))).limit(1);
 if(!review||review.version!==m.slotReviewVersion||review.status!=='recorded'||review.data.requestId!==staff.id||
   review.data.requestVersion!==m.requestVersion||review.data.visitId!==g.visitId||review.data.visitVersion!==g.visitVersion||
   review.data.checkedDate!==m.newDate||review.data.checkedBy!==review.createdByUserId||
   typeof review.data.checkedAt!=='string'||!iso.safeParse(review.data.checkedAt).success||review.data.checkedAt<receipt.recordedAt||review.data.checkedAt>m.appliedAt)throw conflict();
 let choices:unknown;try{choices=JSON.parse(String(review.data.results));}catch{throw conflict();}
 if(!Array.isArray(choices)||choices.length<1||choices.length>2||
   choices[0]?.time!==review.data.firstTime||choices.length===2&&choices[1]?.time!==review.data.secondTime||
   choices.length===1&&review.data.secondTime!==null||new Set(choices.map(x=>x?.time)).size!==choices.length)throw conflict();
 const exact=choices.filter(x=>x?.time===m.newTime&&x?.verdict==='recorded_checks_passed'&&Array.isArray(x.blocked)&&x.blocked.length===0&&Array.isArray(x.unknown)&&x.unknown.length===0);
 if(exact.length!==1)throw conflict();
 const [household]=await tx.select().from(items).where(and(scope(t,'industry_v1:household'),eq(items.id,g.householdId),eq(items.version,g.householdVersion),eq(items.status,'active'))).limit(1).for('share');
 const [pet]=await tx.select().from(items).where(and(scope(t,'industry_v1:pet_profile'),eq(items.id,g.petId),eq(items.version,g.petVersion),eq(items.status,'active'))).limit(1).for('share');
 const [visit]=await tx.select().from(items).where(and(scope(t,'industry_v1:service_booking'),eq(items.id,g.visitId),eq(items.version,m.appliedVisitVersion),eq(items.status,'booked'))).limit(1).for('share');
 if(!household||!pet||!visit||pet.data.householdId!==household.id||visit.data.petId!==pet.id||visit.data.date!==m.newDate||visit.data.startTime!==m.newTime)throw missing();
 const preview={petName:pet.title.trim(),bookingDate:m.originalDate,bookingTime:m.originalTime};
 // The original grant's exact old slot is reconstructed only from the
 // native immutable receipt + same-version household and pet evidence.
 if(hash([g.householdId,g.householdVersion,g.petId,g.petVersion,g.visitId,g.visitVersion,preview])!==g.sourceDigest)throw conflict();
 const doc={petName:preview.petName,originalDate:m.originalDate,originalTime:m.originalTime,newDate:m.newDate,newTime:m.newTime,movedAt:m.appliedAt,state:'moved' as const};
 const proofDigest=hash(['pet-owner-timing-recorded-move-v1',t,row.id,g,req.row.id,req.data,receipt.id,staff.id,
  staff.data.householdId,staff.data.petId,staff.data.visitId,staff.data.visitVersion,staff.data.originalDate,staff.data.originalTime,
  move.id,move.version,move.createdByUserId,m,review.id,review.version,review.data,visit.id,visit.version,visit.title,visit.data]);
 return {base,proof:{moveReceiptId:move.id,proofDigest,doc,recipient,requestId:req.row.id,grantId:row.id,expiresAt:g.expiresAt}};
}
type Result=NonNullable<NonNullable<Awaited<ReturnType<typeof resultSource>>>['proof']>;
async function released(tx:Tx,t:string,grantId:string){
 const rows=await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,resultKind),
  sql`${items.data}->>'grantId'=${grantId}`)).limit(2);
 if(!rows.length)return null;const r=rows[0],d=resultSchema.safeParse(r.data);
 if(rows.length!==1||r.deletedAt||r.status!=='recorded'||r.version!==1||!d.success||r.createdByUserId===d.data.recipientId)throw conflict();
 return {row:r,data:d.data};
}
const matches=(p:Result,r:z.infer<typeof resultSchema>)=>p.grantId===r.grantId&&p.recipient.userId===r.recipientId&&p.requestId===r.requestId&&p.moveReceiptId===r.moveReceiptId&&p.proofDigest===r.proofDigest;
export async function reviewTimingResult(tx:Tx,t:string,staffId:string,actorId:string){
 const s=await resultSource(tx,t,staffId);if(!s)return {tenantId:t,staffIntakeId:staffId,linked:false};
 const p=s.proof,old=await released(tx,t,s.base.row.id);
 if(old&&(!p||!matches(p,old.data)||old.data.recordedAt<p.doc.movedAt||old.data.recordedAt>=p.expiresAt))throw conflict();
 return {tenantId:t,staffIntakeId:staffId,linked:true,grantId:s.base.row.id,visitId:s.base.g.visitId,recipientId:s.base.g.recipientId,
   recipientName:s.base.recipient.name,recipientEmail:s.base.recipient.email,expiresAt:s.base.g.expiresAt,
   result:p?{requestId:p.requestId,moveReceiptId:p.moveReceiptId,proofDigest:p.proofDigest,document:p.doc}:null,
   release:old?{id:old.row.id,recordedAt:old.data.recordedAt,exactByMe:old.row.createdByUserId===actorId}:null};
}
export const releaseTimingCommand=z.object({staffIntakeId:id,grantId:id,requestId:id,moveReceiptId:id,proofDigest:digest,commandId:id,confirmed:z.literal(true)}).strict();
export async function releaseTimingResult(tx:Tx,t:string,actorId:string,i:z.infer<typeof releaseTimingCommand>){
 const s=await resultSource(tx,t,i.staffIntakeId),p=s?.proof;
 if(!p||p.grantId!==i.grantId||p.requestId!==i.requestId||p.moveReceiptId!==i.moveReceiptId||p.proofDigest!==i.proofDigest||p.recipient.userId===actorId)throw conflict();
 const old=await released(tx,t,i.grantId);
 if(old){if(old.row.id===i.commandId&&old.row.createdByUserId===actorId&&matches(p,old.data))return {releaseId:old.row.id};throw conflict();}
 const recordedAt=new Date(await now(tx)).toISOString();if(recordedAt>=p.expiresAt)throw missing();
 await tx.insert(items).values({id:i.commandId,tenantId:t,moduleSlug:slug,itemType:resultKind,title:'Private exact recorded household timing result',status:'recorded',createdByUserId:actorId,
  data:{grantId:i.grantId,recipientId:p.recipient.userId,staffIntakeId:i.staffIntakeId,requestId:i.requestId,moveReceiptId:i.moveReceiptId,proofDigest:i.proofDigest,recordedAt}});
 return {releaseId:i.commandId};
}
export async function readTimingResults(tx:Tx,t:string,who:Recipient){
 const rows=await tx.select().from(items).where(and(scope(t,resultKind),eq(items.status,'recorded'),sql`${items.data}->>'recipientId'=${who.userId}`)).limit(201);
 if(rows.length>200)throw conflict();
 const results=[];
 for(const row of rows){try{
  const d=resultSchema.parse(row.data),old=await released(tx,t,d.grantId);
  if(old?.row.id!==row.id||d.recipientId!==who.userId)throw conflict();
  const s=await resultSource(tx,t,d.staffIntakeId,who),p=s?.proof;
  if(!p||!matches(p,d)||d.recordedAt<p.doc.movedAt||d.recordedAt>=p.expiresAt)throw conflict();
  results.push({id:row.id,expiresAt:p.expiresAt,document:p.doc});
 }catch(e){if(!(e instanceof Refusal)&&!(e instanceof z.ZodError))throw e;}}
 return results;
}
