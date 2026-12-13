import { and, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { db } from '../../db.js';
import { moduleWorkflowItems as items } from '../../schema.js';
import { isChurchCoverageAdmission, isChurchServiceReschedule, type ChurchState } from './church-scheduling-policy.js';

type Transaction=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Input={
  tx:Transaction; tenantId:string; slug:string; kind:string; next:ChurchState;
  current?:(ChurchState & {id:string});
  badState:(message:string)=>Error; notFound:()=>Error;
};

const group=(tenantId:string,kind:string)=>[
  eq(items.tenantId,tenantId),eq(items.moduleSlug,'church-ops'),
  eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt),
];

async function checkTime({tx,tenantId,badState}:Input,serviceId:string,date:string,time:string,volunteerIds:string[]) {
  const unavailable=await tx.select({id:items.id}).from(items).where(and(
    ...group(tenantId,'volunteer_blackout'),eq(items.status,'blocked'),
    inArray(sql<string>`${items.data} ->> 'volunteerId'`,volunteerIds),
    sql`(${items.data} ->> 'from') <= ${date}`,sql`(${items.data} ->> 'through') >= ${date}`,
  )).limit(1);
  if(unavailable.length)throw badState('A selected volunteer has unavailable dates for this service. Review its roster before saving.');

  const concurrentServices=tx.select({id:items.id}).from(items).where(and(
    ...group(tenantId,'service'),eq(items.status,'planned'),ne(items.id,serviceId),
    sql`(${items.data} ->> 'date') = ${date}`,sql`(${items.data} ->> 'time') = ${time}`,
  ));
  const coincident=await tx.select({id:items.id}).from(items).where(and(
    ...group(tenantId,'coverage'),inArray(items.status,['assigned','confirmed']),
    inArray(sql<string>`${items.data} ->> 'volunteerId'`,volunteerIds),
    inArray(sql<string>`${items.data} ->> 'serviceId'`,concurrentServices),
  )).limit(1);
  if(coincident.length)throw badState('A selected volunteer is assigned to another service with the same start. Review its roster before saving.');
}

/** Call inside the native industry transaction after its tenant/module lock.
 * This guards changes through that route against enrolled dates and exact
 * civil starts. It does not infer durations, time zones, or external calendars.
 * Record a blackout even for an assigned volunteer so real absences can be
 * logged; open/withdraw/cancel to recover without rewriting old receipts.
 */
export async function enforceChurchScheduling(input:Input) {
  const {tx,tenantId,slug,kind,next,current,badState,notFound}=input;
  if(slug!=='church-ops')return;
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
    await checkTime(input,service.id,String(service.data.date),String(service.data.time),[volunteerId]);
  }
  if(kind==='service'&&current&&isChurchServiceReschedule(next,current)) {
    const roster=await tx.select({volunteerId:sql<string>`${items.data} ->> 'volunteerId'`}).from(items).where(and(
      ...group(tenantId,'coverage'),inArray(items.status,['assigned','confirmed']),
      sql`(${items.data} ->> 'serviceId') = ${current.id}`,
    ));
    const ids=[...new Set(roster.map(row=>row.volunteerId).filter(Boolean))];
    if(ids.length)await checkTime(input,current.id,String(next.data.date),String(next.data.time),ids);
  }
}
