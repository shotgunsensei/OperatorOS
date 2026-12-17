import {createHash} from 'node:crypto';
import type {PoolClient} from 'pg';
import {z} from 'zod';
import {propertyModuleSlug} from './property-case-fence.js';

type Query=Pick<PoolClient,'query'>;
export const boardCompletionKind='private_hoa_board_action_completion_v1';
export const boardCompletionInput=z.object({
 sourceDigest:z.string().regex(/^[a-f0-9]{64}$/),
 acknowledgmentDigest:z.string().regex(/^[a-f0-9]{64}$/),
 reviewerId:z.string().uuid().transform(id=>id.toLowerCase()),
 evidenceReference:z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9 .:_-]{5,119}$/),
 completionSummary:z.string().trim().min(8).max(500),
 workPerformedConfirmed:z.literal(true),
}).strict();
export type BoardCompletionInput=z.infer<typeof boardCompletionInput>;
const proofData=boardCompletionInput.omit({workPerformedConfirmed:true}).extend({
 followId:z.string().uuid(),recorderId:z.string().uuid(),evidenceDigest:z.string().regex(/^[a-f0-9]{64}$/),
 reviewedAt:z.string().datetime({offset:true}).optional(),
}).strict();
export type BoardCompletionProof=z.infer<typeof proofData>;
export type BoardCompletionStatus='submitted'|'internally-reviewed';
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
export function boardEvidenceDigest(tenantId:string,proof:Omit<BoardCompletionProof,'evidenceDigest'|'reviewedAt'>){
 return hash(['hoa-board-completion-evidence-v1',tenantId,proof.followId,proof.sourceDigest,proof.acknowledgmentDigest,
  proof.recorderId,proof.reviewerId,proof.evidenceReference,proof.completionSummary]);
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
 const status:BoardCompletionStatus|undefined=row.status==='submitted'&&!proof.reviewedAt?'submitted':
  row.status==='internally-reviewed'&&proof.reviewedAt?'internally-reviewed':undefined;
 if(!status||proof.followId!==link.follow_id||proof.sourceDigest!==link.source_digest||
  proof.acknowledgmentDigest!==boardAcknowledgmentDigest(link)||proof.recorderId!==link.officer_id||proof.reviewerId===proof.recorderId||
  proof.evidenceDigest!==boardEvidenceDigest(tenantId,proof))return {stored:true,proof:null};
 return {stored:true,proof:{...proof,status,recordedAt:row.created_at}};
}
