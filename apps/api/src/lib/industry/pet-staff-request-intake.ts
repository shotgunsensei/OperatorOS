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

export async function enforcePetStaffRequestIntake({tx,tenantId,next,current,actorId,badState,notFound}:{
  tx:Tx;tenantId:string;next:{status:string;data:Data};current?:Item;actorId:string;badState(message:string):Error;notFound():Error;
}){
  const data=next.data;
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
