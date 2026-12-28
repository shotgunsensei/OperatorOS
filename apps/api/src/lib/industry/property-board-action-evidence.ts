import {createHash} from 'node:crypto';
import type {PoolClient} from 'pg';
import {z} from 'zod';
import {propertyModuleSlug} from './property-case-fence.js';

type Query=Pick<PoolClient,'query'>;
export const boardCompletionKind='private_hoa_board_action_completion_v1';
const digest=z.string().regex(/^[a-f0-9]{64}$/);
export const maxBoardCompletionReturns=5;
export const boardReturnInput=z.object({
 sourceDigest:digest,evidenceDigest:digest,reason:z.string().trim().min(8).max(500),evidenceReturnConfirmed:z.literal(true),
}).strict();
export type BoardReturnInput=z.infer<typeof boardReturnInput>;
export const boardCompletionInput=z.object({
 sourceDigest:digest,
 acknowledgmentDigest:digest,
 reviewerId:z.string().uuid().transform(id=>id.toLowerCase()),
 evidenceReference:z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9 .:_-]{5,119}$/),
 completionSummary:z.string().trim().min(8).max(500),
 workPerformedConfirmed:z.literal(true),
 supersedesReturnDigest:digest.optional(),
}).strict();
export type BoardCompletionInput=z.infer<typeof boardCompletionInput>;
const baseProof=boardCompletionInput.omit({workPerformedConfirmed:true}).extend({
 followId:z.string().uuid(),recorderId:z.string().uuid(),evidenceDigest:digest,
}).strict();
const reviewerReplacement=z.object({prior:baseProof,newEvidenceDigest:digest,reason:z.string().trim().min(8).max(500),replacedAt:z.string().datetime({offset:true})}).strict();
const returnFields={returnedAt:z.string().datetime({offset:true}),returnReason:boardReturnInput.shape.reason,returnDigest:digest};
const returnedProof=baseProof.extend(returnFields).strict();
export type BoardReturnedProof=z.infer<typeof returnedProof>;
const proofData=baseProof.extend({
 reviewedAt:z.string().datetime({offset:true}).optional(),
 returnedAt:returnFields.returnedAt.optional(),returnReason:returnFields.returnReason.optional(),returnDigest:digest.optional(),
 previousReturns:z.array(returnedProof).min(1).max(maxBoardCompletionReturns).optional(),
 reviewerReplacement:reviewerReplacement.optional(),
}).strict();
export type BoardCompletionProof=z.infer<typeof proofData>;
export type BoardCompletionStatus='submitted'|'returned'|'internally-reviewed';
type Stored={id:string;data:unknown;status:string;created_at:Date};
type Link={follow_id:string;source_digest:string;officer_id:string|null;ack:string|null;ack_at:Date|null};
const hash=(key:unknown[])=>createHash('sha256').update(JSON.stringify(key)).digest('hex');
export function boardCompletionKey(tenantId:string,followId:string){
 const key=hash(['hoa-board-completion-storage-v1',tenantId,followId]);
 return key.slice(0,8)+'-'+key.slice(8,12)+'-5'+key.slice(13,16)+'-a'+key.slice(17,20)+'-'+key.slice(20,32);
}
export function boardAcknowledgmentDigest(row:Link){
 return row.ack_at&&row.ack?hash(['hoa-board-ack-v1',row.follow_id,row.source_digest,row.ack_at.toISOString(),row.ack]):null;
}
export function boardEvidenceDigest(tenantId:string,proof:Omit<z.infer<typeof baseProof>,'evidenceDigest'>){
 return hash(['hoa-board-completion-evidence-v1',tenantId,proof.followId,proof.sourceDigest,proof.acknowledgmentDigest,
  proof.recorderId,proof.reviewerId,proof.evidenceReference,proof.completionSummary]);
}
export function boardReturnDigest(tenantId:string,followId:string,evidenceDigest:string,reason:string){
 return hash(['hoa-board-completion-return-v1',tenantId,followId,evidenceDigest,reason]);
}
export async function boardCompletionRows(db:Query,tenantId:string,followIds:string[]){
 if(!followIds.length)return new Map<string,Stored>();
 const keys=[...new Set(followIds.map(id=>boardCompletionKey(tenantId,id)))];
 const result=await db.query<Stored>(`SELECT id,data,status,created_at FROM module_workflow_items
   WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND id=ANY($4::varchar[]) AND deleted_at IS NULL`,
   [tenantId,propertyModuleSlug,boardCompletionKind,keys]);
 return new Map(result.rows.map(row=>[row.id,row]));
}
export function boardCompletionState(tenantId:string,link:Link,storage:Map<string,Stored>){
 const row=storage.get(boardCompletionKey(tenantId,link.follow_id));
 if(!row)return {stored:false,proof:null};
 const parsed=proofData.safeParse(row.data);
 if(!parsed.success)return {stored:true,proof:null};
 const proof=parsed.data;
 const hasReturn=Boolean(proof.returnedAt&&proof.returnReason&&proof.returnDigest);
 const anyReturn=Boolean(proof.returnedAt||proof.returnReason||proof.returnDigest);
 const status:BoardCompletionStatus|undefined=row.status==='submitted'&&!proof.reviewedAt&&!anyReturn?'submitted':
  row.status==='internally-reviewed'&&proof.reviewedAt&&!anyReturn?'internally-reviewed':
  row.status==='returned'&&!proof.reviewedAt&&hasReturn?'returned':undefined;
 const matches=(p:z.infer<typeof baseProof>)=>p.followId===link.follow_id&&p.sourceDigest===link.source_digest&&
  p.acknowledgmentDigest===boardAcknowledgmentDigest(link)&&p.recorderId===link.officer_id&&p.reviewerId===proof.reviewerId&&
  p.reviewerId!==p.recorderId&&p.evidenceDigest===boardEvidenceDigest(tenantId,p);
 if(!status||!matches(proof))return {stored:true,proof:null};
 if(proof.reviewerReplacement){
  const {prior,newEvidenceDigest}=proof.reviewerReplacement,first=proof.previousReturns?.[0]??proof;
  if(prior.followId!==link.follow_id||prior.sourceDigest!==link.source_digest||prior.acknowledgmentDigest!==boardAcknowledgmentDigest(link)||
    prior.recorderId!==link.officer_id||prior.reviewerId===proof.reviewerId||prior.reviewerId===prior.recorderId||prior.supersedesReturnDigest||
    prior.evidenceDigest!==boardEvidenceDigest(tenantId,prior)||newEvidenceDigest!==first.evidenceDigest||
    first.evidenceReference!==prior.evidenceReference||first.completionSummary!==prior.completionSummary||
    newEvidenceDigest!==boardEvidenceDigest(tenantId,{...prior,reviewerId:proof.reviewerId}))return {stored:true,proof:null};
 }

 const seen=new Set<string>();
 let previous:string|undefined;
 for(const p of proof.previousReturns??[]){
  if(!matches(p)||p.supersedesReturnDigest!==previous||seen.has(p.evidenceDigest)||
    p.returnDigest!==boardReturnDigest(tenantId,link.follow_id,p.evidenceDigest,p.returnReason))return {stored:true,proof:null};
  seen.add(p.evidenceDigest);previous=p.returnDigest;
 }
 if(proof.supersedesReturnDigest!==previous||seen.has(proof.evidenceDigest)||
  (status==='returned'&&((proof.previousReturns?.length??0)>=maxBoardCompletionReturns||
    proof.returnDigest!==boardReturnDigest(tenantId,link.follow_id,proof.evidenceDigest,proof.returnReason!))))return {stored:true,proof:null};
 return {stored:true,proof:{...proof,status,recordedAt:row.created_at}};
}
