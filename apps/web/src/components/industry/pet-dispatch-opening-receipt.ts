import type {IndustryRecord} from '@/lib/auth';

type DispatchScope=Pick<IndustryRecord,'id'|'tenantId'|'version'|'data'>;

export function verifiesPetDispatchOpening(saved:IndustryRecord,visit:DispatchScope,kind:string,note:string){
  const selected=visit.data, found=saved.data;
  return typeof saved.id==='string'&&Boolean(saved.id)&&saved.tenantId===visit.tenantId&&
    saved.kind==='visit_dispatch'&&saved.status==='open'&&saved.version===1&&
    typeof selected.workerQualificationId==='string'&&Boolean(selected.workerQualificationId)&&
    typeof selected.date==='string'&&Boolean(selected.date)&&typeof selected.startTime==='string'&&Boolean(selected.startTime)&&
    found?.visitId===visit.id&&found.originalBookingVersion===visit.version&&
    found.originalQualificationId===selected.workerQualificationId&&found.visitDate===selected.date&&
    found.visitTime===selected.startTime&&found.incident===kind&&found.incidentNote===note;
}
