import { and,eq,inArray,isNull,sql } from 'drizzle-orm';
import type { db } from '../../db.js';
import { moduleWorkflowItems as items } from '../../schema.js';
import { churchEffectiveResourceOutage,churchResourceOutageOverlaps,churchResourceOutageWindow,
  churchResourceWindow,type ReservationWindow } from '@operatoros/sdk/church-resource-window';
import type { ChurchState } from './church-scheduling-policy.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const outageKind='church_resource_outage';
const scope=(tenantId:string,kind:string)=>[eq(items.tenantId,tenantId),eq(items.moduleSlug,'church-ops'),
  eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt)];
const reason:Record<string,string>={maintenance:'maintenance','safety-review':'a safety review','equipment-fault':'an equipment fault'};
const effectiveEnd=sql`least((${items.data} ->> 'endEpoch')::bigint,coalesce(nullif(${items.data} ->> 'releasedEpoch','')::bigint,(${items.data} ->> 'endEpoch')::bigint))`;

async function timedCandidates(tx:Tx,tenantId:string,resourceId:string,start:number,end:number){
  return await tx.select({data:items.data}).from(items).where(and(...scope(tenantId,outageKind),
    inArray(items.status,['active','released']),sql`(${items.data} ->> 'resourceId')=${resourceId}`,
    sql`(${items.data} ->> 'startEpoch')::bigint < ${end}`,sql`${effectiveEnd} > ${start}`,
  )).limit(1001);
}
export async function enforceChurchOutageAgainstReservation({tx,tenantId,resourceId,booking,badState}:{
  tx:Tx;tenantId:string;resourceId:string;booking:ReservationWindow;badState:(message:string)=>Error;
}){
  const periods=await timedCandidates(tx,tenantId,resourceId,booking.setup,booking.reset);
  if(periods.length>1000)throw badState('Too many outage records to verify this room or equipment.');
  for(const row of periods){
    let window;
    try{window=churchEffectiveResourceOutage(row.data);}
    catch{throw badState('Stored resource outage timing requires manager review before booking.');}
    if(churchResourceOutageOverlaps(window,booking))throw badState('This resource is out of service during setup, use or reset due to '+
      (reason[String(row.data.reason)]??'scheduled downtime')+'. Existing approvals were not changed.');
  }
}

/** Called by the known Church resource write path while the tenant/Church advisory lock is held.
 * Fact fields are server-populated once; release clips occupancy forward without erasing old evidence. */
export async function enforceChurchResourceOutage({tx,tenantId,next,current,badState,notFound}:{
  tx:Tx;tenantId:string;next:ChurchState;current?:ChurchState;badState:(message:string)=>Error;notFound:()=>Error;
}){
  if(current){
    let old;
    try{old=churchEffectiveResourceOutage(current.data);}
    catch{throw badState('Stored resource outage timing requires manager review.');}
    if(Date.now()>=old.end)throw badState('This outage already ended. Its original schedule is locked.');
    next.data.releasedEpoch=String(Date.now());
    return;
  }
  const resourceId=String(next.data.resourceId);
  const [resource]=await tx.select().from(items).where(and(...scope(tenantId,'church_resource'),eq(items.id,resourceId),eq(items.status,'active'))).limit(1);
  if(!resource)throw notFound();
  if(!resource.data.campusId||typeof resource.data.campusTimeZone!=='string')
    throw badState('A temporary outage requires an active resource pinned to a campus clock.');
  const [campus]=await tx.select().from(items).where(and(...scope(tenantId,'church_campus'),eq(items.id,String(resource.data.campusId)),
    eq(items.status,'active'))).limit(1);
  if(!campus||campus.data.timeZone!==resource.data.campusTimeZone)
    throw badState('The resource’s current campus clock could not be verified.');
  let window;
  try{window=churchResourceOutageWindow(next.data,resource.data.campusTimeZone);}
  catch(e){throw badState(e instanceof Error?e.message:'The outage window could not be verified.');}
  const floor=Math.floor(Date.now()/60_000)*60_000;
  if(window.start<floor||window.end<=Date.now()||String(window.start).length!==13||String(window.end).length!==13)
    throw badState('Schedule the outage from the current local minute or later, without backdating history.');
  const overlap=await timedCandidates(tx,tenantId,resourceId,window.start,window.end);
  if(overlap.length>1000)throw badState('Too many outage records to verify this interval.');
  for(const existing of overlap){
    let old;
    try{old=churchEffectiveResourceOutage(existing.data);}
    catch{throw badState('Stored resource outage timing requires manager review.');}
    if(old.end>old.start&&old.start<window.end&&window.start<old.end)
      throw badState('This resource already has an overlapping outage. Release or revise the future schedule separately.');
  }
  const reservations=await tx.select({data:items.data}).from(items).where(and(...scope(tenantId,'resource_reservation'),
    eq(items.status,'approved'),sql`(${items.data} ->> 'resourceId')=${resourceId}`,
    sql`(${items.data} ->> 'date')<=${String(next.data.endDate)}`,
    sql`coalesce(${items.data} ->> 'resetDate',${items.data} ->> 'date')>=${String(next.data.startDate)}`,
  )).limit(1001);
  if(reservations.length>1000)throw badState('Too many existing approvals to verify this outage.');
  let conflicts=0;
  for(const reservation of reservations){
    let previous;
    try{previous=churchResourceWindow(reservation.data,resource.data.campusTimeZone);}
    catch{throw badState('An existing approved reservation needs schedule review before recording this outage.');}
    if(churchResourceOutageOverlaps(window,previous))conflicts++;
  }
  next.data.startEpoch=String(window.start);
  next.data.endEpoch=String(window.end);
  next.data.conflictsAtCreate=String(conflicts);
}
