import {cancelPetUnusedMakeup,forbidOrdinaryMakeupCancellation} from './pet-class-makeup-cancel.js';
import {and,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {assertPetEligibleOnDate,petEligibleOnDate} from './pet-eligibility.js';
import {closeClassQueue,enforcePetClassWaitlist,forbidDirectReservationWhenQueued} from './pet-class-waitlist.js';
import {checkPetClassPrerequisite,petHasClassPrerequisite} from './pet-class-prerequisite.js';
import {enforcePetClassGraduation} from './pet-class-graduation.js';
import {enforcePetClassMakeup} from './pet-class-makeup.js';
import {enforcePetClassSeries} from './pet-class-series.js';
import {guardVisitAgainstPetDropIn,recordPetDropIn} from './pet-class-drop-in.js';
import {petRoomInterval} from './pet-room-capacity.js';
import {petClassAttendanceWindow} from './pet-class-calendar.js';

type Data=Record<string,string|number|boolean|null>;
type Item=typeof items.$inferSelect;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const slot=(data:Record<string,unknown>)=>petRoomInterval(String(data.startTime),Number(data.duration),0);
const occupying=(state:string)=>['reserved','attended','no_show'].includes(state);

async function classConflict(tx:Tx,tenantId:string,petId:string,data:Record<string,unknown>,omittedClass:string|undefined,badState:(message:string)=>Error){
    const candidate=slot(data);
    if(!candidate)throw badState('Use a valid same-day service time.');
    const signed=await tx.execute<{data:Record<string,unknown>}>(sql`
      select session.data from module_workflow_items seat
      join module_workflow_items session on session.tenant_id=seat.tenant_id and session.module_slug=seat.module_slug
        and session.id::text=seat.data->>'classId'
      where seat.tenant_id=${tenantId} and seat.module_slug='pet-service-manager' and seat.item_type='industry_v1:class_enrollment'
        and seat.deleted_at is null and seat.status in ('reserved','attended') and seat.data->>'petId'=${petId}
        and session.item_type='industry_v1:group_class' and session.deleted_at is null and session.status<>'cancelled'
        and session.data->>'date'=${String(data.date)} and session.id::text<>${omittedClass??''}`);
    const overlaps=(other:Record<string,unknown>)=>{
      const scheduled=slot(other);
      return scheduled===null||(candidate.start<scheduled.end&&scheduled.start<candidate.end);
  }
    if(signed.rows.some(row=>overlaps(row.data)))throw badState('This pet already has an overlapping group class.');
    return overlaps;
}
export async function verifyPetClassMember(tx:Tx,tenantId:string,classId:string,petId:string,data:Data,badState:(message:string)=>Error,notFound:()=>Error){
  const scope=(record:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,'pet-service-manager'),isNull(items.deletedAt),eq(items.itemType,'industry_v1:'+record));
  const [pet]=await tx.select({id:items.id}).from(items).where(and(scope('pet_profile'),eq(items.id,petId))).limit(1);
  if(!pet)throw notFound();
  await assertPetEligibleOnDate(tx,tenantId,petId,String(data.date),badState,'training');
  if(!await petHasClassPrerequisite(tx,tenantId,data.prerequisiteId,petId))
    throw badState('This pet has no attended record for the required prerequisite class.');
  const overlaps=await classConflict(tx,tenantId,petId,data,classId,badState);
  const visits=await tx.select({data:items.data}).from(items).where(and(scope('service_booking'),
    sql`${items.data}->>'petId'=${petId}`,sql`${items.data}->>'date'=${String(data.date)}`,
    sql`${items.status} in ('booked','arrived','completed')`));
  if(visits.some(row=>overlaps(row.data)))throw badState('This pet already has an overlapping individual visit.');
}

