import {createHash} from 'node:crypto';
import {z} from 'zod';
import type {Pool,PoolClient} from 'pg';
import {isPropertyPortalOnly} from './property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';
import {boardAcknowledgmentDigest,boardCompletionKey,boardCompletionKind,boardCompletionRows,boardCompletionState,boardEvidenceDigest,
 boardReturnDigest,maxBoardCompletionReturns,type BoardCompletionInput,type BoardReturnInput,type BoardReturnedProof} from './property-board-action-evidence.js';

type Query=Pick<PoolClient,'query'>;
type BoardItem={id:string;topic:string;decision:string;action:{ownerId:string;description:string;dueOn:string}|null};
type Signed={meeting_id:string;title:string;meeting_on:string;revision:number;signed_at:Date;items:BoardItem[]};
type Origin={meetingId:string;meetingTitle:string;revision:number;itemId:string;topic:string;decision:string;sourceOwnerId:string;sourceDueOn:string;sourceAction:string;
  signedAt:Date;sourceDigest:string};
type Row={follow_id:string;meeting_id:string;source_revision:number;item_id:string;source_digest:string;officer_id:string|null;due_on:string;
  directive:string;assigned_by:string|null;created_at:Date;ack:string|null;ack_at:Date|null};
type New={meetingId:string;revision:number;itemId:string;sourceDigest:string;officerId:string;dueOn:string;directive:string};
type Handoff={meetingId:string;revision:number;items:Array<{followId:string;itemId:string;sourceDigest:string}>};
type ReviewPin={followId:string;sourceDigest:string;evidenceDigest:string};
const officerTransferKind='private_hoa_board_officer_transfer_v1';
type OfficerTransfer={sourceDigest:string;basis:string;previousOfficerId:string|null;officerId:string;requestId:string;reason:string;acknowledgmentDigest?:string};
const priorAckData=z.object({notes:z.string().min(5).max(600),acknowledgedAt:z.string().datetime(),digest:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
const directionKind='private_hoa_board_checkpoint_direction_v1';
const directionData=z.object({followId:z.string().uuid(),sourceDigest:z.string().regex(/^[a-f0-9]{64}$/),checkpointDigest:z.string().regex(/^[a-f0-9]{64}$/),requestId:z.string().uuid(),nextAction:z.string().min(5).max(600),recordedAt:z.string().datetime(),digest:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
type Direction=z.infer<typeof directionData>;
type DirectionInput=Pick<Direction,'sourceDigest'|'checkpointDigest'|'requestId'|'nextAction'>;
const trackingKind='private_hoa_board_tracking_target_v1';
const trackingData=z.object({followId:z.string().uuid(),sourceDigest:z.string().regex(/^[a-f0-9]{64}$/),acknowledgmentDigest:z.string().regex(/^[a-f0-9]{64}$/),checkpointDigest:z.string().regex(/^[a-f0-9]{64}$/),directionDigest:z.string().regex(/^[a-f0-9]{64}$/),requestId:z.string().uuid(),sequence:z.number().int().min(1).max(20),previousDigest:z.string().regex(/^[a-f0-9]{64}$/).nullable(),priorDueOn:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),targetDueOn:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),reason:z.string().min(5).max(600),recordedAt:z.string().datetime(),digest:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
type Tracking=z.infer<typeof trackingData>;
type TrackingInput=Pick<Tracking,'sourceDigest'|'checkpointDigest'|'directionDigest'|'requestId'|'previousDigest'|'priorDueOn'|'targetDueOn'|'reason'>;
const trackingDigest=(tenant:string,manager:string|null,d:Omit<Tracking,'digest'>)=>hash(['hoa-board-tracking-target-v1',tenant,manager,d.followId,d.sourceDigest,d.acknowledgmentDigest,d.checkpointDigest,d.directionDigest,d.requestId,d.sequence,d.previousDigest,d.priorDueOn,d.targetDueOn,d.reason,d.recordedAt]);
const progressKind='private_hoa_board_action_progress_v1';
const progressData=z.object({followId:z.string().uuid(),sourceDigest:z.string().regex(/^[a-f0-9]{64}$/),acknowledgmentDigest:z.string().regex(/^[a-f0-9]{64}$/),requestId:z.string().uuid(),sequence:z.number().int().min(1).max(20),previousDigest:z.string().regex(/^[a-f0-9]{64}$/).nullable(),stage:z.enum(['working','blocked','awaiting_input']),note:z.string().min(5).max(600),forecastOn:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),recordedAt:z.string().datetime(),digest:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
type Progress=z.infer<typeof progressData>;
type ProgressInput=Pick<Progress,'sourceDigest'|'requestId'|'previousDigest'|'stage'|'note'|'forecastOn'>;
const fields='follow_id,meeting_id,source_revision,item_id,source_digest,officer_id,due_on::text,directive,assigned_by,created_at,ack,ack_at';
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const hash=(v:unknown[])=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const origin=(r:Signed,i:BoardItem):Origin|null=>{
  if(!i.action)return null;
  const snapshot=[r.meeting_id,r.revision,r.signed_at.toISOString(),i.id,i.topic,i.decision,i.action.ownerId,i.action.description,i.action.dueOn];
  return {meetingId:r.meeting_id,meetingTitle:r.title,revision:r.revision,itemId:i.id,topic:i.topic,decision:i.decision,
    sourceOwnerId:i.action.ownerId,sourceDueOn:i.action.dueOn,sourceAction:i.action.description,
    signedAt:r.signed_at,sourceDigest:hash(snapshot)};
};
const view=(r:Row)=>({id:r.follow_id,meetingId:r.meeting_id,revision:r.source_revision,itemId:r.item_id,sourceDigest:r.source_digest,
  officerId:r.officer_id,dueOn:r.due_on,directive:r.directive,assignedAt:r.created_at,acknowledgment:r.ack,acknowledgedAt:r.ack_at});
export async function applyPropertyBoardFollowthroughSchema(db:Query){
  await db.query(`
    CREATE TABLE IF NOT EXISTS hoa_board_followthrough(
      tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      follow_id uuid NOT NULL,
      meeting_id uuid NOT NULL,
      source_revision integer NOT NULL,
      item_id uuid NOT NULL,
      source_digest varchar(64) NOT NULL,
      officer_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      assigned_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      due_on date NOT NULL,
      directive text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      ack text,
      ack_at timestamptz,
      PRIMARY KEY(tenant_id,follow_id),
      CONSTRAINT hoa_board_followthrough_origin_key UNIQUE(tenant_id,meeting_id,source_revision,item_id),
      CONSTRAINT hoa_board_followthrough_origin_fk FOREIGN KEY(tenant_id,meeting_id,source_revision)
        REFERENCES hoa_board_minute_revisions(tenant_id,meeting_id,revision) ON DELETE CASCADE,
      CONSTRAINT hoa_board_followthrough_digest CHECK(source_digest ~ '^[a-f0-9]{64}$'),
      CONSTRAINT hoa_board_followthrough_directive CHECK(char_length(directive) BETWEEN 5 AND 600),
      CONSTRAINT hoa_board_followthrough_ack CHECK((ack IS NULL AND ack_at IS NULL) OR
        (ack IS NOT NULL AND char_length(ack) BETWEEN 5 AND 600 AND ack_at IS NOT NULL))
    );
  `);
}
export async function verifyPropertyBoardFollowthroughSchema(db:Query){
  const result=await db.query<{ready:boolean}>(`
    SELECT NOT EXISTS(
      SELECT 1 FROM (VALUES ('hoa_board_followthrough_pkey','p',NULL),('hoa_board_followthrough_origin_key','u',NULL),
        ('hoa_board_followthrough_origin_fk','f','c'),('hoa_board_followthrough_tenant_id_fkey','f','c'),
        ('hoa_board_followthrough_officer_id_fkey','f','n'),('hoa_board_followthrough_assigned_by_fkey','f','n'),
        ('hoa_board_followthrough_digest','c',NULL),('hoa_board_followthrough_directive','c',NULL),('hoa_board_followthrough_ack','c',NULL)
      ) AS required(name,kind,del) LEFT JOIN pg_constraint c ON c.conrelid=to_regclass('hoa_board_followthrough') AND c.convalidated
        AND c.conname=required.name AND c.contype::text=required.kind AND (required.del IS NULL OR c.confdeltype::text=required.del)
      WHERE c.oid IS NULL
    ) AS ready
  `);
  if(!result.rows[0]?.ready)throw new Error('Database release verification failed: HOA board follow-through schema is incomplete');
}
export function propertyBoardFollowthroughService(pool:Pick<Pool,'connect'>){
  async function managed<T>(actor:PropertyActor,op:(db:PoolClient)=>Promise<T>){
    if(!actor.manager)throw noManager();
    const db=await pool.connect();
    try{
      await db.query('BEGIN');
      const result=await db.query<{role:string}>(`
        SELECT m.role FROM tenant_users m JOIN users u ON u.id=m.user_id
        WHERE m.tenant_id=$1 AND m.user_id=$2 AND u.status='active' AND u.deleted_at IS NULL FOR SHARE OF m,u
      `,[actor.tenantId,actor.userId]);
      if(result.rows.length!==1||result.rows[0].role==='viewer'||await isPropertyPortalOnly(db,actor.tenantId,actor.userId))throw noManager();
      if(!['owner','admin'].includes(result.rows[0].role)){
        const activeGrant=await db.query(`
          SELECT a.id FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
          WHERE a.tenant_id=$1 AND a.user_id=$2 AND a.access_level IN ('manager','module_admin')
            AND mod.slug='hoa-property-management' AND mod.archived_at IS NULL
          FOR SHARE OF a
        `,[actor.tenantId,actor.userId]);
        if(!activeGrant.rows.length)throw noManager();
      }
      const output=await op(db);await db.query('COMMIT');return output;
    }catch(error){await db.query('ROLLBACK');throw error;}
    finally{db.release();}
  }
  async function officer(db:Query,tenant:string,id:string){
    const found=await db.query(`
      SELECT 1 FROM tenant_users m JOIN users u ON u.id=m.user_id
      WHERE m.tenant_id=$1 AND m.user_id=$2 AND m.role IN ('owner','admin') AND u.deleted_at IS NULL AND u.status='active'
        AND NOT EXISTS(SELECT 1 FROM hoa_case_portal_principals p WHERE p.tenant_id=$1 AND p.user_id=$2) FOR SHARE OF m,u
    `,[tenant,id]);
    return found.rows.length===1;
  }
  async function latest(db:Query,tenant:string,id:string,exclusive=false){
    // The minutes writer locks this same meeting row FOR UPDATE before independent sign-off.
    const m=await db.query(`
      SELECT 1 FROM hoa_board_meetings WHERE tenant_id=$1 AND meeting_id=$2 ${exclusive?'FOR UPDATE':'FOR SHARE'}
    `,[tenant,id]);
    if(m.rows.length!==1)throw missing();
    const result=await db.query<Signed>(`
      SELECT m.meeting_id,m.title,m.meeting_on::text,r.revision,r.signed_at,r.items
      FROM hoa_board_meetings m JOIN hoa_board_minute_revisions r ON r.tenant_id=m.tenant_id AND r.meeting_id=m.meeting_id
      WHERE m.tenant_id=$1 AND m.meeting_id=$2 AND r.signed_at IS NOT NULL ORDER BY r.revision DESC LIMIT 1
    `,[tenant,id]);
    return result.rows[0]??null;
  }
  async function row(db:Query,tenant:string,id:string,write=false){
    // Keep full database timestamp precision for the locked compare-and-swap.
    // Preserve the existing signed Date/ISO representation and stored evidence.
    const found=await db.query<Row & {ack_at_exact:string|null}>(`
      SELECT ${fields},ack_at::text AS ack_at_exact FROM hoa_board_followthrough WHERE tenant_id=$1 AND follow_id=$2 ${write?'FOR UPDATE':''}
    `,[tenant,id]);
    return found.rows[0]??null;
  }
  async function currentSource(db:Query,tenantId:string,r:Row){
    const current=await latest(db,tenantId,r.meeting_id);
    const selected=current?.items.find(item=>item.id===r.item_id);
    return Boolean(current&&selected&&current.revision===r.source_revision&&origin(current,selected)?.sourceDigest===r.source_digest);
  }
  async function transferHistory(db:Query,actor:PropertyActor,followId:string){
    return (await db.query<{data:Record<string,unknown>;created_by_user_id:string}>(`SELECT data,created_by_user_id FROM module_workflow_items WHERE tenant_id=$1 AND module_slug='hoa-property-management' AND item_type=$2 AND status='recorded' AND deleted_at IS NULL AND data->>'followId'=$3 ORDER BY (data->>'sequence')::integer,id LIMIT 11 FOR SHARE`,[actor.tenantId,officerTransferKind,followId])).rows;
  }
  function transferBasis(actor:PropertyActor,follow:Row,history:Awaited<ReturnType<typeof transferHistory>>){
    const base=['hoa-board-officer-transfer-basis-v1',actor.tenantId,actor.userId,follow.follow_id,follow.source_digest,follow.officer_id,follow.due_on,follow.directive,follow.created_at.toISOString(),history.map(r=>r.data.commandDigest)];
    const ack=boardAcknowledgmentDigest(follow);return hash(ack?[...base,ack]:base);
  }
  function transferDigest(actor:PropertyActor,id:string,input:{sourceDigest:unknown;basis:unknown;previousOfficerId:unknown;officerId:unknown;requestId:unknown;reason:unknown;acknowledgmentDigest?:unknown}){
    const base=['hoa-board-officer-transfer-v1',actor.tenantId,actor.userId,id,input.sourceDigest,input.basis,input.previousOfficerId,input.officerId,input.requestId,input.reason];
    return hash(input.acknowledgmentDigest?[...base,input.acknowledgmentDigest]:base);
  }
  function validPriorAck(follow:Row,d:Record<string,unknown>){
    if(d.acknowledgmentDigest===undefined)return d.previousAcknowledgment===undefined;
    const prior=priorAckData.safeParse(d.previousAcknowledgment);
    return typeof d.previousOfficerId==='string'&&prior.success&&prior.data.digest===d.acknowledgmentDigest&&
      boardAcknowledgmentDigest({...follow,officer_id:String(d.previousOfficerId),ack:prior.data.notes,ack_at:new Date(prior.data.acknowledgedAt)})===prior.data.digest;
  }
  async function hasTransferProgress(db:Query,actor:PropertyActor,follow:Row){
    const result=await db.query(`SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND module_slug='hoa-property-management' AND item_type=ANY($2::text[])
      AND data->>'followId'=$3 LIMIT 1 FOR SHARE`,[actor.tenantId,[progressKind,directionKind],follow.follow_id]);
    return result.rows.length>0;
  }
  async function priorAcknowledgments(db:Query,actor:PropertyActor,follow:Row){
    if(follow.assigned_by!==actor.userId)return [];
    const history=await transferHistory(db,actor,follow.follow_id);
    return history.flatMap(entry=>{
      const d=entry.data,p=priorAckData.safeParse(d.previousAcknowledgment);
      return entry.created_by_user_id===actor.userId&&p.success&&validPriorAck(follow,d)&&d.commandDigest===transferDigest(actor,follow.follow_id,d as Parameters<typeof transferDigest>[2])?
        [{officerId:d.previousOfficerId,notes:p.data.notes,acknowledgedAt:p.data.acknowledgedAt}]:[];
    });
  }
  async function transferScope(db:Query,actor:PropertyActor,id:string){
    const follow=await row(db,actor.tenantId,id,true);
    if(!follow||follow.assigned_by!==actor.userId)throw missing();
    if(!await officer(db,actor.tenantId,actor.userId)||!await currentSource(db,actor.tenantId,follow))throw conflict();
    const history=await transferHistory(db,actor,id);
    if(history.length>10||history.some((r,i)=>{const d=r.data;
      return r.created_by_user_id!==actor.userId||d.followId!==id||d.sourceDigest!==follow.source_digest||d.sequence!==i+1||
        typeof d.basis!=='string'||typeof d.officerId!=='string'||typeof d.requestId!=='string'||typeof d.reason!=='string'||
        (i>0&&d.previousOfficerId!==history[i-1].data.officerId)||!validPriorAck(follow,d)||d.commandDigest!==transferDigest(actor,id,d as Parameters<typeof transferDigest>[2]);
    })||(history.length&&history.at(-1)?.data.officerId!==follow.officer_id))throw conflict();
    return {follow,history,basis:transferBasis(actor,follow,history)};
  }
  async function ensureTransferAvailable(db:Query,actor:PropertyActor,follow:Row,history:Awaited<ReturnType<typeof transferHistory>>){
    const ackDigest=boardAcknowledgmentDigest(follow);
    if(history.length>=10||follow.officer_id&&await officer(db,actor.tenantId,follow.officer_id)||
      Boolean(follow.ack||follow.ack_at)!==Boolean(ackDigest)||ackDigest&&!follow.officer_id)throw conflict();
    const prior=boardCompletionState(actor.tenantId,follow,await boardCompletionRows(db,actor.tenantId,[follow.follow_id]));
    if(prior.stored||await hasTransferProgress(db,actor,follow))throw conflict();
    return ackDigest;
  }
  async function transferReceipt(db:Query,actor:PropertyActor,id:string,requestId:string){
    const {follow,history}=await transferScope(db,actor,id);
    const match=history.filter(r=>r.data.requestId===requestId);
    if(match.length!==1)throw missing();if(history.at(-1)!==match[0])throw conflict();
    const d=match[0].data;
    if(d.officerId!==follow.officer_id||!follow.officer_id||!await officer(db,actor.tenantId,follow.officer_id)||typeof d.basis!=='string'||typeof d.reason!=='string'||
      d.commandDigest!==transferDigest(actor,id,d as Parameters<typeof transferDigest>[2]))throw conflict();
    return {followId:id,requestId,sourceDigest:follow.source_digest,previousOfficerId:d.previousOfficerId,officerId:follow.officer_id,commandDigest:d.commandDigest,...(d.acknowledgmentDigest?{acknowledgedTransfer:true as const}: {})};
  }
  async function progressHistory(db:Query,actor:PropertyActor,follow:Row){
    const ack=boardAcknowledgmentDigest(follow);if(!ack||!follow.officer_id)throw conflict();
    const result=await db.query<{data:unknown;created_by_user_id:string;status:string}>(`SELECT data,created_by_user_id,status FROM module_workflow_items WHERE tenant_id=$1 AND module_slug='hoa-property-management' AND item_type=$2 AND data->>'followId'=$3 AND deleted_at IS NULL ORDER BY (data->>'sequence')::integer LIMIT 21`,[actor.tenantId,progressKind,follow.follow_id]);
    if(result.rows.length>20)throw conflict();const history:Progress[]=[];
    for(const row of result.rows){const parsed=progressData.safeParse(row.data);if(!parsed.success||row.status!=='recorded'||row.created_by_user_id!==follow.officer_id)throw conflict();const p=parsed.data;
      if(p.followId!==follow.follow_id||p.sourceDigest!==follow.source_digest||p.acknowledgmentDigest!==ack||p.sequence!==history.length+1||p.previousDigest!==(history.at(-1)?.digest??null)||p.digest!==hash(['hoa-board-action-progress-v1',actor.tenantId,follow.officer_id,p.followId,p.sourceDigest,p.acknowledgmentDigest,p.requestId,p.sequence,p.previousDigest,p.stage,p.note,p.forecastOn,p.recordedAt]))throw conflict();history.push(p);}
    return history;
  }
  async function progressScope(db:Query,actor:PropertyActor,followId:string,write:boolean){
    const follow=await row(db,actor.tenantId,followId,write);if(!follow||!follow.officer_id||!follow.ack_at||![follow.officer_id,follow.assigned_by].includes(actor.userId)||!await officer(db,actor.tenantId,follow.officer_id))throw missing();
    if(!await currentSource(db,actor.tenantId,follow))throw conflict();
    const {stored,proof}=boardCompletionState(actor.tenantId,follow,await boardCompletionRows(db,actor.tenantId,[followId]));
    const history=await progressHistory(db,actor,follow),canRecord=follow.officer_id===actor.userId&&(!stored||proof?.status==='returned')&&history.length<20;
    return {follow,history,canRecord,open:!stored||proof?.status==='returned'};
  }
  const directionDigest=(actor:PropertyActor,follow:Row,d:Omit<Direction,'digest'>)=>hash(['hoa-board-checkpoint-direction-v1',actor.tenantId,follow.assigned_by,follow.officer_id,d.followId,d.sourceDigest,d.checkpointDigest,d.requestId,d.nextAction,d.recordedAt]);
  async function directions(db:Query,actor:PropertyActor,follow:Row,history:Progress[]){
    const rows=await db.query<{data:unknown;created_by_user_id:string;status:string}>(`SELECT data,created_by_user_id,status FROM module_workflow_items WHERE tenant_id=$1 AND module_slug='hoa-property-management' AND item_type=$2 AND data->>'followId'=$3 AND deleted_at IS NULL LIMIT 21`,[actor.tenantId,directionKind,follow.follow_id]);
    const result:Direction[]=[];
    for(const row of rows.rows){const parsed=directionData.safeParse(row.data);if(!parsed.success)throw conflict();const d=parsed.data;if(row.status!=='recorded'||row.created_by_user_id!==follow.assigned_by||follow.assigned_by===follow.officer_id||d.followId!==follow.follow_id||d.sourceDigest!==follow.source_digest||!history.some(p=>p.digest===d.checkpointDigest&&p.stage!=='working')||result.some(r=>r.checkpointDigest===d.checkpointDigest||r.requestId===d.requestId)||d.digest!==directionDigest(actor,follow,d))throw conflict();result.push(d);}
    if(result.length>20)throw conflict();return result;
  }
  async function trackingHistory(db:Query,actor:PropertyActor,follow:Row){
    const rows=(await db.query<{data:unknown;created_by_user_id:string;status:string}>(`SELECT data,created_by_user_id,status FROM module_workflow_items WHERE tenant_id=$1 AND module_slug='hoa-property-management' AND item_type=$2 AND data->>'followId'=$3 AND deleted_at IS NULL ORDER BY (data->>'sequence')::integer LIMIT 21`,[actor.tenantId,trackingKind,follow.follow_id])).rows;
    if(rows.length>20)throw conflict();const result:Tracking[]=[];if(!rows.length)return result;
    const ack=boardAcknowledgmentDigest(follow),progress=await progressHistory(db,actor,follow),managerDirections=await directions(db,actor,follow,progress);
    for(const row of rows){const parsed=trackingData.safeParse(row.data);if(!parsed.success)throw conflict();const d=parsed.data,prior=result.at(-1);
      if(row.status!=='recorded'||row.created_by_user_id!==follow.assigned_by||!ack||d.acknowledgmentDigest!==ack||d.followId!==follow.follow_id||d.sourceDigest!==follow.source_digest||d.sequence!==result.length+1||d.previousDigest!==(prior?.digest??null)||d.priorDueOn!==(prior?.targetDueOn??follow.due_on)||d.targetDueOn===d.priorDueOn||d.digest!==trackingDigest(actor.tenantId,follow.assigned_by,d)||result.some(r=>r.checkpointDigest===d.checkpointDigest||r.requestId===d.requestId)||!managerDirections.some(direction=>direction.digest===d.directionDigest&&direction.checkpointDigest===d.checkpointDigest))throw conflict();
      result.push(d);
    }
    return result;
  }
  async function directionScope(db:Query,actor:PropertyActor,followId:string){
    const scope=await progressScope(db,actor,followId,true),records=await directions(db,actor,scope.follow,scope.history),latest=scope.history.at(-1);
    const canDirect=Boolean(scope.open&&latest&&latest.stage!=='working'&&scope.follow.assigned_by===actor.userId&&scope.follow.officer_id!==actor.userId&&await officer(db,actor.tenantId,actor.userId)&&!records.some(d=>d.checkpointDigest===latest.digest));
    return {...scope,records,latest,canDirect};
  }
  async function signedHandoff(db:Query,actor:PropertyActor,input:Handoff,readOnly:boolean){
    if(input.items.length<2||input.items.length>8||new Set(input.items.map(i=>i.itemId)).size!==input.items.length||
      new Set(input.items.map(i=>i.followId)).size!==input.items.length)throw conflict();
    const signed=await latest(db,actor.tenantId,input.meetingId,true);
    if(!signed||signed.revision!==input.revision)throw conflict();
    const selected=[];
    for(const item of [...input.items].sort((a,b)=>a.itemId.localeCompare(b.itemId,'en'))){
      const record=signed.items.find(i=>i.id===item.itemId),source=record?origin(signed,record):null;
      if(!source||source.sourceDigest!==item.sourceDigest||source.sourceDueOn<signed.meeting_on||!await officer(db,actor.tenantId,source.sourceOwnerId))throw conflict();
      const prior=await row(db,actor.tenantId,item.followId);
      // With the meeting locked, a pre-existing origin is stable. Reject it before
      // trying to insert against an officer acknowledgment that may hold the row lock.
      if(!prior&&(await db.query(`SELECT 1 FROM hoa_board_followthrough WHERE tenant_id=$1 AND meeting_id=$2
        AND source_revision=$3 AND item_id=$4`,[actor.tenantId,input.meetingId,input.revision,item.itemId])).rows.length)throw conflict();
      selected.push({item,source,prior});
    }
    if(readOnly||selected.some(i=>i.prior)){
      if(!selected.every(({prior,source,item})=>prior&&prior.assigned_by===actor.userId&&prior.meeting_id===input.meetingId&&
        prior.source_revision===input.revision&&prior.item_id===item.itemId&&prior.source_digest===item.sourceDigest&&
        prior.officer_id===source.sourceOwnerId&&prior.due_on===source.sourceDueOn&&prior.directive===source.sourceAction)||
        new Set(selected.map(({prior})=>prior?.created_at.toISOString())).size!==1)throw conflict();
      return {created:false,entries:selected.map(({prior})=>view(prior!))};
    }
    const entries=[];
    for(const {item,source} of selected){
      const inserted=await db.query<Row>(`INSERT INTO hoa_board_followthrough(tenant_id,follow_id,meeting_id,source_revision,item_id,source_digest,officer_id,assigned_by,due_on,directive)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::date,$10) ON CONFLICT DO NOTHING RETURNING ${fields}`,
        [actor.tenantId,item.followId,input.meetingId,input.revision,item.itemId,item.sourceDigest,source.sourceOwnerId,actor.userId,source.sourceDueOn,source.sourceAction]);
      if(!inserted.rows[0])throw conflict();
      entries.push(view(inserted.rows[0]));
    }
    return {created:true,entries};
  }
  const privateReceipt=(proof:{status:string;evidenceDigest:string;reviewedAt?:string;returnedAt?:string;returnDigest?:string})=>({
    status:proof.status,evidenceDigest:proof.evidenceDigest,reviewedAt:proof.reviewedAt??null,
    ...(proof.status==='returned'?{returnedAt:proof.returnedAt,returnDigest:proof.returnDigest}:{}),
  });
  async function inspectReview(db:Query,actor:PropertyActor,pin:ReviewPin){
    const follow=await row(db,actor.tenantId,pin.followId,true);
    if(!follow)throw missing();
    const {stored,proof}=boardCompletionState(actor.tenantId,follow,await boardCompletionRows(db,actor.tenantId,[pin.followId]));
    if(!stored)throw missing();
    if(!proof)throw conflict();
    if(proof.reviewerId!==actor.userId)throw missing();
    if(follow.source_digest!==pin.sourceDigest||proof.evidenceDigest!==pin.evidenceDigest||
      !await currentSource(db,actor.tenantId,follow)||!follow.officer_id||
      !await officer(db,actor.tenantId,actor.userId)||!await officer(db,actor.tenantId,follow.officer_id))throw conflict();
    return proof;
  }
  async function writeReview(db:Query,actor:PropertyActor,pin:ReviewPin){
    const saved=await db.query<{reviewed_at:string}>(`UPDATE module_workflow_items SET status='internally-reviewed',data=data||jsonb_build_object('reviewedAt',now()),
      updated_at=now(),version=version+1
      WHERE id=$1 AND tenant_id=$2 AND module_slug='hoa-property-management' AND item_type=$3 AND deleted_at IS NULL
        AND status='submitted' AND data->>'evidenceDigest'=$4 RETURNING data->>'reviewedAt' AS reviewed_at`,
      [boardCompletionKey(actor.tenantId,pin.followId),actor.tenantId,boardCompletionKind,pin.evidenceDigest]);
    if(!saved.rows[0])throw conflict();
    return privateReceipt({status:'internally-reviewed',evidenceDigest:pin.evidenceDigest,reviewedAt:saved.rows[0].reviewed_at});
  }
  async function reviewCohort(db:Query,actor:PropertyActor,pins:ReviewPin[],readOnly:boolean){
    if(pins.length<2||pins.length>8||new Set(pins.map(pin=>pin.followId)).size!==pins.length)throw conflict();
    const checked=[];
    for(const pin of [...pins].sort((a,b)=>a.followId.localeCompare(b.followId,'en'))){
      const proof=await inspectReview(db,actor,pin);
      checked.push({pin,proof});
    }
    if(readOnly||checked.some(({proof})=>proof.status==='internally-reviewed')){
      if(!checked.every(({proof})=>proof.status==='internally-reviewed'&&proof.reviewedAt)||
        new Set(checked.map(({proof})=>proof.reviewedAt)).size!==1)throw conflict();
      return {created:false,receipts:checked.map(({pin,proof})=>({...pin,...privateReceipt(proof)}))};
    }
    if(!checked.every(({proof})=>proof.status==='submitted'))throw conflict();
    const receipts=[];
    for(const {pin} of checked)receipts.push({...pin,...await writeReview(db,actor,pin)});
    return {created:true,receipts};
  }
  return{
    readProgress(actor:PropertyActor,followId:string){return managed(actor,async db=>{const {follow,history,canRecord,records,canDirect,open,latest}=await directionScope(db,actor,followId);const tracking=await trackingHistory(db,actor,follow),direction=records.find(d=>d.checkpointDigest===latest?.digest);
      const canReviseTarget=!!(open&&latest&&latest.stage!=='working'&&direction&&follow.assigned_by===actor.userId&&follow.officer_id!==actor.userId&&await officer(db,actor.tenantId,actor.userId)&&tracking.length<20&&!tracking.some(t=>t.checkpointDigest===latest.digest));
      return {followId,sourceDigest:follow.source_digest,canRecord,history,directions:records,canDirect,tracking,originalTrackingDueOn:follow.due_on,canReviseTarget};});},
    recordTrackingTarget(actor:PropertyActor,followId:string,input:TrackingInput,recover=false){return managed(actor,async db=>{
      const {follow,latest,open,records}=await directionScope(db,actor,followId);
      if(follow.assigned_by!==actor.userId||follow.officer_id===actor.userId||!await officer(db,actor.tenantId,actor.userId)||input.sourceDigest!==follow.source_digest)throw missing();
      const history=await trackingHistory(db,actor,follow),prior=history.find(d=>d.requestId===input.requestId);
      if(prior){if(prior.checkpointDigest!==input.checkpointDigest||prior.directionDigest!==input.directionDigest||prior.previousDigest!==input.previousDigest||prior.priorDueOn!==input.priorDueOn||prior.targetDueOn!==input.targetDueOn||prior.reason!==input.reason)throw conflict();return {created:false,event:prior};}
      const current=history.at(-1),clock=await db.query<{today:string}>(`SELECT ((now() AT TIME ZONE 'UTC')::date)::text AS today`);
      if(recover||!open||history.length>=20||!latest||latest.stage==='working'||latest.digest!==input.checkpointDigest||!records.some(d=>d.digest===input.directionDigest&&d.checkpointDigest===latest.digest)||history.some(d=>d.checkpointDigest===latest.digest)||input.previousDigest!==(current?.digest??null)||input.priorDueOn!==(current?.targetDueOn??follow.due_on)||input.targetDueOn<=clock.rows[0].today||input.targetDueOn===input.priorDueOn)throw conflict();
      const data={followId,...input,sequence:history.length+1,acknowledgmentDigest:boardAcknowledgmentDigest(follow)!,recordedAt:new Date().toISOString()};
      const event=trackingData.parse({...data,digest:trackingDigest(actor.tenantId,follow.assigned_by,data)});
      await db.query(`INSERT INTO module_workflow_items(tenant_id,created_by_user_id,module_slug,item_type,title,status,data) VALUES($1,$2,'hoa-property-management',$3,'Private board operational tracking target','recorded',$4::jsonb)`,[actor.tenantId,actor.userId,trackingKind,JSON.stringify(event)]);
      return {created:true,event};
    });},
    recordProgress(actor:PropertyActor,followId:string,input:ProgressInput){return managed(actor,async db=>{
      const {follow,history,canRecord}=await progressScope(db,actor,followId,true);
      if(follow.officer_id!==actor.userId||follow.source_digest!==input.sourceDigest)throw missing();
      const prior=history.find(event=>event.requestId===input.requestId);
      if(prior){if(prior.previousDigest!==input.previousDigest||prior.stage!==input.stage||prior.note!==input.note||prior.forecastOn!==input.forecastOn)throw conflict();return {created:false,event:prior};}
      if(!canRecord||input.previousDigest!==(history.at(-1)?.digest??null))throw conflict();
      const ack=boardAcknowledgmentDigest(follow);if(!ack)throw conflict();const recordedAt=new Date().toISOString(),sequence=history.length+1;
      const event=progressData.parse({followId,sourceDigest:input.sourceDigest,acknowledgmentDigest:ack,requestId:input.requestId,sequence,previousDigest:input.previousDigest,stage:input.stage,note:input.note,forecastOn:input.forecastOn,recordedAt,digest:hash(['hoa-board-action-progress-v1',actor.tenantId,actor.userId,followId,input.sourceDigest,ack,input.requestId,sequence,input.previousDigest,input.stage,input.note,input.forecastOn,recordedAt])});
      await db.query(`INSERT INTO module_workflow_items(tenant_id,created_by_user_id,module_slug,item_type,title,status,data) VALUES($1,$2,'hoa-property-management',$3,'Private board action work checkpoint','recorded',$4::jsonb)`,[actor.tenantId,actor.userId,progressKind,JSON.stringify(event)]);
      return {created:true,event};
    });},
    recordDirection(actor:PropertyActor,followId:string,input:DirectionInput){return managed(actor,async db=>{
      const {follow,records,latest,canDirect}=await directionScope(db,actor,followId);
      if(follow.assigned_by!==actor.userId||follow.officer_id===actor.userId||!await officer(db,actor.tenantId,actor.userId)||input.sourceDigest!==follow.source_digest)throw missing();
      const prior=records.find(d=>d.requestId===input.requestId);
      if(prior){if(prior.checkpointDigest!==input.checkpointDigest||prior.nextAction!==input.nextAction)throw conflict();return {created:false,event:prior};}
      if(!canDirect||latest?.digest!==input.checkpointDigest)throw conflict();
      const data={followId,...input,recordedAt:new Date().toISOString()},event=directionData.parse({...data,digest:directionDigest(actor,follow,data)});
      await db.query(`INSERT INTO module_workflow_items(tenant_id,created_by_user_id,module_slug,item_type,title,status,data) VALUES($1,$2,'hoa-property-management',$3,'Private board checkpoint manager direction','recorded',$4::jsonb)`,[actor.tenantId,actor.userId,directionKind,JSON.stringify(event)]);
      return {created:true,event};
    });},
    reviewCompletionCohort(actor:PropertyActor,pins:ReviewPin[]){return managed(actor,db=>reviewCohort(db,actor,pins,false));},
    recoverCompletionCohort(actor:PropertyActor,pins:ReviewPin[]){return managed(actor,db=>reviewCohort(db,actor,pins,true));},
    handoffSignedActions(actor:PropertyActor,input:Handoff){return managed(actor,db=>signedHandoff(db,actor,input,false));},
    recoverSignedHandoff(actor:PropertyActor,input:Handoff){return managed(actor,db=>signedHandoff(db,actor,input,true));},
    queue(actor:PropertyActor){
      return managed(actor,async db=>{
        const clock=await db.query<{today:string}>(`SELECT ((now() AT TIME ZONE 'UTC')::date)::text AS today`);
        const today=clock.rows[0].today;
        const latestSigned=await db.query<Signed>(`
          SELECT m.meeting_id,m.title,m.meeting_on::text,r.revision,r.signed_at,r.items
          FROM hoa_board_meetings m JOIN LATERAL (
            SELECT revision,signed_at,items FROM hoa_board_minute_revisions
            WHERE tenant_id=m.tenant_id AND meeting_id=m.meeting_id AND signed_at IS NOT NULL ORDER BY revision DESC LIMIT 1
          )r ON true WHERE m.tenant_id=$1 ORDER BY m.meeting_on DESC,m.meeting_id LIMIT 100
        `,[actor.tenantId]);
        const revisions=latestSigned.rows.map(s=>s.revision);
        const meetings=latestSigned.rows.map(s=>s.meeting_id);
        const unique=await db.query<Row>(`
          SELECT ${fields} FROM hoa_board_followthrough f WHERE f.tenant_id=$1
            AND (f.meeting_id,f.source_revision) IN (SELECT * FROM unnest($2::uuid[],$3::integer[]))
        `,[actor.tenantId,meetings,revisions]);
        const trackingTargets=new Map<string,string>();
        const targeted=await db.query<{follow_id:string}>(`SELECT DISTINCT data->>'followId' AS follow_id FROM module_workflow_items WHERE tenant_id=$1 AND module_slug='hoa-property-management' AND item_type=$2 AND deleted_at IS NULL AND data->>'followId'=ANY($3::text[])`,[actor.tenantId,trackingKind,unique.rows.map(follow=>follow.follow_id)]);
        const targetedIds=new Set(targeted.rows.map(r=>r.follow_id));
        for(const follow of unique.rows){if(!targetedIds.has(follow.follow_id))continue;const history=await trackingHistory(db,actor,follow);const target=history.at(-1);if(target)trackingTargets.set(follow.follow_id,target.targetDueOn);}
        const current=latestSigned.rows.flatMap(s=>s.items.flatMap(i=>{
          const source=origin(s,i);if(!source)return [];
          const row=unique.rows.find(r=>r.meeting_id===s.meeting_id&&r.source_revision===s.revision&&r.item_id===i.id);
          const trackingDueOn=row?trackingTargets.get(row.follow_id):undefined;
          const due=trackingDueOn??row?.due_on??source.sourceDueOn;
          const dueTiming=due<today?'overdue':due===today?'due':'upcoming';
          return [{...source,followthrough:row?view(row):null,canAcknowledge:Boolean(row&&row.officer_id===actor.userId&&!row.ack_at),
            dueTiming,...(trackingDueOn?{trackingDueOn}:{}),timing:row?.ack_at?'acknowledged':dueTiming}];
        })).sort((a,b)=>((a.trackingDueOn??a.followthrough?.dueOn??a.sourceDueOn).localeCompare(b.trackingDueOn??b.followthrough?.dueOn??b.sourceDueOn)));
        const history=await db.query<Row>(`
          SELECT ${fields} FROM hoa_board_followthrough f WHERE f.tenant_id=$1 AND f.meeting_id=ANY($2::uuid[])
            AND (f.meeting_id,f.source_revision) NOT IN (SELECT * FROM unnest($2::uuid[],$3::integer[]))
          ORDER BY f.created_at DESC LIMIT 100
        `,[actor.tenantId,meetings,revisions]);
        const snapshots=await boardCompletionRows(db,actor.tenantId,[...unique.rows,...history.rows].map(row=>row.follow_id));
        const superseded=history.rows.map(row=>{
          const proof=boardCompletionState(actor.tenantId,row,snapshots);
          return {...view(row),...(proof.stored?{completionStatus:proof.proof?.status??'unavailable'}:{})};
        });
        const owners=await db.query<{id:string;name:string}>(`
          SELECT u.id,u.name FROM tenant_users m JOIN users u ON u.id=m.user_id
          WHERE m.tenant_id=$1 AND m.role IN ('owner','admin') AND u.deleted_at IS NULL AND u.status='active'
            AND NOT EXISTS(SELECT 1 FROM hoa_case_portal_principals p WHERE p.tenant_id=m.tenant_id AND p.user_id=u.id)
          ORDER BY u.name,u.id LIMIT 100
        `,[actor.tenantId]);
        const byId=new Map(unique.rows.map(row=>[row.follow_id,row]));
        const roles=new Set(owners.rows.map(row=>row.id));
        return {current:await Promise.all(current.slice(0,150).map(async row=>{
          const action={...row,canAcknowledge:row.canAcknowledge&&roles.has(actor.userId)};
          const follow=row.followthrough?byId.get(row.followthrough.id):undefined;
          if(!follow||follow.source_digest!==row.sourceDigest)return action;
          const previousAcknowledgments=await priorAcknowledgments(db,actor,follow);
          const acknowledgmentDigest=boardAcknowledgmentDigest(follow);
          if(!acknowledgmentDigest){
            const canTransfer=follow.assigned_by===actor.userId&&!follow.ack&&!follow.ack_at&&roles.has(actor.userId)&&(!follow.officer_id||!await officer(db,actor.tenantId,follow.officer_id));
            return {...action,...(previousAcknowledgments.length?{previousAcknowledgments}:{}),...(canTransfer?{canTransferUnavailableOfficer:true}:{})};
          }
          const {stored,proof}=boardCompletionState(actor.tenantId,follow,snapshots);
          const returned=proof?.status==='returned';
          const reviewerChoices=owners.rows.filter(person=>person.id!==actor.userId&&(!returned||person.id===proof.reviewerId));
          const canSubmit=(!stored||returned)&&follow.officer_id===actor.userId&&roles.has(actor.userId)&&reviewerChoices.length>0;
          const canVerify=Boolean(proof?.status==='submitted'&&proof.reviewerId===actor.userId&&roles.has(actor.userId)&&
            follow.officer_id&&roles.has(follow.officer_id));
          const maySeeProof=proof&&roles.has(actor.userId)&&(proof.recorderId===actor.userId||proof.reviewerId===actor.userId);
          const replacementChoices=proof?.status==='submitted'&&proof.recorderId===actor.userId&&!proof.reviewerReplacement&&!proof.previousReturns?.length&&roles.has(actor.userId)&&!await officer(db,actor.tenantId,proof.reviewerId)?owners.rows.filter(person=>person.id!==actor.userId&&person.id!==proof.reviewerId):[];
          const canTransferAcknowledged=follow.assigned_by===actor.userId&&roles.has(actor.userId)&&!!follow.officer_id&&
            !await officer(db,actor.tenantId,follow.officer_id)&&!stored&&!await hasTransferProgress(db,actor,follow);
          return {...action,...(previousAcknowledgments.length?{previousAcknowledgments}:{}),...(canTransferAcknowledged?{canTransferUnavailableOfficer:true}:{}),progressAccess:roles.has(follow.officer_id??'')&&(follow.officer_id===actor.userId||follow.assigned_by===actor.userId),completion:{status:proof?.status??(stored?'unavailable':'none'),canSubmit,canVerify,
            ...(canSubmit?{acknowledgmentDigest,reviewerChoices}:{}),
            ...(replacementChoices.length?{replacementChoices,acknowledgmentDigest}:{}),
            ...(maySeeProof&&proof?{evidenceReference:proof.evidenceReference,completionSummary:proof.completionSummary,
              evidenceDigest:proof.evidenceDigest,
              ...(proof.status==='returned'?{returnReason:proof.returnReason,returnDigest:proof.returnDigest}:{}),
              ...(proof.previousReturns?.length?{correctionCount:proof.previousReturns.length}:{}),
              ...(proof.previousReturns?.length===maxBoardCompletionReturns?{returnLimitReached:true}:{})}:{}),
          }};
        })),superseded,officers:owners.rows};
      });
    },
    myCompletionReviews(actor:PropertyActor){
      return managed(actor,async db=>{
        if(!await officer(db,actor.tenantId,actor.userId))return {current:[],more:false};
        const limit=50;
        // Query the assigned pending proofs directly: the general meeting/action history limits cannot hide this work.
        const assigned=await db.query<Row&Signed&{
          proof_id:string;proof_data:unknown;proof_recorded_at:Date;today:string;
        }>(`
          SELECT f.follow_id,f.meeting_id,f.source_revision,f.item_id,f.source_digest,f.officer_id,f.due_on::text,
            f.directive,f.assigned_by,f.created_at,f.ack,f.ack_at,m.title,m.meeting_on::text,r.revision,r.signed_at,r.items,
            p.id AS proof_id,p.data AS proof_data,p.created_at AS proof_recorded_at,
            ((now() AT TIME ZONE 'UTC')::date)::text AS today
          FROM module_workflow_items p
          JOIN hoa_board_followthrough f ON f.tenant_id=p.tenant_id AND f.follow_id::text=p.data->>'followId'
          JOIN tenant_users worker ON worker.tenant_id=f.tenant_id AND worker.user_id=f.officer_id AND worker.role IN ('owner','admin')
          JOIN users u ON u.id=worker.user_id AND u.status='active' AND u.deleted_at IS NULL
          JOIN hoa_board_meetings m ON m.tenant_id=f.tenant_id AND m.meeting_id=f.meeting_id
          JOIN LATERAL (
            SELECT revision,signed_at,items FROM hoa_board_minute_revisions
            WHERE tenant_id=m.tenant_id AND meeting_id=m.meeting_id AND signed_at IS NOT NULL
            ORDER BY revision DESC LIMIT 1
          ) r ON r.revision=f.source_revision
          WHERE p.tenant_id=$1 AND p.module_slug='hoa-property-management' AND p.item_type=$2 AND p.status='submitted'
            AND p.deleted_at IS NULL AND p.data->>'reviewerId'=$3 AND f.officer_id<>$3 AND f.ack_at IS NOT NULL
            AND NOT EXISTS(SELECT 1 FROM hoa_case_portal_principals s WHERE s.tenant_id=f.tenant_id AND s.user_id=f.officer_id)
          ORDER BY COALESCE((SELECT t.data->>'targetDueOn' FROM module_workflow_items t WHERE t.tenant_id=f.tenant_id AND t.module_slug='hoa-property-management' AND t.item_type='private_hoa_board_tracking_target_v1' AND t.status='recorded' AND t.deleted_at IS NULL AND t.data->>'followId'=f.follow_id::text AND t.data->>'sourceDigest'=f.source_digest ORDER BY (t.data->>'sequence')::integer DESC LIMIT 1),f.due_on::text),p.created_at,f.follow_id,p.id LIMIT $4
        `,[actor.tenantId,boardCompletionKind,actor.userId,limit+1]);
        const current=(await Promise.all(assigned.rows.slice(0,limit).map(async row=>{
          const item=row.items.find(candidate=>candidate.id===row.item_id);
          const source=item?origin(row,item):null;
          if(!source||source.sourceDigest!==row.source_digest)return [];
          const stored=new Map([[row.proof_id,{id:row.proof_id,data:row.proof_data,status:'submitted',created_at:row.proof_recorded_at}]]);
          const {proof}=boardCompletionState(actor.tenantId,row,stored);
          if(!proof||proof.status!=='submitted'||proof.reviewerId!==actor.userId)return [];
          const trackingDueOn=(await trackingHistory(db,actor,row)).at(-1)?.targetDueOn,due=trackingDueOn??row.due_on;
          const dueTiming=due<row.today?'overdue':due===row.today?'due':'upcoming';
          return [{...source,followthrough:view(row),canAcknowledge:false,timing:'acknowledged',dueTiming,...(trackingDueOn?{trackingDueOn}:{}),
            completion:{status:'submitted',canSubmit:false,canVerify:true,evidenceReference:proof.evidenceReference,
              completionSummary:proof.completionSummary,evidenceDigest:proof.evidenceDigest,
              ...(proof.previousReturns?.length?{correctionCount:proof.previousReturns.length}:{}),
              ...(proof.previousReturns?.length===maxBoardCompletionReturns?{returnLimitReached:true}:{})}}];
        }))).flat();
        return {current,more:assigned.rows.length>limit};
      });
    },
    reviewOfficerTransfer(actor:PropertyActor,id:string){return managed(actor,async db=>{
      const {follow,history,basis}=await transferScope(db,actor,id);const acknowledgmentDigest=await ensureTransferAvailable(db,actor,follow,history);
      const people=await db.query<{id:string;name:string}>(`SELECT u.id,u.name FROM tenant_users m JOIN users u ON u.id=m.user_id WHERE m.tenant_id=$1 AND m.role IN ('owner','admin') AND u.deleted_at IS NULL AND u.status='active' AND NOT EXISTS(SELECT 1 FROM hoa_case_portal_principals p WHERE p.tenant_id=m.tenant_id AND p.user_id=u.id) ORDER BY u.name,u.id LIMIT 100`,[actor.tenantId]);
      return {followId:id,actorId:actor.userId,sourceDigest:follow.source_digest,basis,previousOfficerId:follow.officer_id,dueOn:follow.due_on,...(acknowledgmentDigest?{acknowledgmentDigest,previousAcknowledgment:{notes:follow.ack,acknowledgedAt:follow.ack_at}}:{}),options:people.rows.filter(p=>p.id!==follow.officer_id)};
    });},
    transferUnavailableOfficer(actor:PropertyActor,id:string,input:OfficerTransfer){return managed(actor,async db=>{
      const {follow,history,basis}=await transferScope(db,actor,id);
      const commandDigest=transferDigest(actor,id,input);
      if(history.some(r=>r.data.requestId===input.requestId)){
        const prior=await transferReceipt(db,actor,id,input.requestId);if(prior.commandDigest!==commandDigest)throw conflict();return prior;
      }
      const ackDigest=await ensureTransferAvailable(db,actor,follow,history);
      if((input.acknowledgmentDigest??null)!==ackDigest)throw conflict();
      if(input.sourceDigest!==follow.source_digest||input.basis!==basis||input.previousOfficerId!==follow.officer_id||input.officerId===follow.officer_id||!await officer(db,actor.tenantId,input.officerId))throw conflict();
      const changed=await db.query<Row>(`UPDATE hoa_board_followthrough SET officer_id=$3,ack=NULL,ack_at=NULL
        WHERE tenant_id=$1 AND follow_id=$2 AND officer_id IS NOT DISTINCT FROM $4 AND ack_at IS NOT DISTINCT FROM $5::timestamptz RETURNING ${fields}`,
        [actor.tenantId,id,input.officerId,input.previousOfficerId,follow.ack_at_exact]);
      if(!changed.rows[0])throw conflict();
      await db.query(`INSERT INTO module_workflow_items(tenant_id,created_by_user_id,module_slug,item_type,title,status,data) VALUES($1,$2,'hoa-property-management',$3,'Private board officer transfer','recorded',$4::jsonb)`,[actor.tenantId,actor.userId,officerTransferKind,JSON.stringify({followId:id,...input,...(ackDigest?{previousAcknowledgment:{notes:follow.ack,acknowledgedAt:follow.ack_at!.toISOString(),digest:ackDigest}}:{}),sequence:history.length+1,commandDigest})]);
      return {followId:id,requestId:input.requestId,sourceDigest:follow.source_digest,previousOfficerId:input.previousOfficerId,officerId:input.officerId,commandDigest,...(ackDigest?{acknowledgedTransfer:true as const}:{})};
    });},
    recoverOfficerTransfer(actor:PropertyActor,id:string,requestId:string){return managed(actor,db=>transferReceipt(db,actor,id,requestId));},
    assign(actor:PropertyActor,id:string,input:New){
      return managed(actor,async db=>{
        const matches=(r:Row)=>r.meeting_id===input.meetingId&&r.source_revision===input.revision&&r.item_id===input.itemId
          &&r.source_digest===input.sourceDigest&&r.officer_id===input.officerId&&r.due_on===input.dueOn&&r.directive===input.directive;
        const saved=await row(db,actor.tenantId,id);
        if(saved){if(!matches(saved))throw conflict();return {created:false,entry:view(saved)};}
        const current=await latest(db,actor.tenantId,input.meetingId);
        const selected=current?.items.find(i=>i.id===input.itemId);
        const source=current&&selected?origin(current,selected):null;
        if(!source||source.revision!==input.revision||source.sourceDigest!==input.sourceDigest||input.dueOn<current!.meeting_on)throw conflict();
        if(!await officer(db,actor.tenantId,input.officerId))throw conflict();
        const added=await db.query<Row>(`
          INSERT INTO hoa_board_followthrough(tenant_id,follow_id,meeting_id,source_revision,item_id,source_digest,officer_id,assigned_by,due_on,directive)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::date,$10) ON CONFLICT DO NOTHING RETURNING ${fields}
        `,[actor.tenantId,id,input.meetingId,input.revision,input.itemId,input.sourceDigest,input.officerId,actor.userId,input.dueOn,input.directive]);
        if(added.rows[0])return {created:true,entry:view(added.rows[0])};
        const winner=await row(db,actor.tenantId,id);
        if(!winner||!matches(winner))throw conflict();
        return {created:false,entry:view(winner)};
      });
    },
    // A lost response need not trigger another PUT, even for a meeting outside the queue cap.
    // This receipt reads only the original active recorder/reviewer and current signed source.
    completionReceipt(actor:PropertyActor,id:string,kind:'complete'|'verify'|'return',sourceDigest:string,evidenceDigest:string,returnDigest?:string){
      return managed(actor,async db=>{
        // Serialize this exact read against return, correction and review; do not write.
        const follow=await row(db,actor.tenantId,id,true);
        if(!follow)throw missing();
        const known=await boardCompletionRows(db,actor.tenantId,[id]);
        const {proof}=boardCompletionState(actor.tenantId,follow,known);
        if(!proof||(kind==='complete'?proof.recorderId:proof.reviewerId)!==actor.userId)throw missing();
        if(follow.source_digest!==sourceDigest||proof.evidenceDigest!==evidenceDigest||
          !await currentSource(db,actor.tenantId,follow)||!follow.officer_id||
          !await officer(db,actor.tenantId,follow.officer_id)||!await officer(db,actor.tenantId,proof.reviewerId)||
          (kind==='verify'&&proof.status!=='internally-reviewed')||
          (kind==='return'&&(proof.status!=='returned'||proof.returnDigest!==returnDigest)))throw conflict();
        return {followId:id,sourceDigest,...privateReceipt(proof)};
      });
    },
    replaceCompletionReviewer(actor:PropertyActor,id:string,input:{sourceDigest:string;evidenceDigest:string;reviewerId:string;reason:string}){
      return managed(actor,async db=>{
        const follow=await row(db,actor.tenantId,id,true);
        if(!follow||follow.officer_id!==actor.userId)throw missing();
        const {proof}=boardCompletionState(actor.tenantId,follow,await boardCompletionRows(db,actor.tenantId,[id]));
        if(!proof||proof.status!=='submitted'||!await currentSource(db,actor.tenantId,follow)||follow.source_digest!==input.sourceDigest||
          !await officer(db,actor.tenantId,actor.userId)||input.reviewerId===actor.userId||!await officer(db,actor.tenantId,input.reviewerId))throw conflict();
        if(proof.reviewerReplacement){
          const prior=proof.reviewerReplacement;
          if(prior.prior.evidenceDigest!==input.evidenceDigest||proof.reviewerId!==input.reviewerId||prior.reason!==input.reason||prior.newEvidenceDigest!==proof.evidenceDigest)throw conflict();
          return {created:false,receipt:privateReceipt(proof)};
        }
        if(proof.previousReturns?.length||proof.evidenceDigest!==input.evidenceDigest||proof.reviewerId===input.reviewerId||await officer(db,actor.tenantId,proof.reviewerId))throw conflict();
        const prior={followId:proof.followId,recorderId:proof.recorderId,sourceDigest:proof.sourceDigest,acknowledgmentDigest:proof.acknowledgmentDigest,
          reviewerId:proof.reviewerId,evidenceReference:proof.evidenceReference,completionSummary:proof.completionSummary,evidenceDigest:proof.evidenceDigest};
        const snapshot={...prior,reviewerId:input.reviewerId},evidenceDigest=boardEvidenceDigest(actor.tenantId,snapshot);
        const reviewerReplacement={prior,newEvidenceDigest:evidenceDigest,reason:input.reason,replacedAt:new Date().toISOString()};
        const changed=await db.query(`UPDATE module_workflow_items SET data=$5::jsonb,version=version+1,updated_at=now()
          WHERE id=$1 AND tenant_id=$2 AND module_slug='hoa-property-management' AND item_type=$3 AND deleted_at IS NULL AND status='submitted' AND data->>'evidenceDigest'=$4 RETURNING id`,
          [boardCompletionKey(actor.tenantId,id),actor.tenantId,boardCompletionKind,input.evidenceDigest,JSON.stringify({...snapshot,evidenceDigest,reviewerReplacement})]);
        if(!changed.rows[0])throw conflict();
        return {created:true,receipt:privateReceipt({status:'submitted',evidenceDigest})};
      });
    },
    submitCompletionCohort(actor:PropertyActor,items:Array<BoardCompletionInput&{followId:string}>,readOnly=false){
      return managed(actor,async db=>{
        if(items.length<2||items.length>8||new Set(items.map(item=>item.followId)).size!==items.length||!await officer(db,actor.tenantId,actor.userId))throw conflict();
        const checked=[];
        for(const input of [...items].sort((a,b)=>a.followId.localeCompare(b.followId,'en'))){
          const follow=await row(db,actor.tenantId,input.followId,true);
          if(!follow||follow.officer_id!==actor.userId)throw missing();
          if(input.supersedesReturnDigest||!await currentSource(db,actor.tenantId,follow)||follow.source_digest!==input.sourceDigest||
            boardAcknowledgmentDigest(follow)!==input.acknowledgmentDigest||input.reviewerId===actor.userId||!await officer(db,actor.tenantId,input.reviewerId))throw conflict();
          const snapshot={followId:input.followId,recorderId:actor.userId,sourceDigest:input.sourceDigest,acknowledgmentDigest:input.acknowledgmentDigest,
            reviewerId:input.reviewerId,evidenceReference:input.evidenceReference,completionSummary:input.completionSummary};
          const evidenceDigest=boardEvidenceDigest(actor.tenantId,snapshot);
          const prior=boardCompletionState(actor.tenantId,follow,await boardCompletionRows(db,actor.tenantId,[input.followId]));
          if(prior.stored&&(!prior.proof||prior.proof.evidenceDigest!==evidenceDigest||prior.proof.supersedesReturnDigest||prior.proof.reviewerReplacement))throw conflict();
          checked.push({input,snapshot,evidenceDigest,prior});
        }
        if(readOnly||checked.some(item=>item.prior.stored)){
          if(!checked.every(item=>item.prior.proof&&item.prior.stored)||new Set(checked.map(item=>item.prior.proof!.recordedAt.valueOf())).size!==1)throw conflict();
          return {created:false,receipts:checked.map(({input,prior})=>({followId:input.followId,sourceDigest:input.sourceDigest,...privateReceipt(prior.proof!),recordedAt:prior.proof!.recordedAt.toISOString()}))};
        }
        const receipts=[];
        for(const {input,snapshot,evidenceDigest} of checked){
          const result=await db.query<{created_at:Date}>(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
            VALUES ($1,$2,$3,'hoa-property-management',$4,'Private board action completion evidence','submitted',$5::jsonb) RETURNING created_at`,
            [boardCompletionKey(actor.tenantId,input.followId),actor.tenantId,actor.userId,boardCompletionKind,JSON.stringify({...snapshot,evidenceDigest})]);
          if(!result.rows[0])throw conflict();receipts.push({followId:input.followId,sourceDigest:input.sourceDigest,...privateReceipt({status:'submitted',evidenceDigest}),recordedAt:result.rows[0].created_at.toISOString()});
        }
        return {created:true,receipts};
      });
    },
    submitCorrectionCohort(actor:PropertyActor,items:Array<BoardCompletionInput&{followId:string;supersedesReturnDigest:string}>,readOnly=false){
      return managed(actor,async db=>{
        if(items.length<2||items.length>8||new Set(items.map(i=>i.followId)).size!==items.length||!await officer(db,actor.tenantId,actor.userId))throw conflict();
        const checked=[];
        for(const input of [...items].sort((a,b)=>a.followId.localeCompare(b.followId,'en'))){
          const follow=await row(db,actor.tenantId,input.followId,true);
          if(!follow||follow.officer_id!==actor.userId)throw missing();
          if(!await currentSource(db,actor.tenantId,follow)||follow.source_digest!==input.sourceDigest||
            boardAcknowledgmentDigest(follow)!==input.acknowledgmentDigest||input.reviewerId===actor.userId||!await officer(db,actor.tenantId,input.reviewerId))throw conflict();
          const {stored,proof}=boardCompletionState(actor.tenantId,follow,await boardCompletionRows(db,actor.tenantId,[input.followId]));
          if(!stored||!proof||proof.reviewerId!==input.reviewerId)throw conflict();
          const snapshot={followId:input.followId,recorderId:actor.userId,sourceDigest:input.sourceDigest,acknowledgmentDigest:input.acknowledgmentDigest,
            reviewerId:input.reviewerId,evidenceReference:input.evidenceReference,completionSummary:input.completionSummary,supersedesReturnDigest:input.supersedesReturnDigest};
          const evidenceDigest=boardEvidenceDigest(actor.tenantId,snapshot);
          if(readOnly){
            if(proof.status!=='submitted'||proof.evidenceDigest!==evidenceDigest||proof.supersedesReturnDigest!==input.supersedesReturnDigest)throw conflict();
            checked.push({input,snapshot,evidenceDigest,proof,previousReturns:proof.previousReturns??[]});continue;
          }
          if(proof.status!=='returned'||proof.returnDigest!==input.supersedesReturnDigest||proof.evidenceDigest===evidenceDigest||
            proof.previousReturns?.some(p=>p.evidenceDigest===evidenceDigest))throw conflict();
          const previous:BoardReturnedProof={followId:proof.followId,recorderId:proof.recorderId,sourceDigest:proof.sourceDigest,
            acknowledgmentDigest:proof.acknowledgmentDigest,reviewerId:proof.reviewerId,evidenceReference:proof.evidenceReference,
            completionSummary:proof.completionSummary,evidenceDigest:proof.evidenceDigest,returnedAt:proof.returnedAt!,
            returnReason:proof.returnReason!,returnDigest:proof.returnDigest,...(proof.supersedesReturnDigest?{supersedesReturnDigest:proof.supersedesReturnDigest}:{})};
          const previousReturns=[...(proof.previousReturns??[]),previous];
          if(previousReturns.length>maxBoardCompletionReturns)throw conflict();
          checked.push({input,snapshot,evidenceDigest,proof,previousReturns});
        }
        const receipts=[];
        for(const {input,snapshot,evidenceDigest,proof,previousReturns} of checked){
          const id=boardCompletionKey(actor.tenantId,input.followId);
          const result=readOnly?await db.query<{updated_at:Date}>(`SELECT updated_at FROM module_workflow_items WHERE id=$1 AND tenant_id=$2 AND module_slug='hoa-property-management' AND item_type=$3 AND status='submitted' AND deleted_at IS NULL AND data->>'evidenceDigest'=$4 AND data->>'supersedesReturnDigest'=$5`,
            [id,actor.tenantId,boardCompletionKind,evidenceDigest,input.supersedesReturnDigest]):
            await db.query<{updated_at:Date}>(`UPDATE module_workflow_items SET status='submitted',data=$5::jsonb,updated_at=now(),version=version+1
              WHERE id=$1 AND tenant_id=$2 AND module_slug='hoa-property-management' AND item_type=$3 AND deleted_at IS NULL AND status='returned' AND data->>'returnDigest'=$4 RETURNING updated_at`,
              [id,actor.tenantId,boardCompletionKind,input.supersedesReturnDigest,JSON.stringify({...snapshot,evidenceDigest,previousReturns,...(proof.reviewerReplacement?{reviewerReplacement:proof.reviewerReplacement}:{})})]);
          if(!result.rows[0])throw conflict();
          receipts.push({followId:input.followId,sourceDigest:input.sourceDigest,evidenceDigest,supersedesReturnDigest:input.supersedesReturnDigest,status:'submitted',correctedAt:result.rows[0].updated_at.toISOString()});
        }
        if(new Set(receipts.map(r=>r.correctedAt)).size!==1)throw conflict();
        return {created:!readOnly,receipts};
      });
    },
    recordCompletion(actor:PropertyActor,id:string,input:BoardCompletionInput){
      return managed(actor,async db=>{
        const follow=await row(db,actor.tenantId,id,true);
        if(!follow||follow.officer_id!==actor.userId)throw missing();
        if(!await currentSource(db,actor.tenantId,follow)||follow.source_digest!==input.sourceDigest||
          boardAcknowledgmentDigest(follow)!==input.acknowledgmentDigest||input.reviewerId===actor.userId||
          !await officer(db,actor.tenantId,actor.userId)||!await officer(db,actor.tenantId,input.reviewerId))throw conflict();
        const known=await boardCompletionRows(db,actor.tenantId,[id]);
        const prior=boardCompletionState(actor.tenantId,follow,known);
        const {sourceDigest,acknowledgmentDigest,reviewerId,evidenceReference,completionSummary,supersedesReturnDigest}=input;
        const snapshot={followId:id,recorderId:actor.userId,sourceDigest,acknowledgmentDigest,reviewerId,evidenceReference,completionSummary,
          ...(supersedesReturnDigest?{supersedesReturnDigest}:{})};
        const evidenceDigest=boardEvidenceDigest(actor.tenantId,snapshot);
        if(prior.stored){
          const proof=prior.proof;
          if(!proof)throw conflict();
          if(proof.evidenceDigest===evidenceDigest&&proof.supersedesReturnDigest===supersedesReturnDigest)
            return {created:false,receipt:privateReceipt(proof)};
          if(proof.status!=='returned'||!supersedesReturnDigest||supersedesReturnDigest!==proof.returnDigest||
            proof.reviewerId!==reviewerId||proof.evidenceDigest===evidenceDigest||
            proof.previousReturns?.some(p=>p.evidenceDigest===evidenceDigest))throw conflict();
          const previous:BoardReturnedProof={followId:proof.followId,recorderId:proof.recorderId,sourceDigest:proof.sourceDigest,
            acknowledgmentDigest:proof.acknowledgmentDigest,reviewerId:proof.reviewerId,evidenceReference:proof.evidenceReference,
            completionSummary:proof.completionSummary,evidenceDigest:proof.evidenceDigest,returnedAt:proof.returnedAt!,
            returnReason:proof.returnReason!,returnDigest:proof.returnDigest,
            ...(proof.supersedesReturnDigest?{supersedesReturnDigest:proof.supersedesReturnDigest}:{})};
          const previousReturns=[...(proof.previousReturns??[]),previous];
          if(previousReturns.length>maxBoardCompletionReturns)throw conflict();
          const changed=await db.query(`UPDATE module_workflow_items SET status='submitted',data=$5::jsonb,updated_at=now(),version=version+1
            WHERE id=$1 AND tenant_id=$2 AND module_slug='hoa-property-management' AND item_type=$3 AND deleted_at IS NULL
              AND status='returned' AND data->>'returnDigest'=$4 RETURNING id`,
            [boardCompletionKey(actor.tenantId,id),actor.tenantId,boardCompletionKind,supersedesReturnDigest,
              JSON.stringify({...snapshot,evidenceDigest,previousReturns,...(proof.reviewerReplacement?{reviewerReplacement:proof.reviewerReplacement}:{})})]);
          if(!changed.rows[0])throw conflict();
          return {created:true,receipt:privateReceipt({status:'submitted',evidenceDigest})};
        }
        if(supersedesReturnDigest)throw conflict();
        await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
          VALUES ($1,$2,$3,'hoa-property-management',$4,'Private board action completion evidence','submitted',$5::jsonb)`,
          [boardCompletionKey(actor.tenantId,id),actor.tenantId,actor.userId,boardCompletionKind,JSON.stringify({...snapshot,evidenceDigest})]);
        return {created:true,receipt:privateReceipt({status:'submitted',evidenceDigest})};
      });
    },
    returnCompletionCohort(actor:PropertyActor,pins:Array<BoardReturnInput&{followId:string}>,readOnly=false){
      return managed(actor,async db=>{
        if(pins.length<2||pins.length>8||new Set(pins.map(p=>p.followId)).size!==pins.length)throw conflict();
        const checked=[];
        for(const pin of [...pins].sort((a,b)=>a.followId.localeCompare(b.followId,'en'))){
          const proof=await inspectReview(db,actor,pin);
          const returnDigest=boardReturnDigest(actor.tenantId,pin.followId,pin.evidenceDigest,pin.reason);
          if(readOnly){
            if(proof.status!=='returned'||proof.returnDigest!==returnDigest||!proof.returnedAt)throw conflict();
          }else if(proof.status!=='submitted'||(proof.previousReturns?.length??0)>=maxBoardCompletionReturns)throw conflict();
          checked.push({pin,proof,returnDigest});
        }
        const receipts=[];
        for(const {pin,proof,returnDigest} of checked){
          let returnedAt=proof.returnedAt;
          if(!readOnly){
            const saved=await db.query<{returned_at:string}>(`UPDATE module_workflow_items SET status='returned',
              data=data||jsonb_build_object('returnedAt',now(),'returnReason',$5::text,'returnDigest',$6::text),
              updated_at=now(),version=version+1 WHERE id=$1 AND tenant_id=$2 AND module_slug='hoa-property-management'
              AND item_type=$3 AND deleted_at IS NULL AND status='submitted' AND data->>'evidenceDigest'=$4
              RETURNING data->>'returnedAt' AS returned_at`,
              [boardCompletionKey(actor.tenantId,pin.followId),actor.tenantId,boardCompletionKind,pin.evidenceDigest,pin.reason,returnDigest]);
            if(!saved.rows[0])throw conflict();returnedAt=saved.rows[0].returned_at;
          }
          if(!returnedAt)throw conflict();
          receipts.push({followId:pin.followId,sourceDigest:pin.sourceDigest,...privateReceipt({status:'returned',evidenceDigest:pin.evidenceDigest,returnDigest,returnedAt})});
        }
        if(new Set(receipts.map(r=>r.returnedAt)).size!==1)throw conflict();
        return {created:!readOnly,receipts};
      });
    },
    returnCompletion(actor:PropertyActor,id:string,input:BoardReturnInput){
      return managed(actor,async db=>{
        const follow=await row(db,actor.tenantId,id,true);
        if(!follow)throw missing();
        const {stored,proof}=boardCompletionState(actor.tenantId,follow,await boardCompletionRows(db,actor.tenantId,[id]));
        if(!stored)throw missing();
        if(!proof)throw conflict();
        if(proof.reviewerId!==actor.userId)throw missing();
        if(follow.source_digest!==input.sourceDigest||proof.evidenceDigest!==input.evidenceDigest||
          !await currentSource(db,actor.tenantId,follow)||!follow.officer_id||
          !await officer(db,actor.tenantId,actor.userId)||!await officer(db,actor.tenantId,follow.officer_id))throw conflict();
        const returnDigest=boardReturnDigest(actor.tenantId,id,input.evidenceDigest,input.reason);
        if(proof.status==='returned'){
          if(proof.returnDigest!==returnDigest)throw conflict();
          return {created:false,receipt:privateReceipt(proof)};
        }
        if(proof.status!=='submitted'||(proof.previousReturns?.length??0)>=maxBoardCompletionReturns)throw conflict();
        const saved=await db.query<{returned_at:string}>(`
          UPDATE module_workflow_items SET status='returned',data=data||jsonb_build_object('returnedAt',now(),'returnReason',$5::text,'returnDigest',$6::text),
            updated_at=now(),version=version+1
          WHERE id=$1 AND tenant_id=$2 AND module_slug='hoa-property-management' AND item_type=$3 AND deleted_at IS NULL
            AND status='submitted' AND data->>'evidenceDigest'=$4 RETURNING data->>'returnedAt' AS returned_at
        `,[boardCompletionKey(actor.tenantId,id),actor.tenantId,boardCompletionKind,input.evidenceDigest,input.reason,returnDigest]);
        if(!saved.rows[0])throw conflict();
        return {created:true,receipt:privateReceipt({status:'returned',evidenceDigest:input.evidenceDigest,returnedAt:saved.rows[0].returned_at,returnDigest})};
      });
    },
    verifyCompletion(actor:PropertyActor,id:string,sourceDigest:string,evidenceDigest:string){
      return managed(actor,async db=>{
        const pin={followId:id,sourceDigest,evidenceDigest},proof=await inspectReview(db,actor,pin);
        if(proof.status==='internally-reviewed')return {created:false,receipt:privateReceipt(proof)};
        if(proof.status!=='submitted')throw conflict();
        return {created:true,receipt:await writeReview(db,actor,pin)};
      });
    },
    acknowledgeCohort(actor:PropertyActor,items:{followId:string;sourceDigest:string;notes:string}[],readOnly=false){
      return managed(actor,async db=>{
        if(items.length<2||items.length>8||new Set(items.map(i=>i.followId)).size!==items.length||!await officer(db,actor.tenantId,actor.userId))throw conflict();
        const checked=[];
        for(const input of [...items].sort((a,b)=>a.followId.localeCompare(b.followId,'en'))){
          const r=await row(db,actor.tenantId,input.followId,true);
          if(!r||r.officer_id!==actor.userId)throw missing();
          if(r.source_digest!==input.sourceDigest||!await currentSource(db,actor.tenantId,r))throw conflict();
          checked.push({input,r});
        }
        if(readOnly||checked.some(({r})=>r.ack_at)){
          if(!checked.every(({r,input})=>r.ack_at&&r.ack===input.notes)||new Set(checked.map(({r})=>r.ack_at?.toISOString())).size!==1)throw conflict();
          return {entries:checked.map(({r})=>view(r))};
        }
        const entries=[];
        for(const {input} of checked){
          const updated=await db.query<Row>(`UPDATE hoa_board_followthrough SET ack=$3,ack_at=now()
            WHERE tenant_id=$1 AND follow_id=$2 AND ack_at IS NULL RETURNING ${fields}`,[actor.tenantId,input.followId,input.notes]);
          if(!updated.rows[0])throw conflict();
          entries.push(view(updated.rows[0]));
        }
        return {entries};
      });
    },
    acknowledge(actor:PropertyActor,id:string,sourceDigest:string,notes:string){
      return managed(actor,async db=>{
        const r=await row(db,actor.tenantId,id,true);
        if(!r||r.officer_id!==actor.userId)throw missing();
        if(r.source_digest!==sourceDigest)throw conflict();
        if(r.ack_at){
          if(r.ack!==notes)throw conflict();
          return view(r);
        }
        const current=await latest(db,actor.tenantId,r.meeting_id);
        const selected=current?.items.find(i=>i.id===r.item_id);
        const source=current&&selected?origin(current,selected):null;
        if(!source||r.source_revision!==source.revision||source.sourceDigest!==r.source_digest||!await officer(db,actor.tenantId,actor.userId))throw conflict();
        const recorded=await db.query<Row>(`
          UPDATE hoa_board_followthrough SET ack=$3,ack_at=now() WHERE tenant_id=$1 AND follow_id=$2 RETURNING ${fields}
        `,[actor.tenantId,id,notes]);
        return view(recorded.rows[0]);
      });
    },
  };
}
