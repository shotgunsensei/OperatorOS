import {and,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {activePetWorker} from './pet-workers.js';
import {assertPetWorkerNotAbsent} from './pet-worker-time-off.js';
import {petRoomInterval} from './pet-room-capacity.js';
import {petClassAttendanceWindow} from './pet-class-calendar.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Data=Record<string,string|number|boolean|null>;
const slug='pet-service-manager';

export async function recordPetDropIn({tx,tenantId,classId,petId,session,next,actorId,badState,notFound}:{
  tx:Tx;tenantId:string;classId:string;petId:string;session:Record<string,unknown>;next:Data;actorId:string;
  badState:(text:string)=>Error;notFound:()=>Error;
}){
  const scope=(type:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+type),isNull(items.deletedAt));
  const date=String(session.date);
  const window=petClassAttendanceWindow(session);
  const at=window&&window!=='legacy'?window.start:NaN;
  const span=petRoomInterval(String(session.startTime),Number(session.duration),0);
  const clock=await tx.execute<{now:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as now`);
  const now=clock.rows[0]?.now;
  if(next.date!==date||!span||!session.timeZone||!Number.isFinite(at)||!Number.isFinite(now)||
     now<at||now>=at+Number(session.duration)*60_000)
    throw badState('Record drop-ins only during the exact published, time-zoned class occurrence.');
  const [qualification]=await tx.select().from(items).where(and(scope('worker_qualification'),eq(items.id,String(next.qualificationId)))).limit(1);
  if(!qualification)throw notFound();
  const workerId=String(qualification.data.workerId);
  if(qualification.status!=='qualified'||String(qualification.data.effectiveFrom)>date||String(qualification.data.validThrough)<date||
    !await activePetWorker(tx,tenantId,{id:workerId}))throw badState('Choose a worker currently qualified for this class date.');
  await assertPetWorkerNotAbsent(tx,tenantId,workerId,date,String(session.startTime),Number(session.duration),badState);
  const [pet]=await tx.select({data:items.data}).from(items).where(and(scope('pet_profile'),eq(items.id,petId))).limit(1);
  const householdId=pet?.data.householdId;
  if(typeof householdId!=='string')throw notFound();
  const conflict=(other:Record<string,unknown>)=>{
    const slot=petRoomInterval(String(other.startTime),Number(other.duration),0);
    return !slot||(span.start<slot.end&&slot.start<span.end);
  };
  const visits=await tx.execute<{data:Record<string,unknown>}>(sql`
    select v.data from module_workflow_items v
    left join module_workflow_items p on p.tenant_id=v.tenant_id and p.module_slug=v.module_slug
      and p.item_type='industry_v1:pet_profile' and p.id::text=v.data->>'petId'
    left join module_workflow_items q on q.tenant_id=v.tenant_id and q.module_slug=v.module_slug
      and q.item_type='industry_v1:worker_qualification' and q.id::text=v.data->>'workerQualificationId'
    where v.tenant_id=${tenantId} and v.module_slug=${slug} and v.item_type='industry_v1:service_booking'
      and v.deleted_at is null and v.status in ('booked','arrived','completed') and v.data->>'date'=${date}
      and (p.data->>'householdId'=${householdId} or q.data->>'workerId'=${workerId} or
        (v.data->>'workerQualificationId' is null and nullif(v.data->>'staff','') is not null))
  `);
  // A legacy named worker is not verified; do not assume a simultaneous visit is staffed by someone else.
  if(visits.rows.some(row=>conflict(row.data)))throw badState('A household or worker visit overlaps, or the worker cannot be verified.');
  const classConflicts=await tx.execute<{data:Record<string,unknown>}>(sql`
    select c.data from module_workflow_items c
    where c.tenant_id=${tenantId} and c.module_slug=${slug} and c.item_type='industry_v1:group_class'
      and c.deleted_at is null and c.status<>'cancelled' and c.id::text<>${classId}
      and (c.data->>'date'=${date} or (c.data->>'startsAtUtc' is not null and
        c.data->>'date' between ${new Date(Date.parse(date+'T00:00:00Z')-86400000).toISOString().slice(0,10)}
        and ${new Date(Date.parse(date+'T00:00:00Z')+86400000).toISOString().slice(0,10)})) and exists (
        select 1 from module_workflow_items r
        left join module_workflow_items p on p.tenant_id=r.tenant_id and p.module_slug=r.module_slug
          and p.item_type='industry_v1:pet_profile' and p.id::text=r.data->>'petId'
        where r.tenant_id=c.tenant_id and r.module_slug=c.module_slug and r.deleted_at is null
          and r.data->>'classId'=c.id::text and (
            (r.item_type='industry_v1:class_enrollment' and r.status in ('reserved','attended') and p.data->>'householdId'=${householdId})
            or (r.item_type='industry_v1:class_drop_in' and r.status='recorded' and r.data->>'workerId'=${workerId})))
  `);
  if(classConflicts.rows.some(({data})=>{
    const start=typeof data.startsAtUtc==='string'?Date.parse(data.startsAtUtc):NaN;
    const duration=Number(data.duration)*60_000;
    return Number.isFinite(start)&&Number.isFinite(duration)? at<start+duration&&start<at+Number(session.duration)*60_000 : conflict(data);
  }))throw badState('A household or worker is already scheduled in an overlapping class.');
  Object.assign(next,{workerId,householdId,recordedBy:actorId,recordedAt:new Date(Math.floor(now)).toISOString(),
    startsAtUtc:session.startsAtUtc,timeZone:session.timeZone});
}

export async function guardVisitAgainstPetDropIn(tx:Tx,tenantId:string,data:Data,badState:(text:string)=>Error){
  const span=petRoomInterval(String(data.startTime),Number(data.duration),0);
  if(!span)return; // Standard scheduler owns invalid visit intervals.
  const matches=await tx.execute<{data:Record<string,unknown>}>(sql`
    select c.data from module_workflow_items r
    join module_workflow_items c on c.tenant_id=r.tenant_id and c.module_slug=r.module_slug
      and c.item_type='industry_v1:group_class' and c.id::text=r.data->>'classId'
    left join module_workflow_items p on p.tenant_id=r.tenant_id and p.module_slug=r.module_slug
      and p.item_type='industry_v1:pet_profile' and p.id::text=${data.petId}
    left join module_workflow_items q on q.tenant_id=r.tenant_id and q.module_slug=r.module_slug
      and q.item_type='industry_v1:worker_qualification' and q.id::text=${data.workerQualificationId??null}
    where r.tenant_id=${tenantId} and r.module_slug=${slug} and r.item_type='industry_v1:class_drop_in'
      and r.status='recorded' and r.deleted_at is null and c.status<>'cancelled' and c.deleted_at is null
      and r.data->>'date'=${data.date} and (p.data->>'householdId'=r.data->>'householdId' or
        q.data->>'workerId'=r.data->>'workerId' or ${typeof data.workerQualificationId!=='string'})
  `);
  if(matches.rows.some(({data})=>{
    const interval=petRoomInterval(String(data.startTime),Number(data.duration),0);
    return !interval||(span.start<interval.end&&interval.start<span.end);
  }))throw badState('A recorded class drop-in overlaps this household or worker visit.');
}
