import {createHash} from 'node:crypto';
import {and,asc,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {moduleWorkflowItems as rows} from '../../schema.js';
import {petIntakeClearanceEvidence} from './pet-intake.js';
import {currentPetEligibilityReview,petServiceHoldEvidence} from './pet-eligibility.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof rows.$inferSelect;
type Data=Record<string,string|number|boolean|null>;
const scope=(tenantId:string,kind:string)=>and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,'pet-service-manager'),
  isNull(rows.deletedAt),eq(rows.itemType,'industry_v1:'+kind));
const dayMs=86400000;
export const validPetDeskDate=(date:string)=>/^\d{4}-\d{2}-\d{2}$/.test(date)&&Number.isFinite(Date.parse(date+'T00:00:00Z'))&&
  new Date(date+'T00:00:00Z').toISOString().slice(0,10)===date&&date>='2026-01-01'&&date<='2100-12-01';
function addDays(date:string,days:number){return new Date(Date.parse(date+'T00:00:00Z')+dayMs*days).toISOString().slice(0,10);}

export async function appointmentProof(tx:Tx,tenantId:string,visit:Row){
  const date=String(visit.data.date),petId=String(visit.data.petId);
  const [pet]=await tx.select({id:rows.id,title:rows.title,version:rows.version}).from(rows)
    .where(and(scope(tenantId,'pet_profile'),eq(rows.id,petId))).limit(1);
  if(!pet)return null;
  const review=await currentPetEligibilityReview(tx,tenantId,petId,date);
  const intake=await petIntakeClearanceEvidence(tx,tenantId,petId);
  const [edition]=await tx.select({id:rows.id,version:rows.version}).from(rows).where(and(scope(tenantId,'waiver_edition'),
    eq(rows.status,'published'))).orderBy(sql`(${rows.data}->>'revision')::int desc`).limit(1);
  const through=typeof review?.data.validThrough==='string'?review.data.validThrough:null;
  const serviceHold=await petServiceHoldEvidence(tx,tenantId,petId,date,visit.data.serviceType);
  const code=serviceHold.blocked?'service_hold':!intake.cleared?'intake_pending':!review?'not_tracked':String(review.data.effectiveFrom)>date?'not_effective':
    review.data.decision==='hold'?'on_hold':!through||through<date?'expired_on_visit':through<=addDays(date,7)?'expiring_after_visit':null;
  if(!code)return null;
  const proof=createHash('sha256').update(JSON.stringify([visit.id,visit.version,pet.id,pet.version,review?.id,review?.version,
    edition?.id,edition?.version,intake.cleared,intake.revisionSet,code,date,through,...(serviceHold.blocked?[serviceHold.evidence]:[])])).digest('hex');
  const [receipt]=await tx.select({id:rows.id,data:rows.data}).from(rows).where(and(scope(tenantId,'eligibility_desk_receipt'),
    sql`${rows.data}->>'visitId'=${visit.id} and ${rows.data}->>'proof'=${proof}`)).limit(1);
  return {visitId:visit.id,visitVersion:visit.version,pet:pet.title,date,localTime:String(visit.data.startTime),
    code,validThrough:through,proof,
    renewalEligible:(code==='expired_on_visit'||code==='expiring_after_visit')&&!!review&&review.data.decision==='cleared'&&
      typeof review.data.effectiveFrom==='string'&&review.data.effectiveFrom<date&&date>=new Date().toISOString().slice(0,10)&&
      !!through&&validPetDeskDate(through),
    reviewed:receipt?{disposition:receipt.data.disposition,recordedAt:receipt.data.recordedAt}:null};
}

export async function listPetEligibilityDesk(tx:Tx,tenantId:string,start:string,days:number){
  const through=addDays(start,days-1);
  const visits=await tx.select().from(rows).where(and(scope(tenantId,'service_booking'),eq(rows.status,'booked'),
    sql`${rows.data}->>'date' between ${start} and ${through}`))
    .orderBy(sql`${rows.data}->>'date'`,sql`${rows.data}->>'startTime'`,asc(rows.id)).limit(81);
  if(visits.length>80)return {start,through,complete:false,items:[]};
  const items=[];
  // A bounded server scan; sequential reads keep one consistent transaction snapshot.
  for(const visit of visits){
    const proof=await appointmentProof(tx,tenantId,visit);
    if(proof)items.push(proof);
  }
  return {start,through,complete:true,items};
}

export async function enforcePetEligibilityDesk(tx:Tx,tenantId:string,actorId:string,data:Data,current:Row|undefined,
  badState:(text:string)=>Error,notFound:()=>Error){
  if(current)throw badState('A clearance review receipt cannot be changed.');
  const [visit]=await tx.select().from(rows).where(and(scope(tenantId,'service_booking'),eq(rows.id,String(data.visitId)))).limit(1);
  if(!visit)throw notFound();
  if(visit.status!=='booked'||visit.version!==data.visitVersion)throw badState('The booking changed. Reload the clearance queue.');
  const evidence=await appointmentProof(tx,tenantId,visit);
  if(!evidence||evidence.proof!==data.proof)throw badState('The eligibility evidence changed. Reload the clearance queue.');
  if(evidence.reviewed)throw badState('This booking and evidence already have a review receipt.');
  if(data.disposition==='monitor_expiry'&&evidence.code!=='expiring_after_visit')
    throw badState('Only evidence valid on the visit date can be marked for expiry monitoring.');
  Object.assign(data,{recordedAt:new Date().toISOString(),recordedBy:actorId,code:evidence.code,date:evidence.date,
    validThrough:evidence.validThrough});
}
