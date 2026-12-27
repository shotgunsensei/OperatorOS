import { and, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { db } from '../../db.js';
import { moduleWorkflowItems as items } from '../../schema.js';
import type { ChurchState } from './church-scheduling-policy.js';
import { enforceChurchOutageAgainstReservation,enforceChurchResourceOutage } from './church-resource-unavailability.js';
import { churchResourceWindow,churchResourceWindowsOverlap } from '@operatoros/sdk/church-resource-window';
import {churchCivilInstants} from '@operatoros/sdk/church-campus-civil';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Input={
  tx:Tx;tenantId:string;slug:string;kind:string;next:ChurchState;current?:(ChurchState & {id:string});
  turnoverCompletion?:true;canManage:boolean;badState:(message:string)=>Error;notFound:()=>Error;managerRequired:()=>Error;
};
export const resourceTurnoverKind='church_resource_turnover';
export const activeResourceTurnoverStatuses=['assigned','checked-out','reset-reported'];
const scope=(tenantId:string,kind:string)=>[
  eq(items.tenantId,tenantId),eq(items.moduleSlug,'church-ops'),
  eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt),
];

/** Call only inside the existing tenant/module write transaction, after the
 * advisory lock and strict Church contract. Known campus resources use exact
 * elapsed occupancy, while legacy resources retain same-day civil evidence.
 */
export async function enforceChurchResourceReservation(input:Input) {
  const {tx,tenantId,slug,kind,next,current,canManage,badState,notFound,managerRequired}=input;
  if(slug!=='church-ops')return;
  if(kind==='church_resource_outage')return enforceChurchResourceOutage({tx,tenantId,next,current,badState,notFound});
  if(kind==='church_resource') {
    if(!current) {
      if(next.data.campusId) {
        const [campus]=await tx.select().from(items).where(and(...scope(tenantId,'church_campus'),eq(items.id,String(next.data.campusId)),
          eq(items.status,'active'))).limit(1);
        if(!campus)throw notFound();
        if(campus.data.timeZone!==next.data.campusTimeZone)throw badState('Choose the resource campus’s configured IANA clock.');
      }
      const duplicate=await tx.select({id:items.id}).from(items).where(and(
        ...scope(tenantId,'church_resource'),sql`(${items.data} ->> 'code') = ${String(next.data.code)}`,
      )).limit(1);
      if(duplicate.length)throw badState('This resource code is already recorded. Open the existing resource.');
    } else if(next.status==='retired') {
      const held=await tx.select({id:items.id}).from(items).where(and(
        ...scope(tenantId,'resource_reservation'),eq(items.status,'approved'),
        sql`(${items.data} ->> 'resourceId') = ${current.id}`,
      )).limit(1);
      if(held.length)throw badState('Complete or cancel all approved reservations before retiring this resource.');
    }
    return;
  }

  if(kind!=='resource_reservation')return;
  if((current||next.data.serviceId)&&!canManage)throw managerRequired();
  // A recorded handoff cannot be bypassed by ordinary completion. Native
  // cancellation/replacement/reschedule remain available for emergencies;
  // they invalidate the exact handoff without asserting physical return.
  if(current&&next.status==='completed'&&!input.turnoverCompletion){
    const active=await tx.select({id:items.id}).from(items).where(and(...scope(tenantId,resourceTurnoverKind),
      inArray(items.status,activeResourceTurnoverStatuses),sql`(${items.data}->>'reservationId')=${current.id}`)).limit(1);
    if(active.length)throw badState('An exact resource turnover is active. Record observed return and review it, withdraw an unused assignment, or use the existing explicit emergency cancellation.');
  }
  // A release or rejection is allowed even if the resource was retired.
  if(current&&next.status!=='approved')return;
  const resourceId=String(next.data.resourceId);
  const [resource]=await tx.select().from(items).where(and(
    ...scope(tenantId,'church_resource'),eq(items.id,resourceId),
  )).limit(1);
  if(!resource)throw notFound();
  if(resource.status!=='active')throw badState('This room or equipment is not available for a new reservation.');

  const zone=typeof resource.data.campusTimeZone==='string'?resource.data.campusTimeZone:undefined;
  if(resource.data.campusId) {
    const [campus]=await tx.select().from(items).where(and(...scope(tenantId,'church_campus'),
      eq(items.id,String(resource.data.campusId)),eq(items.status,'active'))).limit(1);
    if(!campus)throw notFound();
    if(!zone||campus.data.timeZone!==zone)throw badState('This resource’s campus clock could not be verified.');
  }
  let nextWindow;
  try{nextWindow=churchResourceWindow(next.data,zone);}
  catch(e){throw badState(e instanceof Error?e.message:'The reservation window could not be verified.');}
  if(next.data.serviceId){
    const [source]=await tx.select().from(items).where(and(...scope(tenantId,'service'),eq(items.id,String(next.data.serviceId)))).limit(1);
    if(!source)throw notFound();
    if(source.status!=='planned'||source.version!==Number(next.data.serviceVersion)||!source.data.recurringCampusId||
      !source.data.recurringSeriesId||!source.data.recurringVersionId||!source.data.recurringDate)
      throw badState('The exact planned materialized service changed. Refresh the service and review a new request.');
    if(!zone||source.data.recurringCampusId!==resource.data.campusId)
      throw badState('Choose a room or equipment item in the selected service campus.');
    const start=churchCivilInstants(String(source.data.date),String(source.data.time),zone);
    const duration=Number(source.data.durationMinutes);
    if(start.length!==1||!Number.isSafeInteger(duration)||duration<1||duration>720)
      throw badState('The selected service needs a verified campus-local start and duration.');
    if(nextWindow.useStart>start[0]||nextWindow.useEnd<start[0]+duration*60000)
      throw badState('The resource use window must cover the entire selected service.');
    // A retry cannot produce a second open request for the same exact
    // resource/service. Terminal requests remain immutable in history.
    const [duplicate]=await tx.select({id:items.id}).from(items).where(and(
      ...scope(tenantId,'resource_reservation'),inArray(items.status,['requested','approved']),current?ne(items.id,current.id):undefined,
      sql`(${items.data} ->> 'resourceId') = ${resourceId}`,sql`(${items.data} ->> 'serviceId') = ${source.id}`)).limit(1);
    if(duplicate)throw badState('An open request or hold already links this service and resource. Refresh to review it.');
    // A linked request is not an approval; a fresh overlap/outage check below
    // refuses a known blocked window instead of inferring availability.
  }
  await enforceChurchOutageAgainstReservation({tx,tenantId,resourceId,booking:nextWindow,badState});
  if(next.status==='approved'||next.data.serviceId) {
    const candidates=await tx.select({data:items.data}).from(items).where(and(
      ...scope(tenantId,'resource_reservation'),eq(items.status,'approved'),current?ne(items.id,current.id):undefined,
      sql`(${items.data} ->> 'resourceId') = ${resourceId}`,
      sql`(${items.data} ->> 'date') <= ${nextWindow.resetDate}`,
      sql`coalesce(${items.data} ->> 'resetDate',${items.data} ->> 'date') >= ${nextWindow.date}`,
    )).limit(1001);
    if(candidates.length>1000)throw badState('Too many existing approvals to verify this resource window.');
    for(const candidate of candidates) {
      let prior;
      try{prior=churchResourceWindow(candidate.data,zone);}
      catch{throw badState('An existing approved reservation needs schedule review before another approval.');}
      if(churchResourceWindowsOverlap(nextWindow,prior))
        throw badState('The room or equipment already has an approved reservation that overlaps setup, use or reset.');
    }
  }
}
