import {verifyWholePetSeriesTrainer,writeInitialPetSeriesClaims} from './pet-staffed-class-series.js';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {planPetClassSeries} from './pet-class-calendar.js';

type Data=Record<string,string|number|boolean|null>;
type Item=typeof items.$inferSelect;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const slug='pet-service-manager';

export async function enforcePetClassSeries({tx,tenantId,next,current,actorId,badState}:{
  tx:Tx;tenantId:string;next:{status:string;data:Data};current?:Item;actorId:string;badState(message:string):Error;
}) {
  const data=next.data;
  if(data.preview!==current?.data.preview)throw badState('The schedule preview is produced by the server.');
  const chooseTrainer=data.trainerQualificationId!==undefined||data.trainerQualificationVersion!==undefined;
  if(chooseTrainer&&(!current||current.status!=='draft'||next.status!=='published'))
    throw badState('Confirm trainer staffing only while publishing the exact reviewed draft.');
  if(current&&next.status==='cancelled')return;
  const scope=(kind:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),
    isNull(items.deletedAt),eq(items.itemType,'industry_v1:'+kind));
  const zone=String(data.timeZone);
  const [zoneConflict]=await tx.select({id:items.id}).from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),
    isNull(items.deletedAt),inArray(items.itemType,['industry_v1:class_series','industry_v1:private_visit_series']),
    sql`${items.status} in ('draft','published')`,sql`${items.data}->>'timeZone'<>${zone}`)).limit(1);
  if(zoneConflict)throw badState('Use the same business time zone as the other class series.');
  let preview:ReturnType<typeof planPetClassSeries>;
  try { preview=planPetClassSeries(String(data.startsOn),String(data.startTime),zone,Number(data.sessions),Number(data.duration)); }
  catch(error){throw badState(error instanceof Error?error.message:'Could not calculate the class schedule.');}
  const canonical=JSON.stringify(preview);
  if(!current){
    data.preview=canonical;
    return;
  }
  if(current.status!=='draft'||next.status!=='published')return;
  if(canonical!==current.data.preview)throw badState('The time-zone rules changed. Cancel this draft and preview again.');
  if(current.data.prerequisiteId!==data.prerequisiteId||Object.keys(current.data).some(key=>current.data[key]!==data[key]))
    throw badState('Series settings cannot be edited. Cancel the draft and make a new preview.');
  const conflicts=await tx.select({data:items.data}).from(items).where(and(scope('group_class'),
    sql`${items.status}<>'cancelled'`,sql`lower(${items.data}->>'classLabel')=lower(${data.classLabel})`,
    sql`${items.data}->>'startTime'=${data.startTime}`));
  if(conflicts.some(row=>preview.some(occurrence=>occurrence.date===row.data.date)))
    throw badState('A class with this name is already scheduled at one of the preview times. No sessions were created.');
  const staffing=chooseTrainer?await verifyWholePetSeriesTrainer({tx,tenantId,seriesId:current.id,data,preview,badState}):null;
  // Existing tenant/module advisory lock serializes authoring. All child
  // sessions, their audits and the parent transition share one transaction.
  const copies=await tx.insert(items).values(preview.map(({date,startsAtUtc})=>({
    tenantId,moduleSlug:slug,itemType:'industry_v1:group_class',status:'open',
    title:String(data.classLabel),createdByUserId:actorId,
    data:{classLabel:data.classLabel,date,startTime:data.startTime,duration:data.duration,capacity:data.capacity,
      seriesId:current.id,timeZone:zone,startsAtUtc,...(data.prerequisiteId?{prerequisiteId:data.prerequisiteId}:{})},
  }))).returning({id:items.id,version:items.version});
  if(staffing){
    await writeInitialPetSeriesClaims(tx,tenantId,actorId,current.id,copies,staffing);
    Object.assign(data,{initialStaffingCount:copies.length,initialStaffingAt:staffing.recordedAt});
  }
  await tx.insert(activityFeed).values(copies.map(({id})=>({tenantId,userId:actorId,action:slug+'_industry_created',
    entityType:'industry_v1:group_class',entityId:id,metadata:{moduleSlug:slug,status:'open',source:'series'}})));
}
