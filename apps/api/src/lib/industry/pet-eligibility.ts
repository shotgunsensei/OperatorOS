import { and, eq, isNull, sql } from 'drizzle-orm';
import { petIntakeCleared } from './pet-intake.js';
import type { db } from '../../db.js';
import { moduleWorkflowItems as rows } from '../../schema.js';

type Data = Record<string,string|number|boolean|null>;
type Item = typeof rows.$inferSelect;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Runs inside the shared transaction after its tenant/module lock. A pet's
// first review opts it into explicit date coverage, never an approval by default.
export async function enforcePetEligibility({tx,tenantId,kind,next,current,badState}: {
  tx:Tx; tenantId:string; kind:string; next:{status:string;data:Data}; current?:Item; badState(message:string):Error;
}) {
  if(kind==='service_eligibility_hold'){
    if(current)return;
    const [overlap]=await tx.select({id:rows.id}).from(rows).where(and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,'pet-service-manager'),eq(rows.itemType,'industry_v1:service_eligibility_hold'),eq(rows.status,'active'),isNull(rows.deletedAt),sql`${rows.data}->>'petId'=${next.data.petId} and ${rows.data}->>'serviceType'=${next.data.serviceType} and ${rows.data}->>'from'<=${next.data.through} and ${rows.data}->>'through'>=${next.data.from}`)).limit(1);
    if(overlap)throw badState('An active hold already covers this service window. Review or release the existing exact hold.');
    return;
  }
  if (kind !== 'eligibility_review'  && (kind !== 'service_booking' || !['booked','arrived'].includes(next.status))) return;
  const scope = and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,'pet-service-manager'),isNull(rows.deletedAt),
    eq(rows.itemType,'industry_v1:eligibility_review'),sql`${rows.data}->>'petId' = ${next.data.petId}`);
  const effective = sql`(${rows.data}->>'effectiveFrom')`;
  if (kind === 'eligibility_review') {
    if (!current) {
      const [sameDay] = await tx.select({id:rows.id}).from(rows)
        .where(and(scope,sql`${effective} = ${next.data.effectiveFrom}`,sql`${rows.data}->>'decision' = ${next.data.decision}`)).limit(1);
      if (sameDay) throw badState('That decision already takes effect that day.');
    }
    return;
  }
  await assertPetEligibleOnDate(tx,tenantId,String(next.data.petId),String(next.data.date),badState,next.data.serviceType);
}

export async function assertPetEligibleOnDate(tx:Tx,tenantId:string,petId:string,visitDate:string,badState:(message:string)=>Error,serviceType?:unknown) {
  if (!(await petEligibleOnDate(tx,tenantId,petId,visitDate,serviceType))) {
    throw badState('This pet is not cleared for the selected visit date. Ask a manager to review eligibility.');
  }
}

export async function currentPetEligibilityReview(tx:Tx,tenantId:string,petId:string,visitDate:string) {
  const scope=and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,'pet-service-manager'),isNull(rows.deletedAt),
    eq(rows.itemType,'industry_v1:eligibility_review'),sql`${rows.data}->>'petId'=${petId}`);
  const effective=sql`(${rows.data}->>'effectiveFrom')`;
  const [review] = await tx.select({id:rows.id,version:rows.version,data:rows.data}).from(rows).where(scope)
    .orderBy(sql`(${effective} <= ${visitDate}) desc`,sql`${effective} desc`,sql`(${rows.data}->>'decision' = 'hold') desc`).limit(1);
  return review;
}

const serviceKinds=['walking','training','in_home'];
const dateValue=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
export async function petServiceHoldEvidence(tx:Tx,tenantId:string,petId:string,visitDate:string,serviceType?:unknown){
  const active=await tx.select({id:rows.id,version:rows.version,data:rows.data}).from(rows).where(and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,'pet-service-manager'),eq(rows.itemType,'industry_v1:service_eligibility_hold'),eq(rows.status,'active'),isNull(rows.deletedAt),sql`${rows.data}->>'petId'=${petId}`)).limit(41);
  // A legacy visit has no service category; never guess which hold is irrelevant.
  const known=typeof serviceType==='string'&&serviceKinds.includes(serviceType);
  const invalid=active.length>40||active.some(r=>!serviceKinds.includes(String(r.data.serviceType))||!dateValue(r.data.from)||!dateValue(r.data.through)||r.data.from>r.data.through);
  const matched=active.filter(r=>!known||r.data.serviceType===serviceType).filter(r=>String(r.data.from)<=visitDate&&String(r.data.through)>=visitDate).sort((a,b)=>a.id.localeCompare(b.id));
  return {blocked:invalid||matched.length>0,evidence:invalid?['unverified']:matched.map(r=>[r.id,r.version,r.data.serviceType,r.data.from,r.data.through])};
}
export async function petEligibleOnDate(tx:Tx,tenantId:string,petId:string,visitDate:string,serviceType?:unknown) {
  const review=await currentPetEligibilityReview(tx,tenantId,petId,visitDate);
  return (!review || (String(review.data.effectiveFrom)<=visitDate && review.data.decision==='cleared' &&
    typeof review.data.validThrough==='string' && review.data.validThrough>=visitDate)) &&
    await petIntakeCleared(tx,tenantId,petId)&&!(await petServiceHoldEvidence(tx,tenantId,petId,visitDate,serviceType)).blocked;
}
