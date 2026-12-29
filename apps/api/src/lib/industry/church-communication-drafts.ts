import { createHash } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { db } from '../../db.js';
import { moduleWorkflowItems as items } from '../../schema.js';
import type { ChurchState } from './church-scheduling-policy.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Input={tx:Tx;tenantId:string;slug:string;kind:string;next:ChurchState;title:string;
  current?:(ChurchState & {title:string});badState:(message:string)=>Error;notFound:()=>Error};
const scope=(tenantId:string,kind:string)=>[
  eq(items.tenantId,tenantId),eq(items.moduleSlug,'church-ops'),eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt),
];

export function churchAudienceDigest(ids:readonly string[]) {
  return createHash('sha256').update(JSON.stringify([...ids].sort())).digest('hex');
}
/** Call under existing Church advisory lock. No contacts, provider, send, delivery or recipient export. */
export async function enforceChurchCommunicationDraft({tx,tenantId,slug,kind,next,title,current,badState,notFound}:Input) {
  if(slug!=='church-ops')return;
  if(kind==='volunteer_consent'&&!current) {
    const volunteerId=String(next.data.volunteerId),channel=String(next.data.channel);
    const [volunteer]=await tx.select({id:items.id}).from(items).where(and(...scope(tenantId,'volunteer'),
      eq(items.id,volunteerId),eq(items.status,'active'))).limit(1);
    if(!volunteer)throw notFound();
    const [duplicate]=await tx.select({id:items.id}).from(items).where(and(...scope(tenantId,'volunteer_consent'),
      eq(items.status,'opted_in'),sql`(${items.data} ->> 'volunteerId') = ${volunteerId}`,
      sql`(${items.data} ->> 'channel') = ${channel}`,
    )).limit(1);
    if(duplicate)throw badState('An active opt-in already exists for this volunteer and channel.');
  }
  if(kind!=='communication_draft')return;
  if(current?.data.serviceId&&!next.data.serviceId)throw badState('The saved service link cannot be removed. Use a new internal draft.');
  if(next.status!=='cancelled'&&next.data.serviceId){
    const [service]=await tx.select({id:items.id,version:items.version}).from(items).where(and(
      ...scope(tenantId,'service'),eq(items.id,String(next.data.serviceId)),eq(items.status,'planned'))).limit(1);
    if(!service||String(service.version)!==next.data.serviceVersion)
      throw badState('The linked service plan changed or is no longer planned. Open the current service and refresh the draft before review.');
  }
  if(next.status!=='reviewed')return;
  if(!current||title!==current.title)throw badState('Save the changed draft title before locking its review.');
  if(/\[(?:date and local time|location|date and time|date|new local time and location|service date)\]/i.test(String(next.data.message)))
    throw badState('Replace all operational message template placeholders before locking its review.');
  const team=String(next.data.team),channel=String(next.data.channel);
  const roster=tx.select({id:items.id}).from(items).where(and(...scope(tenantId,'volunteer'),eq(items.status,'active'),
    sql`(${items.data} ->> 'team') = ${team}`));
  const active=await tx.select({id:items.id}).from(items).where(and(...scope(tenantId,'volunteer_consent'),
    eq(items.status,'opted_in'),sql`(${items.data} ->> 'channel') = ${channel}`,
    sql`(${items.data} ->> 'volunteerId') in (${roster})`,
  )).limit(201);
  if(active.length<1||active.length>200||String(active.length)!==next.data.audienceCount||
    churchAudienceDigest(active.map(row=>row.id))!==next.data.audienceDigest)
    throw badState('The consent audience is empty, too large, or changed. Refresh and review the current draft audience.');
}
