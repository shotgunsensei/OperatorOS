import {and,eq,sql} from 'drizzle-orm';
import {z} from 'zod';
import type {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
const slug='pet-service-manager';
export const arrivalIssueKind='industry_v1:private_arrival_exception',arrivalReviewKind='industry_v1:private_arrival_exception_review',arrivalResolutionKind='industry_v1:private_arrival_exception_resolution';
export const arrivalIssueReason=z.enum(['unable_to_access','service_area_not_ready','assignment_clarification']);
export const arrivalReviewDecision=z.enum(['retry_when_ready','review_scheduling']);
const id=z.string().uuid(),version=z.number().int().positive(),iso=z.string().datetime();
const key=z.object({visitId:id,visitVersion:version,qualificationId:id,workerId:id,membershipId:id}).strict();
const issueData=key.extend({reason:arrivalIssueReason,recordedAt:iso}).strict();
const reviewData=key.extend({issueId:id,decision:arrivalReviewDecision,recordedAt:iso}).strict();
const resolutionData=key.extend({issueId:id,reviewId:id,recordedAt:iso}).strict();
export async function readPetArrivalException(tx:Tx,t:string,visit:Row){
 const fetch=async(kind:string)=>(await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,kind),sql`${items.data}->>'visitId'=${visit.id} and ${items.data}->>'visitVersion'=${String(visit.version)}`)).limit(2).for('share'));
 const [issues,reviews,resolutions]=await Promise.all([fetch(arrivalIssueKind),fetch(arrivalReviewKind),fetch(arrivalResolutionKind)]);
 const fail=()=>{throw Error('Current pre-service exception evidence is not verified.');};
 if(!issues.length){if(reviews.length||resolutions.length)fail();return null;}
 if(issues.length!==1||reviews.length>1||resolutions.length>1)fail();
 const [issue]=issues,[review]=reviews,[resolution]=resolutions;
 const a=issueData.parse(issue.data),b=review?reviewData.parse(review.data):null,c=resolution?resolutionData.parse(resolution.data):null;
 const exact=(v:Row,k:z.infer<typeof key>)=>!v.deletedAt&&v.version===1&&v.status==='recorded'&&k.visitId===visit.id&&k.visitVersion===visit.version&&k.qualificationId===visit.data.workerQualificationId&&k.workerId===a.workerId&&k.membershipId===a.membershipId;
 if(!exact(issue,a)||issue.createdByUserId!==a.workerId||review&&(!b||!exact(review,b)||review.createdByUserId===a.workerId||!id.safeParse(review.createdByUserId).success||b.issueId!==issue.id||b.recordedAt<a.recordedAt)||
 resolution&&(!c||!b||!review||!exact(resolution,c)||resolution.createdByUserId!==a.workerId||b.decision!=='retry_when_ready'||c.issueId!==issue.id||c.reviewId!==review.id||c.recordedAt<b.recordedAt))fail();
 return {issue:{id:issue.id,...a},review:review&&b?{id:review.id,...b}:null,resolution:resolution&&c?{id:resolution.id,...c}:null};
}
export async function assertPetArrivalExceptionResolved(tx:Tx,t:string,visit:Row,worker:string,badState:(m:string)=>Error){
 try{const found=await readPetArrivalException(tx,t,visit);if(!found)return;
  if(found.issue.workerId!==worker||!found.resolution)throw Error();
  const m=await tx.execute<{id:string}>(sql`select m.id from tenant_users m join users u on u.id=m.user_id where m.tenant_id=${t} and m.user_id=${worker} and m.role in ('owner','admin','member') and u.status='active' and u.deleted_at is null and u.platform_role='user' for share of m,u`);
  if(m.rows.length!==1||m.rows[0].id!==found.issue.membershipId)throw Error();
 }catch{throw badState('The assigned worker reported a pre-service exception. Review the exact issue and record confirmed access before check-in, or use the separate scheduling workflow.');}
}
