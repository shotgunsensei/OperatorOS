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
export const maxArrivalCycles=64;
const issueData=key.extend({reason:arrivalIssueReason,recordedAt:iso,previousIssueId:id.optional(),previousResolutionId:id.optional()}).strict().refine(x=>!!x.previousIssueId===!!x.previousResolutionId);
const reviewData=key.extend({issueId:id,decision:arrivalReviewDecision,recordedAt:iso}).strict();
const resolutionData=key.extend({issueId:id,reviewId:id,recordedAt:iso}).strict();
export async function readPetArrivalException(tx:Tx,t:string,visit:Row){
 const fetch=async(kind:string)=>(await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,kind),sql`${items.data}->>'visitId'=${visit.id} and ${items.data}->>'visitVersion'=${String(visit.version)}`)).limit(maxArrivalCycles+1).for('share'));
 const issues=await fetch(arrivalIssueKind),reviews=await fetch(arrivalReviewKind),resolutions=await fetch(arrivalResolutionKind);
 const fail=():never=>{throw Error('Current pre-service exception evidence is not verified.');};
 if(!issues.length){if(reviews.length||resolutions.length)fail();return null;}
 if(issues.length>maxArrivalCycles||reviews.length>issues.length||resolutions.length>reviews.length)fail();
 const parsed=issues.map(row=>({row,data:issueData.parse(row.data)})),reviewed=reviews.map(row=>({row,data:reviewData.parse(row.data)})),resolved=resolutions.map(row=>({row,data:resolutionData.parse(row.data)}));
 const roots=parsed.filter(x=>!x.data.previousIssueId);if(roots.length!==1)fail();
 const root=roots[0].data,exact=(v:Row,k:z.infer<typeof key>)=>!v.deletedAt&&v.version===1&&v.status==='recorded'&&k.visitId===visit.id&&k.visitVersion===visit.version&&k.qualificationId===visit.data.workerQualificationId&&k.workerId===root.workerId&&k.membershipId===root.membershipId;
 const visited=new Set<string>(),usedReviews=new Set<string>(),usedResolutions=new Set<string>();
 let current=roots[0];
 for(;;){
  const {row:issue,data:a}=current;if(visited.has(issue.id)||!exact(issue,a)||issue.createdByUserId!==a.workerId)fail();visited.add(issue.id);
  const rr=reviewed.filter(x=>x.data.issueId===issue.id);if(rr.length>1)fail();
  const review=rr[0]?.row,b=rr[0]?.data; if(review&&(!b||!exact(review,b)||review.createdByUserId===a.workerId||!id.safeParse(review.createdByUserId).success||b.recordedAt<a.recordedAt))fail();
  if(review)usedReviews.add(review.id);
  const rs=resolved.filter(x=>x.data.issueId===issue.id);if(rs.length>1)fail();
  const resolution=rs[0]?.row,c=rs[0]?.data;
  if(resolution&&(!c||!b||!review||!exact(resolution,c)||resolution.createdByUserId!==a.workerId||b.decision!=='retry_when_ready'||c.reviewId!==review.id||c.recordedAt<b.recordedAt))fail();
  if(resolution)usedResolutions.add(resolution.id);
  const children=parsed.filter(x=>x.data.previousIssueId===issue.id);if(children.length>1)fail();
  if(children.length){if(!resolution||!c||children[0].data.previousResolutionId!==resolution.id||children[0].data.recordedAt<c.recordedAt)fail();current=children[0];continue;}
  if(visited.size!==issues.length||usedReviews.size!==reviews.length||usedResolutions.size!==resolutions.length)fail();
  return {issue:{id:issue.id,...a},review:review&&b?{id:review.id,...b}:null,resolution:resolution&&c?{id:resolution.id,...c}:null,cycleCount:visited.size};
 }
}
export async function assertPetArrivalExceptionResolved(tx:Tx,t:string,visit:Row,worker:string,badState:(m:string)=>Error){
 try{const found=await readPetArrivalException(tx,t,visit);if(!found)return;
  if(found.issue.workerId!==worker||!found.resolution||found.cycleCount>=maxArrivalCycles)throw Error();
  const m=await tx.execute<{id:string}>(sql`select m.id from tenant_users m join users u on u.id=m.user_id where m.tenant_id=${t} and m.user_id=${worker} and m.role in ('owner','admin','member') and u.status='active' and u.deleted_at is null and u.platform_role='user' for share of m,u`);
  if(m.rows.length!==1||m.rows[0].id!==found.issue.membershipId)throw Error();
 }catch{throw badState('The assigned worker reported a pre-service exception. Review the exact issue and record confirmed access before check-in, or use the separate scheduling workflow.');}
}
