import {createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {isPropertyPortalOnly} from './property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';

type Query=Pick<PoolClient,'query'>;
type Case={case_id:string;unit_id:string|null;title:string;author_id:string|null};
type Packet={revision:number;draft_id:string;summary:string;amendment_reason:string|null;reviewer_id:string|null;assigned_by:string|null;
  recusal_reason:string|null;recused_at:Date|null;outcome:'recommended'|'not_recommended'|'more_information'|null;
  decision_reason:string|null;decided_at:Date|null;decision_hash:string|null};
type Guideline={documentId:string;revision:number;digest:string};
type Draft={unitId:string;title:string;expectedRevision:number|null;summary:string;amendmentReason:string|null;previousDecisionHash?:string;guideline?:Guideline};
const withdrawalKind='private_hoa_arc_staff_withdrawal_v1',residentIntakeKind='private_hoa_arc_resident_intake_v1';
type WithdrawalInput={requestId:string;revision:number;packetDigest:string;reason:string};
type Withdrawal=WithdrawalInput&{caseId:string;unitId:string;draftId:string;reviewerId:string|null;withdrawnAt:string;digest:string};
const guidelinePrefix='[Indexed internal policy edition] ';
type IndexedPolicy={document_id:string;title:string;revision:number;version_id:string;source_ref:string;note:string};
const policyDigest=(row:IndexedPolicy)=>hash([row.document_id,row.title,row.revision,row.version_id,row.source_ref,row.note]);
function guidelineLine(row:IndexedPolicy){return guidelinePrefix+JSON.stringify({documentId:row.document_id,revision:row.revision,digest:policyDigest(row),title:row.title});}
function summaryText(summary:string){return summary.startsWith(guidelinePrefix)&&summary.includes('\n')?summary.slice(summary.indexOf('\n')+1):summary;}

const fields='revision,draft_id,summary,amendment_reason,reviewer_id,assigned_by,recusal_reason,recused_at,outcome,decision_reason,decided_at,decision_hash';
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const hash=(items:unknown[])=>createHash('sha256').update(JSON.stringify(items)).digest('hex');
const digest=(c:Case,p:Packet)=>hash([c.case_id,c.unit_id,c.title,p.revision,p.draft_id,p.summary,p.amendment_reason,p.reviewer_id]);
const status=(p:Packet)=>p.decided_at?'decided':p.recused_at?'recused':p.reviewer_id?'assigned':'unassigned';
const declinedBasis=(c:Case,p:Packet)=>p.decided_at&&p.outcome==='not_recommended'&&p.decision_reason&&p.decision_hash&&
  hash([digest(c,p),p.outcome,p.decision_reason])===p.decision_hash?p.decision_hash:null;
function checkDraftBasis(c:Case,before:Packet|null,input:Draft){
  if(before?.decided_at&&before.outcome==='not_recommended'){
    const basis=declinedBasis(c,before);
    if(!basis||input.previousDecisionHash!==basis||summaryText(input.summary)===summaryText(before.summary))throw conflict();
  }else if(input.previousDecisionHash!==undefined||(before?.decided_at&&before.outcome!=='more_information'))throw conflict();
}
const view=(c:Case,p:Packet,maySee:boolean)=>({id:c.case_id,unitId:c.unit_id,title:c.title,revision:p.revision,draftId:p.draft_id,
  status:status(p),reviewerId:p.reviewer_id,...(maySee?{summary:p.summary,amendmentReason:p.amendment_reason,digest:digest(c,p),
    recusalReason:p.recusal_reason,outcome:p.outcome,decisionReason:p.decision_reason,decidedAt:p.decided_at,decisionHash:p.decision_hash}:{})});

export async function applyPropertyArcSchema(db:Query){
  await db.query(`
    CREATE TABLE IF NOT EXISTS hoa_arc_cases(
      tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      case_id uuid NOT NULL,
      unit_id varchar(36) REFERENCES module_workflow_items(id) ON DELETE SET NULL,
      title text NOT NULL,
      author_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      PRIMARY KEY(tenant_id,case_id),
      CONSTRAINT hoa_arc_cases_title CHECK(char_length(title) BETWEEN 4 AND 120)
    );
    CREATE TABLE IF NOT EXISTS hoa_arc_packets(
      tenant_id varchar(36) NOT NULL,
      case_id uuid NOT NULL,
      revision integer NOT NULL,
      draft_id uuid NOT NULL,
      summary text NOT NULL,
      amendment_reason text,
      reviewer_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      assigned_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      recusal_reason text,
      recused_at timestamptz,
      outcome text,
      decision_reason text,
      decided_at timestamptz,
      decision_hash varchar(64),
      PRIMARY KEY(tenant_id,case_id,revision),
      CONSTRAINT hoa_arc_packets_draft_key UNIQUE(tenant_id,case_id,draft_id),
      CONSTRAINT hoa_arc_packets_case_fk FOREIGN KEY(tenant_id,case_id) REFERENCES hoa_arc_cases(tenant_id,case_id) ON DELETE CASCADE,
      CONSTRAINT hoa_arc_packets_summary CHECK(char_length(summary) BETWEEN 10 AND 1500),
      CONSTRAINT hoa_arc_packets_amend CHECK((revision=1 AND amendment_reason IS NULL) OR
        (revision>1 AND amendment_reason IS NOT NULL AND char_length(amendment_reason) BETWEEN 8 AND 300)),
      CONSTRAINT hoa_arc_packets_review CHECK(
        (recused_at IS NULL AND recusal_reason IS NULL AND decided_at IS NULL AND outcome IS NULL AND decision_reason IS NULL AND decision_hash IS NULL)
        OR (recused_at IS NOT NULL AND recusal_reason IS NOT NULL AND char_length(recusal_reason) BETWEEN 5 AND 300
            AND decided_at IS NULL AND outcome IS NULL AND decision_reason IS NULL AND decision_hash IS NULL)
        OR (recused_at IS NULL AND recusal_reason IS NULL AND decided_at IS NOT NULL AND outcome IS NOT NULL
            AND outcome IN ('recommended','not_recommended','more_information') AND decision_reason IS NOT NULL
            AND char_length(decision_reason) BETWEEN 5 AND 600 AND decision_hash IS NOT NULL AND decision_hash ~ '^[a-f0-9]{64}$')
      )
    );
  `);
}
export async function verifyPropertyArcSchema(db:Query){
  const check=await db.query<{ready:boolean}>(`
    SELECT NOT EXISTS (
      SELECT 1 FROM (VALUES ('hoa_arc_cases','hoa_arc_cases_pkey','p',NULL),
       ('hoa_arc_cases','hoa_arc_cases_tenant_id_fkey','f','c'),('hoa_arc_cases','hoa_arc_cases_unit_id_fkey','f','n'),
       ('hoa_arc_cases','hoa_arc_cases_author_id_fkey','f','n'),('hoa_arc_cases','hoa_arc_cases_title','c',NULL),
       ('hoa_arc_packets','hoa_arc_packets_pkey','p',NULL),('hoa_arc_packets','hoa_arc_packets_draft_key','u',NULL),
       ('hoa_arc_packets','hoa_arc_packets_case_fk','f','c'),('hoa_arc_packets','hoa_arc_packets_reviewer_id_fkey','f','n'),
       ('hoa_arc_packets','hoa_arc_packets_assigned_by_fkey','f','n'),('hoa_arc_packets','hoa_arc_packets_summary','c',NULL),
       ('hoa_arc_packets','hoa_arc_packets_amend','c',NULL),('hoa_arc_packets','hoa_arc_packets_review','c',NULL)
      ) AS required(table_name,name,kind,del)
      LEFT JOIN pg_constraint c ON c.conrelid=to_regclass(required.table_name) AND c.convalidated
        AND c.conname=required.name AND c.contype::text=required.kind AND (required.del IS NULL OR c.confdeltype::text=required.del)
      WHERE c.oid IS NULL
    ) AND to_regclass('hoa_unit_ownership_events') IS NOT NULL AS ready
  `);
  if(!check.rows[0]?.ready)throw new Error('Database release verification failed: HOA ARC schema is incomplete');
}

export function propertyArcService(pool:Pick<Pool,'connect'>){
  async function managed<T>(actor:PropertyActor,op:(db:PoolClient)=>Promise<T>){
    if(!actor.manager)throw noManager();
    const db=await pool.connect();
    try{
      await db.query('BEGIN');
      const auth=await db.query<{role:string}>(`
        SELECT m.role FROM tenant_users m JOIN users u ON u.id=m.user_id
        WHERE m.tenant_id=$1 AND m.user_id=$2 AND u.status='active' AND u.deleted_at IS NULL FOR SHARE OF m,u
      `,[actor.tenantId,actor.userId]);
      if(auth.rows.length!==1||auth.rows[0].role==='viewer'||await isPropertyPortalOnly(db,actor.tenantId,actor.userId))throw noManager();
      if(!['owner','admin'].includes(auth.rows[0].role)){
        const activeGrant=await db.query(`
          SELECT a.id FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
          WHERE a.tenant_id=$1 AND a.user_id=$2 AND a.access_level IN ('manager','module_admin')
            AND mod.slug='hoa-property-management' AND mod.archived_at IS NULL
          FOR SHARE OF a
        `,[actor.tenantId,actor.userId]);
        if(!activeGrant.rows.length)throw noManager();
      }
      const result=await op(db);await db.query('COMMIT');return result;
    }catch(error){await db.query('ROLLBACK');throw error;}
    finally{db.release();}
  }
  async function unit(db:Query,tenant:string,id:string|null,lock=true){
    if(!id)throw missing();
    const result=await db.query(`
      SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND deleted_at IS NULL
        AND module_slug='hoa-property-management' AND item_type='industry_v1:unit' AND status='active' ${lock?'FOR UPDATE':''}
    `,[tenant,id]);
    if(result.rows.length!==1)throw missing();
  }
  const withdrawalKey=(tenant:string,id:string)=>{const h=hash([withdrawalKind,tenant,id]);return h.slice(0,8)+'-'+h.slice(8,12)+'-5'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);};
  async function withdrawalMarker(db:Query,tenant:string,id:string){
    return (await db.query<{data:Withdrawal;created_by_user_id:string|null;status:string;version:number;deleted_at:Date|null}>(`SELECT data,created_by_user_id,status,version,deleted_at FROM module_workflow_items WHERE id=$1 AND tenant_id=$2 AND module_slug='hoa-property-management' AND item_type=$3 FOR SHARE`,[withdrawalKey(tenant,id),tenant,withdrawalKind])).rows[0];
  }
  const withdrawalDigest=(tenant:string,actor:string|null,w:Omit<Withdrawal,'digest'>)=>hash([withdrawalKind,tenant,actor,w.caseId,w.unitId,w.draftId,w.reviewerId,w.requestId,w.revision,w.packetDigest,w.reason,w.withdrawnAt]);
  function validateWithdrawal(tenant:string,c:Case,p:Packet,marker:NonNullable<Awaited<ReturnType<typeof withdrawalMarker>>>){
    const w=marker.data;if(marker.created_by_user_id!==c.author_id||marker.deleted_at||marker.status!=='recorded'||marker.version!==1||w.caseId!==c.case_id||w.unitId!==c.unit_id||w.revision!==p.revision||w.draftId!==p.draft_id||w.reviewerId!==p.reviewer_id||w.packetDigest!==digest(c,p)||typeof w.withdrawnAt!=='string'||!Number.isFinite(Date.parse(w.withdrawnAt))||typeof w.reason!=='string'||w.digest!==withdrawalDigest(tenant,c.author_id,w))throw conflict();return w;
  }
  async function withdrawalAllowed(db:Query,tenant:string,c:Case,p:Packet){
    if(!c.unit_id||p.decided_at)return false;
    const active=await db.query(`SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND module_slug='hoa-property-management' AND item_type='industry_v1:unit' AND status='active' AND deleted_at IS NULL LIMIT 1`,[tenant,c.unit_id]);
    if(!active.rows.length)return false;
    const linked=await db.query(`SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND module_slug='hoa-property-management' AND item_type=$3 LIMIT 1`,[tenant,c.case_id,residentIntakeKind]);
    const decided=await db.query(`SELECT 1 FROM hoa_arc_packets WHERE tenant_id=$1 AND case_id=$2 AND decided_at IS NOT NULL LIMIT 1`,[tenant,c.case_id]);
    return !linked.rows.length&&!decided.rows.length;
  }
  async function arc(db:Query,tenant:string,id:string,write=false,allowWithdrawn=false){
    const result=await db.query<Case>(`
      SELECT case_id,unit_id,title,author_id FROM hoa_arc_cases WHERE tenant_id=$1 AND case_id=$2 ${write?'FOR UPDATE':'FOR SHARE'}
    `,[tenant,id]);
    if(!result.rows[0])throw missing();
    if(write&&!allowWithdrawn&&await withdrawalMarker(db,tenant,id))throw conflict();
    return result.rows[0];
  }
  async function latest(db:Query,tenant:string,id:string){
    const result=await db.query<Packet>(`
      SELECT ${fields} FROM hoa_arc_packets WHERE tenant_id=$1 AND case_id=$2 ORDER BY revision DESC LIMIT 1
    `,[tenant,id]);
    return result.rows[0]??null;
  }
  async function policyAvailable(db:Query){
    return (await db.query<{ready:boolean}>(`SELECT to_regclass('hoa_policy_index') IS NOT NULL AND to_regclass('hoa_policy_versions') IS NOT NULL AS ready`)).rows[0]?.ready===true;
  }
  async function guidelineRow(db:Query,tenant:string,pin:Guideline,current:boolean){
    if(!await policyAvailable(db))throw conflict();
    const doc=(await db.query<{document_id:string;title:string}>(`SELECT document_id,title FROM hoa_policy_index WHERE tenant_id=$1 AND document_id=$2 FOR SHARE`,[tenant,pin.documentId])).rows[0];
    if(!doc)throw conflict();
    const row=(await db.query<Omit<IndexedPolicy,'document_id'|'title'>>(`SELECT revision,version_id,source_ref,note FROM hoa_policy_versions WHERE tenant_id=$1 AND document_id=$2 ${current?'':'AND revision=$3'} ORDER BY revision DESC LIMIT 1 FOR SHARE`,current?[tenant,pin.documentId]:[tenant,pin.documentId,pin.revision])).rows[0];
    if(!row||row.revision!==pin.revision||policyDigest({...doc,...row})!==pin.digest)throw conflict();return {...doc,...row};
  }
  async function pinnedSummary(db:Query,tenant:string,input:Draft,current:boolean){
    // The reserved reference cannot be hand-authored. Native summary and
    // downstream decision digests retain the exact verified edition bytes.
    if(input.summary.includes(guidelinePrefix))throw conflict();
    if(!input.guideline)return input.summary;
    const row=await guidelineRow(db,tenant,input.guideline,current),summary=guidelineLine(row)+'\n'+input.summary;
    if(summary.length>1500)throw conflict();return summary;
  }
  async function verifyPacketGuideline(db:Query,tenant:string,p:Packet){
    if(!p.summary.startsWith(guidelinePrefix))return;
    const line=p.summary.split('\n')[0],raw=line.slice(guidelinePrefix.length);let pin:Guideline;
    try{const parsed=JSON.parse(raw);if(!parsed||typeof parsed.documentId!=='string'||!/^[a-f0-9-]{36}$/.test(parsed.documentId)||!Number.isInteger(parsed.revision)||parsed.revision<1||typeof parsed.digest!=='string'||!/^[a-f0-9]{64}$/.test(parsed.digest))throw Error();pin=parsed;}catch{throw conflict();}
    const row=await guidelineRow(db,tenant,pin,false);
    if(guidelineLine(row)!==line||summaryText(p.summary).length<10)throw conflict();
  }
  async function eligible(db:Query,actor:PropertyActor,c:Case,user:string){
    if(!c.author_id||user===c.author_id||!c.unit_id)return false;
    const result=await db.query(`
      SELECT 1 FROM tenant_users m JOIN users u ON u.id=m.user_id
      WHERE m.tenant_id=$1 AND m.user_id=$2 AND m.role IN ('owner','admin') AND u.status='active' AND u.deleted_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM hoa_case_portal_principals p WHERE p.tenant_id=$1 AND p.user_id=$2)
        AND NOT EXISTS(SELECT 1 FROM hoa_case_residents r WHERE r.tenant_id=$1 AND r.unit_id=$3 AND r.user_id=$2 AND r.active)
        AND (SELECT o.owner_user_id FROM hoa_unit_ownership_events o
          WHERE o.tenant_id=$1 AND o.unit_key=$3 AND o.effective_on<=(now() AT TIME ZONE 'UTC')::date
          ORDER BY o.effective_on DESC LIMIT 1) IS DISTINCT FROM $2
        AND NOT EXISTS(SELECT 1 FROM hoa_arc_packets p WHERE p.tenant_id=$1 AND p.case_id=$4 AND p.reviewer_id=$2 AND p.recused_at IS NOT NULL)
      FOR SHARE OF m,u
    `,[actor.tenantId,user,c.unit_id,c.case_id]);
    return result.rows.length===1;
  }
  return{
    async governanceSource(db:PoolClient,actor:PropertyActor,id:string){
      const c=await arc(db,actor.tenantId,id,true),p=await latest(db,actor.tenantId,id);
      if(!p||!c.author_id||!c.unit_id||!p.reviewer_id||p.recused_at||!p.summary.startsWith(guidelinePrefix)||![c.author_id,p.reviewer_id].includes(actor.userId)||!await eligible(db,actor,c,p.reviewer_id))throw missing();
      await unit(db,actor.tenantId,c.unit_id);
      await verifyPacketGuideline(db,actor.tenantId,p);
      const pin=JSON.parse(p.summary.split('\n')[0].slice(guidelinePrefix.length)) as Guideline;
      await guidelineRow(db,actor.tenantId,pin,true);
      return {digest:digest(c,p),revision:p.revision,authorId:c.author_id,reviewerId:p.reviewer_id,unitId:c.unit_id,policy:pin};
    },
    queue(actor:PropertyActor){
      return managed(actor,async db=>{
        // List routing metadata only; packet evidence is restricted to author/current named reviewer.
        const rows=await db.query<Case & Packet & {withdrawn:boolean}>(`
          WITH current AS (SELECT c.case_id,c.unit_id,c.title,p.revision,p.draft_id,p.reviewer_id,p.recused_at,p.decided_at,
            EXISTS(SELECT 1 FROM module_workflow_items w WHERE w.tenant_id=c.tenant_id AND w.module_slug='hoa-property-management' AND w.item_type=$2 AND w.data->>'caseId'=c.case_id::text) AS withdrawn
          FROM hoa_arc_cases c JOIN LATERAL(SELECT revision,draft_id,reviewer_id,recused_at,decided_at FROM hoa_arc_packets
            WHERE tenant_id=c.tenant_id AND case_id=c.case_id ORDER BY revision DESC LIMIT 1)p ON true WHERE c.tenant_id=$1),
          ranked AS (SELECT *,row_number() OVER(PARTITION BY withdrawn ORDER BY title,case_id) AS ranking FROM current)
          SELECT * FROM ranked WHERE ranking<=CASE WHEN withdrawn THEN 50 ELSE 100 END ORDER BY withdrawn,title,case_id
        `,[actor.tenantId,withdrawalKind]);
        return {requests:rows.rows.map(row=>({...view(row,row,false),...(row.withdrawn?{status:'withdrawn'}:{})}))};
      });
    },
    options(actor:PropertyActor){
      return managed(actor,async db=>{
        const units=await db.query<{id:string;name:string}>(`
          SELECT id,concat_ws(' · ',data->>'propertyName',data->>'unitCode') AS name FROM module_workflow_items
          WHERE tenant_id=$1 AND module_slug='hoa-property-management' AND item_type='industry_v1:unit'
            AND deleted_at IS NULL AND status='active' ORDER BY name,id LIMIT 200
        `,[actor.tenantId]);
        const reviewers=await db.query<{id:string;name:string}>(`
          SELECT u.id,u.name FROM tenant_users m JOIN users u ON u.id=m.user_id
          WHERE m.tenant_id=$1 AND m.role IN ('owner','admin') AND u.status='active' AND u.deleted_at IS NULL AND u.id<>$2
            AND NOT EXISTS(SELECT 1 FROM hoa_case_portal_principals p WHERE p.tenant_id=m.tenant_id AND p.user_id=u.id)
          ORDER BY u.name,u.id LIMIT 100
        `,[actor.tenantId,actor.userId]);
        const guidelines=await policyAvailable(db)?(await db.query<IndexedPolicy>(`SELECT d.document_id,d.title,v.revision,v.version_id,v.source_ref,v.note FROM hoa_policy_index d JOIN LATERAL (SELECT revision,version_id,source_ref,note FROM hoa_policy_versions WHERE tenant_id=d.tenant_id AND document_id=d.document_id ORDER BY revision DESC LIMIT 1)v ON true WHERE d.tenant_id=$1 ORDER BY d.title,d.document_id LIMIT 100`,[actor.tenantId])).rows.map(row=>({documentId:row.document_id,title:row.title,revision:row.revision,digest:policyDigest(row)})):[];
        return {units:units.rows,reviewers:reviewers.rows,...(guidelines.length?{guidelines}:{})};
      });
    },
    read(actor:PropertyActor,id:string){
      return managed(actor,async db=>{
        const c=await arc(db,actor.tenantId,id);
        const packet=await latest(db,actor.tenantId,id);
        if(!packet)throw missing();
        const author=c.author_id===actor.userId;
        const marker=await withdrawalMarker(db,actor.tenantId,id);
        const reviewer=!marker&&packet.reviewer_id===actor.userId&&!packet.recused_at&&await eligible(db,actor,c,actor.userId);
        const history=author?await db.query<{revision:number;outcome:Packet['outcome'];decided_at:Date|null;decision_hash:string|null;decision_reason:string|null;reviewer_id:string|null;amendment_reason:string|null;recused_at:Date|null}>(`
          SELECT revision,outcome,decided_at,decision_hash,decision_reason,reviewer_id,amendment_reason,recused_at FROM hoa_arc_packets WHERE tenant_id=$1 AND case_id=$2
          ORDER BY revision DESC LIMIT 100
        `,[actor.tenantId,id]):null;
        const retainedHistory=history?history.rows.map(row=>({revision:row.revision,outcome:row.outcome,decidedAt:row.decided_at,
            decisionHash:row.decision_hash,decisionReason:row.decision_reason,reviewerId:row.reviewer_id,amendmentReason:row.amendment_reason,recusedAt:row.recused_at})):[];
        if(marker){const withdrawn=validateWithdrawal(actor.tenantId,c,packet,marker);return {current:{...view(c,packet,author),status:'withdrawn'},canEdit:false,canResubmit:false,canAssign:false,canDecide:false,canRecuse:false,canReplaceUnavailable:false,canWithdraw:false,history:retainedHistory,...(author?{withdrawal:withdrawn}:{})};}
        return {current:view(c,packet,author||reviewer),canEdit:author&&(!packet.decided_at||packet.outcome==='more_information'),
          canResubmit:author&&Boolean(declinedBasis(c,packet)),
          ...(author&&await withdrawalAllowed(db,actor.tenantId,c,packet)?{canWithdraw:true}:{}),
          canReplaceUnavailable:author&&!!packet.reviewer_id&&!packet.recused_at&&!packet.decided_at&&!(await eligible(db,actor,c,packet.reviewer_id)),
          canAssign:!packet.reviewer_id&&!packet.decided_at&&!packet.recused_at,canDecide:reviewer&&!packet.decided_at,
          canRecuse:packet.reviewer_id===actor.userId&&!packet.recused_at&&!packet.decided_at,
          history:retainedHistory};
      });
    },
    withdrawStaffPacket(actor:PropertyActor,id:string,input:WithdrawalInput,recover=false){return managed(actor,async db=>{
      const c=await arc(db,actor.tenantId,id,true,true),p=await latest(db,actor.tenantId,id);
      if(c.author_id!==actor.userId||!c.unit_id||!p)throw missing();
      const prior=await withdrawalMarker(db,actor.tenantId,id);
      if(prior){const w=validateWithdrawal(actor.tenantId,c,p,prior);if(w.requestId!==input.requestId||w.revision!==input.revision||w.packetDigest!==input.packetDigest||w.reason!==input.reason)throw conflict();return {created:false,withdrawal:w};}
      if(recover||p.revision!==input.revision||digest(c,p)!==input.packetDigest||!await withdrawalAllowed(db,actor.tenantId,c,p))throw conflict();
      await unit(db,actor.tenantId,c.unit_id);
      const data={caseId:id,unitId:c.unit_id,draftId:p.draft_id,reviewerId:p.reviewer_id,...input,withdrawnAt:new Date().toISOString()},withdrawal={...data,digest:withdrawalDigest(actor.tenantId,actor.userId,data)};
      await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
        VALUES($1,$2,$3,'hoa-property-management',$4,'Private staff-only architectural withdrawal','recorded',$5::jsonb)`,[withdrawalKey(actor.tenantId,id),actor.tenantId,actor.userId,withdrawalKind,JSON.stringify(withdrawal)]);
      return {created:true,withdrawal};
    });},
    save(actor:PropertyActor,id:string,draftId:string,input:Draft){
      return managed(actor,async db=>{
        if(input.expectedRevision===null){
          await unit(db,actor.tenantId,input.unitId,false);
          await db.query(`
            INSERT INTO hoa_arc_cases(tenant_id,case_id,unit_id,title,author_id) VALUES($1,$2,$3,$4,$5)
            ON CONFLICT(tenant_id,case_id) DO NOTHING
          `,[actor.tenantId,id,input.unitId,input.title,actor.userId]);
        }
        const c=await arc(db,actor.tenantId,id,true);
        if(c.author_id!==actor.userId||c.unit_id!==input.unitId||c.title!==input.title)throw missing();
        await unit(db,actor.tenantId,input.unitId);
        const replay=await db.query<Packet>(`
          SELECT ${fields} FROM hoa_arc_packets WHERE tenant_id=$1 AND case_id=$2 AND draft_id=$3
        `,[actor.tenantId,id,draftId]);
        if(replay.rows[0]){
          const p=replay.rows[0];
          const summary=await pinnedSummary(db,actor.tenantId,input,false);
          if(p.summary!==summary||p.amendment_reason!==input.amendmentReason||(p.revision===1?null:p.revision-1)!==input.expectedRevision)throw conflict();
          // Native revisions stay contiguous and immutable. The previous row is
          // the durable predecessor; recheck its original decision even on retry.
          const predecessor=p.revision>1?(await db.query<Packet>(`
            SELECT ${fields} FROM hoa_arc_packets WHERE tenant_id=$1 AND case_id=$2 AND revision=$3
          `,[actor.tenantId,id,p.revision-1])).rows[0]:null;
          if(p.revision>1&&!predecessor)throw conflict();
          checkDraftBasis(c,predecessor??null,{...input,summary});
          return {created:false,packet:view(c,p,true)};
        }
        const before=await latest(db,actor.tenantId,id);
        if((before?.revision??null)!==input.expectedRevision||((before===null)!==(input.amendmentReason===null)))throw conflict();
        const summary=await pinnedSummary(db,actor.tenantId,input,true);
        checkDraftBasis(c,before,{...input,summary});
        const saved=await db.query<Packet>(`
          INSERT INTO hoa_arc_packets(tenant_id,case_id,revision,draft_id,summary,amendment_reason) VALUES($1,$2,$3,$4,$5,$6) RETURNING ${fields}
        `,[actor.tenantId,id,(before?.revision??0)+1,draftId,summary,input.amendmentReason]);
        return {created:true,packet:view(c,saved.rows[0],true)};
      });
    },
    assign(actor:PropertyActor,id:string,revision:number,user:string){
      return managed(actor,async db=>{
        const c=await arc(db,actor.tenantId,id,true);
        const p=await latest(db,actor.tenantId,id);
        if(!p||p.revision!==revision||p.recused_at||p.decided_at)throw conflict();
        await unit(db,actor.tenantId,c.unit_id);
        if(actor.userId===user||!(await eligible(db,actor,c,user)))throw conflict();
        if(p.reviewer_id){
          if(p.reviewer_id!==user)throw conflict();
          return view(c,p,c.author_id===actor.userId);
        }
        const updated=await db.query<Packet>(`
          UPDATE hoa_arc_packets SET reviewer_id=$4,assigned_by=$5 WHERE tenant_id=$1 AND case_id=$2 AND revision=$3 RETURNING ${fields}
        `,[actor.tenantId,id,revision,user,actor.userId]);
        return view(c,updated.rows[0],c.author_id===actor.userId);
      });
    },
    routeRound(actor:PropertyActor,entries:Array<{caseId:string;unitId:string;revision:number;draftId:string;reviewerId:string}>,readOnly=false){
      return managed(actor,async db=>{
        if(entries.length<2||entries.length>8||new Set(entries.map(e=>e.caseId)).size!==entries.length)throw conflict();
        const selected=[];
        for(const e of [...entries].sort((a,b)=>a.caseId.localeCompare(b.caseId))){
          const c=await arc(db,actor.tenantId,e.caseId,true);
          const p=await latest(db,actor.tenantId,e.caseId);
          if(!p||c.unit_id!==e.unitId||p.revision!==e.revision||p.draft_id!==e.draftId||p.recused_at||p.decided_at)throw conflict();
          // Only routing metadata is used here; the manager need not see another author's packet.
          selected.push({e,c,p});
        }
        for(const unitId of [...new Set(entries.map(e=>e.unitId))].sort())await unit(db,actor.tenantId,unitId);
        for(const {e,c,p} of selected){
          if(actor.userId===e.reviewerId||!(await eligible(db,actor,c,e.reviewerId)))throw conflict();
          if(readOnly?(p.reviewer_id!==e.reviewerId||p.assigned_by!==actor.userId):p.reviewer_id!==null)throw conflict();
        }
        const receipts=[];
        for(const {e,c,p} of selected){
          if(!readOnly){
            const updated=await db.query<Packet>(`UPDATE hoa_arc_packets SET reviewer_id=$4,assigned_by=$5 WHERE tenant_id=$1 AND case_id=$2 AND revision=$3 AND reviewer_id IS NULL RETURNING ${fields}`,[actor.tenantId,e.caseId,e.revision,e.reviewerId,actor.userId]);
            if(updated.rows.length!==1)throw conflict();
          }
          receipts.push({caseId:c.case_id,unitId:c.unit_id,revision:p.revision,draftId:p.draft_id,reviewerId:e.reviewerId,assignedBy:actor.userId});
        }
        return {receipts};
      });
    },
    replaceUnavailable(actor:PropertyActor,id:string,revision:number,requestId:string,sourceDigest:string,replacementId:string,reason:string){
      return managed(actor,async db=>{
        const c=await arc(db,actor.tenantId,id,true);
        if(c.author_id!==actor.userId)throw missing();
        await unit(db,actor.tenantId,c.unit_id);
        const preceding=(await db.query<Packet>(`SELECT ${fields} FROM hoa_arc_packets WHERE tenant_id=$1 AND case_id=$2 AND revision=$3`,[actor.tenantId,id,revision])).rows[0];
        if(!preceding||!preceding.reviewer_id||preceding.decided_at||preceding.recused_at||digest(c,preceding)!==sourceDigest||replacementId===preceding.reviewer_id||replacementId===actor.userId)throw conflict();
        await verifyPacketGuideline(db,actor.tenantId,preceding);
        const replay=(await db.query<Packet>(`SELECT ${fields} FROM hoa_arc_packets WHERE tenant_id=$1 AND case_id=$2 AND draft_id=$3`,[actor.tenantId,id,requestId])).rows[0];
        const amendment='Unavailable reviewer replacement: '+reason;
        if(replay){
          if(replay.revision!==revision+1||replay.summary!==preceding.summary||replay.amendment_reason!==amendment||replay.reviewer_id!==replacementId||replay.assigned_by!==actor.userId)throw conflict();
          return {created:false,packet:view(c,replay,true)};
        }
        const current=await latest(db,actor.tenantId,id);
        if(!current||current.revision!==revision||revision>=10000||await eligible(db,actor,c,preceding.reviewer_id)||!(await eligible(db,actor,c,replacementId)))throw conflict();
        // Never mark a different officer as recused. Preserve the exact prior packet, then freeze its identical evidence in a new assigned revision.
        const saved=await db.query<Packet>(`INSERT INTO hoa_arc_packets(tenant_id,case_id,revision,draft_id,summary,amendment_reason,reviewer_id,assigned_by)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ${fields}`,[actor.tenantId,id,revision+1,requestId,preceding.summary,amendment,replacementId,actor.userId]);
        return {created:true,packet:view(c,saved.rows[0],true)};
      });
    },
    recuse(actor:PropertyActor,id:string,revision:number,reason:string){
      return managed(actor,async db=>{
        const c=await arc(db,actor.tenantId,id,true);
        const p=await latest(db,actor.tenantId,id);
        if(!p||p.revision!==revision||p.reviewer_id!==actor.userId||p.decided_at)throw conflict();
        if(p.recused_at){
          if(p.recusal_reason!==reason)throw conflict();
          return view(c,p,false);
        }
        const updated=await db.query<Packet>(`
          UPDATE hoa_arc_packets SET recusal_reason=$4,recused_at=now() WHERE tenant_id=$1 AND case_id=$2 AND revision=$3 RETURNING ${fields}
        `,[actor.tenantId,id,revision,reason]);
        return view(c,updated.rows[0],false);
      });
    },
    decisionRoundQueue(actor:PropertyActor){
      return managed(actor,async db=>{
        const candidates=await db.query<{case_id:string}>(`
          SELECT c.case_id FROM hoa_arc_cases c JOIN LATERAL(SELECT reviewer_id,recused_at,decided_at FROM hoa_arc_packets
            WHERE tenant_id=c.tenant_id AND case_id=c.case_id ORDER BY revision DESC LIMIT 1)p ON true
          JOIN module_workflow_items u ON u.id=c.unit_id AND u.tenant_id=c.tenant_id AND u.module_slug='hoa-property-management'
            AND u.item_type='industry_v1:unit' AND u.status='active' AND u.deleted_at IS NULL
          WHERE c.tenant_id=$1 AND p.reviewer_id=$2 AND p.recused_at IS NULL AND p.decided_at IS NULL
            AND NOT EXISTS(SELECT 1 FROM module_workflow_items w WHERE w.tenant_id=c.tenant_id AND w.module_slug='hoa-property-management' AND w.item_type=$3 AND w.data->>'caseId'=c.case_id::text)
          ORDER BY c.case_id LIMIT 50`,[actor.tenantId,actor.userId,withdrawalKind]);
        const packets=[];
        for(const item of candidates.rows){
          const c=await arc(db,actor.tenantId,item.case_id);
          if(await withdrawalMarker(db,actor.tenantId,item.case_id))continue;
          const p=await latest(db,actor.tenantId,c.case_id);
          if(!p||p.reviewer_id!==actor.userId||p.recused_at||p.decided_at||!(await eligible(db,actor,c,actor.userId)))continue;
          await unit(db,actor.tenantId,c.unit_id,false);
          packets.push(view(c,p,true));
        }
        return {packets};
      });
    },
    decideRound(actor:PropertyActor,entries:Array<{caseId:string;unitId:string;revision:number;digest:string;outcome:NonNullable<Packet['outcome']>;reason:string}>,readOnly=false){
      return managed(actor,async db=>{
        if(entries.length<2||entries.length>8||new Set(entries.map(e=>e.caseId)).size!==entries.length)throw conflict();
        const selected=[];
        for(const e of [...entries].sort((a,b)=>a.caseId.localeCompare(b.caseId))){
          const c=await arc(db,actor.tenantId,e.caseId,true);
          const p=await latest(db,actor.tenantId,e.caseId);
          if(!p||c.unit_id!==e.unitId||p.revision!==e.revision||p.reviewer_id!==actor.userId||p.recused_at||digest(c,p)!==e.digest)throw conflict();
          await verifyPacketGuideline(db,actor.tenantId,p);
          const decisionHash=hash([e.digest,e.outcome,e.reason]);
          if(readOnly?(!p.decided_at||p.outcome!==e.outcome||p.decision_reason!==e.reason||p.decision_hash!==decisionHash):!!p.decided_at)throw conflict();
          selected.push({e,c,p,decisionHash});
        }
        for(const unitId of [...new Set(entries.map(e=>e.unitId))].sort())await unit(db,actor.tenantId,unitId);
        for(const {c} of selected)if(!(await eligible(db,actor,c,actor.userId)))throw conflict();
        const receipts=[];
        for(const {e,c,p,decisionHash} of selected){
          let reviewed=p;
          if(!readOnly){
            const updated=await db.query<Packet>(`UPDATE hoa_arc_packets SET outcome=$4,decision_reason=$5,decided_at=now(),decision_hash=$6
              WHERE tenant_id=$1 AND case_id=$2 AND revision=$3 AND decided_at IS NULL RETURNING ${fields}`,[actor.tenantId,e.caseId,e.revision,e.outcome,e.reason,decisionHash]);
            if(updated.rows.length!==1)throw conflict();reviewed=updated.rows[0];
          }
          receipts.push({caseId:c.case_id,unitId:c.unit_id,revision:reviewed.revision,outcome:reviewed.outcome,decisionHash:reviewed.decision_hash,
            decidedAt:reviewed.decided_at,reviewerId:actor.userId});
        }
        if(new Set(receipts.map(r=>r.decidedAt?.toISOString())).size!==1)throw conflict();
        return {receipts};
      });
    },
    decide(actor:PropertyActor,id:string,revision:number,snapshot:string,outcome:NonNullable<Packet['outcome']>,reason:string){
      return managed(actor,async db=>{
        const c=await arc(db,actor.tenantId,id,true);
        const p=await latest(db,actor.tenantId,id);
        if(!p||p.revision!==revision||p.reviewer_id!==actor.userId||p.recused_at||digest(c,p)!==snapshot)throw conflict();
        await unit(db,actor.tenantId,c.unit_id);
        if(!(await eligible(db,actor,c,actor.userId)))throw conflict();
        await verifyPacketGuideline(db,actor.tenantId,p);
        if(p.decided_at){
          if(p.outcome!==outcome||p.decision_reason!==reason)throw conflict();
          return view(c,p,true);
        }
        const decisionHash=hash([snapshot,outcome,reason]);
        const updated=await db.query<Packet>(`
          UPDATE hoa_arc_packets SET outcome=$4,decision_reason=$5,decided_at=now(),decision_hash=$6
          WHERE tenant_id=$1 AND case_id=$2 AND revision=$3 RETURNING ${fields}
        `,[actor.tenantId,id,revision,outcome,reason,decisionHash]);
        return view(c,updated.rows[0],true);
      });
    },
  };
}
