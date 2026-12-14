import { and, eq, isNull, sql } from 'drizzle-orm';
import type { db } from '../../db.js';
import { activityFeed, moduleWorkflowItems as items } from '../../schema.js';
import { enforceChurchScheduling } from './church-scheduling-integrity.js';
import type { ChurchState } from './church-scheduling-policy.js';

type Transaction=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Input={
  tx:Transaction; tenantId:string; slug:string; kind:string; actorId:string; canManage:boolean;
  next:ChurchState; current?:(ChurchState & {id:string});
  badState:(message:string)=>Error; notFound:()=>Error; managerRequired:()=>Error;
};
const scoped=(tenantId:string,kind:string)=>[
  eq(items.tenantId,tenantId),eq(items.moduleSlug,'church-ops'),
  eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt),
];

/** Enter only after shared parsing, transition validation and tenant/module
 * advisory lock, inside the caller's transaction. The request update and the
 * coverage replacement, receipt, and activity marker commit together.
 */
export async function enforceChurchSubstitution(input:Input) {
  const {tx,tenantId,slug,kind,actorId,canManage,next,current,badState,notFound,managerRequired}=input;
  if(slug!=='church-ops'||kind!=='coverage_substitution')return;
  if(current&&!canManage)throw managerRequired();
  // Rejection only closes the review record, including expired proposals.
  if(current&&next.status==='rejected')return;

  const coverageId=String(next.data.coverageId);
  const replacementId=String(next.data.replacementVolunteerId);
  const [coverage]=await tx.select().from(items).where(and(...scoped(tenantId,'coverage'),
    eq(items.id,coverageId))).limit(1);
  if(!coverage)throw notFound();
  if(String(coverage.version)!==next.data.coverageVersion||!['assigned','confirmed'].includes(coverage.status))
    throw badState('Coverage changed since this request. Review the current assignment before proposing a substitute.');
  const serviceId=String(coverage.data.serviceId);
  const [service]=await tx.select({id:items.id}).from(items).where(and(...scoped(tenantId,'service'),
    eq(items.id,serviceId),eq(items.status,'planned'))).limit(1);
  if(!service)throw badState('Substitutions can be reviewed only while the service is planned.');
  const [replacement]=await tx.select({id:items.id,title:items.title}).from(items).where(and(
    ...scoped(tenantId,'volunteer'),eq(items.id,replacementId),eq(items.status,'active'))).limit(1);
  if(!replacement)throw notFound();
  if(coverage.data.volunteerId ? coverage.data.volunteerId===replacement.id : coverage.data.assignment===replacement.title)
    throw badState('Choose a different volunteer for the substitution.');
  const data={...coverage.data,volunteerId:replacement.id,assignment:replacement.title};
  await enforceChurchScheduling({tx,tenantId,slug,kind:'coverage',next:{status:'assigned',data},
    current:coverage,badState,notFound});

  if(!current) {
    const duplicate=await tx.select({id:items.id}).from(items).where(and(
      ...scoped(tenantId,'coverage_substitution'),eq(items.status,'pending'),
      sql`(${items.data} ->> 'coverageId') = ${coverageId}`,
      sql`(${items.data} ->> 'coverageVersion') = ${String(coverage.version)}`,
      sql`(${items.data} ->> 'replacementVolunteerId') = ${replacement.id}`,
    )).limit(1);
    if(duplicate.length)throw badState('This substitution request is already awaiting review.');
    return;
  }
  if(next.status!=='approved'||current.status!=='pending')throw badState('Review a pending substitution.');
  const [saved]=await tx.update(items).set({
    status:'assigned',data,version:coverage.version+1,updatedAt:new Date(),
  }).where(and(...scoped(tenantId,'coverage'),eq(items.id,coverage.id),eq(items.version,coverage.version)))
    .returning({id:items.id,version:items.version});
  if(!saved)throw badState('Coverage changed. Reload before reviewing a replacement.');
  await tx.insert(items).values({
    tenantId,createdByUserId:actorId,moduleSlug:slug,itemType:'industry_v1:coverage_receipt',
    title:coverage.title,status:'recorded',
    data:{coverageId:saved.id,serviceId,fromStatus:coverage.status,toStatus:'assigned',
      previous:String(coverage.data.assignment??''),replacement:replacement.title,
      previousVolunteerId:coverage.data.volunteerId||null,replacementVolunteerId:replacement.id,version:saved.version},
  });
  await tx.insert(activityFeed).values({
    tenantId,userId:actorId,action:'church-ops_industry_updated',entityType:'industry_v1:coverage',entityId:saved.id,
    metadata:{moduleSlug:slug,from:coverage.status,status:'assigned',version:saved.version,substitutionRequestId:current.id},
  });
}
