import {and,asc,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {moduleWorkflowItems as rows} from '../../schema.js';
import {petEligibleOnDate} from './pet-eligibility.js';
import {petHasClassPrerequisite} from './pet-class-prerequisite.js';
import {normalizePetClassZone,petClassAttendanceWindow} from './pet-class-calendar.js';
import {petRoomInterval} from './pet-room-capacity.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const scope=(tenantId:string,kind:string)=>and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,'pet-service-manager'),
  isNull(rows.deletedAt),eq(rows.itemType,'industry_v1:'+kind));
function date(value:unknown):value is string {
  return typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&
    new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
}
function timing(data:Record<string,unknown>){
  if(!date(data.date)||typeof data.startTime!=='string'||typeof data.duration!=='number'||
    !petRoomInterval(data.startTime,data.duration,0))return null;
  if(data.timeZone===undefined&&data.startsAtUtc===undefined&&data.seriesId===undefined)
    return {date:data.date,localTime:data.startTime,timeZone:null};
  if(typeof data.timeZone!=='string'||typeof data.startsAtUtc!=='string'||
    data.seriesId!==undefined&&(typeof data.seriesId!=='string'||!uuid.test(data.seriesId)))return null;
  if(!petClassAttendanceWindow(data))return null;
  try{
    const ms=Date.parse(data.startsAtUtc),zone=normalizePetClassZone(data.timeZone);
    if(!Number.isFinite(ms)||new Date(ms).toISOString()!==data.startsAtUtc)return null;
    const format=new Intl.DateTimeFormat('en-US',{timeZone:zone,calendar:'gregory',numberingSystem:'latn',
      year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
    const local=Object.fromEntries(format.formatToParts(ms).map(part=>[part.type,part.value]));
    if(local.year+'-'+local.month+'-'+local.day!==data.date||local.hour+':'+local.minute!==data.startTime)return null;
    return {date:data.date,localTime:data.startTime,timeZone:zone};
  }catch{return null;}
}
type Reason='eligibility_not_clear'|'prior_attendance_missing'|'prior_class_unverified'|'pet_record_unverified';

export async function readPetClassReadiness(tx:Tx,tenantId:string,classId:string,expectedVersion:number){
  const [session]=await tx.select({data:rows.data,status:rows.status,version:rows.version}).from(rows)
    .where(and(scope(tenantId,'group_class'),eq(rows.id,classId))).limit(1);
  if(!session)return {state:'not_found' as const};
  if(session.version!==expectedVersion||session.status!=='open')return {state:'stale' as const};
  const time=timing(session.data);
  if(!time)return {state:'unverified' as const,classId,version:session.version,reason:'occurrence_time' as const};
  const roster=await tx.select({id:rows.id,version:rows.version,petId:sql<string|null>`${rows.data}->>'petId'`}).from(rows)
    .where(and(scope(tenantId,'class_enrollment'),eq(rows.status,'reserved'),sql`${rows.data}->>'classId'=${classId}`))
    .orderBy(asc(rows.id)).limit(21);
  if(roster.length>20)return {state:'unverified' as const,classId,version:session.version,reason:'roster_size' as const};
  const required=session.data.prerequisiteId;
  let priorVerified=required===undefined||required===null;
  if(typeof required==='string'&&uuid.test(required)){
    const [prior]=await tx.select({status:rows.status,data:rows.data}).from(rows)
      .where(and(scope(tenantId,'group_class'),eq(rows.id,required))).limit(1);
    priorVerified=prior?.status==='completed'&&date(prior.data.date)&&prior.data.date<time.date;
  }
  const entries=[];
  for(const reservation of roster){
    const [pet]=reservation.petId&&uuid.test(reservation.petId)?await tx.select({title:rows.title}).from(rows)
      .where(and(scope(tenantId,'pet_profile'),eq(rows.id,reservation.petId))).limit(1):[];
    const petName=pet?.title.replace(/[\x00-\x1f\x7f]+/g,' ').trim().slice(0,160);
    const reasons:Reason[]=[];
    if(!petName||!reservation.petId)reasons.push('pet_record_unverified');
    else{
      if(!await petEligibleOnDate(tx,tenantId,reservation.petId,time.date,'training'))reasons.push('eligibility_not_clear');
      if(!priorVerified)reasons.push('prior_class_unverified');
      else if(!await petHasClassPrerequisite(tx,tenantId,required,reservation.petId))reasons.push('prior_attendance_missing');
    }
    entries.push({reservationId:reservation.id,reservationVersion:reservation.version,pet:petName||'Unverified pet',
      verdict:reasons.some(reason=>reason==='eligibility_not_clear'||reason==='prior_attendance_missing')?'blocked':
        reasons.length?'unknown':'checks_passed',reasons});
  }
  return {state:'checked' as const,classId,version:session.version,time,entries};
}
