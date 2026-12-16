import { churchVolunteerWindow,churchVolunteerWindowsOverlap } from '@operatoros/sdk/church-volunteer-window';

type Row = {
  id: string;
  tenantId: string;
  kind: string;
  status: string;
  data: Record<string, string | number | boolean | null>;
};
export type ChurchScheduleConflict='unavailable'|'same_start'|'overlap';

export function churchScheduleConflicts(service:Row,records:readonly Row[]) {
  const result=new Map<string,ChurchScheduleConflict>();
  if(service.kind!=='service'||service.status!=='planned')return result;
  const date=String(service.data.date??'');
  const time=String(service.data.time??'');
  if(!date||!time)return result;
  const scoped=records.filter(row=>row.tenantId===service.tenantId);
  const zones=new Map(scoped.filter(row=>row.kind==='church_campus').map(row=>[row.id,String(row.data.timeZone)]));
  function window(row:Row) {
    const campus=row.data.recurringCampusId;
    const zone=typeof campus==='string'?zones.get(campus):undefined;
    // Ordinary Church roles may not receive campus directory metadata.
    // Their submission still receives authoritative exact overlap enforcement.
    return campus&&!zone?null:churchVolunteerWindow(row.data,zone);
  }
  const target=window(service);
  const simultaneous=new Map<string,ChurchScheduleConflict>();
  for(const row of scoped) {
    if(row.kind!=='service'||row.id===service.id||row.status!=='planned')continue;
    const peer=window(row);
    if(target&&peer&&churchVolunteerWindowsOverlap(target,peer))
      simultaneous.set(row.id,target.duration||peer.duration?'overlap':'same_start');
  }
  for(const row of scoped) {
    if(typeof row.data.volunteerId!=='string'||!row.data.volunteerId)continue;
    if(row.kind==='coverage'&&(row.status==='assigned'||row.status==='confirmed')&&
      typeof row.data.serviceId==='string'&&simultaneous.has(row.data.serviceId)&&!result.has(row.data.volunteerId))
      result.set(row.data.volunteerId,simultaneous.get(row.data.serviceId)!);
    if(row.kind==='volunteer_blackout'&&row.status==='blocked'&&typeof row.data.from==='string'&&
      typeof row.data.through==='string'&&row.data.from<=(target?.through??date)&&date<=row.data.through) result.set(row.data.volunteerId,'unavailable');
  }
  return result;
}
