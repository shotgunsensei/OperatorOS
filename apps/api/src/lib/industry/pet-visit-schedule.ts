import {and,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';

type Data=Record<string,string|number|boolean|null>;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const slug='pet-service-manager';
export async function enforcePetVisitSchedule({tx,tenantId,next,current,badState}:{
  tx:Tx;tenantId:string;next:{status:string;data:Data};current?:{id:string;data:Record<string,unknown>};badState(message:string):Error;
}){
  if(next.data.visitSeriesId!==current?.data.visitSeriesId||next.data.seriesOriginalDate!==current?.data.seriesOriginalDate)
    throw badState('Occurrence references are issued by the series and cannot be changed.');
  if(next.status!=='booked')return;
  const sameDay=await tx.select({id:items.id,data:items.data}).from(items).where(and(
    eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt),eq(items.itemType,'industry_v1:service_booking'),
    sql`${items.data}->>'date'=${next.data.date}`,sql`${items.status} in ('booked','arrived')`,
    sql`(${items.data}->>'petId'=${next.data.petId} or lower(${items.data}->>'staff')=lower(${next.data.staff}) or exists(
      select 1 from module_workflow_items mine join module_workflow_items theirs
        on theirs.tenant_id=mine.tenant_id and theirs.module_slug=mine.module_slug and theirs.item_type=mine.item_type
        and theirs.data->>'workerId'=mine.data->>'workerId'
      where mine.tenant_id=${tenantId} and mine.module_slug=${slug} and mine.item_type='industry_v1:worker_qualification'
        and mine.deleted_at is null and theirs.deleted_at is null and mine.id::text=${next.data.workerQualificationId??null}
        and theirs.id::text=${items.data}->>'workerQualificationId'))`));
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
