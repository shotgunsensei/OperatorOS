import {and,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {resolvePetOccurrence} from './pet-class-calendar.js';
import {petRoomInterval} from './pet-room-capacity.js';

type Data=Record<string,string|number|boolean|null>;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const slug='pet-service-manager';
export async function enforcePetVisitSchedule({tx,tenantId,next,current,badState}:{
  tx:Tx;tenantId:string;next:{status:string;data:Data};current?:{id:string;data:Record<string,unknown>};badState(message:string):Error;
}){
  if(next.data.visitSeriesId!==current?.data.visitSeriesId||next.data.seriesOriginalDate!==current?.data.seriesOriginalDate)
    throw badState('Occurrence references are issued by the series and cannot be changed.');
  if(next.status!=='booked')return;
  if(current&&typeof current.data.visitSeriesId==='string'&&
    ['date','startTime','duration','roomId'].some(key=>next.data[key]!==current.data[key])){
    const scope=(kind:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt),
      eq(items.itemType,'industry_v1:'+kind));
    const [parent]=await tx.select({data:items.data}).from(items).where(and(scope('private_visit_series'),
      eq(items.id,current.data.visitSeriesId),eq(items.status,'published'))).limit(1);
    const series=parent?.data;
    if(!series||series.petId!==current.data.petId||series.serviceType!==current.data.serviceType||
      typeof series.timeZone!=='string'||typeof series.startTime!=='string'||typeof series.preview!=='string'||series.preview.length>1200||
      typeof current.data.seriesOriginalDate!=='string')
      throw badState('The exact published series and original occurrence could not be verified. No visit was moved.');
    try{
      const preview:unknown=JSON.parse(series.preview);
      if(!Array.isArray(preview)||preview.length<2||preview.length>12)throw new Error();
      const original=preview.filter(item=>item?.date===current.data.seriesOriginalDate);
      if(original.length!==1||original[0].startsAtUtc!==
        resolvePetOccurrence(current.data.seriesOriginalDate,series.startTime,series.timeZone,0).startsAtUtc)throw new Error();
    }catch{throw badState('The exact published series and original occurrence could not be verified. No visit was moved.');}
    let turnaround=0;
    if(typeof next.data.roomId==='string'){
      const [room]=await tx.select({data:items.data}).from(items).where(and(scope('pet_room'),
        eq(items.id,next.data.roomId),eq(items.status,'available'))).limit(1);
      if(!room||typeof room.data.turnaroundMinutes!=='number')throw badState('Choose an available room for this occurrence.');
      turnaround=room.data.turnaroundMinutes;
    }
    const date=String(next.data.date),start=String(next.data.startTime),duration=Number(next.data.duration);
    if(!petRoomInterval(start,duration,turnaround))throw badState('The visit and room turnaround must fit on the same calendar day.');
    try{resolvePetOccurrence(date,start,series.timeZone,duration+turnaround);}
    catch(error){throw badState((error instanceof Error?error.message:'The time could not be verified in the series time zone.')+
      ' No visit was moved.');}
  }
  const sameDay=await tx.select({id:items.id,data:items.data}).from(items).where(and(
    eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt),eq(items.itemType,'industry_v1:service_booking'),
    sql`${items.data}->>'date'=${next.data.date}`,sql`${items.status} in ('booked','arrived')`,
    // Exact tenant-scoped worker identities outrank display labels: two people
    // with the same name can cover different pets concurrently. Retain the
    // conservative name comparison when either qualification cannot be resolved.
    sql`(${items.data}->>'petId'=${next.data.petId} or coalesce((
      select lower(mine.data->>'workerId')=lower(theirs.data->>'workerId')
      from module_workflow_items mine join module_workflow_items theirs
        on theirs.tenant_id=mine.tenant_id and theirs.module_slug=mine.module_slug and theirs.item_type=mine.item_type
      where mine.tenant_id=${tenantId} and mine.module_slug=${slug} and mine.item_type='industry_v1:worker_qualification'
        and mine.deleted_at is null and theirs.deleted_at is null and mine.id::text=${next.data.workerQualificationId??null}
        and theirs.id::text=${items.data}->>'workerQualificationId'
        and mine.data->>'workerId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and theirs.data->>'workerId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      ), lower(${items.data}->>'staff')=lower(${next.data.staff})))`));
  const minutes=(time:unknown)=>{
    const [h,m]=String(time).split(':').map(Number);
    return h*60+m;
  };
  const start=minutes(next.data.startTime),end=start+Number(next.data.duration);
  if(end>1440)throw badState('Choose a visit that ends on the same day.');
  if(sameDay.some(row=>{
    const booked=minutes(row.data.startTime);
    return row.id!==current?.id&&start<booked+Number(row.data.duration)&&booked<end;
  }))throw badState('This pet or team member already has an overlapping visit.');
}
