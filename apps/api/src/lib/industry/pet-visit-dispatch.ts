import {petCoverageEvidence} from './pet-worker-coverage.js';
import {enforcePetRequestSlotReview} from './pet-request-slot-review.js';
import {enforcePetStaffRequestIntake} from './pet-staff-request-intake.js';
import {and,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {assertPetEligibleOnDate} from './pet-eligibility.js';
import {petRoomInterval} from './pet-room-capacity.js';
import {activePetWorker,enforcePetWorker} from './pet-workers.js';
import {petContract} from './pet.js';

type Data=Record<string,string|number|boolean|null>;
type Item=typeof items.$inferSelect;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const slug='pet-service-manager';

export async function enforcePetVisitDispatch({tx,tenantId,kind,next,current,actorId,badState,notFound}:{
  tx:Tx;tenantId:string;kind:string;next:{status:string;data:Data};current?:Item;actorId:string;badState(message:string):Error;
  notFound():Error;
}) {
  if(kind==='request_slot_review'){
    await enforcePetRequestSlotReview({tx,tenantId,next,current,actorId,badState,notFound});
    return;
  }
  if(kind==='staff_request_intake'){
    await enforcePetStaffRequestIntake({tx,tenantId,next,current,actorId,badState,notFound});
    return;
  }
  if(kind!=='visit_dispatch')return;
  if(current&&(Object.hasOwn(next.data,'coverageProof')||Object.hasOwn(next.data,'expectedVisitVersion')))throw badState('Dispatch evidence is recorded only when opening an incident.');
  const scope=(record:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),
    isNull(items.deletedAt),eq(items.itemType,'industry_v1:'+record));
  const serverOwned=['originalQualificationId','originalWorkerId','originalStaff','originalBookingVersion',
    'visitDate','visitTime','replacementWorkerId','replacementStaff','reassignedBookingVersion'];
  if(serverOwned.some(key=>next.data[key]!==current?.data[key]))
    throw badState('Original assignment and dispatch receipt are recorded by the server.');
  if(!current&&(next.data.resolutionNote||next.data.replacementQualificationId!==undefined))
    throw badState('Record the incident before making an assignment decision.');
  if(current&&['incident','incidentNote'].some(key=>current.data[key]!==next.data[key]))
    throw badState('The original incident cannot be changed.');
  if(current&&next.status==='closed_no_change')return;
  const visitId=String(next.data.visitId);
  const [booking]=await tx.select().from(items).where(and(scope('service_booking'),eq(items.id,visitId))).limit(1);
  if(!booking)throw notFound();
  if(booking.status!=='booked'||typeof booking.data.workerQualificationId!=='string')
    throw badState('Dispatch requires an assigned visit that has not checked in.');
  if(!current){
    if(next.data.expectedVisitVersion!==undefined&&next.data.expectedVisitVersion!==booking.version)
      throw badState('This exact appointment changed. Reopen it from the agenda before reporting dispatch.');
    delete next.data.expectedVisitVersion;
    if(next.data.incident==='coverage_gap'){
      const proof=next.data.coverageProof;
      delete next.data.coverageProof;
      const found=await petCoverageEvidence(tx,tenantId,booking);
      if(typeof proof!=='string'||found?.proof!==proof)
        throw badState('This recorded coverage issue changed. Check the exact current booking and assignment again.');
      next.data.incidentNote='Recorded qualification or worker availability requires a manager coverage decision.';
    }
    const [open]=await tx.select({id:items.id}).from(items).where(and(scope('visit_dispatch'),eq(items.status,'open'),
      sql`${items.data}->>'visitId'=${visitId}`)).limit(1);
    if(open)throw badState('This visit already has an open dispatch incident.');
    const [assigned]=await tx.select({data:items.data}).from(items)
      .where(and(scope('worker_qualification'),eq(items.id,booking.data.workerQualificationId))).limit(1);
    if(!assigned)throw notFound();
    next.data.originalQualificationId=booking.data.workerQualificationId;
    next.data.originalWorkerId=String(assigned.data.workerId);
    next.data.originalStaff=String(booking.data.staff);
    next.data.originalBookingVersion=booking.version;
    next.data.visitDate=String(booking.data.date);
    next.data.visitTime=String(booking.data.startTime);
    return;
  }
  if(next.status!=='reassigned'||typeof next.data.replacementQualificationId!=='string')return;
  if(booking.version!==current.data.originalBookingVersion||booking.data.workerQualificationId!==current.data.originalQualificationId)
    throw badState('The booking changed after this incident. Close it without changes and open a new incident if needed.');
  const [pass]=await tx.select().from(items)
    .where(and(scope('worker_qualification'),eq(items.id,next.data.replacementQualificationId))).limit(1);
  if(!pass)throw notFound();
  const backupId=pass.data.workerId;
  if(typeof backupId!=='string'||backupId===current.data.originalWorkerId)
    throw badState('Select a different worker for backup coverage.');
  const backup=await activePetWorker(tx,tenantId,{id:backupId});
  if(!backup?.name?.trim())throw badState('The replacement account is not available.');
  const candidate=petContract.service_booking.parse({...booking.data,
    workerQualificationId:next.data.replacementQualificationId,staff:backup.name.trim()});
  await enforcePetWorker({tx,tenantId,kind:'service_booking',next:{status:'booked',data:candidate},current:booking,
    actorId,manager:true,badState,notFound});
  await assertPetEligibleOnDate(tx,tenantId,String(booking.data.petId),String(booking.data.date),badState,booking.data.serviceType);
  const time=petRoomInterval(String(booking.data.startTime),Number(booking.data.duration),0);
  if(!time)throw badState('The visit time is not valid.');
  const conflicts=await tx.execute<{data:Record<string,unknown>}>(sql`
    select visit.data from module_workflow_items visit
    left join module_workflow_items qualification on qualification.tenant_id=visit.tenant_id and qualification.module_slug=visit.module_slug
      and qualification.item_type='industry_v1:worker_qualification' and qualification.deleted_at is null
      and qualification.id::text=visit.data->>'workerQualificationId'
    where visit.tenant_id=${tenantId} and visit.module_slug=${slug} and visit.item_type='industry_v1:service_booking'
      and visit.deleted_at is null and visit.id<>${visitId} and visit.data->>'date'=${String(booking.data.date)}
      and visit.status in ('booked','arrived','completed') and
      (qualification.data->>'workerId'=${backupId} or (visit.data->>'workerQualificationId' is null
        and lower(visit.data->>'staff')=lower(${backup.name.trim()})))`);
  if(conflicts.rows.some(({data})=>{
    const other=petRoomInterval(String(data.startTime),Number(data.duration),0);
    return !other||(time.start<other.end&&other.start<time.end);
  }))throw badState('The replacement worker has an overlapping visit.');
  // No new visit or debit: same scope, date, pet, room and package, only worker.
  const [updated]=await tx.update(items).set({data:candidate,updatedAt:new Date(),version:booking.version+1})
    .where(and(scope('service_booking'),eq(items.id,visitId),eq(items.version,booking.version),eq(items.status,'booked')))
    .returning({version:items.version});
  if(!updated)throw badState('The booking changed. Refresh before recording dispatch.');
  next.data.replacementWorkerId=backupId;
  next.data.replacementStaff=backup.name.trim();
  next.data.reassignedBookingVersion=updated.version;
  await tx.insert(activityFeed).values({tenantId,userId:actorId,action:slug+'_industry_updated',
    entityType:'industry_v1:service_booking',entityId:visitId,metadata:{moduleSlug:slug,from:booking.status,status:'booked',
      version:updated.version,source:'backup_dispatch',incidentId:current.id}});
}
