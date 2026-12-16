import { and,desc,eq,isNull,sql } from 'drizzle-orm';
import type { db } from '../../db.js';
import { moduleWorkflowItems as items } from '../../schema.js';
import type { ChurchState } from './church-scheduling-policy.js';
import { churchCivilClock,churchCivilWeekday } from './church-campus-civil.js';

export type CampusTx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type State=ChurchState&{id:string};
type Failure=(message:string)=>Error;
const provenance=['recurringCampusId','recurringSeriesId','recurringVersionId','recurringDate'];
export const campusScope=(tenantId:string,kind:string)=>[
  eq(items.tenantId,tenantId),eq(items.moduleSlug,'church-ops'),
  eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt),
];
export const campusField=(key:'code'|'campusId'|'seriesId'|'effectiveFrom'|'date'|'recurringSeriesId'|'recurringDate')=>sql<string>`${items.data} ->> ${key}`;
export async function campusSeries(tx:CampusTx,tenantId:string,seriesId:string,notFound:()=>Error) {
  const [series]=await tx.select().from(items).where(and(...campusScope(tenantId,'church_service_series'),eq(items.id,seriesId),
    eq(items.status,'active'))).limit(1);
  if(!series)throw notFound();
  const [campus]=await tx.select().from(items).where(and(...campusScope(tenantId,'church_campus'),eq(items.id,String(series.data.campusId)),
    eq(items.status,'active'))).limit(1);
  if(!campus)throw notFound();
  return {series,campus};
}
export async function activeSeriesVersion(tx:CampusTx,tenantId:string,seriesId:string,date:string) {
  const [row]=await tx.select().from(items).where(and(...campusScope(tenantId,'church_series_version'),
    eq(campusField('seriesId'),seriesId),sql`(${campusField('effectiveFrom')}) <= ${date}`,
  )).orderBy(desc(campusField('effectiveFrom')),desc(items.id)).limit(1);
  return row;
}
export async function materializedOccurrence(tx:CampusTx,tenantId:string,seriesId:string,date:string) {
  const [row]=await tx.select({id:items.id}).from(items).where(and(...campusScope(tenantId,'service'),
    eq(campusField('recurringSeriesId'),seriesId),eq(campusField('recurringDate'),date))).limit(1);
  return row;
}
/** Existing tenant/module advisory lock must already be held. Does not edit any service or receipt. */
export async function enforceChurchCampusSchedule({tx,tenantId,slug,kind,next,current,badState,notFound}:{
  tx:CampusTx;tenantId:string;slug:string;kind:string;next:ChurchState;current?:State;badState:Failure;notFound:()=>Error;
}) {
  if(slug!=='church-ops')return;
  if(kind==='service') {
    if(provenance.some(key=>next.data[key]!==current?.data[key]))
      throw badState('Only the reviewed campus scheduling workflow can attach a recurring occurrence.');
    return;
  }
  if(kind==='church_campus'&&!current) {
    const [prior]=await tx.select({id:items.id}).from(items).where(and(...campusScope(tenantId,kind),
      eq(campusField('code'),String(next.data.code)))).limit(1);
    if(prior)throw badState('This campus code is already used.');
    return;
  }
  if(kind==='church_service_series'&&!current) {
    const [campus]=await tx.select({id:items.id}).from(items).where(and(...campusScope(tenantId,'church_campus'),
      eq(items.id,String(next.data.campusId)),eq(items.status,'active'))).limit(1);
    if(!campus)throw notFound();
    return;
  }
  if(kind!=='church_series_version'&&kind!=='church_series_exception')return;
  const seriesId=String(next.data.seriesId);
  const {campus}=await campusSeries(tx,tenantId,seriesId,notFound);
  const effective=String(next.data[kind==='church_series_version'?'effectiveFrom':'date']);
  const today=churchCivilClock(Date.now(),String(campus.data.timeZone)).date;
  if(effective<today)throw badState('Series changes apply only to current or future campus dates.');
  if(kind==='church_series_version') {
    const [same]=await tx.select({id:items.id}).from(items).where(and(...campusScope(tenantId,kind),
      eq(campusField('seriesId'),seriesId),eq(campusField('effectiveFrom'),effective))).limit(1);
    if(same)throw badState('This series already has a version with that effective date.');
  } else {
    if(await materializedOccurrence(tx,tenantId,seriesId,effective))throw badState('This date was already materialized. Its existing service is not changed by an exception.');
    if(current)return;
    const version=await activeSeriesVersion(tx,tenantId,seriesId,effective);
    if(!version||churchCivilWeekday(effective)!==Number(version.data.weeklyDay))
      throw badState('Choose a date scheduled by the effective series version.');
    const [same]=await tx.select({id:items.id}).from(items).where(and(...campusScope(tenantId,kind),eq(items.status,'recorded'),
      eq(campusField('seriesId'),seriesId),eq(campusField('date'),effective))).limit(1);
    if(same)throw badState('Withdraw the current exception before replacing it.');
  }
}
