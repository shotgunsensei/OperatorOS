import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {planPetClassSeries} from './pet-class-calendar.js';
import {petRoomInterval} from './pet-room-capacity.js';
import {petContract} from './pet.js';
import {activePetWorker,enforcePetWorker} from './pet-workers.js';
import {enforcePetVisitSchedule} from './pet-visit-schedule.js';

type Data=Record<string,string|number|boolean|null>;
type Item=typeof items.$inferSelect;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const slug='pet-service-manager';

export async function enforcePetPrivateSeries({tx,tenantId,next,current,actorId,badState,notFound,checkVisit}:{
  tx:Tx;tenantId:string;next:{status:string;data:Data};current?:Item;actorId:string;
  badState(message:string):Error;notFound():Error;checkVisit(next:{status:string;data:Data},localError:(message:string)=>Error):Promise<void>;
}){
  const data=next.data;
  if(['preview','workerLabel','roomLabel'].some(key=>data[key]!==current?.data[key]))
    throw badState('The schedule and assigned labels are determined by the server.');
  if(current&&next.status==='voided')return;
  if(current&&Object.keys(current.data).some(key=>current.data[key]!==data[key]))
    throw badState('Reviewed series terms cannot change. Void the draft and create a new preview.');
  const scope=(type:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+type),isNull(items.deletedAt));
  const parent=async(type:string,id:unknown)=>{
    const [row]=await tx.select().from(items).where(and(scope(type),eq(items.id,String(id)))).limit(1);
    if(!row)throw notFound();
    return row;
  };
  const qualification=await parent('worker_qualification',data.workerQualificationId);
  const room=await parent('pet_room',data.roomId);
  const worker=await activePetWorker(tx,tenantId,{id:String(qualification.data.workerId)});
  if(qualification.status!=='qualified'||!worker?.name?.trim())throw badState('Choose a qualified active worker.');
  if(room.status!=='available')throw badState('Choose an available room.');
  const workerLabel=worker.name.trim(),roomLabel=String(room.data.roomLabel);
  if(workerLabel.length>100||roomLabel.length>140)throw badState('Use a valid worker and room label for this series.');
  if(data.packageId){
    const entitlement=await parent('visit_package',data.packageId);
    if(entitlement.data.petId!==data.petId)throw badState('Choose a visit package for this pet.');
  }
  const zone=String(data.timeZone);
  const [zoneConflict]=await tx.select({id:items.id}).from(items).where(and(eq(items.tenantId,tenantId),
    eq(items.moduleSlug,slug),isNull(items.deletedAt),inArray(items.itemType,['industry_v1:class_series','industry_v1:private_visit_series']),
    sql`${items.status} in ('draft','published') and ${items.data}->>'timeZone'<>${zone}`)).limit(1);
  if(zoneConflict)throw badState('Use the workspace series time zone already in use.');
  const turnaround=Number(room.data.turnaroundMinutes);
  if(!petRoomInterval(String(data.startTime),Number(data.duration),turnaround))
    throw badState('The visit and room turnaround must fit on the same local date.');
  let dates:ReturnType<typeof planPetClassSeries>;
  try{dates=planPetClassSeries(String(data.startsOn),String(data.startTime),zone,Number(data.sessions),Number(data.duration)+turnaround);}
  catch(error){throw badState((error instanceof Error?error.message:'Could not resolve the local schedule.').replaceAll('class','visit'));}
  const rendered=JSON.stringify(dates);
  if(!current){
    Object.assign(data,{preview:rendered,workerLabel,roomLabel});
    return;
  }
  if(current.status!=='draft'||next.status!=='published')return;
  if(current.data.preview!==rendered||current.data.workerLabel!==workerLabel||current.data.roomLabel!==roomLabel)
    throw badState('The time-zone rules or assignment labels changed. Void the draft and preview again.');
  // The enclosing tenant/module lock covers every normal booking. Each insert
  // is visible to the next reservation; any failed guard rolls ALL back.
  for(const {date} of dates){
    const booking={status:'booked',data:petContract.service_booking.parse({
      petId:data.petId,workerQualificationId:data.workerQualificationId,roomId:data.roomId,packageId:data.packageId,
      serviceType:data.serviceType,date,startTime:data.startTime,duration:data.duration,staff:workerLabel,location:roomLabel,
      instruction:'',followUp:'',
    })};
    const slotError=(reason:string)=>badState(date+': '+reason+' No visits were created.');
    await enforcePetVisitSchedule({tx,tenantId,next:booking,badState:slotError});
    await enforcePetWorker({tx,tenantId,kind:'service_booking',next:booking,actorId,manager:true,badState:slotError,notFound});
    await checkVisit(booking,slotError);
    petContract.service_booking.validateState(booking);
    const [inserted]=await tx.insert(items).values({tenantId,moduleSlug:slug,itemType:'industry_v1:service_booking',
      status:'booked',title:String(data.label),createdByUserId:actorId,
      data:{...booking.data,visitSeriesId:current.id,seriesOriginalDate:date}}).returning({id:items.id});
    await tx.insert(activityFeed).values({tenantId,userId:actorId,action:slug+'_industry_created',entityType:'industry_v1:service_booking',
      entityId:inserted.id,metadata:{moduleSlug:slug,status:'booked',source:'private_visit_series',seriesId:current.id}});
  }
}
