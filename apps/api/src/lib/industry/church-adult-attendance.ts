import { and, eq, isNull, sql } from 'drizzle-orm';
import type { db } from '../../db.js';
import { moduleWorkflowItems as items } from '../../schema.js';
import { verifyChurchAttendanceStaffingWindow } from './church-scheduling-integrity.js';
import type { ChurchState } from './church-scheduling-policy.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Input={tx:Tx;tenantId:string;slug:string;kind:string;title:string;next:ChurchState;
  badState:(message:string)=>Error;notFound:()=>Error};
const scope=(tenantId:string,kind:string)=>[
  eq(items.tenantId,tenantId),eq(items.moduleSlug,'church-ops'),
  eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt),
];

/** Existing locked, manager-only creation lane. Attests staffed arrival; no kiosk identity or time-zone inference. */
export async function enforceChurchAdultAttendance({tx,tenantId,slug,kind,title,next,badState,notFound}:Input) {
  if(slug!=='church-ops'||kind!=='volunteer_attendance')return;
  const coverageId=String(next.data.coverageId),serviceId=String(next.data.serviceId),volunteerId=String(next.data.volunteerId);
  const [coverage]=await tx.select().from(items).where(and(...scope(tenantId,'coverage'),eq(items.id,coverageId))).limit(1);
  if(!coverage||coverage.data.serviceId!==serviceId||coverage.data.volunteerId!==volunteerId)throw notFound();
  const [service]=await tx.select().from(items).where(and(...scope(tenantId,'service'),eq(items.id,serviceId))).limit(1);
  const [volunteer]=await tx.select().from(items).where(and(...scope(tenantId,'volunteer'),eq(items.id,volunteerId))).limit(1);
  if(!service||!volunteer)throw notFound();
  if(coverage.status!=='confirmed'||service.status!=='planned'||volunteer.status!=='active')
    throw badState('Check-in requires an active adult volunteer with current confirmed coverage on a planned service.');
  if(coverage.version!==Number(next.data.coverageVersion)||service.version!==Number(next.data.serviceVersion))
    throw badState('This service or assignment changed. Refresh before recording arrival.');
  if(next.data.serviceDate!==service.data.date||title!==coverage.title)
    throw badState('The check-in must match the current service date and role title.');
  const qualificationCode=coverage.data.qualificationCode;
  const occupied=await verifyChurchAttendanceStaffingWindow({tx,tenantId,data:service.data,volunteerId,
    code:typeof qualificationCode==='string'?qualificationCode:undefined,badState});
  const [withdrawn]=await tx.select({id:items.id}).from(items).where(and(...scope(tenantId,'volunteer_blackout'),
    eq(items.status,'blocked'),sql`(${items.data} ->> 'volunteerId') = ${volunteerId}`,
    sql`(${items.data} ->> 'from') <= ${occupied.through}`,sql`(${items.data} ->> 'through') >= ${occupied.from}`,
  )).limit(1);
  if(withdrawn)throw badState('This volunteer is listed as unavailable during the occupied service dates. Review the roster before checking in.');
  const [duplicate]=await tx.select({id:items.id}).from(items).where(and(...scope(tenantId,'volunteer_attendance'),
    sql`(${items.data} ->> 'coverageId') = ${coverageId}`,sql`(${items.data} ->> 'volunteerId') = ${volunteerId}`,
  )).limit(1);
  if(duplicate)throw badState('This volunteer is already checked in for the role. Open the saved receipt.');
}
