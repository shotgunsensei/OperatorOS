import {createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {z} from 'zod';
import {isPropertyPortalOnly} from './property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';

type Query=Pick<PoolClient,'query'>;
type Source={case_id:string;unit_id:string|null;title:string;author_id:string|null;reviewer_id:string|null;revision:number;decision_hash:string;decided_on:string};
type Condition={condition_id:string;case_id:string;unit_id:string|null;source_revision:number;source_hash:string;title:string;directive:string;
  inspector_id:string|null;recorded_by:string|null;initial_due:string;next_due:string|null;state:'pending'|'reinspection_due'|'satisfied';count:number};
type Attempt={attempt_id:string;attempt_no:number;scheduled_due:string;inspected_on:string;outcome:'satisfied_internally'|'needs_reinspection';
  next_due:string|null;reference_code:string;finding:string;receipt_hash:string};
type Open={caseId:string;revision:number;decisionHash:string;title:string;directive:string;inspectorId:string;dueOn:string};
type PlanInput=Pick<Open,'caseId'|'revision'|'decisionHash'>&{conditions:Array<Pick<Open,'title'|'directive'|'inspectorId'|'dueOn'>>};
type Inspect={expectedCount:number;snapshotDigest:string;inspectedOn:string;outcome:Attempt['outcome'];nextDue:string|null;referenceCode:string;finding:string};
const sourceFields="c.case_id,c.unit_id,c.title,c.author_id,p.reviewer_id,p.revision,p.decision_hash,((p.decided_at AT TIME ZONE 'UTC')::date)::text AS decided_on";
const fields='condition_id,case_id,unit_id,source_revision,source_hash,title,directive,inspector_id,recorded_by,initial_due::text,next_due::text,state,attempt_count AS count';
const attemptFields='attempt_id,attempt_no,scheduled_due::text,inspected_on::text,outcome,next_due::text,reference_code,finding,receipt_hash';
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const hash=(v:unknown[])=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const digest=(c:Condition,previous:Attempt|null)=>hash([c.condition_id,c.case_id,c.unit_id,c.source_revision,c.source_hash,c.title,c.directive,
  c.inspector_id,c.initial_due,c.next_due,c.count,previous?.receipt_hash??null]);
// Slots depend on the original request rather than row contents. Scanning all five
// slots detects a changed, truncated or extended replay without a deletable sidecar.
function planSlot(tenant:string,requestId:string,index:number){
  const key=hash(['hoa-arc-condition-plan-v1',tenant,requestId,index]);
  return key.slice(0,8)+'-'+key.slice(8,12)+'-5'+key.slice(13,16)+'-a'+key.slice(17,20)+'-'+key.slice(20,32);
}
const reassignmentKind='private_hoa_arc_inspector_reassignment_v1';
const reinspectionDateKind='private_hoa_arc_reinspection_date_revision_v1';
const dateRevisionData=z.object({conditionId:z.string().uuid(),requestId:z.string().uuid(),sourceHash:z.string().regex(/^[a-f0-9]{64}$/),
 expectedCount:z.number().int().min(1).max(20),attemptId:z.string().uuid(),attemptHash:z.string().regex(/^[a-f0-9]{64}$/),
 snapshotDigest:z.string().regex(/^[a-f0-9]{64}$/),oldDueOn:z.string(),newDueOn:z.string(),newDigest:z.string().regex(/^[a-f0-9]{64}$/),
 reason:z.string().min(8).max(500),sequence:z.number().int().min(1).max(20)}).strict();
type DateRevision=z.infer<typeof dateRevisionData>;
type DateRevisionInput=Pick<DateRevision,'expectedCount'|'attemptId'|'attemptHash'|'snapshotDigest'|'oldDueOn'|'newDueOn'|'reason'>;
function dateRevisionKey(tenant:string,conditionId:string,requestId:string){const k=hash([reinspectionDateKind,tenant,conditionId,requestId]);return k.slice(0,8)+'-'+k.slice(8,12)+'-5'+k.slice(13,16)+'-a'+k.slice(17,20)+'-'+k.slice(20,32);}

const reassignmentData=z.object({conditionId:z.string().uuid(),requestId:z.string().uuid(),sourceHash:z.string().regex(/^[a-f0-9]{64}$/),
  previousInspectorId:z.string().uuid(),inspectorId:z.string().uuid(),snapshotDigest:z.string().regex(/^[a-f0-9]{64}$/),reason:z.string().min(8).max(500),
  dueOn:z.string(),newDigest:z.string().regex(/^[a-f0-9]{64}$/),sequence:z.number().int().min(1).max(10)}).strict();
type Reassignment=z.infer<typeof reassignmentData>;
type ReassignInput=Pick<Reassignment,'previousInspectorId'|'inspectorId'|'snapshotDigest'|'reason'>;
function reassignmentKey(tenant:string,conditionId:string,requestId:string){const k=hash([reassignmentKind,tenant,conditionId,requestId]);return k.slice(0,8)+'-'+k.slice(8,12)+'-5'+k.slice(13,16)+'-a'+k.slice(17,20)+'-'+k.slice(20,32);}
const summary=(c:Condition)=>({id:c.condition_id,caseId:c.case_id,unitId:c.unit_id,sourceRevision:c.source_revision,title:c.title,
  nextDue:c.next_due,state:c.state,count:c.count});
const viewAttempt=(a:Attempt)=>({id:a.attempt_id,attempt:a.attempt_no,scheduledDue:a.scheduled_due,inspectedOn:a.inspected_on,
  outcome:a.outcome,nextDue:a.next_due,referenceCode:a.reference_code,finding:a.finding,receiptHash:a.receipt_hash});
export async function applyPropertyArcConditionSchema(db:Query){
  await db.query(`
    CREATE TABLE IF NOT EXISTS hoa_arc_conditions(
      tenant_id varchar(36) NOT NULL,
      condition_id uuid NOT NULL,
      case_id uuid NOT NULL,
      unit_id varchar(36) REFERENCES module_workflow_items(id) ON DELETE SET NULL,
      source_revision integer NOT NULL,
      source_hash varchar(64) NOT NULL CHECK(source_hash ~ '^[a-f0-9]{64}$'),
      title text NOT NULL CHECK(char_length(title) BETWEEN 4 AND 120),
      directive text NOT NULL CHECK(char_length(directive) BETWEEN 8 AND 600),
      inspector_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      recorded_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      initial_due date NOT NULL,
      next_due date,
      state text NOT NULL DEFAULT 'pending',
      attempt_count integer NOT NULL DEFAULT 0 CHECK(attempt_count BETWEEN 0 AND 20),
      PRIMARY KEY(tenant_id,condition_id),
      CONSTRAINT hoa_arc_conditions_source_fk FOREIGN KEY(tenant_id,case_id,source_revision) REFERENCES hoa_arc_packets(tenant_id,case_id,revision) ON DELETE CASCADE,
      CONSTRAINT hoa_arc_conditions_state CHECK((state='pending' AND attempt_count=0 AND next_due IS NOT NULL AND next_due=initial_due)
        OR (state='reinspection_due' AND attempt_count>0 AND next_due IS NOT NULL)
        OR (state='satisfied' AND attempt_count>0 AND next_due IS NULL))
    );
    CREATE TABLE IF NOT EXISTS hoa_arc_inspection_receipts(
      tenant_id varchar(36) NOT NULL,
      condition_id uuid NOT NULL,
      attempt_id uuid NOT NULL,
      attempt_no integer NOT NULL CHECK(attempt_no BETWEEN 1 AND 20),
      scheduled_due date NOT NULL,
      inspected_on date NOT NULL,
      outcome text NOT NULL,
      next_due date,
      reference_code text NOT NULL CHECK(char_length(reference_code) BETWEEN 4 AND 100),
      finding text NOT NULL CHECK(char_length(finding) BETWEEN 8 AND 600),
      receipt_hash varchar(64) NOT NULL CHECK(receipt_hash ~ '^[a-f0-9]{64}$'),
      input_digest varchar(64) NOT NULL CHECK(input_digest ~ '^[a-f0-9]{64}$'),
      PRIMARY KEY(tenant_id,condition_id,attempt_id),
      CONSTRAINT hoa_arc_inspection_condition_fk FOREIGN KEY(tenant_id,condition_id) REFERENCES hoa_arc_conditions(tenant_id,condition_id) ON DELETE CASCADE,
      CONSTRAINT hoa_arc_inspection_attempt_once UNIQUE(tenant_id,condition_id,attempt_no),
      CONSTRAINT hoa_arc_inspection_outcome CHECK((outcome='satisfied_internally' AND next_due IS NULL) OR
        (outcome='needs_reinspection' AND next_due IS NOT NULL AND next_due>inspected_on))
    );
  `);
}
export async function verifyPropertyArcConditionSchema(db:Query){
  const result=await db.query<{ready:boolean}>(`
    SELECT NOT EXISTS(
      SELECT 1 FROM (VALUES ('hoa_arc_conditions','hoa_arc_conditions_pkey','p',NULL),
        ('hoa_arc_conditions','hoa_arc_conditions_source_fk','f','c'),('hoa_arc_conditions','hoa_arc_conditions_unit_id_fkey','f','n'),
        ('hoa_arc_conditions','hoa_arc_conditions_inspector_id_fkey','f','n'),('hoa_arc_conditions','hoa_arc_conditions_state','c',NULL),
        ('hoa_arc_inspection_receipts','hoa_arc_inspection_receipts_pkey','p',NULL),('hoa_arc_inspection_receipts','hoa_arc_inspection_condition_fk','f','c'),
        ('hoa_arc_inspection_receipts','hoa_arc_inspection_attempt_once','u',NULL),('hoa_arc_inspection_receipts','hoa_arc_inspection_outcome','c',NULL)
      ) AS required(table_name,name,kind,del) LEFT JOIN pg_constraint c ON c.conrelid=to_regclass(required.table_name) AND c.convalidated
        AND c.conname=required.name AND c.contype::text=required.kind AND (required.del IS NULL OR c.confdeltype::text=required.del)
      WHERE c.oid IS NULL
    ) AS ready
  `);
  if(!result.rows[0]?.ready)throw new Error('Database release verification failed: HOA ARC condition schema incomplete');
}
/** Authoritative UTC dates arrive as fixed YYYY-MM-DD from PostgreSQL. */
export function arcInspectionDueWindow(dueOn:string,today:string){
  return dueOn<today?'overdue':dueOn===today?'today':'upcoming';
}
export function propertyArcConditionService(pool:Pick<Pool,'connect'>){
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
        const grant=await db.query(`SELECT 1 FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
          WHERE a.tenant_id=$1 AND a.user_id=$2 AND a.access_level IN ('manager','module_admin')
           AND mod.slug='hoa-property-management' AND mod.archived_at IS NULL FOR SHARE OF a`,[actor.tenantId,actor.userId]);
        if(!grant.rows.length)throw noManager();
      }
      const output=await op(db);await db.query('COMMIT');return output;
    }catch(error){await db.query('ROLLBACK');throw error;}
    finally{db.release();}
  }
  async function source(db:Query,tenant:string,id:string,write=false){
    const locked=await db.query(`SELECT 1 FROM hoa_arc_cases WHERE tenant_id=$1 AND case_id=$2 ${write?'FOR UPDATE':'FOR SHARE'}`,[tenant,id]);
    if(!locked.rows.length)return null;
    const rows=await db.query<Source>(`
      SELECT ${sourceFields} FROM hoa_arc_cases c JOIN LATERAL (SELECT revision,reviewer_id,decision_hash,decided_at,outcome
        FROM hoa_arc_packets WHERE tenant_id=c.tenant_id AND case_id=c.case_id ORDER BY revision DESC LIMIT 1)p ON true
      WHERE c.tenant_id=$1 AND c.case_id=$2 AND p.outcome='recommended' AND p.decided_at IS NOT NULL
      AND p.decision_hash IS NOT NULL AND c.unit_id IS NOT NULL
    `,[tenant,id]);
    return rows.rows[0]??null;
  }
  async function unit(db:Query,tenant:string,id:string|null,write=true){
    if(!id)return false;
    const found=await db.query(`
      SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND module_slug='hoa-property-management'
      AND item_type='industry_v1:unit' AND status='active' AND deleted_at IS NULL ${write?'FOR UPDATE':'FOR SHARE'}
    `,[tenant,id]);
    return found.rows.length===1;
  }
  async function eligible(db:Query,tenant:string,s:Source,user:string){
    if(!s.author_id||!s.reviewer_id||user===s.author_id||user===s.reviewer_id||!s.unit_id)return false;
    const lookup=await db.query(`
      SELECT 1 FROM tenant_users m JOIN users u ON u.id=m.user_id
      WHERE m.tenant_id=$1 AND m.user_id=$2 AND m.role IN ('owner','admin') AND u.deleted_at IS NULL AND u.status='active'
      AND NOT EXISTS(SELECT 1 FROM hoa_case_portal_principals p WHERE p.tenant_id=$1 AND p.user_id=$2)
      AND NOT EXISTS(SELECT 1 FROM hoa_case_residents r WHERE r.tenant_id=$1 AND r.unit_id=$3 AND r.user_id=$2 AND r.active)
      AND (SELECT o.owner_user_id FROM hoa_unit_ownership_events o WHERE o.tenant_id=$1 AND o.unit_key=$3
        AND o.effective_on<=(now() AT TIME ZONE 'UTC')::date ORDER BY o.effective_on DESC LIMIT 1) IS DISTINCT FROM $2
      FOR SHARE OF m,u
    `,[tenant,user,s.unit_id]);
    return lookup.rows.length===1;
  }
  async function condition(db:Query,tenant:string,id:string,mode:'plain'|'share'|'write'='share'){
    const rows=await db.query<Condition>(`
      SELECT ${fields} FROM hoa_arc_conditions WHERE tenant_id=$1 AND condition_id=$2
        ${mode==='write'?'FOR UPDATE':mode==='share'?'FOR SHARE':''}
    `,[tenant,id]);
    return rows.rows[0]??null;
  }
  async function attempts(db:Query,tenant:string,id:string){
    const rows=await db.query<Attempt & {input_digest:string}>(`
      SELECT ${attemptFields},input_digest FROM hoa_arc_inspection_receipts WHERE tenant_id=$1 AND condition_id=$2 ORDER BY attempt_no DESC
    `,[tenant,id]);
    return rows.rows;
  }
  function bind(c:Condition,s:Source|null):s is Source{
    return Boolean(s&&s.revision===c.source_revision&&s.decision_hash===c.source_hash&&s.unit_id===c.unit_id);
  }
  async function reassignments(db:Query,actor:PropertyActor,c:Condition):Promise<Reassignment[]>{
    const found=await db.query<{id:string;data:unknown;created_by_user_id:string|null;status:string;deleted_at:Date|null}>(`SELECT id,data,created_by_user_id,status,deleted_at FROM module_workflow_items
      WHERE tenant_id=$1 AND module_slug='hoa-property-management' AND item_type=$2 AND data->>'conditionId'=$3 LIMIT 11 FOR SHARE`,[actor.tenantId,reassignmentKind,c.condition_id]);
    if(found.rows.length>10)throw conflict();
    const entries=found.rows.map(row=>{const d=reassignmentData.parse(row.data);
      if(row.id!==reassignmentKey(actor.tenantId,c.condition_id,d.requestId)||row.created_by_user_id!==c.recorded_by||row.status!=='recorded'||row.deleted_at||
        d.sourceHash!==c.source_hash||d.dueOn!==c.initial_due)throw conflict();return d;}).sort((a,b)=>a.sequence-b.sequence);
    if(entries.some((d,i)=>d.sequence!==i+1||(i>0&&d.previousInspectorId!==entries[i-1].inspectorId)||
      d.snapshotDigest!==digest({...c,inspector_id:d.previousInspectorId,next_due:c.initial_due,count:0,state:'pending'},null)||
      d.newDigest!==digest({...c,inspector_id:d.inspectorId,next_due:c.initial_due,count:0,state:'pending'},null))||
      (entries.length&&c.inspector_id!==null&&entries[entries.length-1].inspectorId!==c.inspector_id))throw conflict();
    return entries;
  }
  async function dateRevisions(db:Query,actor:PropertyActor,c:Condition,all:Attempt[]){
    const found=await db.query<{id:string;data:unknown;created_by_user_id:string|null;status:string;version:number;deleted_at:Date|null}>(`SELECT id,data,created_by_user_id,status,version,deleted_at FROM module_workflow_items
      WHERE tenant_id=$1 AND module_slug='hoa-property-management' AND item_type=$2 AND data->>'conditionId'=$3 LIMIT 21 FOR SHARE`,[actor.tenantId,reinspectionDateKind,c.condition_id]);
    if(found.rows.length>20)throw conflict();
    const entries=found.rows.map(row=>{const d=dateRevisionData.safeParse(row.data);
      if(!d.success||row.id!==dateRevisionKey(actor.tenantId,c.condition_id,d.data.requestId)||row.created_by_user_id!==c.recorded_by||
        row.status!=='recorded'||row.version!==1||row.deleted_at||d.data.conditionId!==c.condition_id||d.data.sourceHash!==c.source_hash)throw conflict();return d.data;
    }).sort((a,b)=>a.sequence-b.sequence);
    const dates=new Map<number,string>();
    for(const [i,d] of entries.entries()){
      const a=all.find(a=>a.attempt_no===d.expectedCount&&a.attempt_id===d.attemptId&&a.receipt_hash===d.attemptHash&&a.outcome==='needs_reinspection');
      if(!a||d.sequence!==i+1||d.oldDueOn!==(dates.get(d.expectedCount)??a.next_due)||d.newDueOn===d.oldDueOn||
        d.snapshotDigest!==digest({...c,count:d.expectedCount,next_due:d.oldDueOn,state:'reinspection_due'},a)||
        d.newDigest!==digest({...c,count:d.expectedCount,next_due:d.newDueOn,state:'reinspection_due'},a))throw conflict();
      dates.set(d.expectedCount,d.newDueOn);
    }
    if(c.state==='reinspection_due'&&all[0]&&c.next_due!==(dates.get(c.count)??all[0].next_due))throw conflict();
    return entries;
  }
  function transferReceipt(d:Reassignment){const {reason:_reason,...result}=d;return result;}
  async function replacementScope(db:Query,actor:PropertyActor,id:string){
    const c=await condition(db,actor.tenantId,id,'write');
    if(!c||c.recorded_by!==actor.userId)throw missing();
    const s=await source(db,actor.tenantId,c.case_id);
    if(!bind(c,s)||!await unit(db,actor.tenantId,c.unit_id)||!(s.author_id===actor.userId||s.reviewer_id===actor.userId))throw conflict();
    return {c,s,history:await reassignments(db,actor,c)};
  }
  async function inspectOne(db:Query,actor:PropertyActor,id:string,key:string,input:Inspect){
        const c=await condition(db,actor.tenantId,id,'write');
        if(!c||c.inspector_id!==actor.userId)throw missing();
        const s=await source(db,actor.tenantId,c.case_id);
        if(!bind(c,s)||!await unit(db,actor.tenantId,c.unit_id)||!await eligible(db,actor.tenantId,s,actor.userId))throw conflict();
        const all=await attempts(db,actor.tenantId,id);
        const inputDigest=hash([input.expectedCount,input.snapshotDigest,input.inspectedOn,input.outcome,input.nextDue,input.referenceCode,input.finding]);
        const replay=all.find(a=>a.attempt_id===key);
        if(replay){if(replay.input_digest!==inputDigest)throw conflict();return {created:false,attempt:viewAttempt(replay)};}
        const previous=all[0]??null;
        if(!c.next_due||c.state==='satisfied'||c.count>=20||input.expectedCount!==c.count||input.snapshotDigest!==digest(c,previous)
          ||input.inspectedOn<s.decided_on||(previous&&input.inspectedOn<previous.inspected_on)
          ||(input.outcome==='needs_reinspection'&&(!input.nextDue||input.nextDue<=input.inspectedOn)))throw conflict();
        const clock=await db.query<{historical:boolean}>(`SELECT $1::date<=(now() AT TIME ZONE 'UTC')::date AS historical`,[input.inspectedOn]);
        if(!clock.rows[0]?.historical)throw conflict();
        const receiptHash=hash([inputDigest,c.source_hash,c.condition_id,key,c.next_due,c.count+1]);
        const saved=await db.query<Attempt>(`
          INSERT INTO hoa_arc_inspection_receipts(tenant_id,condition_id,attempt_id,attempt_no,scheduled_due,inspected_on,outcome,next_due,reference_code,finding,receipt_hash,input_digest)
          VALUES($1,$2,$3,$4,$5::date,$6::date,$7,$8::date,$9,$10,$11,$12) RETURNING ${attemptFields}
        `,[actor.tenantId,id,key,c.count+1,c.next_due,input.inspectedOn,input.outcome,input.nextDue,input.referenceCode,input.finding,receiptHash,inputDigest]);
        await db.query(`
          UPDATE hoa_arc_conditions SET state=$3,next_due=$4::date,attempt_count=attempt_count+1 WHERE tenant_id=$1 AND condition_id=$2
        `,[actor.tenantId,id,input.outcome==='needs_reinspection'?'reinspection_due':'satisfied',input.nextDue]);
        return {created:true,attempt:viewAttempt(saved.rows[0])};
  }
  return{
    access(actor:PropertyActor){return managed(actor,async()=>({enabled:true as const}));},
    overview(actor:PropertyActor){
      return managed(actor,async db=>{
        const rows=await db.query<Condition&{actor_can_inspect:boolean;today:string}>(`
         WITH scoped AS (
          SELECT cond.*,((now() AT TIME ZONE 'UTC')::date)::text AS today,
           COALESCE(cond.inspector_id=$2 AND c.unit_id=cond.unit_id AND u.id IS NOT NULL
            AND c.author_id IS NOT NULL AND opted.reviewer_id IS NOT NULL
            AND $2 NOT IN(c.author_id,opted.reviewer_id) AND opted.revision=cond.source_revision
            AND opted.outcome='recommended' AND opted.decided_at IS NOT NULL AND opted.decision_hash=cond.source_hash
            AND EXISTS(SELECT 1 FROM tenant_users m WHERE m.tenant_id=cond.tenant_id AND m.user_id=$2 AND m.role IN ('owner','admin'))
            AND NOT EXISTS(SELECT 1 FROM hoa_case_residents r WHERE r.tenant_id=cond.tenant_id AND r.unit_id=cond.unit_id AND r.user_id=$2 AND r.active)
            AND ((SELECT o.owner_user_id FROM hoa_unit_ownership_events o WHERE o.tenant_id=cond.tenant_id AND o.unit_key=cond.unit_id
                 AND o.effective_on<=(now() AT TIME ZONE 'UTC')::date ORDER BY o.effective_on DESC LIMIT 1) IS DISTINCT FROM $2),
             false) AS actor_can_inspect
          FROM hoa_arc_conditions cond
          JOIN hoa_arc_cases c ON c.tenant_id=cond.tenant_id AND c.case_id=cond.case_id
          LEFT JOIN module_workflow_items u ON u.tenant_id=cond.tenant_id AND u.id=cond.unit_id
           AND u.module_slug='hoa-property-management' AND u.item_type='industry_v1:unit' AND u.status='active' AND u.deleted_at IS NULL
          LEFT JOIN LATERAL(SELECT p.revision,p.reviewer_id,p.outcome,p.decided_at,p.decision_hash FROM hoa_arc_packets p
            WHERE p.tenant_id=cond.tenant_id AND p.case_id=cond.case_id ORDER BY p.revision DESC LIMIT 1) opted ON true
          WHERE cond.tenant_id=$1 AND (cond.recorded_by=$2 OR cond.inspector_id=$2)
         )
         SELECT ${fields},actor_can_inspect,today FROM scoped WHERE recorded_by=$2 OR actor_can_inspect
          ORDER BY (actor_can_inspect AND next_due IS NOT NULL AND attempt_count<20) DESC,next_due NULLS LAST,condition_id LIMIT 101
        `,[actor.tenantId,actor.userId]);
        const eligibleSources=await db.query<Source>(`
          SELECT ${sourceFields} FROM hoa_arc_cases c JOIN LATERAL (SELECT revision,reviewer_id,decision_hash,decided_at,outcome
            FROM hoa_arc_packets WHERE tenant_id=c.tenant_id AND case_id=c.case_id ORDER BY revision DESC LIMIT 1)p ON true
          JOIN module_workflow_items u ON u.id=c.unit_id AND u.tenant_id=c.tenant_id AND u.deleted_at IS NULL AND u.status='active'
          WHERE c.tenant_id=$1 AND (c.author_id=$2 OR p.reviewer_id=$2)
            AND p.outcome='recommended' AND p.decided_at IS NOT NULL AND p.decision_hash IS NOT NULL
          ORDER BY p.decided_at DESC,c.case_id LIMIT 100
        `,[actor.tenantId,actor.userId]);
        const officers=await db.query<{id:string;name:string}>(`
          SELECT u.id,u.name FROM tenant_users m JOIN users u ON u.id=m.user_id
          WHERE m.tenant_id=$1 AND m.role IN ('owner','admin') AND u.deleted_at IS NULL AND u.status='active'
            AND NOT EXISTS(SELECT 1 FROM hoa_case_portal_principals p WHERE p.tenant_id=m.tenant_id AND p.user_id=u.id)
          ORDER BY u.name,u.id LIMIT 100
        `,[actor.tenantId]);
        const visible=rows.rows.slice(0,100);
        const dueQueue=visible.flatMap(row=>row.actor_can_inspect&&row.next_due&&row.count<20&&row.state!=='satisfied'?
          [{id:row.condition_id,title:row.title,unitId:row.unit_id,sourceRevision:row.source_revision,sourceHash:row.source_hash,
            count:row.count,dueOn:row.next_due,window:arcInspectionDueWindow(row.next_due,row.today)}]:[]);
        return {conditions:visible.map(summary),dueQueue,moreConditions:rows.rows.length>100,sources:eligibleSources.rows.map(s=>({caseId:s.case_id,title:s.title,unitId:s.unit_id,
          revision:s.revision,decisionHash:s.decision_hash,decidedOn:s.decided_on})),officers:officers.rows};
      });
    },
    read(actor:PropertyActor,id:string){
      return managed(actor,async db=>{
        const c=await condition(db,actor.tenantId,id);
        if(!c)throw missing();
        const s=await source(db,actor.tenantId,c.case_id);
        const inspector=Boolean(bind(c,s)&&c.inspector_id===actor.userId&&await unit(db,actor.tenantId,c.unit_id,false)&&
          await eligible(db,actor.tenantId,s,actor.userId));
        if(c.recorded_by!==actor.userId&&!inspector)throw missing();
        const previous=await attempts(db,actor.tenantId,id);
        const author=c.recorded_by===actor.userId,history=author?await reassignments(db,actor,c):[];
        const dateHistory=author?await dateRevisions(db,actor,c,previous):[];
        const canReschedule=author&&bind(c,s)&&c.state==='reinspection_due'&&!!c.next_due&&!!c.inspector_id&&c.count<20&&
          previous[0]?.outcome==='needs_reinspection'&&dateHistory.length<20&&await unit(db,actor.tenantId,c.unit_id,false)&&await eligible(db,actor.tenantId,s,c.inspector_id);
        const replacement=author&&bind(c,s)&&c.state==='pending'&&c.count===0&&!previous.length&&c.inspector_id&&history.length<10&&await unit(db,actor.tenantId,c.unit_id,false);
        return {...(canReschedule?{canReschedule:true as const}:{}),...(dateHistory.length?{dateRevisionHistory:dateHistory}:{}),...(replacement?{canReassign:true as const,previousInspectorId:c.inspector_id}:{}),...(history.length?{reassignmentHistory:history}:{}),condition:{...summary(c),directive:c.directive,sourceHash:c.source_hash,digest:digest(c,previous[0]??null)},
          canInspect:inspector&&c.state!=='satisfied'&&c.count<20,attempts:previous.map(viewAttempt)};
      });
    },
    reviseReinspectionDate(actor:PropertyActor,id:string,requestId:string,input:DateRevisionInput,recover=false){return managed(actor,async db=>{
      const c=await condition(db,actor.tenantId,id,'write');
      if(!c||c.recorded_by!==actor.userId)throw missing();
      const s=await source(db,actor.tenantId,c.case_id);
      if(!bind(c,s)||!await unit(db,actor.tenantId,c.unit_id)||!(s.author_id===actor.userId||s.reviewer_id===actor.userId))throw conflict();
      const all=await attempts(db,actor.tenantId,id),history=await dateRevisions(db,actor,c,all),prior=history.find(d=>d.requestId===requestId);
      if(prior){if(Object.keys(input).some(k=>input[k as keyof DateRevisionInput]!==prior[k as keyof DateRevisionInput]))throw conflict();return {created:false,receipt:prior};}
      if(recover||history.length>=20||c.state!=='reinspection_due'||c.count>=20||!c.next_due||!c.inspector_id||
        c.count!==input.expectedCount||c.next_due!==input.oldDueOn||input.newDueOn===input.oldDueOn||
        !await eligible(db,actor.tenantId,s,c.inspector_id))throw conflict();
      const a=all[0];
      if(!a||a.outcome!=='needs_reinspection'||a.attempt_id!==input.attemptId||a.receipt_hash!==input.attemptHash||
        digest(c,a)!==input.snapshotDigest||input.newDueOn<=a.inspected_on)throw conflict();
      const today=(await db.query<{today:string}>(`SELECT ((now() AT TIME ZONE 'UTC')::date)::text AS today`)).rows[0].today;
      if(input.newDueOn<today)throw conflict();
      const changed=(await db.query<Condition>(`UPDATE hoa_arc_conditions SET next_due=$3::date WHERE tenant_id=$1 AND condition_id=$2 RETURNING ${fields}`,
        [actor.tenantId,id,input.newDueOn])).rows[0];
      if(!changed)throw conflict();
      const receipt=dateRevisionData.parse({conditionId:id,requestId,sourceHash:c.source_hash,...input,newDigest:digest(changed,a),sequence:history.length+1});
      await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
        VALUES($1,$2,$3,'hoa-property-management',$4,'Private reinspection date revision','recorded',$5::jsonb)`,
        [dateRevisionKey(actor.tenantId,id,requestId),actor.tenantId,actor.userId,reinspectionDateKind,JSON.stringify(receipt)]);
      return {created:true,receipt};
    });},
    reassignInspector(actor:PropertyActor,id:string,requestId:string,input:ReassignInput){return managed(actor,async db=>{
      const {c,s,history}=await replacementScope(db,actor,id);
      const prior=history.find(d=>d.requestId===requestId);
      if(prior){if(prior.previousInspectorId!==input.previousInspectorId||prior.inspectorId!==input.inspectorId||prior.snapshotDigest!==input.snapshotDigest||prior.reason!==input.reason)throw conflict();
        return {created:false,receipt:transferReceipt(prior)};}
      if(c.state!=='pending'||c.count!==0||!c.next_due||c.inspector_id!==input.previousInspectorId||input.snapshotDigest!==digest(c,null)||
        input.inspectorId===c.inspector_id||history.length>=10||history.some(d=>d.previousInspectorId===input.inspectorId)||
        (await attempts(db,actor.tenantId,id)).length||!await eligible(db,actor.tenantId,s,input.inspectorId))throw conflict();
      const saved=(await db.query<Condition>(`UPDATE hoa_arc_conditions SET inspector_id=$3 WHERE tenant_id=$1 AND condition_id=$2 RETURNING ${fields}`,[actor.tenantId,id,input.inspectorId])).rows[0];
      if(!saved)throw conflict();const record=reassignmentData.parse({conditionId:id,requestId,sourceHash:c.source_hash,...input,dueOn:c.next_due,newDigest:digest(saved,null),sequence:history.length+1});
      await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data) VALUES($1,$2,$3,'hoa-property-management',$4,'Private ARC inspection reassignment','recorded',$5::jsonb)`,
        [reassignmentKey(actor.tenantId,id,requestId),actor.tenantId,actor.userId,reassignmentKind,JSON.stringify(record)]);
      return {created:true,receipt:transferReceipt(record)};
    });},
    recoverInspector(actor:PropertyActor,id:string,requestId:string){return managed(actor,async db=>{
      const {history}=await replacementScope(db,actor,id);const prior=history.find(d=>d.requestId===requestId);if(!prior)throw missing();return transferReceipt(prior);
    });},
    open(actor:PropertyActor,id:string,input:Open){
      return managed(actor,async db=>{
        const same=(c:Condition)=>c.recorded_by===actor.userId&&c.case_id===input.caseId&&c.source_revision===input.revision
          &&c.source_hash===input.decisionHash&&c.title===input.title&&c.directive===input.directive&&c.inspector_id===input.inspectorId&&c.initial_due===input.dueOn;
        const prior=await condition(db,actor.tenantId,id,'plain');
        if(prior){if(!same(prior))throw conflict();return {created:false,condition:summary(prior)};}
        const s=await source(db,actor.tenantId,input.caseId,true);
        if(!s||!(s.author_id===actor.userId||s.reviewer_id===actor.userId))throw missing();
        if(s.revision!==input.revision||s.decision_hash!==input.decisionHash||input.dueOn<s.decided_on||!await unit(db,actor.tenantId,s.unit_id)
           ||!await eligible(db,actor.tenantId,s,input.inspectorId))throw conflict();
        const cap=await db.query<{full:boolean}>(`
          SELECT count(*)>=25 AS full FROM hoa_arc_conditions WHERE tenant_id=$1 AND case_id=$2
        `,[actor.tenantId,input.caseId]);
        if(cap.rows[0].full)throw conflict();
        const rows=await db.query<Condition>(`
          INSERT INTO hoa_arc_conditions(tenant_id,condition_id,case_id,unit_id,source_revision,source_hash,title,directive,inspector_id,recorded_by,initial_due,next_due)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::date,$11::date) ON CONFLICT DO NOTHING RETURNING ${fields}
        `,[actor.tenantId,id,input.caseId,s.unit_id,input.revision,input.decisionHash,input.title,input.directive,input.inspectorId,actor.userId,input.dueOn]);
        if(rows.rows[0])return {created:true,condition:summary(rows.rows[0])};
        const raced=await condition(db,actor.tenantId,id,'plain');
        if(!raced||!same(raced))throw conflict();
        return {created:false,condition:summary(raced)};
      });
    },
    openPlan(actor:PropertyActor,requestId:string,input:PlanInput){
      return managed(actor,async db=>{
        const proposed=input.conditions;
        const unique=new Set(proposed.map(row=>row.title.toLowerCase()));
        if(proposed.length<2||proposed.length>5||unique.size!==proposed.length)throw conflict();
        const slots=Array.from({length:5},(_,index)=>planSlot(actor.tenantId,requestId,index));
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['hoa-arc-plan:'+actor.tenantId+':'+requestId]);
        const existing=(await db.query<Condition>(`SELECT ${fields} FROM hoa_arc_conditions
          WHERE tenant_id=$1 AND condition_id=ANY($2::uuid[])`,[actor.tenantId,slots])).rows;
        const same=(c:Condition,row:PlanInput['conditions'][number])=>c.recorded_by===actor.userId&&c.case_id===input.caseId&&
          c.source_revision===input.revision&&c.source_hash===input.decisionHash&&c.title===row.title&&c.directive===row.directive&&
          c.inspector_id===row.inspectorId&&c.initial_due===row.dueOn;
        const receipt=(c:Condition)=>({...summary(c),directive:c.directive,inspectorId:c.inspector_id,initialDue:c.initial_due,sourceHash:c.source_hash});
        if(existing.length){
          if(existing.length!==proposed.length)throw conflict();
          const ordered=proposed.map((row,index)=>{
            const found=existing.find(c=>c.condition_id===slots[index]);if(!found||!same(found,row))throw conflict();return receipt(found);
          });
          return {created:false,requestId,conditions:ordered};
        }
        // The existing source-case lock serializes against ordinary condition creation and a changed recommendation.
        const s=await source(db,actor.tenantId,input.caseId,true);
        if(!s||!(s.author_id===actor.userId||s.reviewer_id===actor.userId))throw missing();
        if(s.revision!==input.revision||s.decision_hash!==input.decisionHash||!await unit(db,actor.tenantId,s.unit_id))throw conflict();
        // Sort independent eligibility locks to avoid inconsistent ordering when officers differ.
        const inspectors=[...new Set(proposed.map(row=>row.inspectorId))].sort();
        for(const inspector of inspectors)if(!await eligible(db,actor.tenantId,s,inspector))throw conflict();
        if(proposed.some(row=>row.dueOn<s.decided_on))throw conflict();
        const history=(await db.query<{title:string}>(`SELECT title FROM hoa_arc_conditions WHERE tenant_id=$1 AND case_id=$2`,
          [actor.tenantId,input.caseId])).rows;
        if(history.length+proposed.length>25||history.some(row=>unique.has(row.title.toLowerCase())))throw conflict();
        const saved=[];
        for(const [index,row] of proposed.entries()){
          const result=await db.query<Condition>(`INSERT INTO hoa_arc_conditions
            (tenant_id,condition_id,case_id,unit_id,source_revision,source_hash,title,directive,inspector_id,recorded_by,initial_due,next_due)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::date,$11::date) ON CONFLICT DO NOTHING RETURNING ${fields}`,
            [actor.tenantId,slots[index],input.caseId,s.unit_id,input.revision,input.decisionHash,row.title,row.directive,
             row.inspectorId,actor.userId,row.dueOn]);
          if(!result.rows[0])throw conflict();
          saved.push(receipt(result.rows[0]));
        }
        return {created:true,requestId,conditions:saved};
      });
    },
    inspect(actor:PropertyActor,id:string,key:string,input:Inspect){return managed(actor,db=>inspectOne(db,actor,id,key,input));},
    inspectRound(actor:PropertyActor,entries:{conditionId:string;attemptId:string;inspection:Inspect}[]){
      if(entries.length<2||entries.length>10||new Set(entries.map(e=>e.conditionId)).size!==entries.length||new Set(entries.map(e=>e.attemptId)).size!==entries.length)throw conflict();
      return managed(actor,async db=>{
        const ordered=[...entries].sort((a,b)=>a.conditionId.localeCompare(b.conditionId,'en'));
        const roots=[];let prior=0;
        for(const e of ordered){const c=await condition(db,actor.tenantId,e.conditionId,'write');if(!c||c.inspector_id!==actor.userId)throw missing();roots.push(c);
          if((await attempts(db,actor.tenantId,e.conditionId)).some(a=>a.attempt_id===e.attemptId))prior++;}
        if(new Set(roots.map(c=>c.case_id)).size<2||ordered.some(e=>e.inspection.inspectedOn!==ordered[0].inspection.inspectedOn)||prior!==0&&prior!==ordered.length)throw conflict();
        const receipts=[];
        // Each separate source and role is independently checked by the native immutable receipt writer.
        for(const e of ordered){const result=await inspectOne(db,actor,e.conditionId,e.attemptId,e.inspection);if(result.created!==(prior===0))throw conflict();receipts.push({conditionId:e.conditionId,attempt:result.attempt});}
        return {created:prior===0,receipts};
      });
    },
    inspectVisit(actor:PropertyActor,entries:{conditionId:string;attemptId:string;inspection:Inspect}[]){
      if(entries.length<2||entries.length>10||new Set(entries.map(e=>e.conditionId)).size!==entries.length||new Set(entries.map(e=>e.attemptId)).size!==entries.length)throw conflict();
      return managed(actor,async db=>{
        // All inspection records must be for the same approved source and visit date.
        const ordered=[...entries].sort((a,b)=>a.conditionId.localeCompare(b.conditionId,'en'));
        const roots=[];
        for(const e of ordered){const c=await condition(db,actor.tenantId,e.conditionId,'write');if(!c||c.inspector_id!==actor.userId)throw missing();roots.push(c);}
        const first=roots[0];
        if(roots.some(c=>c.case_id!==first.case_id||c.unit_id!==first.unit_id||c.source_revision!==first.source_revision||c.source_hash!==first.source_hash)||ordered.some(e=>e.inspection.inspectedOn!==ordered[0].inspection.inspectedOn))throw conflict();
        // A partially previously recorded visit is not an invitation to append more findings.
        for(const e of ordered){if((await attempts(db,actor.tenantId,e.conditionId)).some(a=>a.attempt_id===e.attemptId))throw conflict();}
        const receipts=[];
        for(const e of ordered){const result=await inspectOne(db,actor,e.conditionId,e.attemptId,e.inspection);if(!result.created)throw conflict();receipts.push({conditionId:e.conditionId,attempt:result.attempt});}
        return {receipts};
      });
    },
  };
}
