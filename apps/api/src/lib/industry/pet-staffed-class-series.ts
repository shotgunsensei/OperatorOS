import {and,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {activePetWorker} from './pet-workers.js';
import {assertPetWorkerNotAbsent} from './pet-worker-time-off.js';
import {assertClassTrainerSchedule,exactStaffingClass,petClassStaffingKind} from './pet-class-staffing.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Fields=Record<string,string|number|boolean|null>;
type Planned={date:string;startsAtUtc:string};
const slug='pet-service-manager';
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export async function verifyWholePetSeriesTrainer({tx,tenantId,seriesId,data,preview,badState}:{
  tx:Tx;tenantId:string;seriesId:string;data:Fields;preview:Planned[];badState:(message:string)=>Error;
}){
  if(typeof data.trainerQualificationId!=='string'||typeof data.trainerQualificationVersion!=='number')
    throw badState('Choose one exact dated trainer qualification.');
  const id=data.trainerQualificationId,version=data.trainerQualificationVersion;
  const [qualification]=await tx.select({data:items.data,version:items.version,status:items.status}).from(items).where(and(
    eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:worker_qualification'),
    isNull(items.deletedAt),eq(items.id,id))).limit(1);
  const workerId=qualification?.data.workerId;
  if(!qualification||qualification.status!=='qualified'||qualification.version!==version||typeof workerId!=='string'||!uuid.test(workerId)||
    typeof qualification.data.effectiveFrom!=='string'||typeof qualification.data.validThrough!=='string'||
    !await activePetWorker(tx,tenantId,{id:workerId}))throw badState('The selected trainer qualification changed. Review the current dated qualification.');
  const clock=await tx.execute<{now:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as now`);
  const now=clock.rows[0]?.now;
  if(!Number.isFinite(now))throw badState('The current time could not be checked; no sessions were published.');
  for(const date of preview){
    const slot=exactStaffingClass({...date,seriesId,startTime:data.startTime,timeZone:data.timeZone,duration:data.duration});
    if(!slot||slot.start<=now)throw badState('Every regularly staffed session must have a verified future start. No sessions were opened.');
    if(qualification.data.effectiveFrom>slot.date||qualification.data.validThrough<slot.date)
      throw badState('The selected qualification does not cover every class date. No sessions were opened.');
    const blocked=()=>badState('The trainer is unavailable or conflicting evidence exists on '+slot.date+'. No sessions were opened.');
    await assertPetWorkerNotAbsent(tx,tenantId,workerId,slot.date,slot.localTime,slot.duration,blocked);
    await assertClassTrainerSchedule(tx,tenantId,seriesId,workerId,slot,blocked);
  }
  return {qualificationId:id,qualificationVersion:version,workerId,recordedAt:new Date(Math.floor(now)).toISOString()};
}
export async function writeInitialPetSeriesClaims(tx:Tx,tenantId:string,actorId:string,seriesId:string,
    classes:{id:string;version:number}[],proof:Awaited<ReturnType<typeof verifyWholePetSeriesTrainer>>){
  await tx.insert(items).values(classes.map(row=>({tenantId,moduleSlug:slug,itemType:petClassStaffingKind,status:'confirmed',
    title:'Internal class trainer staffing',createdByUserId:actorId,data:{classId:row.id,classVersion:row.version,seriesId,...proof}})));
}
