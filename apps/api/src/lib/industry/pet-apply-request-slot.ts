import {and,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {enforceOwnerTimingMove} from './pet-owner-timing-outcome.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Item=typeof items.$inferSelect;
type Data=Record<string,string|number|boolean|null>;
const slug='pet-service-manager',kind='request_slot_apply_receipt';
const scope=(tenantId:string,type:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),
  eq(items.itemType,'industry_v1:'+type),isNull(items.deletedAt));
function exactReviewTime(value:unknown){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value))return NaN;
  const parsed=Date.parse(value);
  return Number.isFinite(parsed)&&new Date(parsed).toISOString()===(value.includes('.')?value:value.replace('Z','.000Z'))?parsed:NaN;
}
export function isPetSlotApply(data:Data){return Object.hasOwn(data,'applyRequestReviewId')||Object.hasOwn(data,'applyRequestReviewVersion');}
export async function enforcePetSlotApply({tx,tenantId,next,current,manager,actorId,badState,notFound}:{
  tx:Tx;tenantId:string;next:{status:string;data:Data};current?:Item;manager:boolean;actorId:string;
  badState(message:string):Error;notFound():Error;
}){
  const data=next.data;
  if(!isPetSlotApply(data))return;
  if(!manager)throw notFound();
  if(!current||current.status!=='booked'||next.status!=='booked')
    throw badState('Only a currently booked visit can be moved from a staff timing review.');
  const reviewId=data.applyRequestReviewId,reviewVersion=data.applyRequestReviewVersion;
  delete data.applyRequestReviewId;delete data.applyRequestReviewVersion; // Command fields are never persisted on the booking.
  if(typeof reviewId!=='string'||typeof reviewVersion!=='number')throw badState('Select an exact saved slot review.');
  if([...new Set([...Object.keys(data),...Object.keys(current.data)])].some(key=>key!=='date'&&key!=='startTime'&&data[key]!==current.data[key]))
    throw badState('A reviewed timing option can change only the booked date and start time.');
  if(typeof current.data.workerQualificationId!=='string'||typeof current.data.roomId!=='string')throw badState('The original worker and room must both be verifiable.');
  const [review]=await tx.select().from(items).where(and(scope(tenantId,'request_slot_review'),eq(items.id,reviewId))).limit(1);
  if(!review)throw notFound();
  if(review.status!=='recorded'||review.version!==reviewVersion||review.data.visitId!==current.id||review.data.visitVersion!==current.version)
    throw badState('The saved timing review no longer matches this exact booking version.');
  const [request]=await tx.select().from(items).where(and(scope(tenantId,'staff_request_intake'),eq(items.id,String(review.data.requestId)))).limit(1);
  if(!request)throw notFound();
  if(request.status!=='pending'||request.version!==review.data.requestVersion||request.data.requestType!=='alternate_time'||
    request.data.visitId!==current.id||request.data.visitVersion!==current.version||request.data.petId!==current.data.petId||
    request.data.preferredDate!==review.data.checkedDate||review.data.checkedDate!==data.date)
    throw badState('The original staff request is no longer pending on this booking and date.');
  const compared=await tx.select({id:items.id,data:items.data}).from(items).where(and(scope(tenantId,'request_slot_review'),
    eq(items.status,'recorded'),sql`${items.data}->>'requestId'=${request.id} and ${items.data}->>'requestVersion'=${String(request.version)}`))
    .limit(101);
  const times=compared.map(row=>({id:row.id,time:exactReviewTime(row.data.checkedAt)}));
  const newest=times.reduce((best,row)=>Math.max(best,row.time),Number.NEGATIVE_INFINITY);
  const latest=times.filter(row=>row.time===newest);
  if(compared.length>100||latest.length!==1||latest[0].id!==review.id)
    throw badState('The latest timing check is unclear or changed. Record a new review before applying.');
  const [pet]=await tx.select({id:items.id,data:items.data}).from(items).where(and(scope(tenantId,'pet_profile'),eq(items.id,String(request.data.petId)))).limit(1);
  const [household]=await tx.select({id:items.id}).from(items).where(and(scope(tenantId,'household'),eq(items.id,String(request.data.householdId)))).limit(1);
  if(!pet||!household||pet.data.householdId!==household.id)throw notFound();
  let slots:unknown;
  try{slots=JSON.parse(String(review.data.results));}catch{throw badState('The saved option could not be verified.');}
  if(!Array.isArray(slots)||slots.length<1||slots.length>2||
    !slots.some(row=>row&&typeof row==='object'&&row.time===data.startTime&&row.verdict==='recorded_checks_passed'&&
      Array.isArray(row.blocked)&&row.blocked.length===0&&Array.isArray(row.unknown)&&row.unknown.length===0))
    throw badState('Only a previously checked option with no recorded blocks can be applied.');
  if(current.data.date===data.date&&current.data.startTime===data.startTime)throw badState('The appointment already has that date and time.');
  await enforceOwnerTimingMove(tx,tenantId,request,actorId,badState);
  // This writes only the manager receipt. The existing parent PATCH still
  // runs all normal booked→booked guards and performs the single CAS update.
  // The receipt is rolled back if any later check or the update fails.
  const [receipt]=await tx.insert(items).values({tenantId,moduleSlug:slug,itemType:'industry_v1:'+kind,status:'recorded',
    title:'Reviewed timing option applied internally',createdByUserId:actorId,data:{
      visitId:current.id,requestId:request.id,requestVersion:request.version,slotReviewId:review.id,slotReviewVersion:review.version,
      previousVisitVersion:current.version,appliedVisitVersion:current.version+1,originalDate:current.data.date,
      originalTime:current.data.startTime,newDate:data.date,newTime:data.startTime,appliedAt:new Date().toISOString(),appliedBy:actorId,
    }}).returning({id:items.id,itemType:items.itemType});
  await tx.insert(activityFeed).values({tenantId,userId:actorId,action:'pet_reviewed_request_slot_applied',
    entityType:receipt.itemType,entityId:receipt.id,metadata:{moduleSlug:slug,visitId:current.id,version:current.version+1}});
}
