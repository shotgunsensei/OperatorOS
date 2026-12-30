import { and,eq,inArray,isNull,ne,sql } from 'drizzle-orm';
import type { db } from '../../db.js';
import { moduleWorkflowItems as items } from '../../schema.js';
import { churchVolunteerWindow,churchVolunteerWindowsOverlap } from '@operatoros/sdk/church-volunteer-window';
import { enforceChurchQualificationWindows,type ChurchQualificationNeed } from './church-volunteer-qualification.js';
import { isChurchCoverageAdmission,isChurchServiceReschedule,type ChurchState } from './church-scheduling-policy.js';

type Transaction=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Input={
  tx:Transaction;tenantId:string;slug:string;kind:string;next:ChurchState;
  current?:(ChurchState & {id:string;version:number});
  // Only the already separate, manager-reviewed inability-to-serve lane
  // may replace an observed adult without contradicting the arrival record.
  reviewedUnableToServe?:true;

  badState:(message:string)=>Error;notFound:()=>Error;
};
const day=86_400_000;
const group=(tenantId:string,kind:string)=>[
  eq(items.tenantId,tenantId),eq(items.moduleSlug,'church-ops'),
  eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt),
];
async function timeZones(tx:Transaction,tenantId:string,data:ChurchState['data'][]) {
  const campusIds=[...new Set(data.flatMap(row=>typeof row.recurringCampusId==='string'?[row.recurringCampusId]:[]))];
  if(!campusIds.length)return new Map<string,string>();
  // A retired campus retains its immutable IANA clock for already created services.
  const rows=await tx.select({id:items.id,zone:sql<string>`${items.data} ->> 'timeZone'`}).from(items).where(and(
    ...group(tenantId,'church_campus'),inArray(items.id,campusIds),
  ));
  return new Map(rows.map(row=>[row.id,row.zone]));
}
function windowFor(data:ChurchState['data'],zones:Map<string,string>,badState:Input['badState']) {
  const campus=data.recurringCampusId;
  const zone=typeof campus==='string'?zones.get(campus):undefined;
  if(campus&&!zone)throw badState('A campus service is missing its configured time zone. Review it before changing staffing.');
  const window=churchVolunteerWindow(data,zone);
  if(!window)throw badState('Resolve this service’s missing or repeated campus-local time before staffing it.');
  return window;
}
export async function verifyChurchAttendanceStaffingWindow({tx,tenantId,data,volunteerId,code,badState}:{
  tx:Transaction;tenantId:string;data:ChurchState['data'];volunteerId:string;code?:string;badState:Input['badState'];
}) {
  const window=windowFor(data,await timeZones(tx,tenantId,[data]),badState);
  if(code)await enforceChurchQualificationWindows({tx,tenantId,requirements:[{volunteerId,code}],from:window.from,through:window.through,badState});
  return window;
}
async function checkTime({tx,tenantId,badState}:Input,serviceId:string,data:ChurchState['data'],volunteerIds:string[],requirements:ChurchQualificationNeed[]=[]) {
  const date=String(data.date),dayStart=Date.parse(date+'T00:00:00Z');
  // 26-hour extreme UTC-offset difference + at most 12-hour duration => at most a 2-date civil span.
  const from=new Date(dayStart-2*day).toISOString().slice(0,10),through=new Date(dayStart+2*day).toISOString().slice(0,10);
  const assignedServices=tx.select({serviceId:sql<string>`${items.data} ->> 'serviceId'`}).from(items).where(and(
    ...group(tenantId,'coverage'),inArray(items.status,['assigned','confirmed']),
    inArray(sql<string>`${items.data} ->> 'volunteerId'`,volunteerIds),
  ));
  const comparison=await tx.select({id:items.id,data:items.data}).from(items).where(and(
    ...group(tenantId,'service'),eq(items.status,'planned'),ne(items.id,serviceId),
    sql`(${items.data} ->> 'date') >= ${from}`,sql`(${items.data} ->> 'date') <= ${through}`,
    sql`${items.id} in (${assignedServices})`,
  )).limit(1001);
  if(comparison.length>1000)throw badState('Too many staffed services on nearby dates to verify this change safely.');
  const zones=await timeZones(tx,tenantId,[data,...comparison.map(row=>row.data)]);
  const window=windowFor(data,zones,badState);
  await enforceChurchQualificationWindows({tx,tenantId,requirements,from:window.from,through:window.through,badState});

  // A deliberately tenant-specific, default-off policy. This is consent to
  // consider an already verified adult for the exact role code, not clearance.
  if(process.env.OPERATOROS_CHURCH_SCHEDULING_CONSENT_PILOT_ENABLED==='1'&&process.env.OPERATOROS_CHURCH_SCHEDULING_CONSENT_PILOT_TENANT_ID===tenantId){
    const end=Date.parse(window.through+'T00:00:00Z')+2*day;
    for(const requirement of requirements){
      const rows=await tx.execute<{id:string}>(sql`SELECT c.id FROM module_workflow_items c
       JOIN module_workflow_items l ON l.id::text=c.data->>'linkId' AND l.tenant_id=c.tenant_id AND l.module_slug='church-ops' AND l.item_type='industry_v1:volunteer_identity_link'
       JOIN module_workflow_items v ON v.id::text=c.data->>'rosterId' AND v.tenant_id=c.tenant_id AND v.module_slug='church-ops' AND v.item_type='industry_v1:volunteer'
       JOIN module_workflow_items q ON q.id::text=c.data->>'qualificationId' AND q.tenant_id=c.tenant_id AND q.module_slug='church-ops' AND q.item_type='industry_v1:volunteer_qualification'
       JOIN tenant_users m ON m.id::text=c.data->>'membershipId' AND m.tenant_id=c.tenant_id AND m.user_id=c.created_by_user_id
       JOIN users u ON u.id=m.user_id
       WHERE c.tenant_id=${tenantId} AND c.module_slug='church-ops' AND c.item_type='industry_v1:private_adult_schedule_consent' AND c.status='active' AND c.deleted_at IS NULL
       AND c.data->>'consentEdition'='adult-role-scheduling-consent-v1' AND c.data->>'adultConfirmed'='true' AND c.data->>'consentConfirmed'='true'
       AND c.data->>'rosterId'=${requirement.volunteerId} AND c.data->>'code'=${requirement.code}
       AND c.data->>'expiresAt'>=${new Date(end).toISOString()} AND c.data->>'expiresAt'>${new Date().toISOString()}
       AND l.status='active' AND l.deleted_at IS NULL AND l.version::text=c.data->>'linkVersion' AND l.data->>'userId'=c.created_by_user_id::text
       AND l.data->>'membershipId'=m.id::text AND l.data->>'volunteerId'=v.id::text
       AND NOT EXISTS(SELECT 1 FROM module_workflow_items other_link WHERE other_link.tenant_id=c.tenant_id AND other_link.module_slug='church-ops'
        AND other_link.item_type='industry_v1:volunteer_identity_link' AND other_link.status='active' AND other_link.deleted_at IS NULL AND other_link.id<>l.id
        AND (other_link.data->>'volunteerId'=v.id::text OR other_link.data->>'userId'=u.id::text))
       AND v.status='active' AND v.deleted_at IS NULL AND v.version::text=c.data->>'rosterVersion'
       AND q.status='verified' AND q.deleted_at IS NULL AND q.version::text=c.data->>'qualificationVersion' AND q.data->>'volunteerId'=v.id::text AND q.data->>'code'=${requirement.code}
       AND q.data->>'from'<=${window.from} AND q.data->>'through'>=${window.through}
       AND m.role IN ('owner','admin','member') AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user'
       LIMIT 2 FOR SHARE OF l,v,q,m,u`);
      if(rows.rows.length!==1)throw badState('The pilot requires current explicit adult scheduling consent for this exact role over the full service window. Review consent and qualification; do not infer either.');
    }
  }
  const unavailable=await tx.select({id:items.id}).from(items).where(and(
    ...group(tenantId,'volunteer_blackout'),eq(items.status,'blocked'),
    inArray(sql<string>`${items.data} ->> 'volunteerId'`,volunteerIds),
    sql`(${items.data} ->> 'from') <= ${window.through}`,sql`(${items.data} ->> 'through') >= ${window.from}`,
  )).limit(1);
  if(unavailable.length)throw badState('A selected volunteer has unavailable dates during this service. Review its roster before saving.');

  for(const other of comparison) {
    const prior=windowFor(other.data,zones,badState);
    if(!churchVolunteerWindowsOverlap(window,prior))continue;
    if(!window.duration&&!prior.duration)
      throw badState('A selected volunteer is assigned to another service with the same start. Review its roster before saving.');
    throw badState('A selected volunteer is assigned to another service with an overlapping staffing window. Review its roster or duration before saving.');
  }
}