export async function enforcePetGroupClass({tx,tenantId,kind,next,current,actorId,badState,notFound}:{
  tx:Tx;tenantId:string;kind:string;next:{status:string;data:Data};current?:Item;actorId:string;badState(message:string):Error;notFound():Error;
}) {
  if(kind==='class_graduation'){
    await enforcePetClassGraduation({tx,tenantId,next,current,actorId,badState,notFound});
    return;
  }
  if(kind==='class_makeup_cancel'){
    await cancelPetUnusedMakeup({tx,tenantId,current,data:next.data,actorId,badState,notFound});
    return;
  }
  if(kind==='class_makeup'){
    await enforcePetClassMakeup({tx,tenantId,next,current,actorId,badState,notFound,
      checkAdmission:seat=>enforcePetGroupClass({tx,tenantId,kind:'class_enrollment',next:seat,actorId,badState,notFound})});
    return;
  }
  if(kind==='class_series'){
    if(next.status!=='cancelled')await checkPetClassPrerequisite(tx,tenantId,next.data.prerequisiteId,
      String(next.data.startsOn),badState,notFound);
    await enforcePetClassSeries({tx,tenantId,next,current,actorId,badState});
    return;
  }
  if(kind==='group_class'&&!current&&next.data.seriesId)
    throw badState('Series sessions can only be created by publishing a valid series.');
  const scope=(record:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,'pet-service-manager'),
    isNull(items.deletedAt),eq(items.itemType,'industry_v1:'+record));
  if(kind==='group_class'&&!current){
    await checkPetClassPrerequisite(tx,tenantId,next.data.prerequisiteId,String(next.data.date),badState,notFound);
    const [seriesCollision]=await tx.select({id:items.id}).from(items).where(and(scope('group_class'),
      sql`${items.status}<>'cancelled' and (${items.data}->>'seriesId' is not null or ${typeof next.data.timeZone==='string'})`,
      sql`lower(${items.data}->>'classLabel')=lower(${next.data.classLabel})`,
      sql`${items.data}->>'date'=${next.data.date} and ${items.data}->>'startTime'=${next.data.startTime}`)).limit(1);
    if(seriesCollision)throw badState(typeof next.data.timeZone==='string'?'This class slot is already scheduled.':'This class slot is already scheduled by a series.');
  }
  const checkAttendanceClock=async(data:Data,outcome:string)=>{
    const window=petClassAttendanceWindow(data);
    if(window==='legacy')return;
    if(!window)throw badState('Class time cannot be verified. No attendance or completion was recorded.');
    const clock=await tx.execute<{now:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as now`);
    const now=clock.rows[0]?.now;
    if(typeof now!=='number'||!Number.isFinite(now)||now<(outcome==='attended'?window.start:window.end))
      throw badState(outcome==='attended'?'Record attendance at or after the published class start.':
        'Record absences or complete this class only at or after the published class end.');
  };
  const seats=async(classId:string)=>await tx.select({data:items.data,status:items.status}).from(items)
    .where(and(scope('class_enrollment'),sql`${items.data}->>'classId'=${classId}`));
  if(kind==='group_class'&&current&&current.status==='open'&&next.status!==current.status){
    if(next.status==='cancelled'&&!Object.hasOwn(current.data,'seriesId')&&current.data.timeZone&&current.data.startsAtUtc)
      throw badState('Use exact standalone class cancellation to verify all linked class evidence.');
    if(next.status==='completed')await checkAttendanceClock(current.data,next.status);
    const roster=await seats(current.id);
    if(roster.some(row=>row.status==='reserved'))throw badState('Resolve all reservations before closing this class.');
    if(next.status==='cancelled'&&roster.some(row=>row.status!=='cancelled'))throw badState('Classes with recorded attendance must be completed, not cancelled.');
    await closeClassQueue(tx,tenantId,current.id);
    return;
  }
  if(kind==='service_booking'&&next.status==='booked'){
    await classConflict(tx,tenantId,String(next.data.petId),next.data,undefined,badState);
    await guardVisitAgainstPetDropIn(tx,tenantId,next.data,badState);
    return;
  }
  if(kind!=='class_enrollment'&&kind!=='class_waitlist'&&kind!=='class_drop_in')return;
  const classId=String(next.data.classId), petId=String(next.data.petId);
  const [session]=await tx.select({data:items.data,status:items.status}).from(items)
    .where(and(scope('group_class'),eq(items.id,classId))).limit(1);
  if(!session)throw notFound();
  if(session.status!=='open')throw badState('This class is not open for attendance or enrollment.');
  const verifyMember=()=>verifyPetClassMember(tx,tenantId,classId,petId,session.data,badState,notFound);
  if(kind==='class_drop_in'){
    // Reuse the exact prerequisite, eligibility and existing pet conflict checks.
    await verifyMember();
    await forbidDirectReservationWhenQueued(tx,tenantId,classId,badState);
    const roster=await seats(classId);
    if(roster.some(row=>row.data.petId===petId&&row.status!=='cancelled'))throw badState('This pet already has a class seat.');
    if(roster.filter(row=>occupying(row.status)).length>=Number(session.data.capacity))throw badState('This class is full.');
    await recordPetDropIn({tx,tenantId,classId,petId,session:session.data,next:next.data,actorId,badState,notFound});
    const [seat]=await tx.insert(items).values({tenantId,moduleSlug:'pet-service-manager',itemType:'industry_v1:class_enrollment',
      status:'attended',createdByUserId:actorId,title:'Same-day drop-in',data:{classId,petId}}).returning({id:items.id});
    next.data.enrollmentId=seat.id;
    await tx.insert(activityFeed).values({tenantId,userId:actorId,action:'pet-service-manager_industry_created',
      entityType:'industry_v1:class_enrollment',entityId:seat.id,metadata:{moduleSlug:'pet-service-manager',status:'attended',source:'drop_in'}});
    return;
  }
  if(kind==='class_waitlist'){
    await enforcePetClassWaitlist({tx,tenantId,classId,actorId,next,current,capacity:Number(session.data.capacity),
      seats:await seats(classId),verifyMember,eligible:()=>petEligibleOnDate(tx,tenantId,petId,String(session.data.date),'training'),badState});
    return;
  }
  if(current&&current.data.petId!==petId)throw badState('A reservation cannot be transferred to another pet.');
  if(current&&['attended','no_show'].includes(next.status))await checkAttendanceClock(session.data,next.status);
  if(current&&next.status!=='attended'){
    if(kind==='class_enrollment'&&next.status==='cancelled')await forbidOrdinaryMakeupCancellation(tx,tenantId,current,badState);
    return;
  }
  await verifyMember();
  if(!current){
    await forbidDirectReservationWhenQueued(tx,tenantId,classId,badState);
    const roster=await seats(classId);
    if(roster.some(row=>row.data.petId===petId&&row.status!=='cancelled'))
      throw badState('This pet already has a record for this class.');
    if(roster.filter(row=>occupying(row.status)).length>=Number(session.data.capacity))
      throw badState('This class is full.');
  }
}
