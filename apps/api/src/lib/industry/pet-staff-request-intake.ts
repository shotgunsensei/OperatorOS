import {pinPetTimingDisposition} from './pet-request-timing-disposition.js';
import {and,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';

type Data=Record<string,string|number|boolean|null>;
type Item=typeof items.$inferSelect;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const scope=(tenantId:string,kind:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,'pet-service-manager'),
  eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt));
const evidence=['originalDate','originalTime','recordedBy','recordedAt','reviewedBy','reviewedAt','timingCheckedDate','timingAlternatives'];
const fixed=['householdId','petId','visitId','visitVersion','requestType','source','preferredDate','preferredWindow'];
const day=86400000;
const civil=(date:unknown)=>typeof date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(date)&&Number.isFinite(Date.parse(date+'T00:00:00Z'))&&
  new Date(date+'T00:00:00Z').toISOString().slice(0,10)===date?Date.parse(date+'T00:00:00Z'):NaN;

// The original request keeps the existing closed_stale state (its original
// booking version really was replaced), so previous readers remain safe.
// The exact immutable move receipt records the more specific applied outcome.
async function verifyAppliedTimingClose(tx:Tx,tenantId:string,request:Item,visit:Item,data:Data,
  badState:(message:string)=>Error,notFound:()=>Error){
  const reject=()=>badState('The reviewed appointment move is no longer uniquely verifiable. Recheck the request before closing.');
  if(request.data.requestType!=='alternate_time'||request.status!=='pending'||visit.status!=='booked'||
     typeof request.data.visitVersion!=='number'||visit.version!==request.data.visitVersion+1||
     visit.data.petId!==request.data.petId)throw reject();
  const [receipt]=await tx.select().from(items).where(and(scope(tenantId,'request_slot_apply_receipt'),
    eq(items.id,String(data.timingAppliedReceiptId)))).limit(1);
  if(!receipt||receipt.data.requestId!==request.id||receipt.data.visitId!==visit.id)throw notFound();
  const d=receipt.data;
  if(receipt.status!=='recorded'||receipt.version!==1||receipt.version!==data.timingAppliedReceiptVersion||
     d.requestVersion!==request.version||d.previousVisitVersion!==request.data.visitVersion||
     d.appliedVisitVersion!==visit.version||d.originalDate!==request.data.originalDate||d.originalTime!==request.data.originalTime||
     d.newDate!==request.data.preferredDate||d.newDate!==visit.data.date||d.newTime!==visit.data.startTime||
     (d.originalDate===d.newDate&&d.originalTime===d.newTime)||!receipt.createdByUserId||d.appliedBy!==receipt.createdByUserId||
     typeof d.appliedAt!=='string'||!Number.isFinite(Date.parse(d.appliedAt)))throw reject();
  const candidates=await tx.select({id:items.id}).from(items).where(and(eq(items.tenantId,tenantId),
    eq(items.moduleSlug,'pet-service-manager'),eq(items.itemType,'industry_v1:request_slot_apply_receipt'),
    sql`${items.data}->>'requestId'=${request.id} and ${items.data}->>'visitId'=${visit.id} and ${items.data}->>'requestVersion'=${String(request.version)}`)).limit(2);
  if(candidates.length!==1||candidates[0].id!==receipt.id)throw reject();
  const [review]=await tx.select().from(items).where(and(scope(tenantId,'request_slot_review'),
    eq(items.id,String(d.slotReviewId)))).limit(1);
  if(!review||review.status!=='recorded'||review.version!==d.slotReviewVersion||review.data.requestId!==request.id||
     review.data.requestVersion!==request.version||review.data.visitId!==visit.id||
     review.data.visitVersion!==request.data.visitVersion||review.data.checkedDate!==d.newDate)throw reject();
  let choices:unknown;
  try{choices=JSON.parse(String(review.data.results));}catch{throw reject();}
  if(!Array.isArray(choices)||choices.length<1||choices.length>2)throw reject();
  const exact=choices.filter(choice=>choice&&typeof choice==='object'&&choice.time===d.newTime);
  if(exact.length!==1||exact[0].verdict!=='recorded_checks_passed'||!Array.isArray(exact[0].blocked)||exact[0].blocked.length||
     !Array.isArray(exact[0].unknown)||exact[0].unknown.length)throw reject();
}

