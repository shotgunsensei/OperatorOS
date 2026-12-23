type AgendaVisit={kind:string;tenantId:string;status:string;data:Record<string,unknown>};
export type VisitAgendaMode='ordinary'|'checkins'|'flags';

export function recordedCareFlag(row:AgendaVisit,tenantId:string):boolean{
  const {workerQualificationId,careRecordedAt,date,careWater,careCondition}=row.data;
  if(row.tenantId!==tenantId||row.kind!=='service_booking'||row.status!=='completed'||
    typeof workerQualificationId!=='string'||!workerQualificationId.trim()||
    typeof careRecordedAt!=='string'||!Number.isFinite(Date.parse(careRecordedAt))||
    typeof date!=='string'||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(date))return false;
  const day=new Date(date+'T00:00:00Z');
  if(!Number.isFinite(+day)||day.toISOString().slice(0,10)!==date)return false;
  return careWater==='needs_followup'||careCondition==='needs_followup';
}

export function visitAgendaStatusMatches(row:AgendaVisit,tenantId:string,mode:VisitAgendaMode,includeRecorded:boolean):boolean{
  if(row.tenantId!==tenantId||row.kind!=='service_booking')return false;
  if(mode==='flags')return recordedCareFlag(row,tenantId);
  if(mode==='checkins')return row.status==='arrived';
  return includeRecorded||row.status==='booked'||row.status==='arrived';
}
