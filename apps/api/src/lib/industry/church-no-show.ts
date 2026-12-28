import { and,eq,inArray,isNull,sql } from 'drizzle-orm';
import type { db } from '../../db.js';
import { activityFeed,moduleWorkflowItems as items } from '../../schema.js';
import { enforceChurchScheduling } from './church-scheduling-integrity.js';
import type { ChurchState } from './church-scheduling-policy.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Input={tx:Tx;tenantId:string;slug:string;kind:string;actorId:string;next:ChurchState;
  current?:(ChurchState&{id:string});badState:(message:string)=>Error;notFound:()=>Error};
const kindName='church_no_show_case';
const scope=(tenantId:string,kind:string)=>[eq(items.tenantId,tenantId),eq(items.moduleSlug,'church-ops'),
  eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt)];

/** Existing tenant Church advisory lock and generic manager-only version guard must already be held.
 * Updates only the exact current coverage on approval. The case remains private; the normal coverage
 * receipt contains only the ordinary replacement facts, never the no-show category. */
export async function enforceChurchNoShow({tx,tenantId,slug,kind,actorId,next,current,badState,notFound}:Input) {
  if(slug!=='church-ops'||kind!==kindName)return;
  if(next.status==='dismissed')return; // preserve/reject even after that source version changed
  const {data}=next;
  const [coverage]=await tx.select().from(items).where(and(...scope(tenantId,'coverage'),eq(items.id,String(data.coverageId)),
    inArray(items.status,['assigned','confirmed']))).limit(1);
  const [service]=await tx.select().from(items).where(and(...scope(tenantId,'service'),eq(items.id,String(data.serviceId)),
    eq(items.status,'planned'))).limit(1);
  if(!coverage||!service||coverage.data.serviceId!==service.id)throw notFound();
  if(String(coverage.version)!==data.coverageVersion||String(service.version)!==data.serviceVersion||
    !coverage.data.volunteerId||coverage.data.volunteerId!==data.absentVolunteerId)
    throw badState('The original service or staffed assignment changed. Dismiss this report and review the current assignment.');
  if(data.reason==='not-arrived'){
    // Before recording or progressing a no-arrival case, honor native signed arrival for this exact role.
    const [observed]=await tx.select({id:items.id}).from(items).where(and(...scope(tenantId,'volunteer_attendance'),
      eq(items.status,'checked_in'),sql`(${items.data} ->> 'serviceId')=${service.id}`,
      sql`(${items.data} ->> 'serviceDate')=${String(service.data.date)}`,
      sql`(${items.data} ->> 'serviceVersion')=${String(service.version)}`,
      sql`(${items.data} ->> 'coverageId')=${coverage.id}`,sql`(${items.data} ->> 'coverageVersion')=${String(coverage.version)}`,
      sql`(${items.data} ->> 'volunteerId')=${String(coverage.data.volunteerId)}`,
    )).limit(1);
    if(observed)throw badState('A verified arrival exists for this exact role. Dismiss a no-arrival report; use unavailable to serve only if separately observed.');
  }
  if(!current) {
    const [duplicate]=await tx.select({id:items.id}).from(items).where(and(...scope(tenantId,kindName),eq(items.status,'reported'),
      sql`(${items.data} ->> 'coverageId')=${coverage.id}`,sql`(${items.data} ->> 'coverageVersion')=${String(coverage.version)}`,
    )).limit(1);
    if(duplicate)throw badState('An open no-show report already exists for this exact assignment version.');
  }
  if(!data.backupVolunteerId)return;
  const [backup]=await tx.select({id:items.id,title:items.title}).from(items).where(and(...scope(tenantId,'volunteer'),
    eq(items.id,String(data.backupVolunteerId)),eq(items.status,'active'))).limit(1);
  if(!backup)throw notFound();
  const replacement={...coverage.data,volunteerId:backup.id,assignment:backup.title};
  await enforceChurchScheduling({tx,tenantId,slug,kind:'coverage',next:{status:'assigned',data:replacement},
    current:coverage,...(data.reason==='unable-to-serve'?{reviewedUnableToServe:true as const}:{}),badState,notFound});
  if(next.status!=='backup-assigned')return;
  const [saved]=await tx.update(items).set({status:'assigned',data:replacement,version:coverage.version+1,updatedAt:new Date()}).where(and(
    ...scope(tenantId,'coverage'),eq(items.id,coverage.id),eq(items.version,coverage.version))).returning();
  if(!saved)throw badState('The source assignment changed during review.');
  await tx.insert(items).values({tenantId,createdByUserId:actorId,moduleSlug:slug,itemType:'industry_v1:coverage_receipt',
    title:coverage.title,status:'recorded',data:{coverageId:coverage.id,serviceId:service.id,fromStatus:coverage.status,toStatus:saved.status,
      previous:String(coverage.data.assignment??''),replacement:backup.title,previousVolunteerId:coverage.data.volunteerId,replacementVolunteerId:backup.id,
      version:saved.version}});
  await tx.insert(activityFeed).values({tenantId,userId:actorId,action:'church_coverage_backup_assigned',
    entityType:coverage.itemType,entityId:coverage.id,metadata:{moduleSlug:slug,status:saved.status,version:saved.version}});
}
