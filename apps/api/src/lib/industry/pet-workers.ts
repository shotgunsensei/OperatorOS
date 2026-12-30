import {enforcePetWorkerHours} from './pet-worker-hours.js';
import {assertPetArrivalExceptionResolved} from './pet-arrival-exception.js';
import {enforcePetInvoiceEvidence} from './pet-invoice-evidence.js';
import {enforcePetHomeworkCorrection} from './pet-homework-correction.js';
import {assertNoPetClassStaffingVisitConflict} from './pet-class-staffing.js';
import {enforcePetSlotApply} from './pet-apply-request-slot.js';
import {enforcePetObservedTimeExport} from './pet-observed-time-export.js';
import {and,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {moduleWorkflowItems as items,tenantUsers,users} from '../../schema.js';
import {assertPetWorkerNotAbsent,enforcePetWorkerTimeOff} from './pet-worker-time-off.js';
import {attestPetCareChecklist} from './pet-care-checklist.js';
import {guardPetVisitTime} from './pet-visit-time.js';
import {resolveTenantModuleAccess} from '../tenant-entitlements.js';

type Data=Record<string,string|number|boolean|null>;
type Item=typeof items.$inferSelect;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const slug='pet-service-manager';
const type='industry_v1:worker_qualification';

export async function activePetWorker(tx: Pick<Tx,'select'>,tenantId:string,selector:{id:string}|{email:string}) {
  const [worker]=await tx.select({id:users.id,name:users.name}).from(tenantUsers)
    .innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(eq(tenantUsers.tenantId,tenantId),eq(users.status,'active'),
      'id' in selector ? eq(users.id,selector.id) : sql`lower(${users.email})=${selector.email}`)).limit(1);
  if(!worker)return undefined;
  const access=await resolveTenantModuleAccess(worker.id,tenantId,slug);
  return access.hasAccess&&['user','manager'].includes(access.accessLevel)?worker:undefined;
}

export async function enforcePetWorker({tx,tenantId,kind,next,current,actorId,manager,badState,notFound}: {
  tx:Tx;tenantId:string;kind:string;next:{status:string;data:Data};current?:Item;actorId:string;manager:boolean;
  badState(message:string):Error;notFound():Error;
}) {
  if(kind==='visit_invoice_evidence'){
    await enforcePetInvoiceEvidence({tx,tenantId,data:next.data,current,badState,notFound});
    return;
  }
  if(kind==='homework_correction'){
    await enforcePetHomeworkCorrection({tx,tenantId,data:next.data,current,actorId,badState,notFound});
    return;
  }
  if(kind==='visit_time_export_review'){
    await enforcePetObservedTimeExport({tx,tenantId,next,current,actorId,badState,notFound});
    return;
  }
  if(kind==='worker_availability'){if(!current&&!await activePetWorker(tx,tenantId,{id:String(next.data.workerId)}))throw notFound();await enforcePetWorkerHours({tx,tenantId,next,current,badState,notFound});return;}
  if (kind==='worker_time_off'){
    await enforcePetWorkerTimeOff({tx,tenantId,next,current,badState,notFound});
    return;
  }
  if (kind==='worker_qualification' && !current) {
    if (!await activePetWorker(tx,tenantId,{id:String(next.data.workerId)})) throw notFound();
    const [prior]=await tx.select({id:items.id}).from(items).where(and(eq(items.tenantId,tenantId),
      eq(items.moduleSlug,slug),eq(items.itemType,type),eq(items.status,'qualified'),isNull(items.deletedAt),
      sql`${items.data}->>'workerId'=${next.data.workerId}`)).limit(1);
    if(prior)throw badState('Revoke the existing qualification before recording its replacement.');
  }
  if(kind==='request_slot_apply_receipt')throw notFound(); // Only the native booked→booked path generates this audit.
  if (kind!=='service_booking')return;
  await enforcePetSlotApply({tx,tenantId,next,current,manager,actorId,badState,notFound});
  const prior=current?.data.workerQualificationId ?? null;
  const chosen=next.data.workerQualificationId ?? null;
  if(prior && !chosen)throw badState('Choose a different qualified worker rather than removing assignment.');
  if(prior!==chosen && (!manager || (current && (current.status!=='booked'||next.status!=='booked'))))
    throw badState('Only a manager can assign a qualified worker before check-in.');
  const assigned=chosen??prior;
  if(typeof assigned!=='string'){
    attestPetCareChecklist({next,current,actorId,badState}); // Named staff cannot prove who attested.
    await guardPetVisitTime({tx,next,current,actorId,badState});
    return;
  }
  const [record]=await tx.select().from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),
    isNull(items.deletedAt),eq(items.itemType,type),eq(items.id,assigned))).limit(1);
  if(!record)throw notFound();
  if(record.data.workerId!==actorId && (!manager||['arrived','completed'].includes(next.status)))throw notFound();
  if(!manager && (!current || next.status===current.status || !['arrived','completed'].includes(next.status)))
    throw badState('Ask a manager to change the assigned booking.');
  if(manager && ['cancelled','no_show'].includes(next.status)){
    await guardPetVisitTime({tx,next,current,actorId,badState});
    return;
  }
  const date=String(next.data.date);
  const available=record.status==='qualified'&&String(record.data.effectiveFrom)<=date&&String(record.data.validThrough)>=date &&
    await activePetWorker(tx,tenantId,{id:String(record.data.workerId)});
  if(available&&['booked','arrived'].includes(next.status)){
    await assertPetWorkerNotAbsent(tx,tenantId,String(record.data.workerId),date,String(next.data.startTime),Number(next.data.duration),badState);
    await assertNoPetClassStaffingVisitConflict(tx,tenantId,String(record.data.workerId),date,String(next.data.startTime),Number(next.data.duration),badState);
  }
  if(!available)throw badState('The assigned worker is not qualified for this visit date.');
  if(prior!==chosen && next.data.staff!==(available.name??'').trim())throw badState('Use the selected worker’s account name.');
  if(prior===chosen && current?.data.staff!==next.data.staff)throw badState('Change the qualified worker rather than editing the account name.');
  if(current?.status==='booked'&&next.status==='arrived')await assertPetArrivalExceptionResolved(tx,tenantId,current,actorId,badState);
  attestPetCareChecklist({next,current,actorId,assignedWorkerId:record.data.workerId,badState});
  await guardPetVisitTime({tx,next,current,actorId,assignedWorkerId:record.data.workerId,badState});

}
