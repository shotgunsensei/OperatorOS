import {petWorkerHoursEvidence} from './pet-worker-hours.js';
import {createHash} from 'node:crypto';
import {and,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {moduleWorkflowItems as rows} from '../../schema.js';
import {activePetWorker} from './pet-workers.js';
import {petRoomInterval} from './pet-room-capacity.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Visit=Pick<typeof rows.$inferSelect,'id'|'data'|'status'|'version'>;
const slug='pet-service-manager';
const limit=50;
const scope=(tenantId:string,kind:string)=>and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,slug),
  eq(rows.itemType,'industry_v1:'+kind),isNull(rows.deletedAt));
const appointmentStatuses=['booked','arrived'];
export function validCoverageDate(input:unknown):input is string{
  return typeof input==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(input)&&Number.isFinite(Date.parse(input+'T00:00:00Z'))&&
    new Date(input+'T00:00:00Z').toISOString().slice(0,10)===input;
}
const uuid=(input:unknown):input is string=>typeof input==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(input);
const interval=(data:Visit['data'])=>typeof data.startTime==='string'&&typeof data.duration==='number'
  ?petRoomInterval(data.startTime,data.duration,0):null;
type Code='unverified_schedule'|'named_only'|'unverified_qualification'|'qualification_revoked'|'outside_qualification'|'account_access_missing'|'recorded_time_off'|'unverified_time_off'|'recorded_working_hours'|'unverified_working_hours';

export async function petCoverageEvidence(tx:Tx,tenantId:string,visit:Visit){
  const data=visit.data;
  const date=validCoverageDate(data.date)?data.date:null;
  const slot=interval(data),time=slot&&typeof data.startTime==='string'?data.startTime:null;
  const base={visitId:visit.id,visitVersion:visit.version,date,time,status:visit.status};
  const issue=(code:Code,proof:string|null=null)=>({...base,code,proof});
  if(!appointmentStatuses.includes(visit.status)||!date||!time||!slot)return issue('unverified_schedule');
  if(data.workerQualificationId===undefined||data.workerQualificationId===null)return issue('named_only');
  if(!uuid(data.workerQualificationId))return issue('unverified_qualification');
  const [qual]=await tx.select({data:rows.data,status:rows.status,version:rows.version,id:rows.id}).from(rows)
    .where(and(scope(tenantId,'worker_qualification'),eq(rows.id,data.workerQualificationId))).limit(1);
  const workerId=qual?.data.workerId,from=qual?.data.effectiveFrom,through=qual?.data.validThrough;
  if(!qual||!uuid(workerId)||!validCoverageDate(from)||!validCoverageDate(through)||from>through||
    !['qualified','revoked'].includes(qual.status))return issue('unverified_qualification');
  const known=(code:Code,source:unknown=null)=>issue(code,createHash('sha256').update(JSON.stringify([
    'pet-worker-coverage-v1',tenantId,visit.id,visit.version,visit.status,date,time,data.duration,
    qual.id,qual.version,qual.status,workerId,from,through,code,source])).digest('hex'));
  if(qual.status==='revoked')return known('qualification_revoked');
  if(date<from||date>through)return known('outside_qualification');
  if(!await activePetWorker(tx,tenantId,{id:workerId}))return known('account_access_missing');
  const absences=await tx.select({id:rows.id,version:rows.version,data:rows.data}).from(rows)
    .where(and(scope(tenantId,'worker_time_off'),eq(rows.status,'active'),sql`${rows.data}->>'workerId'=${workerId}`))
    .orderBy(rows.id).limit(51);
  if(absences.length>50)return issue('unverified_time_off');
  const overlaps=[];
  const minute=(value:unknown)=>typeof value==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(value)
    ?Number(value.slice(0,2))*60+Number(value.slice(3)):NaN;
  for(const absence of absences){
    const entry=absence.data;
    if(!validCoverageDate(entry.from)||!validCoverageDate(entry.through)||entry.from>entry.through)return issue('unverified_time_off');
    if(date<entry.from||date>entry.through)continue;
    if(entry.fromTime===null&&entry.throughTime===null){overlaps.push([absence.id,absence.version]);continue;}
    const start=minute(entry.fromTime),end=minute(entry.throughTime);
    if(!Number.isFinite(start)||!Number.isFinite(end)||start>=end)return issue('unverified_time_off');
    if(slot.start<end&&start<slot.end)overlaps.push([absence.id,absence.version]);
  }
  if(overlaps.length)return known('recorded_time_off',overlaps);
  const hours=await petWorkerHoursEvidence(tx,tenantId,workerId,{date,startTime:time,duration:data.duration});
  if(hours.state==='outside')return known('recorded_working_hours',hours.source);if(hours.state==='unknown')return issue('unverified_working_hours');
  return null;
}

export async function listPetWorkerCoverage(tx:Tx,tenantId:string,date:string){
  const visits=await tx.select({id:rows.id,data:rows.data,status:rows.status,version:rows.version}).from(rows)
    .where(and(scope(tenantId,'service_booking'),sql`${rows.status} in ('booked','arrived') and ${rows.data}->>'date'=${date}`))
    .orderBy(sql`${rows.data}->>'startTime'`,rows.id).limit(limit+1);
  if(visits.length>limit)return {state:'unverified' as const,date,reason:'day_limit' as const};
  const evidence=[];
  for(const visit of visits){
    const entry=await petCoverageEvidence(tx,tenantId,visit);
    if(!entry)continue;
    if(!entry.proof||visit.status!=='booked'){evidence.push({...entry,proof:null,dispatch:'unavailable'});continue;}
    const [existing]=await tx.select({id:rows.id}).from(rows)
      .where(and(scope(tenantId,'visit_dispatch'),eq(rows.status,'open'),sql`${rows.data}->>'visitId'=${visit.id}`)).limit(1);
    evidence.push({...entry,proof:existing?null:entry.proof,dispatch:existing?'already_open':'ready'});
  }
  return {state:'checked' as const,date,checked:visits.length,evidence};
}
