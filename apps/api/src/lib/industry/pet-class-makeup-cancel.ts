import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as rows} from '../../schema.js';
import {exactStaffingClass} from './pet-class-staffing.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Data=Record<string,string|number|boolean|null>;
type Item=typeof rows.$inferSelect;
const slug='pet-service-manager',prefix='industry_v1:';
const scope=(tenantId:string,kind:string)=>and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,slug),
  eq(rows.itemType,prefix+kind),isNull(rows.deletedAt));
const kinds=['class_makeup','class_enrollment','group_class','class_makeup_cancel'] as const;
function definitelyFuture(session:Item,now:number){
  const exact=exactStaffingClass(session.data);
  if(exact)return exact.start>now;
  // Standalone schedules lack an authoritative zone. Only accept dates at
  // least two UTC calendar days ahead; never infer a near-term start instant.
  if(session.data.seriesId||session.data.timeZone||session.data.startsAtUtc)return false;
  const date=String(session.data.date),civil=Date.parse(date+'T00:00:00Z');
  return /^\d{4}-\d{2}-\d{2}$/.test(date)&&Number.isFinite(civil)&&
    new Date(civil).toISOString().slice(0,10)===date&&civil>=Math.floor(now/86400000)*86400000+2*86400000;
}

export async function forbidOrdinaryMakeupCancellation(tx:Tx,tenantId:string,seat:Item,badState:(text:string)=>Error){
  const [issued]=await tx.select({id:rows.id}).from(rows).where(and(scope(tenantId,'class_makeup'),eq(rows.status,'approved'),
    sql`${rows.data}->>'enrollmentId'=${seat.id}`)).limit(1);
  if(issued)throw badState('An issued makeup seat must be cancelled through its exact manager makeup review.');
}

// The native industry command already holds the same Pet tenant lock. All
// guarded seat, historical receipt, and audit changes commit or roll back together.
export async function cancelPetUnusedMakeup({tx,tenantId,current,data,actorId,badState,notFound}:{
  tx:Tx;tenantId:string;current?:Item;data:Data;actorId:string;badState:(text:string)=>Error;notFound:()=>Error;
}){
  if(current)throw badState('An exact makeup cancellation receipt cannot be changed.');
  async function record(kind:typeof kinds[number],id:unknown){
    const [found]=await tx.select().from(rows).where(and(scope(tenantId,kind),eq(rows.id,String(id)))).limit(1);
    if(!found)throw notFound();
    return found;
  }
  const review=await record('class_makeup',data.makeupId);
  if(review.status!=='approved'||review.version!==data.makeupVersion||review.data.enrollmentId!==data.enrollmentId)
    throw badState('That exact issued makeup is not available. Reload the original receipt.');
  const [prior]=await tx.select({id:rows.id}).from(rows).where(and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,slug),
    eq(rows.itemType,prefix+'class_makeup_cancel'),sql`${rows.data}->>'makeupId'=${review.id}`)).limit(1);
  if(prior)throw badState('An unused cancellation was already recorded. Reload to see its receipt.');
  const seat=await record('class_enrollment',data.enrollmentId),target=await record('group_class',review.data.targetClassId);
  const originalSeat=await record('class_enrollment',review.data.sourceEnrollmentId),original=await record('group_class',review.data.sourceClassId);
  if(seat.status!=='reserved'||seat.version!==data.enrollmentVersion||seat.data.classId!==target.id||
     seat.data.petId!==review.data.petId||target.status!=='open'||target.version!==data.classVersion||
     originalSeat.status!=='no_show'||originalSeat.data.petId!==review.data.petId||originalSeat.data.classId!==original.id||
     original.status!=='completed'||review.data.sourceDate!==original.data.date||review.data.targetDate!==target.data.date)
    throw badState('The unused reservation or original attendance could not be verified.');
  const stamps=await tx.execute<{now:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as now`);
  const now=stamps.rows[0]?.now;
  if(!Number.isFinite(now)||!definitelyFuture(target,now))
    throw badState('An unused seat can be released only before a verified upcoming class. Review attendance separately.');
  const history=await tx.select({action:activityFeed.action,entityType:activityFeed.entityType,metadata:activityFeed.metadata}).from(activityFeed)
    .where(and(eq(activityFeed.tenantId,tenantId),eq(activityFeed.entityId,seat.id),inArray(activityFeed.action,
      [slug+'_industry_created',slug+'_industry_updated']))).limit(3);
  if(history.length!==1||history[0].action!==slug+'_industry_created'||history[0].entityType!==prefix+'class_enrollment'||
    history[0].metadata?.moduleSlug!==slug||history[0].metadata.status!=='reserved'||
    history[0].metadata.source!=='class_makeup'||history[0].metadata.makeupId!==review.id)
    throw badState('The original unused makeup issuance could not be verified.');
  const releasedAt=new Date(Math.floor(now));
  const [released]=await tx.update(rows).set({status:'cancelled',version:seat.version+1,updatedAt:releasedAt})
    .where(and(scope(tenantId,'class_enrollment'),eq(rows.id,seat.id),eq(rows.version,seat.version),eq(rows.status,'reserved')))
    .returning({version:rows.version});
  if(!released)throw badState('The reservation changed. Reload before releasing it.');
  await tx.insert(activityFeed).values({tenantId,userId:actorId,action:slug+'_industry_updated',entityType:prefix+'class_enrollment',
    entityId:seat.id,metadata:{moduleSlug:slug,status:'cancelled',from:'reserved',version:released.version,source:'unused_makeup_cancellation'}});
  Object.assign(data,{targetClassId:target.id,originalEnrollmentId:originalSeat.id,releasedSeatVersion:released.version,
    recordedAt:releasedAt.toISOString(),recordedBy:actorId});
}
