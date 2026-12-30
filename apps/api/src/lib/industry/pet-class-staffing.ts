import {and,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {moduleWorkflowItems as rows} from '../../schema.js';
import {petClassAttendanceWindow} from './pet-class-calendar.js';
import {petRoomInterval} from './pet-room-capacity.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
export const petClassStaffingKind='industry_v1:private_class_staffing';
export const petClassStaffingReleaseKind='industry_v1:private_class_staffing_release';
const pet='pet-service-manager';
export const petClassScope=(tenantId:string,kind:string)=>and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,pet),
  eq(rows.itemType,kind),isNull(rows.deletedAt));
export function exactStaffingClass(data:Record<string,unknown>){
  const window=petClassAttendanceWindow(data);
  if(!window||window==='legacy'||typeof data.date!=='string'||typeof data.startTime!=='string'||typeof data.duration!=='number'||typeof data.timeZone!=='string'||typeof data.startsAtUtc!=='string')return null;
  const span=petRoomInterval(data.startTime,data.duration,0);if(!span)return null;
  return {date:data.date,localTime:data.startTime,duration:data.duration,timeZone:data.timeZone,
    startsAtUtc:data.startsAtUtc,start:window.start,end:window.end,span};
}
// A native standalone zoned class has no series lineage. Its exact canonical
// civil/UTC window is independently verified. Series classes still require a
// current same-tenant published parent and cannot fall back to standalone.
export async function hasCurrentPetClassStaffingLineage(tx:Tx,t:string,data:Record<string,unknown>){
  if(!exactStaffingClass(data))return false;
  if(!Object.hasOwn(data,'seriesId'))return true;
  if(typeof data.seriesId!=='string')return false;
  const [series]=await tx.select({id:rows.id}).from(rows).where(and(petClassScope(t,'industry_v1:class_series'),eq(rows.id,data.seriesId),eq(rows.status,'published'))).limit(1).for('share');
  return Boolean(series);
}
type ClassSlot=NonNullable<ReturnType<typeof exactStaffingClass>>;
async function currentStaffedClasses(tx:Tx,tenantId:string,workerId:string,date:string,except=''){
  const prev=new Date(Date.parse(date+'T00:00:00Z')-86400000).toISOString().slice(0,10);
  const next=new Date(Date.parse(date+'T00:00:00Z')+86400000).toISOString().slice(0,10);
  const found=await tx.execute<{data:Record<string,unknown>;classVersion:number;classId:string;claimVersion:string}>(sql`
    select c.data, c.version as "classVersion", c.id::text as "classId", claim.data->>'classVersion' as "claimVersion"
    from module_workflow_items claim join module_workflow_items c on c.tenant_id=claim.tenant_id and c.module_slug=claim.module_slug
      and c.item_type='industry_v1:group_class' and c.id::text=claim.data->>'classId'
    where claim.tenant_id=${tenantId} and claim.module_slug=${pet} and claim.item_type=${petClassStaffingKind}
      and claim.deleted_at is null and claim.status='confirmed' and claim.data->>'workerId'=${workerId}
      and c.deleted_at is null and c.status in ('open','completed') and c.id::text<>${except}
      and c.data->>'date' between ${prev} and ${next}
      and not exists(select 1 from module_workflow_items rel where rel.tenant_id=claim.tenant_id and rel.module_slug=claim.module_slug
        and rel.item_type=${petClassStaffingReleaseKind} and rel.status='released' and rel.deleted_at is null
        and rel.data->>'staffingId'=claim.id::text)
    limit 101`);
  return found.rows;
}
const overlaps=(a:{start:number;end:number},b:{start:number;end:number})=>a.start<b.end&&b.start<a.end;

export async function assertClassTrainerSchedule(tx:Tx,tenantId:string,classId:string,workerId:string,slot:ClassSlot,badState:(message:string)=>Error){
  const classes=await currentStaffedClasses(tx,tenantId,workerId,slot.date,classId);
  // A completed class may have moved only from open to completed, advancing the
  // record version. Its date/time are immutable under native class rules.
  if(classes.length>100||classes.some(row=>{
    const other=exactStaffingClass(row.data);return !other||overlaps(slot,other);
  }))throw badState('A confirmed trainer class overlaps, or existing class staffing could not be verified.');
  const visits=await tx.execute<{data:Record<string,unknown>}>(sql`
    select v.data from module_workflow_items v
    left join module_workflow_items q on q.tenant_id=v.tenant_id and q.module_slug=v.module_slug and q.deleted_at is null
      and q.item_type='industry_v1:worker_qualification' and q.id::text=v.data->>'workerQualificationId'
    where v.tenant_id=${tenantId} and v.module_slug=${pet} and v.item_type='industry_v1:service_booking'
      and v.deleted_at is null and v.status in ('booked','arrived','completed') and v.data->>'date'=${slot.date}
      and (q.data->>'workerId'=${workerId} or q.id is null)
    limit 101`);
  if(visits.rows.length>100||visits.rows.some(({data})=>{
    const other=petRoomInterval(String(data.startTime),Number(data.duration),0);return !other||overlaps(slot.span,other);
  }))throw badState('The trainer has an overlapping visit, or an overlapping visit has no verified worker assignment.');
}

export async function assertNoPetClassStaffingVisitConflict(tx:Tx,tenantId:string,workerId:string,date:string,
    time:string,duration:number,badState:(message:string)=>Error){
  const span=petRoomInterval(time,duration,0);
  if(!span)return;
  const classes=await currentStaffedClasses(tx,tenantId,workerId,date);
  if(classes.length>100||classes.some(({data})=>{
    const other=exactStaffingClass(data);
    return !other||other.date===date&&overlaps(span,other.span);
  }))throw badState('The assigned worker has overlapping confirmed class staffing.');
}