/** Same tenant/module advisory lock as coverage, self acceptance, substitution and schedule writes.
 * An explicit duration is elapsed minutes on known campus zones; an unset duration remains only a start.
 * Legacy unzoned rows use existing civil-clock comparison and are not guaranteed cross-campus UTC-safe.
 */
export async function enforceChurchScheduling(input:Input) {
  const {tx,tenantId,slug,kind,next,current,badState,notFound}=input;
  if(slug!=='church-ops')return;
  if(kind==='coverage'&&current?.status==='confirmed'&&current.data.volunteerId&&
    (next.status!=='confirmed'||next.data.volunteerId!==current.data.volunteerId)&&!input.reviewedUnableToServe){
    // Same tenant/module lock as the signed attendance, substitution and
    // self-response commands. Retain historical arrivals but protect only
    // a receipt for the exact still-current service and role revision.
    const [service]=await tx.select({id:items.id,version:items.version,data:items.data}).from(items).where(and(
      ...group(tenantId,'service'),eq(items.id,String(current.data.serviceId)),eq(items.status,'planned'))).limit(1);
    if(service){
      const [arrival]=await tx.select({id:items.id}).from(items).where(and(...group(tenantId,'volunteer_attendance'),
        eq(items.status,'checked_in'),sql`(${items.data} ->> 'serviceId')=${service.id}`,
        sql`(${items.data} ->> 'serviceDate')=${String(service.data.date)}`,
        sql`(${items.data} ->> 'serviceVersion')=${String(service.version)}`,
        sql`(${items.data} ->> 'coverageId')=${current.id}`,
        sql`(${items.data} ->> 'coverageVersion')=${String(current.version)}`,
        sql`(${items.data} ->> 'volunteerId')=${String(current.data.volunteerId)}`)).limit(1);
      if(arrival)throw badState('A verified arrival exists for this exact role. Ask the coordinator to review unavailable-to-serve if the adult can no longer serve.');
    }
  }
  if(kind==='coverage'&&isChurchCoverageAdmission(next,current)) {
    const volunteerId=next.data.volunteerId;
    if(typeof volunteerId!=='string'||!volunteerId)
      throw badState('Choose an active roster volunteer before assigning or confirming this role.');
    const [volunteer]=await tx.select({id:items.id}).from(items).where(and(
      ...group(tenantId,'volunteer'),eq(items.id,volunteerId),eq(items.status,'active'),
    )).limit(1);
    if(!volunteer)throw notFound();
    const [service]=await tx.select({id:items.id,data:items.data}).from(items).where(and(
      ...group(tenantId,'service'),eq(items.id,String(next.data.serviceId)),eq(items.status,'planned'),
    )).limit(1);
    if(!service)throw notFound();
    const code=next.data.qualificationCode;
    await checkTime(input,service.id,service.data,[volunteerId],typeof code==='string'&&code?[{volunteerId,code}]:[]);
  }
  if(kind==='service'&&current&&isChurchServiceReschedule(next,current)) {
    const roster=await tx.select({volunteerId:sql<string>`${items.data} ->> 'volunteerId'`,code:sql<string>`${items.data} ->> 'qualificationCode'`}).from(items).where(and(
      ...group(tenantId,'coverage'),inArray(items.status,['assigned','confirmed']),
      sql`(${items.data} ->> 'serviceId') = ${current.id}`,
    ));
    const ids=[...new Set(roster.map(row=>row.volunteerId).filter(Boolean))];
    const requirements=roster.filter(row=>row.volunteerId&&row.code).map(row=>({volunteerId:row.volunteerId,code:row.code}));
    if(ids.length)await checkTime(input,current.id,next.data,ids,requirements);
    else if(next.data.recurringCampusId)windowFor(next.data,await timeZones(tx,tenantId,[next.data]),badState);
  }
}
