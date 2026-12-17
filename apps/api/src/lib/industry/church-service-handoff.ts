import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { db } from '../../db.js';
import { moduleWorkflowItems as items, tenantUsers } from '../../schema.js';
import type { ChurchState } from './church-scheduling-policy.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
export const churchArchiveKind='church_service_archive';
export const churchScope=(tenantId:string,kind:string)=>[
  eq(items.tenantId,tenantId),eq(items.moduleSlug,'church-ops'),
  eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt),
];
export async function getChurchArchive(tx:Tx,tenantId:string,serviceId:string) {
  const [archive]=await tx.select().from(items).where(and(...churchScope(tenantId,churchArchiveKind),
    sql`(${items.data} ->> 'serviceId') = ${serviceId}`,
  )).limit(1);
  return archive;
}

export async function enforceChurchFollowupCreate({tx,tenantId,slug,kind,next,badState,notFound}:{
  tx:Tx;tenantId:string;slug:string;kind:string;next:ChurchState;badState:(message:string)=>Error;notFound:()=>Error;
}) {
  if(slug!=='church-ops'||kind!=='church_service_followup')return;
  const [owner]=await tx.select({id:tenantUsers.userId}).from(tenantUsers).where(and(
    eq(tenantUsers.tenantId,tenantId),eq(tenantUsers.userId,String(next.data.ownerUserId)),
    inArray(tenantUsers.role,['owner','admin','member']),
  )).limit(1);
  if(!owner)throw notFound();
  const archive=await getChurchArchive(tx,tenantId,String(next.data.serviceId));
  if(!archive)throw badState('There is no contemporaneous run-sheet archive for this service. Follow-ups can only link to archived concluded services.');
}

/** Capture the original operational timed cue index at service closure. Free-form handoffs, notes,
 * instructions, volunteer identities and attachments are deliberately excluded from owner access. */
export async function archiveChurchConcludedService({tx,tenantId,actorId,slug,kind,current,updated}:{
  tx:Tx;tenantId:string;actorId:string;slug:string;kind:string;current:Row;updated:Row;
}) {
  if(slug!=='church-ops'||kind!=='service'||current.status!=='planned'||updated.status!=='completed')return;
  const cues=await tx.select({id:items.id,status:items.status,version:items.version,
    time:sql<string>`${items.data} ->> 'time'`}).from(items).where(and(...churchScope(tenantId,'service_cue'),
    sql`(${items.data} ->> 'serviceId') = ${updated.id}`,
  )).orderBy(asc(sql`${items.data} ->> 'time'`),asc(items.id)).limit(1001);

  await tx.insert(items).values({tenantId,createdByUserId:actorId,moduleSlug:slug,itemType:'industry_v1:'+churchArchiveKind,
    title:updated.title,status:'recorded',data:{serviceId:updated.id,serviceVersion:updated.version,date:updated.data.date,time:updated.data.time,
      closedAt:updated.updatedAt.toISOString(),cueArchiveTruncated:cues.length>1000,cueIndex:JSON.stringify(cues.slice(0,1000))}});
}
export function churchArchivedCues(data:Row['data']){
  if(typeof data.cueIndex!=='string'||data.cueIndex.length>180_000)throw new Error('CHURCH_ARCHIVE_REVIEW_REQUIRED');
  const parsed:unknown=JSON.parse(data.cueIndex);
  if(!Array.isArray(parsed)||parsed.length>1000)throw new Error('CHURCH_ARCHIVE_REVIEW_REQUIRED');
  return parsed.map((item:unknown)=>{
    if(!item||typeof item!=='object'||!('id' in item)||!('status' in item)||!('version' in item)||!('time' in item)||
      typeof item.id!=='string'||typeof item.status!=='string'||typeof item.version!=='number'||typeof item.time!=='string')
      throw new Error('CHURCH_ARCHIVE_REVIEW_REQUIRED');
    return {id:item.id,status:item.status,version:item.version,time:item.time};
  });
}