export async function enforcePetStaffRequestIntake({tx,tenantId,next,current,actorId,badState,notFound}:{
  tx:Tx;tenantId:string;next:{status:string;data:Data};current?:Item;actorId:string;badState(message:string):Error;notFound():Error;
}){
  const data=next.data;
  const applied=data.timingAppliedReceiptId!==undefined;
  if(applied&&(!current||next.status!=='closed_stale'||data.timingAppliedVerified!==true))
    throw badState('Only the retained applied timing move can be closed with its receipt.');
  if(evidence.some(key=>data[key]!==current?.data[key])||current&&fixed.some(key=>data[key]!==current.data[key]))
    throw badState('The scope, original terms, and receipt fields cannot be changed.');
  if(current&&(current.status!=='pending'||next.status==='pending'))
    throw badState('The staff request has already been recorded. Only a pending request can be reviewed.');
  const [visit]=await tx.select().from(items).where(and(scope(tenantId,'service_booking'),eq(items.id,String(data.visitId)))).limit(1);
  const [pet]=await tx.select().from(items).where(and(scope(tenantId,'pet_profile'),eq(items.id,String(data.petId)))).limit(1);
  const [household]=await tx.select({id:items.id}).from(items).where(and(scope(tenantId,'household'),eq(items.id,String(data.householdId)))).limit(1);
  if(!visit||!pet||!household||visit.data.petId!==pet.id||pet.data.householdId!==household.id)throw notFound();
  const matches=visit.status==='booked'&&visit.version===data.visitVersion;
  if(!matches){
    if(!current||next.status!=='closed_stale')throw badState('This exact booking is no longer current. Close the stale request without changing the visit.');
  }else if(next.status==='closed_stale')throw badState('The booking is still current. Choose a review outcome.');
  if(current){
    const expectedReason:Record<string,string>={follow_up_reviewed:'staff_follow_up_needed',declined:'not_proceeding',closed_stale:'booking_changed'};
    if(expectedReason[next.status]!==data.reviewReason)throw badState('Choose the review reason for that outcome.');
    if(applied)await verifyAppliedTimingClose(tx,tenantId,current,visit,data,badState,notFound);
    if(data.timingOutcome!==undefined){
      if(next.status!=='declined')throw badState('A recorded timing disposition closes without rebooking.');
      await pinPetTimingDisposition(tx,tenantId,current,visit,data,badState,notFound);
    }
    Object.assign(data,{reviewedBy:actorId,reviewedAt:new Date().toISOString()});
    return;
  }
  if(data.timingOutcome!==undefined)throw badState('First record the request and its exact saved timing alternatives.');
  if(data.reviewReason!==undefined)throw badState('Record the request before selecting a review outcome.');
  if(!Number.isFinite(civil(visit.data.date))||typeof visit.data.startTime!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(visit.data.startTime))
    throw badState('The original booking time cannot be verified.');
  if(data.requestType==='alternate_time'&&Math.abs(civil(data.preferredDate)-civil(visit.data.date))>14*day)
    throw badState('Choose a preferred date within 14 days of the original scheduled date.');
  const previous=await tx.select({id:items.id,data:items.data,status:items.status}).from(items).where(and(scope(tenantId,'staff_request_intake'),
    sql`${items.data}->>'visitId'=${visit.id} and ${items.data}->>'visitVersion'=${String(visit.version)} and
      ${items.data}->>'requestType'=${String(data.requestType)}`));
  if(previous.some(row=>row.status==='pending'||['source','preferredDate','preferredWindow'].every(key=>data[key]===row.data[key])))
    throw badState('An equivalent request is already recorded, or there is a pending request for this visit and category.');
  Object.assign(data,{originalDate:visit.data.date,originalTime:visit.data.startTime,recordedBy:actorId,recordedAt:new Date().toISOString()});
}
