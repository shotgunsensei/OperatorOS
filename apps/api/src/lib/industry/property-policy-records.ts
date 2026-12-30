import {createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {isPropertyPortalOnly} from './property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';

type Query=Pick<PoolClient,'query'>;
type Doc={document_id:string;title:string;created_by:string|null};
type Version={revision:number;version_id:string;source_ref:string;note:string;created_at:Date};
type State='open'|'working'|'closed'|'withdrawn';
type Move=Exclude<State,'open'>;
type Req={request_id:string;document_id:string;requested_revision:number;requested_digest:string;requester_id:string|null;officer_id:string|null;
  purpose:string;state:State;version:number;opened_at:Date};
type EditionRow={documentId:string;versionId:string;expectedRevision:number;expectedDigest:string;sourceRef:string;note:string};
const editionKind='private_hoa_policy_edition_batch_v1';
const editionDigest=(actor:PropertyActor,rows:EditionRow[])=>createHash('sha256').update(JSON.stringify([editionKind,actor.tenantId,actor.userId,rows])).digest('hex');
const editionKey=(actor:PropertyActor,id:string)=>{const h=createHash('sha256').update(JSON.stringify([editionKind,actor.tenantId,actor.userId,id])).digest('hex');return h.slice(0,8)+'-'+h.slice(8,12)+'-5'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);};
type IndexImportRow={documentId:string;versionId:string;title:string;sourceRef:string;note:string};
const indexImportKind='private_hoa_policy_index_intake_v1';
const indexImportKey=(actor:PropertyActor,id:string)=>{const h=createHash('sha256').update(JSON.stringify([indexImportKind,actor.tenantId,actor.userId,id])).digest('hex');return h.slice(0,8)+'-'+h.slice(8,12)+'-5'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);};
const indexImportDigest=(actor:PropertyActor,rows:IndexImportRow[])=>createHash('sha256').update(JSON.stringify([indexImportKind,actor.tenantId,actor.userId,rows])).digest('hex');
type BatchSource={documentId:string;revision:number;digest:string};
type BatchInput={documents:BatchSource[];officerId:string;purpose:string};
function batchSlot(actor:PropertyActor,key:string,index:number){
  const hash=createHash('sha256').update(JSON.stringify(['hoa-policy-batch-v1',actor.tenantId,actor.userId,key,index])).digest('hex');
  return `${hash.slice(0,8)}-${hash.slice(8,12)}-8${hash.slice(13,16)}-8${hash.slice(17,20)}-${hash.slice(20,32)}`;
}
type Transfer={expectedVersion:number;documentDigest:string;officerId:string;reason:string;closedEventId?:string};
function transferId(tenant:string,id:string,key:string){
  const hash=createHash('sha256').update(JSON.stringify(['hoa-policy-request-transfer-v1',tenant,id,key])).digest('hex');
  return `${hash.slice(0,8)}-${hash.slice(8,12)}-8${hash.slice(13,16)}-8${hash.slice(17,20)}-${hash.slice(20,32)}`;
}
type ReplaceSource={expectedVersion:number;documentDigest:string;latestRevision:number;latestDigest:string;reason:string;closedEventId?:string};
function replacementId(tenant:string,id:string,key:string){const h=createHash('sha256').update(JSON.stringify(['hoa-policy-request-replacement-v1',tenant,id,key])).digest('hex');return `${h.slice(0,8)}-${h.slice(8,12)}-8${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;}
const preparationTargetKind='private_hoa_policy_preparation_target_v1';
type PreparationTargetInput={expectedVersion:number;documentDigest:string;expectedSequence:number;dueOn:string;reason:string};
type PreparationTarget={requestId:string;requestVersion:number;documentDigest:string;requesterId:string;officerId:string;sequence:number;dueOn:string;reason:string;eventId:string;recordedAt:string;commandDigest:string};
type Event={event_id:string;to_state:Move;expected_version:number;actor_id:string|null;note:string;response_ref:string|null;occurred_at:Date};
const reqFields='request_id,document_id,requested_revision,requested_digest,requester_id,officer_id,purpose,state,version,opened_at';
const versionFields='revision,version_id,source_ref,note,created_at';
const eventFields='event_id,to_state,expected_version,actor_id,note,response_ref,occurred_at';
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const digest=(d:Doc,v:Version)=>createHash('sha256').update(JSON.stringify([d.document_id,d.title,v.revision,v.version_id,v.source_ref,v.note])).digest('hex');
const documentView=(d:Doc,v:Version)=>({id:d.document_id,title:d.title,revision:v.revision,versionId:v.version_id,sourceRef:v.source_ref,
  note:v.note,createdAt:v.created_at,digest:digest(d,v)});
const requestView=(r:Req)=>({id:r.request_id,documentId:r.document_id,requestedRevision:r.requested_revision,requestedDigest:r.requested_digest,
  purpose:r.purpose,state:r.state,version:r.version,openedAt:r.opened_at});
const eventView=(e:Event)=>({id:e.event_id,state:e.to_state,version:e.expected_version+1,note:e.note,responseRef:e.response_ref,occurredAt:e.occurred_at});

export async function applyPropertyPolicyRecordsSchema(db:Query){
  await db.query(`
    CREATE TABLE IF NOT EXISTS hoa_policy_index(
      tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      document_id uuid NOT NULL,
      title text NOT NULL CHECK(char_length(title) BETWEEN 4 AND 120),
      created_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      PRIMARY KEY(tenant_id,document_id)
    );
    CREATE TABLE IF NOT EXISTS hoa_policy_versions(
      tenant_id varchar(36) NOT NULL,
      document_id uuid NOT NULL,
      revision integer NOT NULL CHECK(revision>0),
      version_id uuid NOT NULL,
      source_ref text NOT NULL CHECK(char_length(source_ref) BETWEEN 4 AND 100),
      note text NOT NULL CHECK(char_length(note) BETWEEN 8 AND 300),
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(tenant_id,document_id,revision),
      CONSTRAINT hoa_policy_versions_key UNIQUE(tenant_id,document_id,version_id),
      CONSTRAINT hoa_policy_versions_document_fk FOREIGN KEY(tenant_id,document_id)
        REFERENCES hoa_policy_index(tenant_id,document_id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS hoa_internal_record_requests(
      tenant_id varchar(36) NOT NULL,
      request_id uuid NOT NULL,
      document_id uuid NOT NULL,
      requested_revision integer NOT NULL,
      requested_digest varchar(64) NOT NULL CHECK(requested_digest ~ '^[a-f0-9]{64}$'),
      requester_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      officer_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      purpose text NOT NULL CHECK(char_length(purpose) BETWEEN 10 AND 600),
      state text NOT NULL DEFAULT 'open' CHECK(state IN ('open','working','closed','withdrawn')),
      version integer NOT NULL DEFAULT 1 CHECK(version>0),
      opened_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(tenant_id,request_id),
      CONSTRAINT hoa_record_request_document_version_fk FOREIGN KEY(tenant_id,document_id,requested_revision)
        REFERENCES hoa_policy_versions(tenant_id,document_id,revision) ON DELETE CASCADE,
      CONSTRAINT hoa_record_request_distinct_roles CHECK(requester_id IS NULL OR officer_id IS NULL OR requester_id<>officer_id)
    );
    CREATE TABLE IF NOT EXISTS hoa_internal_record_events(
      tenant_id varchar(36) NOT NULL,
      request_id uuid NOT NULL,
      event_id uuid NOT NULL,
      expected_version integer NOT NULL CHECK(expected_version>0),
      to_state text NOT NULL CHECK(to_state IN ('working','closed','withdrawn')),
      actor_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      note text NOT NULL CHECK(char_length(note) BETWEEN 5 AND 600),
      response_ref text,
      occurred_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(tenant_id,request_id,event_id),
      CONSTRAINT hoa_record_events_version UNIQUE(tenant_id,request_id,expected_version),
      CONSTRAINT hoa_record_events_request_fk FOREIGN KEY(tenant_id,request_id)
        REFERENCES hoa_internal_record_requests(tenant_id,request_id) ON DELETE CASCADE,
      CONSTRAINT hoa_record_events_response CHECK((to_state='closed' AND response_ref IS NOT NULL AND char_length(response_ref) BETWEEN 4 AND 100) OR
        (to_state<>'closed' AND response_ref IS NULL))
    );
  `);
}
export async function verifyPropertyPolicyRecordsSchema(db:Query){
  const result=await db.query<{ready:boolean}>(`
    SELECT NOT EXISTS(
      SELECT 1 FROM (VALUES
        ('hoa_policy_index','hoa_policy_index_pkey','p',NULL),('hoa_policy_index','hoa_policy_index_tenant_id_fkey','f','c'),
        ('hoa_policy_versions','hoa_policy_versions_pkey','p',NULL),('hoa_policy_versions','hoa_policy_versions_key','u',NULL),
        ('hoa_policy_versions','hoa_policy_versions_document_fk','f','c'),('hoa_internal_record_requests','hoa_internal_record_requests_pkey','p',NULL),
        ('hoa_internal_record_requests','hoa_record_request_document_version_fk','f','c'),
        ('hoa_internal_record_requests','hoa_record_request_distinct_roles','c',NULL),
        ('hoa_internal_record_events','hoa_internal_record_events_pkey','p',NULL),('hoa_internal_record_events','hoa_record_events_version','u',NULL),
        ('hoa_internal_record_events','hoa_record_events_request_fk','f','c'),('hoa_internal_record_events','hoa_record_events_response','c',NULL)
      ) AS required(table_name,name,kind,del) LEFT JOIN pg_constraint c ON c.conrelid=to_regclass(required.table_name) AND c.convalidated
        AND c.conname=required.name AND c.contype::text=required.kind AND (required.del IS NULL OR c.confdeltype::text=required.del)
      WHERE c.oid IS NULL
    ) AS ready
  `);
  if(!result.rows[0]?.ready)throw new Error('Database release verification failed: HOA policy record schema is incomplete');
}
export function propertyPolicyRecordsService(pool:Pick<Pool,'connect'>){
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
  function orderedEditions(rows:EditionRow[]){
    if(rows.length<2||rows.length>8||new Set(rows.map(r=>r.documentId)).size!==rows.length||new Set(rows.map(r=>r.versionId)).size!==rows.length)throw conflict();
    return [...rows].sort((a,b)=>a.documentId.localeCompare(b.documentId));
  }
  function indexImportRows(rows:IndexImportRow[]){
    if(rows.length<2||rows.length>8||new Set(rows.map(r=>r.documentId)).size!==rows.length||new Set(rows.map(r=>r.versionId)).size!==rows.length||
       new Set(rows.map(r=>r.title.toLowerCase())).size!==rows.length)throw conflict();
    return [...rows].sort((a,b)=>a.documentId.localeCompare(b.documentId));
  }
  async function indexImportAvailable(db:Query,actor:PropertyActor,rows:IndexImportRow[]){
    const existing=await db.query(`SELECT 1 FROM hoa_policy_index WHERE tenant_id=$1 AND
      (document_id=ANY($2::uuid[]) OR lower(title)=ANY($3::text[])) LIMIT 1`,
      [actor.tenantId,rows.map(r=>r.documentId),rows.map(r=>r.title.toLowerCase())]);
    if(existing.rows.length)throw conflict();
  }
  async function lockIndexIntake(db:Query,tenant:string){
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['hoa-policy-index-intake:'+tenant]);
  }
  async function document(db:Query,tenant:string,id:string,write=false){
    const found=await db.query<Doc>(`
      SELECT document_id,title,created_by FROM hoa_policy_index WHERE tenant_id=$1 AND document_id=$2 ${write?'FOR UPDATE':'FOR SHARE'}
    `,[tenant,id]);
    if(!found.rows[0])throw missing();
    return found.rows[0];
  }
  async function version(db:Query,tenant:string,id:string,revision?:number){
    const found=await db.query<Version>(`
      SELECT ${versionFields} FROM hoa_policy_versions WHERE tenant_id=$1 AND document_id=$2
        AND ($3::integer IS NULL OR revision=$3) ORDER BY revision DESC LIMIT 1
    `,[tenant,id,revision??null]);
    return found.rows[0]??null;
  }
  async function getReq(db:Query,tenant:string,id:string,mode:'read'|'write'|'plain'='read'){
    const found=await db.query<Req>(`
      SELECT ${reqFields} FROM hoa_internal_record_requests WHERE tenant_id=$1 AND request_id=$2
      ${mode==='read'?'FOR SHARE':mode==='write'?'FOR UPDATE':''}
    `,[tenant,id]);
    return found.rows[0]??null;
  }
  async function verifiedRequestSource(db:Query,tenant:string,r:Req){
    const d=await document(db,tenant,r.document_id);
    const original=await version(db,tenant,r.document_id,r.requested_revision);
    if(!original||digest(d,original)!==r.requested_digest)throw conflict();
    return {d,original};
  }
  async function preparationTargets(db:Query,tenant:string,requests:Req[]){
    const active=requests.filter(r=>r.state==='open'||r.state==='working');
    const targets=new Map<string,PreparationTarget>();
    if(!active.length)return targets;
    const records=await db.query<{data:PreparationTarget}>(`SELECT DISTINCT ON (data->>'requestId') data FROM module_workflow_items
      WHERE tenant_id=$1 AND module_slug='hoa-property-management' AND item_type=$2 AND status='recorded' AND deleted_at IS NULL
       AND data->>'requestId'=ANY($3::text[]) ORDER BY data->>'requestId',(data->>'sequence')::integer DESC`,[tenant,preparationTargetKind,active.map(r=>r.request_id)]);
    for(const {data:t} of records.rows){
      const r=active.find(x=>x.request_id===t.requestId);
      if(!r||t.documentDigest!==r.requested_digest||t.requesterId!==r.requester_id||t.officerId!==r.officer_id||!Number.isInteger(t.sequence)||t.sequence<1||!/^\d{4}-\d{2}-\d{2}$/.test(t.dueOn))throw conflict();
      targets.set(r.request_id,t);
    }
    return targets;
  }
  function targetView(t:PreparationTarget){return {sequence:t.sequence,dueOn:t.dueOn};}
  function canWithdraw(r:Req,actor:PropertyActor){
    return r.requester_id===actor.userId&&(r.state==='open'||r.state==='working');
  }
  function allowed(r:Req,actor:PropertyActor,isOfficer:boolean){
    return r.requester_id===actor.userId||(r.state!=='withdrawn'&&r.officer_id===actor.userId&&isOfficer);
  }
  async function transfer(db:Query,actor:PropertyActor,id:string,key:string,input:Transfer,readOnly:boolean){
    const old=await getReq(db,actor.tenantId,id,'write');
    if(!old||old.requester_id!==actor.userId)throw missing();
    if(old.requested_digest!==input.documentDigest||input.officerId===actor.userId||input.officerId===old.officer_id)throw conflict();
    if(input.closedEventId){if(!old.officer_id)throw conflict();const closed=await retainedClosed(db,actor.tenantId,old,input.expectedVersion);if(closed.event_id!==input.closedEventId)throw conflict();}
    else if(input.expectedVersion>2)throw conflict();
    const d=await document(db,actor.tenantId,old.document_id,true),v=await version(db,actor.tenantId,d.document_id,old.requested_revision);
    if(!v||digest(d,v)!==old.requested_digest)throw conflict();
    const nextId=transferId(actor.tenantId,id,key),prior=await getReq(db,actor.tenantId,nextId,'plain');
    const event=(await db.query<Event>(`SELECT ${eventFields} FROM hoa_internal_record_events WHERE tenant_id=$1 AND request_id=$2 AND event_id=$3`,[actor.tenantId,id,key])).rows[0];
    const receipt=(next:Req,e:Event)=>({oldRequestId:id,oldVersion:input.expectedVersion+1,eventId:key,newRequestId:next.request_id,
      documentId:old.document_id,revision:old.requested_revision,digest:old.requested_digest,officerId:input.officerId,reason:input.reason,
      purpose:old.purpose,transferredAt:e.occurred_at,...(input.closedEventId?{closedEventId:input.closedEventId}:{})});
    if(readOnly||prior||event){
      if(!prior||!event||old.state!=='withdrawn'||old.version!==input.expectedVersion+1||event.to_state!=='withdrawn'||
        event.expected_version!==input.expectedVersion||event.actor_id!==actor.userId||event.note!==input.reason||event.response_ref!==null||
        prior.requester_id!==actor.userId||prior.officer_id!==input.officerId||prior.document_id!==old.document_id||
        prior.requested_revision!==old.requested_revision||prior.requested_digest!==old.requested_digest||prior.purpose!==old.purpose||
        prior.opened_at.getTime()!==event.occurred_at.getTime())throw conflict();
      return {created:false,receipt:receipt(prior,event)};
    }
    if(old.version!==input.expectedVersion||!(input.closedEventId?old.state==='closed':canWithdraw(old,actor))||!await officer(db,actor.tenantId,input.officerId))throw conflict();
    const overlap=await db.query(`SELECT 1 FROM hoa_internal_record_requests WHERE tenant_id=$1 AND document_id=$2 AND requested_revision=$3
      AND requester_id=$4 AND officer_id=$5 AND purpose=$6 AND state IN ('open','working') LIMIT 1`,
      [actor.tenantId,old.document_id,old.requested_revision,actor.userId,input.officerId,old.purpose]);
    if(overlap.rows.length)throw conflict();
    const next=(await db.query<Req>(`INSERT INTO hoa_internal_record_requests(tenant_id,request_id,document_id,requested_revision,requested_digest,requester_id,officer_id,purpose)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING ${reqFields}`,
      [actor.tenantId,nextId,old.document_id,old.requested_revision,old.requested_digest,actor.userId,input.officerId,old.purpose])).rows[0];
    if(!next)throw conflict();
    const moved=(await db.query<Event>(`INSERT INTO hoa_internal_record_events(tenant_id,request_id,event_id,expected_version,to_state,actor_id,note,response_ref)
      VALUES($1,$2,$3,$4,'withdrawn',$5,$6,NULL) RETURNING ${eventFields}`,[actor.tenantId,id,key,input.expectedVersion,actor.userId,input.reason])).rows[0];
    const withdrawn=await db.query(`UPDATE hoa_internal_record_requests SET state='withdrawn',version=version+1 WHERE tenant_id=$1 AND request_id=$2 AND version=$3`,
      [actor.tenantId,id,input.expectedVersion]);
    if(!moved||withdrawn.rowCount!==1)throw conflict();
    return {created:true,receipt:receipt(next,moved)};
  }
  async function replaceSource(db:Query,actor:PropertyActor,id:string,key:string,input:ReplaceSource,readOnly:boolean){
    const old=await getReq(db,actor.tenantId,id,'write');
    if(!old||old.requester_id!==actor.userId||!old.officer_id)throw missing();
    if(old.requested_digest!==input.documentDigest||input.latestRevision<=old.requested_revision)throw conflict();
    if(input.closedEventId){const closed=await retainedClosed(db,actor.tenantId,old,input.expectedVersion);if(closed.event_id!==input.closedEventId)throw conflict();}
    else if(input.expectedVersion>2)throw conflict();
    const d=await document(db,actor.tenantId,old.document_id,true);
    const original=await version(db,actor.tenantId,d.document_id,old.requested_revision),target=await version(db,actor.tenantId,d.document_id,input.latestRevision);
    if(!original||digest(d,original)!==old.requested_digest||!target||digest(d,target)!==input.latestDigest)throw conflict();
    const nextId=replacementId(actor.tenantId,id,key),next=await getReq(db,actor.tenantId,nextId,'plain');
    const event=(await db.query<Event>(`SELECT ${eventFields} FROM hoa_internal_record_events WHERE tenant_id=$1 AND request_id=$2 AND event_id=$3`,[actor.tenantId,id,key])).rows[0];
    const receipt=(r:Req,e:Event)=>({oldRequestId:id,oldVersion:input.expectedVersion+1,eventId:key,newRequestId:r.request_id,documentId:d.document_id,
      previousRevision:old.requested_revision,previousDigest:old.requested_digest,revision:r.requested_revision,digest:r.requested_digest,purpose:r.purpose,reason:input.reason,replacedAt:e.occurred_at,...(input.closedEventId?{closedEventId:input.closedEventId}:{})});
    if(readOnly||next||event){
      if(!next||!event||old.state!=='withdrawn'||old.version!==input.expectedVersion+1||event.actor_id!==actor.userId||event.expected_version!==input.expectedVersion||event.to_state!=='withdrawn'||event.note!==input.reason||event.response_ref!==null||
        next.requester_id!==actor.userId||next.officer_id!==old.officer_id||next.document_id!==old.document_id||next.requested_revision!==input.latestRevision||next.requested_digest!==input.latestDigest||next.purpose!==old.purpose||next.opened_at.getTime()!==event.occurred_at.getTime())throw conflict();
      return {created:false,receipt:receipt(next,event)};
    }
    const latest=await version(db,actor.tenantId,d.document_id);
    if(!latest||latest.revision!==input.latestRevision||digest(d,latest)!==input.latestDigest||old.version!==input.expectedVersion||!(input.closedEventId?old.state==='closed':canWithdraw(old,actor))||!await officer(db,actor.tenantId,old.officer_id))throw conflict();
    const overlap=await db.query(`SELECT 1 FROM hoa_internal_record_requests WHERE tenant_id=$1 AND document_id=$2 AND requested_revision=$3 AND requester_id=$4 AND officer_id=$5 AND purpose=$6 AND state IN ('open','working') LIMIT 1`,[actor.tenantId,d.document_id,input.latestRevision,actor.userId,old.officer_id,old.purpose]);
    if(overlap.rows.length)throw conflict();
    const successor=(await db.query<Req>(`INSERT INTO hoa_internal_record_requests(tenant_id,request_id,document_id,requested_revision,requested_digest,requester_id,officer_id,purpose) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING ${reqFields}`,[actor.tenantId,nextId,d.document_id,input.latestRevision,input.latestDigest,actor.userId,old.officer_id,old.purpose])).rows[0];
    if(!successor)throw conflict();
    const moved=(await db.query<Event>(`INSERT INTO hoa_internal_record_events(tenant_id,request_id,event_id,expected_version,to_state,actor_id,note,response_ref) VALUES($1,$2,$3,$4,'withdrawn',$5,$6,NULL) RETURNING ${eventFields}`,[actor.tenantId,id,key,input.expectedVersion,actor.userId,input.reason])).rows[0];
    const withdrawn=await db.query(`UPDATE hoa_internal_record_requests SET state='withdrawn',version=version+1 WHERE tenant_id=$1 AND request_id=$2 AND version=$3`,[actor.tenantId,id,input.expectedVersion]);
    if(!moved||withdrawn.rowCount!==1)throw conflict();return {created:true,receipt:receipt(successor,moved)};
  }
  async function retainedClosed(db:Query,tenant:string,r:Req,closedVersion:number){
    const rows=await db.query<Pick<Event,'event_id'|'actor_id'|'occurred_at'>>(`SELECT event_id,actor_id,occurred_at
      FROM hoa_internal_record_events WHERE tenant_id=$1 AND request_id=$2 AND expected_version=$3
      AND to_state='closed' AND response_ref IS NOT NULL`,[tenant,r.request_id,closedVersion-1]);
    if(rows.rows.length!==1||rows.rows[0].actor_id!==r.officer_id)throw conflict();
    return rows.rows[0];
  }
  async function recallReceipt(db:Query,tenant:string,r:Req){
    if(r.state!=='withdrawn'||r.version<4)throw conflict();
    const prior=await retainedClosed(db,tenant,r,r.version-1);
    const rows=await db.query<Pick<Event,'event_id'|'actor_id'|'occurred_at'>>(`SELECT event_id,actor_id,occurred_at
      FROM hoa_internal_record_events WHERE tenant_id=$1 AND request_id=$2 AND expected_version=$3 AND to_state='withdrawn'`,
      [tenant,r.request_id,r.version-1]);
    if(rows.rows.length!==1||rows.rows[0].actor_id!==r.requester_id)throw conflict();
    const revoked=rows.rows[0];
    return {schemaVersion:1,state:'internal-preparation-recalled' as const,requestId:r.request_id,requestVersion:r.version,
      documentId:r.document_id,documentRevision:r.requested_revision,documentDigest:r.requested_digest,
      closedEventId:prior.event_id,closedAt:prior.occurred_at,recallEventId:revoked.event_id,recalledAt:revoked.occurred_at};
  }
  async function setPreparationTargetOn(db:Query,actor:PropertyActor,id:string,eventId:string,input:PreparationTargetInput,mode:'normal'|'new'|'recover'='normal'){
        const r=await getReq(db,actor.tenantId,id,'write');if(!r||r.requester_id!==actor.userId||!r.officer_id)throw missing();
        await verifiedRequestSource(db,actor.tenantId,r);
        const membership=(await db.query<{id:string}>('SELECT id FROM tenant_users WHERE tenant_id=$1 AND user_id=$2 FOR SHARE',[actor.tenantId,actor.userId])).rows[0];if(!membership)throw missing();
        const h=createHash('sha256').update(JSON.stringify([preparationTargetKind,actor.tenantId,actor.userId,membership.id,id,eventId])).digest('hex'),marker=h.slice(0,8)+'-'+h.slice(8,12)+'-5'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);
        const commandDigest=createHash('sha256').update(JSON.stringify(input)).digest('hex');
        const prior=(await db.query<{data:PreparationTarget;created_by_user_id:string;version:number}>(`SELECT data,created_by_user_id,version FROM module_workflow_items WHERE id=$1 AND tenant_id=$2 AND module_slug='hoa-property-management' AND item_type=$3 AND status='recorded' AND deleted_at IS NULL FOR SHARE`,[marker,actor.tenantId,preparationTargetKind])).rows[0];
        const receipt=(t:PreparationTarget)=>({requestId:id,eventId:t.eventId,requestVersion:t.requestVersion,documentDigest:t.documentDigest,sequence:t.sequence,dueOn:t.dueOn,reason:t.reason,recordedAt:t.recordedAt});
        if(prior){if(mode==='new'||prior.created_by_user_id!==actor.userId||prior.version!==1||prior.data.commandDigest!==commandDigest||prior.data.requestId!==id||prior.data.eventId!==eventId)throw conflict();return {created:false,receipt:receipt(prior.data)};}
        if(mode==='recover')throw missing();
        if(!canWithdraw(r,actor)||r.version!==input.expectedVersion||r.requested_digest!==input.documentDigest||!await officer(db,actor.tenantId,r.officer_id))throw conflict();
        const old=(await preparationTargets(db,actor.tenantId,[r])).get(id);
        if((old?.sequence??0)!==input.expectedSequence||old?.dueOn===input.dueOn)throw conflict();
        const today=(await db.query<{today:string}>("SELECT ((now() at time zone 'UTC')::date)::text AS today")).rows[0].today;
        if(input.dueOn<today)throw conflict();
        const data:PreparationTarget={requestId:id,requestVersion:r.version,documentDigest:r.requested_digest,requesterId:actor.userId,officerId:r.officer_id,sequence:input.expectedSequence+1,dueOn:input.dueOn,reason:input.reason,eventId,recordedAt:new Date().toISOString(),commandDigest};
        await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data) VALUES($1,$2,$3,'hoa-property-management',$4,'Private internal preparation target','recorded',$5::jsonb)`,[marker,actor.tenantId,actor.userId,preparationTargetKind,JSON.stringify(data)]);
        return {created:true,receipt:receipt(data)};
  }
  return{
    replaceRequestSource(actor:PropertyActor,id:string,key:string,input:ReplaceSource){return managed(actor,db=>replaceSource(db,actor,id,key,input,false));},
    recoverRequestSource(actor:PropertyActor,id:string,key:string,input:ReplaceSource){return managed(actor,db=>replaceSource(db,actor,id,key,input,true));},
    transferRequest(actor:PropertyActor,id:string,key:string,input:Transfer){return managed(actor,db=>transfer(db,actor,id,key,input,false));},
    recoverTransfer(actor:PropertyActor,id:string,key:string,input:Transfer){return managed(actor,db=>transfer(db,actor,id,key,input,true));},
    setPreparationTarget(actor:PropertyActor,id:string,eventId:string,input:PreparationTargetInput){
      return managed(actor,db=>setPreparationTargetOn(db,actor,id,eventId,input));
    },
    setPreparationTargetBatch(actor:PropertyActor,batchId:string,input:{entries:{requestId:string;eventId:string;expectedVersion:number;documentDigest:string;expectedSequence:number}[];dueOn:string;reason:string},recover=false){
      return managed(actor,async db=>{
        const entries=[...input.entries].sort((a,b)=>a.requestId.localeCompare(b.requestId));
        if(entries.length<2||entries.length>8||new Set(entries.map(e=>e.requestId)).size!==entries.length||new Set(entries.map(e=>e.eventId)).size!==entries.length)throw conflict();
        const member=(await db.query<{id:string}>('SELECT id FROM tenant_users WHERE tenant_id=$1 AND user_id=$2 FOR SHARE',[actor.tenantId,actor.userId])).rows[0];if(!member)throw missing();
        const kind='private_hoa_policy_preparation_target_batch_v1',hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex'),
          commandDigest=hash({...input,entries}),h=hash([kind,actor.tenantId,actor.userId,member.id,batchId]),marker=h.slice(0,8)+'-'+h.slice(8,12)+'-5'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[kind+':'+marker]);
        const old=(await db.query<{created_by_user_id:string;version:number;data:{digest:string}}>(`SELECT created_by_user_id,version,data FROM module_workflow_items WHERE id=$1 AND tenant_id=$2 AND module_slug='hoa-property-management' AND item_type=$3 AND status='recorded' AND deleted_at IS NULL FOR SHARE`,[marker,actor.tenantId,kind])).rows[0];
        if(old||recover){if(!old||old.created_by_user_id!==actor.userId||old.version!==1||old.data.digest!==commandDigest)throw conflict();}
        const receipts=[];
        for(const e of entries){const {requestId,eventId,...pin}=e;const r=await setPreparationTargetOn(db,actor,requestId,eventId,{...pin,dueOn:input.dueOn,reason:input.reason},old?'recover':'new');
          if(r.created===!!old)throw conflict();receipts.push(r.receipt);}
        if(!old)await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data) VALUES($1,$2,$3,'hoa-property-management',$4,'Reviewed internal preparation target batch','recorded',$5::jsonb)`,[marker,actor.tenantId,actor.userId,kind,JSON.stringify({digest:commandDigest})]);
        return {created:!old,batchId,receipts};
      });
    },
    overview(actor:PropertyActor){
      return managed(actor,async db=>{
        const isOfficer=await officer(db,actor.tenantId,actor.userId);
        const index=await db.query<Doc & Version>(`
          SELECT d.document_id,d.title,d.created_by,v.revision,v.version_id,v.source_ref,v.note,v.created_at
          FROM hoa_policy_index d JOIN LATERAL (
            SELECT ${versionFields} FROM hoa_policy_versions WHERE tenant_id=d.tenant_id AND document_id=d.document_id ORDER BY revision DESC LIMIT 1
          )v ON true WHERE d.tenant_id=$1 ORDER BY d.title,d.document_id LIMIT 150
        `,[actor.tenantId]);
        const requests=await db.query<Req>(`
          SELECT ${reqFields} FROM hoa_internal_record_requests WHERE tenant_id=$1
            AND (requester_id=$2 OR ($3::boolean AND officer_id=$2 AND state<>'withdrawn'))
          ORDER BY opened_at DESC,request_id LIMIT 100
        `,[actor.tenantId,actor.userId,isOfficer]);
        const assigned=isOfficer?(await db.query<Req & Doc & Version & {latest_revision:number}>(`
          SELECT r.*,d.title,d.created_by,v.revision,v.version_id,v.source_ref,v.note,v.created_at,latest.revision AS latest_revision
          FROM hoa_internal_record_requests r
          JOIN hoa_policy_index d ON d.tenant_id=r.tenant_id AND d.document_id=r.document_id
          JOIN hoa_policy_versions v ON v.tenant_id=r.tenant_id AND v.document_id=r.document_id AND v.revision=r.requested_revision
          JOIN LATERAL(SELECT pv.revision FROM hoa_policy_versions pv WHERE pv.tenant_id=r.tenant_id AND pv.document_id=r.document_id
            ORDER BY pv.revision DESC LIMIT 1) latest ON true
          WHERE r.tenant_id=$1 AND r.officer_id=$2 AND r.requester_id<>$2 AND r.state IN ('open','working')
          ORDER BY (r.state='working') DESC,r.opened_at,r.request_id LIMIT 101
        `,[actor.tenantId,actor.userId])).rows:[];
        const bounded=assigned.slice(0,100);
        const targets=await preparationTargets(db,actor.tenantId,[...requests.rows,...bounded]);
        const preparationQueue=bounded.filter(row=>digest(row,row)===row.requested_digest).map(row=>({
          id:row.request_id,documentId:row.document_id,title:row.title,requestedRevision:row.requested_revision,
          requestedDigest:row.requested_digest,state:row.state,version:row.version,
          superseded:row.latest_revision>row.requested_revision,...(targets.has(row.request_id)?{preparationTarget:targetView(targets.get(row.request_id)!)}:{}),
        })).sort((a,b)=>(a.preparationTarget?.dueOn??'9999-12-31').localeCompare(b.preparationTarget?.dueOn??'9999-12-31'));
        const officers=await db.query<{id:string;name:string}>(`
          SELECT u.id,u.name FROM tenant_users m JOIN users u ON u.id=m.user_id
          WHERE m.tenant_id=$1 AND m.role IN ('owner','admin') AND u.deleted_at IS NULL AND u.status='active' AND u.id<>$2
            AND NOT EXISTS(SELECT 1 FROM hoa_case_portal_principals p WHERE p.tenant_id=m.tenant_id AND p.user_id=u.id)
          ORDER BY u.name,u.id LIMIT 100
        `,[actor.tenantId,actor.userId]);
        return {documents:index.rows.map(d=>({...documentView(d,d),canSupersede:d.created_by===actor.userId})),
          requests:requests.rows.map(r=>({...requestView(r),canWithdraw:canWithdraw(r,actor),...(targets.has(r.request_id)?{preparationTarget:targetView(targets.get(r.request_id)!)}:{})})),officers:officers.rows,preparationQueue,
          queueWithheld:bounded.length-preparationQueue.length>0,moreAssigned:assigned.length>100};
      });
    },
    document(actor:PropertyActor,id:string){
      return managed(actor,async db=>{
        const d=await document(db,actor.tenantId,id);
        const versions=await db.query<Version>(`
          SELECT ${versionFields} FROM hoa_policy_versions WHERE tenant_id=$1 AND document_id=$2 ORDER BY revision DESC LIMIT 100
        `,[actor.tenantId,id]);
        return {versions:versions.rows.map(v=>documentView(d,v)),canSupersede:d.created_by===actor.userId};
      });
    },
    save(actor:PropertyActor,id:string,key:string,input:{title:string;expectedRevision:number|null;sourceRef:string;note:string}){
      return managed(actor,async db=>{
        if(input.expectedRevision===null)await lockIndexIntake(db,actor.tenantId);
        if(input.expectedRevision===null)await db.query(`
          INSERT INTO hoa_policy_index(tenant_id,document_id,title,created_by) VALUES($1,$2,$3,$4)
          ON CONFLICT(tenant_id,document_id) DO NOTHING
        `,[actor.tenantId,id,input.title,actor.userId]);
        const d=await document(db,actor.tenantId,id,true);
        if(d.created_by!==actor.userId||d.title!==input.title)throw missing();
        const exact=await db.query<Version>(`
          SELECT ${versionFields} FROM hoa_policy_versions WHERE tenant_id=$1 AND document_id=$2 AND version_id=$3
        `,[actor.tenantId,id,key]);
        if(exact.rows[0]){
          const v=exact.rows[0];
          if(v.source_ref!==input.sourceRef||v.note!==input.note||(v.revision===1?null:v.revision-1)!==input.expectedRevision)throw conflict();
          return {created:false,document:documentView(d,v)};
        }
        const base=await version(db,actor.tenantId,id);
        if((base?.revision??null)!==input.expectedRevision||base?.source_ref===input.sourceRef)throw conflict();
        const saved=await db.query<Version>(`
          INSERT INTO hoa_policy_versions(tenant_id,document_id,revision,version_id,source_ref,note) VALUES($1,$2,$3,$4,$5,$6) RETURNING ${versionFields}
        `,[actor.tenantId,id,(base?.revision??0)+1,key,input.sourceRef,input.note]);
        return {created:true,document:documentView(d,saved.rows[0])};
      });
    },
    previewEditions(actor:PropertyActor,input:EditionRow[]){
      return managed(actor,async db=>{
        const rows=orderedEditions(input);
        const current=[];
        for(const row of rows){const d=await document(db,actor.tenantId,row.documentId),v=await version(db,actor.tenantId,row.documentId);
          if(d.created_by!==actor.userId||!v)throw missing();
          if(v.revision!==row.expectedRevision||digest(d,v)!==row.expectedDigest||v.source_ref===row.sourceRef)throw conflict();
          current.push(documentView(d,v));}
        return {rows,current,previewDigest:editionDigest(actor,rows)};
      });
    },
    supersedeEditions(actor:PropertyActor,batchId:string,input:EditionRow[],previewDigest:string,recover=false){
      return managed(actor,async db=>{
        const rows=orderedEditions(input),seal=editionDigest(actor,rows),marker=editionKey(actor,batchId);
        if(seal!==previewDigest)throw conflict();
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[editionKind+':'+marker]);
        const stored=(await db.query<{created_by_user_id:string|null;status:string;version:number;deleted_at:Date|null;data:{batchId?:string;digest?:string}}>(`SELECT created_by_user_id,status,version,deleted_at,data FROM module_workflow_items WHERE tenant_id=$1 AND module_slug='hoa-property-management' AND item_type=$2 AND id=$3 FOR SHARE`,[actor.tenantId,editionKind,marker])).rows[0];
        if(stored||recover){
          if(!stored||stored.created_by_user_id!==actor.userId||stored.status!=='recorded'||stored.version!==1||stored.deleted_at||stored.data.batchId!==batchId||stored.data.digest!==seal)throw conflict();
          const documents=[];
          for(const row of rows){const d=await document(db,actor.tenantId,row.documentId),old=await version(db,actor.tenantId,row.documentId,row.expectedRevision),v=await version(db,actor.tenantId,row.documentId,row.expectedRevision+1);
            if(d.created_by!==actor.userId||!old||digest(d,old)!==row.expectedDigest||!v||v.version_id!==row.versionId||v.source_ref!==row.sourceRef||v.note!==row.note)throw conflict();
            documents.push(documentView(d,v));}
          return {created:false,batchId,previewDigest:seal,documents};
        }
        const selected=[];
        // Existing single-edition writer locks the same document row. All exact bases
        // must still be current before any successor is inserted.
        for(const row of rows){const d=await document(db,actor.tenantId,row.documentId,true),old=await version(db,actor.tenantId,row.documentId);
          if(d.created_by!==actor.userId||!old)throw missing();
          if(old.revision!==row.expectedRevision||digest(d,old)!==row.expectedDigest||old.source_ref===row.sourceRef)throw conflict();
          const versionKey=await db.query(`SELECT 1 FROM hoa_policy_versions WHERE tenant_id=$1 AND document_id=$2 AND version_id=$3 LIMIT 1`,[actor.tenantId,row.documentId,row.versionId]);
          if(versionKey.rows.length)throw conflict();
          selected.push({row,d});}
        const documents=[];
        for(const {row,d} of selected){const v=(await db.query<Version>(`INSERT INTO hoa_policy_versions(tenant_id,document_id,revision,version_id,source_ref,note) VALUES($1,$2,$3,$4,$5,$6) RETURNING ${versionFields}`,[actor.tenantId,row.documentId,row.expectedRevision+1,row.versionId,row.sourceRef,row.note])).rows[0];
          if(!v)throw conflict();documents.push(documentView(d,v));}
        await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data) VALUES($1,$2,$3,'hoa-property-management',$4,'Private policy reference edition batch','recorded',$5::jsonb)`,[marker,actor.tenantId,actor.userId,editionKind,JSON.stringify({batchId,digest:seal})]);
        return {created:true,batchId,previewDigest:seal,documents};
      });
    },
    previewIndexImport(actor:PropertyActor,input:IndexImportRow[]){
      return managed(actor,async db=>{
        const rows=indexImportRows(input);await indexImportAvailable(db,actor,rows);
        return {rows,previewDigest:indexImportDigest(actor,rows)};
      });
    },
    importIndex(actor:PropertyActor,batchId:string,input:IndexImportRow[],previewDigest:string,recover=false){
      return managed(actor,async db=>{
        const rows=indexImportRows(input),seal=indexImportDigest(actor,rows),id=indexImportKey(actor,batchId);
        if(seal!==previewDigest)throw conflict();
        await lockIndexIntake(db,actor.tenantId);
        const stored=(await db.query<{created_by_user_id:string|null;status:string;version:number;deleted_at:Date|null;data:{batchId?:string;digest?:string}}>(`
          SELECT created_by_user_id,status,version,deleted_at,data FROM module_workflow_items WHERE tenant_id=$1 AND module_slug='hoa-property-management' AND item_type=$2 AND id=$3 FOR SHARE`,
          [actor.tenantId,indexImportKind,id])).rows[0];
        if(stored||recover){
          if(!stored||stored.created_by_user_id!==actor.userId||stored.status!=='recorded'||stored.version!==1||stored.deleted_at||
             stored.data.batchId!==batchId||stored.data.digest!==seal)throw conflict();
          const documents=[];
          for(const row of rows){
            const d=await document(db,actor.tenantId,row.documentId),v=await version(db,actor.tenantId,row.documentId,1);
            if(!v||d.created_by!==actor.userId||d.title!==row.title||v.version_id!==row.versionId||v.source_ref!==row.sourceRef||v.note!==row.note)throw conflict();
            documents.push(documentView(d,v));
          }
          return {created:false,batchId,previewDigest:seal,documents};
        }
        await indexImportAvailable(db,actor,rows);
        const documents=[];
        for(const row of rows){
          const d=(await db.query<Doc>(`INSERT INTO hoa_policy_index(tenant_id,document_id,title,created_by) VALUES($1,$2,$3,$4)
            ON CONFLICT DO NOTHING RETURNING document_id,title,created_by`,[actor.tenantId,row.documentId,row.title,actor.userId])).rows[0];
          if(!d)throw conflict();
          const v=(await db.query<Version>(`INSERT INTO hoa_policy_versions(tenant_id,document_id,revision,version_id,source_ref,note)
            VALUES($1,$2,1,$3,$4,$5) RETURNING ${versionFields}`,[actor.tenantId,row.documentId,row.versionId,row.sourceRef,row.note])).rows[0];
          if(!v)throw conflict();documents.push(documentView(d,v));
        }
        await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
          VALUES($1,$2,$3,'hoa-property-management',$4,'Private initial policy index intake','recorded',$5::jsonb)`,
          [id,actor.tenantId,actor.userId,indexImportKind,JSON.stringify({batchId,digest:seal})]);
        return {created:true,batchId,previewDigest:seal,documents};
      });
    },
    open(actor:PropertyActor,id:string,input:{documentId:string;revision:number;digest:string;officerId:string;purpose:string}){
      return managed(actor,async db=>{
        const exact=(r:Req)=>r.requester_id===actor.userId&&r.document_id===input.documentId&&r.requested_revision===input.revision
          &&r.requested_digest===input.digest&&r.officer_id===input.officerId&&r.purpose===input.purpose;
        const prior=await getReq(db,actor.tenantId,id,'plain');
        if(prior){if(!exact(prior))throw conflict();return {created:false,request:requestView(prior)};}
        const d=await document(db,actor.tenantId,input.documentId);
        const v=await version(db,actor.tenantId,d.document_id,input.revision);
        if(!v||digest(d,v)!==input.digest||input.officerId===actor.userId||!await officer(db,actor.tenantId,input.officerId))throw conflict();
        const inserted=await db.query<Req>(`
          INSERT INTO hoa_internal_record_requests(tenant_id,request_id,document_id,requested_revision,requested_digest,requester_id,officer_id,purpose)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING ${reqFields}
        `,[actor.tenantId,id,input.documentId,input.revision,input.digest,actor.userId,input.officerId,input.purpose]);
        if(inserted.rows[0])return {created:true,request:requestView(inserted.rows[0])};
        const raced=await getReq(db,actor.tenantId,id,'plain');
        if(!raced||!exact(raced))throw conflict();
        return {created:false,request:requestView(raced)};
      });
    },
    openBatch(actor:PropertyActor,key:string,input:BatchInput){
      return managed(actor,async db=>{
        const sources=[...input.documents].sort((a,b)=>a.documentId.localeCompare(b.documentId));
        if(sources.length<2||sources.length>5||new Set(sources.map(d=>d.documentId)).size!==sources.length||input.officerId===actor.userId)throw conflict();
        // The full five-slot namespace checks subset/superset retries, not just the submitted rows.
        // Deterministic request IDs bind retries to this actor, tenant and batch key; no new storage or grants.
        const ids=Array.from({length:5},(_,i)=>batchSlot(actor,key,i));
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`hoa-policy-batch:${actor.tenantId}:${actor.userId}:${key}`]);
        const rows=await db.query<Req>(`SELECT ${reqFields} FROM hoa_internal_record_requests
          WHERE tenant_id=$1 AND request_id=ANY($2::uuid[]) ORDER BY request_id FOR SHARE`,[actor.tenantId,ids]);
        const receipt=()=>({batchId:key,officerId:input.officerId,purpose:input.purpose,requests:sources.map((source,i)=>({
          requestId:ids[i],documentId:source.documentId,revision:source.revision,digest:source.digest,
        }))});
        if(rows.rows.length){
          const same=rows.rows.length===sources.length&&sources.every((source,i)=>rows.rows.some(r=>r.request_id===ids[i]&&
            r.requester_id===actor.userId&&r.officer_id===input.officerId&&r.purpose===input.purpose&&r.document_id===source.documentId&&
            r.requested_revision===source.revision&&r.requested_digest===source.digest&&r.opened_at.getTime()===rows.rows[0].opened_at.getTime()));
          if(!same)throw conflict();
          for(const source of sources)await verifiedRequestSource(db,actor.tenantId,rows.rows.find(r=>r.document_id===source.documentId)!);
          return {created:false,receipt:receipt()};
        }
        if(!await officer(db,actor.tenantId,input.officerId))throw conflict();
        // Lock in document ID order and recheck every current source before any insert.
        for(const source of sources){
          const d=await document(db,actor.tenantId,source.documentId,true);
          const v=await version(db,actor.tenantId,d.document_id);
          if(!v||v.revision!==source.revision||digest(d,v)!==source.digest)throw conflict();
          const overlap=await db.query(`SELECT 1 FROM hoa_internal_record_requests WHERE tenant_id=$1 AND document_id=$2
            AND requested_revision=$3 AND requester_id=$4 AND officer_id=$5 AND purpose=$6 AND state IN ('open','working') LIMIT 1`,
          [actor.tenantId,source.documentId,source.revision,actor.userId,input.officerId,input.purpose]);
          if(overlap.rows.length)throw conflict();
        }
        for(const [i,source] of sources.entries()){
          const saved=await db.query(`INSERT INTO hoa_internal_record_requests
            (tenant_id,request_id,document_id,requested_revision,requested_digest,requester_id,officer_id,purpose)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING request_id`,
          [actor.tenantId,ids[i],source.documentId,source.revision,source.digest,actor.userId,input.officerId,input.purpose]);
          if(saved.rows.length!==1)throw conflict();
        }
        return {created:true,receipt:receipt()};
      });
    },
    readRequest(actor:PropertyActor,id:string){
      return managed(actor,async db=>{
        const r=await getReq(db,actor.tenantId,id);
        const isOfficer=Boolean(r?.officer_id===actor.userId&&await officer(db,actor.tenantId,actor.userId));
        if(!r||!allowed(r,actor,isOfficer))throw missing();
        const events=await db.query<Event>(`
          SELECT ${eventFields} FROM hoa_internal_record_events WHERE tenant_id=$1 AND request_id=$2 ORDER BY expected_version
        `,[actor.tenantId,id]);
        const {d,original}=await verifiedRequestSource(db,actor.tenantId,r);
        const latest=await version(db,actor.tenantId,r.document_id);
        const target=(await preparationTargets(db,actor.tenantId,[r])).get(id);
        return {request:requestView(r),document:documentView(d,original),events:events.rows.map(eventView),
          ...(target?{preparationTarget:targetView(target)}:{}),
          requestedVersionSuperseded:Boolean(latest&&latest.revision>original.revision),
          canStart:isOfficer&&r.state==='open',canClose:isOfficer&&r.state==='working',
          canWithdraw:canWithdraw(r,actor),
          ...(canWithdraw(r,actor)?{transferCurrentOfficerId:r.officer_id}:{}),
          ...(r.requester_id===actor.userId&&(canWithdraw(r,actor)||r.state==='closed')&&latest&&latest.revision>r.requested_revision?{replacementSource:documentView(d,latest)}:{}),
          ...(r.requester_id===actor.userId&&r.state==='closed'?{canRecallPrepared:true as const,transferCurrentOfficerId:r.officer_id}:{}),
          ...(r.requester_id===actor.userId&&r.state==='withdrawn'&&events.rows.some(e=>e.to_state==='closed')?{canDownloadRecallReceipt:true as const}:{})};
      });
    },
    boardPreparationPacket(actor:PropertyActor,entries:{requestId:string;expectedVersion:number;documentDigest:string;closedEventId:string}[]){
      return managed(actor,async db=>{
        if(entries.length<2||entries.length>5||new Set(entries.map(e=>e.requestId)).size!==entries.length)throw conflict();
        const records=[];
        const documents=new Set<string>();
        // Lock each selected request in a stable order so a recall cannot interleave with packet assembly.
        for(const e of [...entries].sort((a,b)=>a.requestId.localeCompare(b.requestId))){
          const r=await getReq(db,actor.tenantId,e.requestId);
          if(!r||r.requester_id!==actor.userId)throw missing();
          if(r.state!=='closed'||r.version!==e.expectedVersion||r.requested_digest!==e.documentDigest||
             !r.officer_id||r.officer_id===actor.userId||documents.has(r.document_id))throw conflict();
          const {original}=await verifiedRequestSource(db,actor.tenantId,r);
          const closed=await retainedClosed(db,actor.tenantId,r,r.version);
          if(closed.event_id!==e.closedEventId)throw conflict();
          documents.add(r.document_id);
          records.push({requestId:r.request_id,requestVersion:r.version,documentId:r.document_id,
            documentRevision:original.revision,documentDigest:r.requested_digest,closedEventId:closed.event_id,closedAt:closed.occurred_at.toISOString()});
        }
        const packetDigest=createHash('sha256').update(JSON.stringify(['hoa-internal-board-preparation-v1',actor.tenantId,actor.userId,records])).digest('hex');
        return {schemaVersion:1,state:'internal-board-preparation-index' as const,packetDigest,records};
      });
    },
    preparationReceipt(actor:PropertyActor,id:string,expectedVersion:number){
      return managed(actor,async db=>{
        const r=await getReq(db,actor.tenantId,id);
        const isOfficer=Boolean(r?.officer_id===actor.userId&&await officer(db,actor.tenantId,actor.userId));
        if(!r||!allowed(r,actor,isOfficer))throw missing();
        if(r.state!=='closed'||r.version!==expectedVersion||!r.officer_id||r.requester_id===r.officer_id)throw conflict();
        const {original}=await verifiedRequestSource(db,actor.tenantId,r);
        const {rows}=await db.query<Pick<Event,'event_id'|'actor_id'|'occurred_at'>>( `
          SELECT event_id,actor_id,occurred_at FROM hoa_internal_record_events
          WHERE tenant_id=$1 AND request_id=$2 AND expected_version=$3 AND to_state='closed' AND response_ref IS NOT NULL
        `,[actor.tenantId,id,expectedVersion-1]);
        const closed=rows[0];
        if(rows.length!==1||closed.actor_id!==r.officer_id)throw conflict();
        // Identifiers and dates only: this is not a copy of the record or proof of delivery.
        return {schemaVersion:1,state:'internal-preparation-closed' as const,requestId:r.request_id,requestVersion:r.version,
          documentId:r.document_id,documentRevision:original.revision,documentDigest:r.requested_digest,
          closedEventId:closed.event_id,closedAt:closed.occurred_at};
      });
    },
    recallPrepared(actor:PropertyActor,id:string,key:string,input:{expectedVersion:number;documentDigest:string;closedEventId:string;reason:string}){
      return managed(actor,async db=>{
        const r=await getReq(db,actor.tenantId,id,'write');
        if(!r||r.requester_id!==actor.userId)throw missing();
        // Recalling reduces access. Never require the underlying policy bytes,
        // rendering or external document to be available before revocation.
        if(r.requested_digest!==input.documentDigest)throw conflict();
        const prior=await retainedClosed(db,actor.tenantId,r,input.expectedVersion);
        if(prior.event_id!==input.closedEventId)throw conflict();
        const events=await db.query<Event>(`SELECT ${eventFields} FROM hoa_internal_record_events
          WHERE tenant_id=$1 AND request_id=$2 AND event_id=$3`,[actor.tenantId,id,key]);
        if(events.rows[0]){
          const e=events.rows[0];
          if(e.actor_id!==actor.userId||e.expected_version!==input.expectedVersion||e.to_state!=='withdrawn'||
             e.note!==input.reason||e.response_ref!==null||r.state!=='withdrawn'||r.version!==input.expectedVersion+1)throw conflict();
          return {created:false,receipt:await recallReceipt(db,actor.tenantId,r)};
        }
        if(r.state!=='closed'||r.version!==input.expectedVersion)throw conflict();
        await db.query(`INSERT INTO hoa_internal_record_events(tenant_id,request_id,event_id,expected_version,to_state,actor_id,note,response_ref)
          VALUES($1,$2,$3,$4,'withdrawn',$5,$6,NULL)`,[actor.tenantId,id,key,input.expectedVersion,actor.userId,input.reason]);
        const updated=await db.query<Req>(`UPDATE hoa_internal_record_requests SET state='withdrawn',version=version+1
          WHERE tenant_id=$1 AND request_id=$2 RETURNING ${reqFields}`,[actor.tenantId,id]);
        return {created:true,receipt:await recallReceipt(db,actor.tenantId,updated.rows[0])};
      });
    },
    preparedRecallReceipt(actor:PropertyActor,id:string,expectedVersion:number){
      return managed(actor,async db=>{
        const r=await getReq(db,actor.tenantId,id);
        if(!r||r.requester_id!==actor.userId)throw missing();
        if(r.version!==expectedVersion)throw conflict();
        return recallReceipt(db,actor.tenantId,r);
      });
    },
    startPreparationCohort(actor:PropertyActor,entries:{requestId:string;eventId:string;expectedVersion:number;documentDigest:string;note:string}[],recover=false){
      return managed(actor,async db=>{
        if(!await officer(db,actor.tenantId,actor.userId))throw noManager();
        if(entries.length<2||entries.length>5||new Set(entries.map(e=>e.requestId)).size!==entries.length||new Set(entries.map(e=>e.eventId)).size!==entries.length)throw conflict();
        const locked=new Map<string,Req>(),retained=new Map<string,Event>();
        for(const entry of [...entries].sort((a,b)=>a.requestId.localeCompare(b.requestId))){
          const r=await getReq(db,actor.tenantId,entry.requestId,'write');
          if(!r||r.officer_id!==actor.userId||r.requester_id===actor.userId||r.state==='withdrawn')throw missing();
          if(r.requested_digest!==entry.documentDigest)throw conflict();
          await verifiedRequestSource(db,actor.tenantId,r);
          const prior=(await db.query<Event>(`SELECT ${eventFields} FROM hoa_internal_record_events WHERE tenant_id=$1 AND request_id=$2 AND event_id=$3`,[actor.tenantId,r.request_id,entry.eventId])).rows[0];
          if(prior){
            if(prior.actor_id!==actor.userId||prior.expected_version!==entry.expectedVersion||prior.to_state!=='working'||prior.note!==entry.note||
              prior.response_ref!==null||r.state!=='working'||r.version!==entry.expectedVersion+1)throw conflict();
            retained.set(r.request_id,prior);
          }else if(r.state!=='open'||r.version!==entry.expectedVersion)throw conflict();
          locked.set(r.request_id,r);
        }
        const receipt=(r:Req,e:Event)=>({requestId:r.request_id,eventId:e.event_id,documentId:r.document_id,documentDigest:r.requested_digest,version:e.expected_version+1,startedAt:e.occurred_at});
        if(retained.size||recover){
          if(retained.size!==entries.length||new Set([...retained.values()].map(e=>e.occurred_at.getTime())).size!==1)throw conflict();
          return {created:false,receipts:entries.map(e=>receipt(locked.get(e.requestId)!,retained.get(e.requestId)!))};
        }
        const receipts=[];
        for(const entry of entries){
          const r=locked.get(entry.requestId)!;
          const event=await db.query<Event>(`INSERT INTO hoa_internal_record_events(tenant_id,request_id,event_id,expected_version,to_state,actor_id,note,response_ref)
            VALUES($1,$2,$3,$4,'working',$5,$6,NULL) RETURNING ${eventFields}`,[actor.tenantId,r.request_id,entry.eventId,entry.expectedVersion,actor.userId,entry.note]);
          const updated=await db.query<Req>(`UPDATE hoa_internal_record_requests SET state='working',version=version+1 WHERE tenant_id=$1 AND request_id=$2 AND version=$3 AND state='open' RETURNING ${reqFields}`,[actor.tenantId,r.request_id,entry.expectedVersion]);
          if(updated.rows.length!==1)throw conflict();
          receipts.push(receipt(updated.rows[0],event.rows[0]));
        }
        return {created:true,receipts};
      });
    },
    closePreparationCohort(actor:PropertyActor,entries:{requestId:string;eventId:string;expectedVersion:number;documentDigest:string;note:string;responseRef:string}[],recover=false){
      return managed(actor,async db=>{
        if(!await officer(db,actor.tenantId,actor.userId))throw noManager();
        if(entries.length<2||entries.length>5||new Set(entries.map(e=>e.requestId)).size!==entries.length||
          new Set(entries.map(e=>e.eventId)).size!==entries.length||new Set(entries.map(e=>e.responseRef.toLowerCase())).size!==entries.length)throw conflict();
        const locked=new Map<string,Req>(),retained=new Map<string,Event>();
        for(const entry of [...entries].sort((a,b)=>a.requestId.localeCompare(b.requestId))){
          const r=await getReq(db,actor.tenantId,entry.requestId,'write');
          if(!r||r.officer_id!==actor.userId||r.requester_id===actor.userId||r.state==='withdrawn')throw missing();
          if(r.requested_digest!==entry.documentDigest)throw conflict();
          await verifiedRequestSource(db,actor.tenantId,r);
          const prior=(await db.query<Event>(`SELECT ${eventFields} FROM hoa_internal_record_events WHERE tenant_id=$1 AND request_id=$2 AND event_id=$3`,[actor.tenantId,r.request_id,entry.eventId])).rows[0];
          if(prior){
            if(prior.actor_id!==actor.userId||prior.expected_version!==entry.expectedVersion||prior.to_state!=='closed'||prior.note!==entry.note||
              prior.response_ref!==entry.responseRef||r.state!=='closed'||r.version!==entry.expectedVersion+1)throw conflict();
            retained.set(r.request_id,prior);
          }else if(r.state!=='working'||r.version!==entry.expectedVersion)throw conflict();
          locked.set(r.request_id,r);
        }
        const receipt=(r:Req,e:Event)=>({requestId:r.request_id,eventId:e.event_id,documentId:r.document_id,documentDigest:r.requested_digest,
          version:e.expected_version+1,closedAt:e.occurred_at});
        if(retained.size||recover){
          if(retained.size!==entries.length)throw conflict();
          const first=retained.get(entries[0].requestId)!;
          if([...retained.values()].some(e=>e.occurred_at.getTime()!==first.occurred_at.getTime()))throw conflict();
          return {created:false,receipts:entries.map(e=>receipt(locked.get(e.requestId)!,retained.get(e.requestId)!))};
        }
        const receipts=[];
        for(const entry of entries){
          const r=locked.get(entry.requestId)!;
          const event=await db.query<Event>(`INSERT INTO hoa_internal_record_events(tenant_id,request_id,event_id,expected_version,to_state,actor_id,note,response_ref)
            VALUES($1,$2,$3,$4,'closed',$5,$6,$7) RETURNING ${eventFields}`,[actor.tenantId,r.request_id,entry.eventId,entry.expectedVersion,actor.userId,entry.note,entry.responseRef]);
          const updated=await db.query<Req>(`UPDATE hoa_internal_record_requests SET state='closed',version=version+1 WHERE tenant_id=$1 AND request_id=$2 AND version=$3 AND state='working' RETURNING ${reqFields}`,[actor.tenantId,r.request_id,entry.expectedVersion]);
          if(updated.rows.length!==1)throw conflict();
          receipts.push(receipt(updated.rows[0],event.rows[0]));
        }
        return {created:true,receipts};
      });
    },
    move(actor:PropertyActor,id:string,key:string,input:{expectedVersion:number;state:Move;note:string;responseRef:string|null}){
      return managed(actor,async db=>{
        const r=await getReq(db,actor.tenantId,id,'write');
        const isOfficer=Boolean(r?.officer_id===actor.userId&&await officer(db,actor.tenantId,actor.userId));
        if(!r||!allowed(r,actor,isOfficer))throw missing();
        // Withdrawal reduces access to the exact request, not its document.
        // Missing or mismatched evidence cannot strand the requester's ability
        // to revoke; all preparation, closure and their replays still recheck it.
        if(input.state==='withdrawn'){
          if(r.requester_id!==actor.userId)throw conflict();
        }else await verifiedRequestSource(db,actor.tenantId,r);
        const existing=await db.query<Event>(`
          SELECT ${eventFields} FROM hoa_internal_record_events WHERE tenant_id=$1 AND request_id=$2 AND event_id=$3
        `,[actor.tenantId,id,key]);
        if(existing.rows[0]){
          const old=existing.rows[0];
          if(old.actor_id!==actor.userId||old.expected_version!==input.expectedVersion||old.to_state!==input.state
            ||old.note!==input.note||old.response_ref!==input.responseRef)throw conflict();
          return {created:false,request:requestView(r),event:eventView(old)};
        }
        if(r.version!==input.expectedVersion)throw conflict();
        const valid=input.state==='withdrawn'?canWithdraw(r,actor):
          isOfficer&&(input.state==='working'?r.state==='open':r.state==='working');
        if(!valid||(input.state==='closed')!==(input.responseRef!==null))throw conflict();
        const event=await db.query<Event>(`
          INSERT INTO hoa_internal_record_events(tenant_id,request_id,event_id,expected_version,to_state,actor_id,note,response_ref)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ${eventFields}
        `,[actor.tenantId,id,key,input.expectedVersion,input.state,actor.userId,input.note,input.responseRef]);
        const updated=await db.query<Req>(`
          UPDATE hoa_internal_record_requests SET state=$3,version=version+1 WHERE tenant_id=$1 AND request_id=$2 RETURNING ${reqFields}
        `,[actor.tenantId,id,input.state]);
        return {created:true,request:requestView(updated.rows[0]),event:eventView(event.rows[0])};
      });
    },
  };
}
