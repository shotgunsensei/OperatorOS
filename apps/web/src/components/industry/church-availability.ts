type Row = {
  id: string;
  tenantId: string;
  kind: string;
  status: string;
  data: Record<string, string | number | boolean | null>;
};
export type ChurchScheduleConflict='unavailable'|'same_start';

export function churchScheduleConflicts(service:Row,records:readonly Row[]) {
  const result=new Map<string,ChurchScheduleConflict>();
  if(service.kind!=='service'||service.status!=='planned')return result;
  const date=String(service.data.date??'');
  const time=String(service.data.time??'');
  if(!date||!time)return result;
  const scoped=records.filter(row=>row.tenantId===service.tenantId);
  const simultaneous=new Set(scoped.filter(row=>row.kind==='service'&&row.id!==service.id&&row.status==='planned'&&
    row.data.date===date&&row.data.time===time).map(row=>row.id));
  for(const row of scoped) {
    if(typeof row.data.volunteerId!=='string'||!row.data.volunteerId)continue;
    if(row.kind==='coverage'&&(row.status==='assigned'||row.status==='confirmed')&&
      typeof row.data.serviceId==='string'&&simultaneous.has(row.data.serviceId)&&!result.has(row.data.volunteerId))
      result.set(row.data.volunteerId,'same_start');
    if(row.kind==='volunteer_blackout'&&row.status==='blocked'&&typeof row.data.from==='string'&&
      typeof row.data.through==='string'&&row.data.from<=date&&date<=row.data.through) result.set(row.data.volunteerId,'unavailable');
  }
  return result;
}
