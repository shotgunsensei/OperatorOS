import {createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {isPropertyPortalOnly} from './property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';
import {boardCompletionRows,boardCompletionState} from './property-board-action-evidence.js';

type Query=Pick<PoolClient,'query'>;
type AgendaItem={id:string;topic:string;minutes:string|null;decision:'none'|'recorded'|'deferred';action:{ownerId:string;description:string;dueOn:string}|null};
type Draft={meetingOn:string;title:string;expectedRevision:number|null;correctionReason:string|null;items:AgendaItem[]};
type Meeting={meeting_id:string;meeting_on:string;title:string};
type Revision={draft_id:string;revision:number;expected_revision:number|null;items:AgendaItem[];
  correction_reason:string|null;supersedes_revision:number|null;author_id:string|null;signed_by:string|null;signed_at:Date|null;created_at:Date};
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const ordered=(items:AgendaItem[])=>items.map(item=>[item.id,item.topic,item.minutes,item.decision,
  item.action?[item.action.ownerId,item.action.description,item.action.dueOn]:null]);
const digest=(m:Meeting,r:Revision)=>createHash('sha256').update(JSON.stringify([m.meeting_id,m.meeting_on,m.title,
  r.revision,r.supersedes_revision,r.correction_reason,ordered(r.items)])).digest('hex');
const view=(m:Meeting,r:Revision)=>({meetingId:m.meeting_id,meetingOn:m.meeting_on,title:m.title,draftId:r.draft_id,revision:r.revision,
  items:r.items,correctionReason:r.correction_reason,supersedesRevision:r.supersedes_revision,digest:digest(m,r),signedAt:r.signed_at,
  createdAt:r.created_at});
const fields='draft_id,revision,expected_revision,items,correction_reason,supersedes_revision,author_id,signed_by,signed_at,created_at';

export async function applyPropertyBoardMinutesSchema(db:Query){
  await db.query(`
    CREATE TABLE IF NOT EXISTS hoa_board_meetings(
      tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      meeting_id uuid NOT NULL,
      meeting_on date NOT NULL,
      title text NOT NULL,
      PRIMARY KEY(tenant_id,meeting_id),
      CONSTRAINT hoa_board_meeting_date CHECK(meeting_on BETWEEN DATE '2000-01-01' AND DATE '2099-12-31'),
      CONSTRAINT hoa_board_meeting_title CHECK(char_length(title) BETWEEN 4 AND 120)
    );
    CREATE TABLE IF NOT EXISTS hoa_board_minute_revisions(
      tenant_id varchar(36) NOT NULL,
      meeting_id uuid NOT NULL,
      revision integer NOT NULL,
      draft_id uuid NOT NULL,
      expected_revision integer,
      items jsonb NOT NULL,
      correction_reason text,
      supersedes_revision integer,
      author_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      signed_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      signed_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(tenant_id,meeting_id,revision),
      CONSTRAINT hoa_board_revision_draft_key UNIQUE(tenant_id,meeting_id,draft_id),
      CONSTRAINT hoa_board_revision_meeting_fk FOREIGN KEY(tenant_id,meeting_id)
        REFERENCES hoa_board_meetings(tenant_id,meeting_id) ON DELETE CASCADE,
      CONSTRAINT hoa_board_revision_supersedes_fk FOREIGN KEY(tenant_id,meeting_id,supersedes_revision)
        REFERENCES hoa_board_minute_revisions(tenant_id,meeting_id,revision),
      CONSTRAINT hoa_board_revision_advance CHECK((revision=1 AND expected_revision IS NULL) OR
        (revision>1 AND expected_revision IS NOT NULL AND expected_revision=revision-1)),
      CONSTRAINT hoa_board_revision_items CHECK(CASE WHEN jsonb_typeof(items)='array' THEN jsonb_array_length(items) BETWEEN 1 AND 20 ELSE false END),
      CONSTRAINT hoa_board_revision_correction CHECK((supersedes_revision IS NULL AND correction_reason IS NULL) OR
        (supersedes_revision IS NOT NULL AND supersedes_revision<revision AND correction_reason IS NOT NULL
          AND char_length(correction_reason) BETWEEN 8 AND 300)),
      CONSTRAINT hoa_board_revision_signer CHECK((signed_at IS NOT NULL OR signed_by IS NULL) AND
        (author_id IS NULL OR signed_by IS NULL OR author_id IS DISTINCT FROM signed_by))
    );
  `);
}
export async function verifyPropertyBoardMinutesSchema(db:Query){
  const result=await db.query<{ready:boolean}>(`
    SELECT NOT EXISTS (
      SELECT 1 FROM (VALUES
        ('hoa_board_meetings','hoa_board_meetings_pkey','p',NULL),
        ('hoa_board_meetings','hoa_board_meetings_tenant_id_fkey','f','c'),
        ('hoa_board_meetings','hoa_board_meeting_date','c',NULL),('hoa_board_meetings','hoa_board_meeting_title','c',NULL),
        ('hoa_board_minute_revisions','hoa_board_minute_revisions_pkey','p',NULL),
        ('hoa_board_minute_revisions','hoa_board_revision_draft_key','u',NULL),
        ('hoa_board_minute_revisions','hoa_board_revision_meeting_fk','f','c'),
        ('hoa_board_minute_revisions','hoa_board_revision_supersedes_fk','f','a'),
        ('hoa_board_minute_revisions','hoa_board_minute_revisions_author_id_fkey','f','n'),
        ('hoa_board_minute_revisions','hoa_board_minute_revisions_signed_by_fkey','f','n'),
        ('hoa_board_minute_revisions','hoa_board_revision_advance','c',NULL),
        ('hoa_board_minute_revisions','hoa_board_revision_items','c',NULL),
        ('hoa_board_minute_revisions','hoa_board_revision_correction','c',NULL),
        ('hoa_board_minute_revisions','hoa_board_revision_signer','c',NULL)
      ) AS required(table_name,name,kind,del)
      LEFT JOIN pg_constraint c ON c.conrelid=to_regclass(required.table_name) AND c.convalidated
        AND c.conname=required.name AND c.contype::text=required.kind AND (required.del IS NULL OR c.confdeltype::text=required.del)
      WHERE c.oid IS NULL
    ) AS ready
  `);
  if(!result.rows[0]?.ready)throw new Error('Database release verification failed: HOA board minutes schema is incomplete');
}

export function propertyBoardMinutesService(pool:Pick<Pool,'connect'>){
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
  async function meeting(db:Query,tenant:string,id:string,write=false){
    const result=await db.query<Meeting>(`
      SELECT meeting_id,meeting_on::text,title FROM hoa_board_meetings WHERE tenant_id=$1 AND meeting_id=$2
      ${write?'FOR UPDATE':'FOR SHARE'}
    `,[tenant,id]);
    if(!result.rows[0])throw missing();
    return result.rows[0];
  }
  async function latest(db:Query,tenant:string,id:string){
    const result=await db.query<Revision>(`
      SELECT ${fields} FROM hoa_board_minute_revisions WHERE tenant_id=$1 AND meeting_id=$2 ORDER BY revision DESC LIMIT 1
    `,[tenant,id]);
    return result.rows[0]??null;
  }
  async function eligible(db:Query,tenant:string,items:AgendaItem[]){
    const owners=[...new Set(items.flatMap(item=>item.action?[item.action.ownerId]:[]))].sort();
    if(!owners.length)return;
    const roles=await db.query(`
      SELECT u.id FROM tenant_users m JOIN users u ON u.id=m.user_id
      WHERE m.tenant_id=$1 AND u.id=ANY($2::varchar[]) AND m.role IN ('owner','admin')
        AND u.deleted_at IS NULL AND u.status='active'
        AND NOT EXISTS(SELECT 1 FROM hoa_case_portal_principals p WHERE p.tenant_id=m.tenant_id AND p.user_id=u.id)
      ORDER BY u.id FOR SHARE OF m,u
    `,[tenant,owners]);
    if(roles.rows.length!==owners.length)throw conflict();
  }
  return{
    async governanceSource(db:PoolClient,actor:PropertyActor,id:string){
      const m=await meeting(db,actor.tenantId,id,true),r=await latest(db,actor.tenantId,id);
      if(!r||!r.signed_at||!r.author_id||!r.signed_by||r.author_id===r.signed_by)throw missing();
      await eligible(db,actor.tenantId,r.items);
      return {digest:digest(m,r),revision:r.revision,authorId:r.author_id,reviewerId:r.signed_by,items:r.items.filter(i=>i.action&&i.decision==='recorded').map(i=>({id:i.id,ownerId:i.action!.ownerId}))};
    },
    options(actor:PropertyActor){
      return managed(actor,async db=>{
        const result=await db.query<{id:string;name:string}>(`
          SELECT u.id,u.name FROM tenant_users m JOIN users u ON u.id=m.user_id
          WHERE m.tenant_id=$1 AND m.role IN ('owner','admin') AND u.deleted_at IS NULL AND u.status='active'
            AND NOT EXISTS(SELECT 1 FROM hoa_case_portal_principals p WHERE p.tenant_id=m.tenant_id AND p.user_id=u.id)
          ORDER BY u.name,u.id LIMIT 100
        `,[actor.tenantId]);
        return {owners:result.rows};
      });
    },
    maintenanceAgenda(actor:PropertyActor,selected?:{workId:string;workVersion:number;unitId:string;unitVersion:number}[]){
      return managed(actor,async db=>{
        if(selected&&new Set(selected.map(x=>x.workId)).size!==selected.length)throw conflict();
        const result=await db.query<{work_id:string;work_version:number;unit_id:string;unit_version:number;title:string;unit_code:string;status:string;due_date:string}>(`
          SELECT w.id AS work_id,w.version AS work_version,u.id AS unit_id,u.version AS unit_version,w.title,u.data->>'unitCode' AS unit_code,w.status,w.data->>'dueDate' AS due_date
          FROM module_workflow_items w JOIN module_workflow_items u ON u.tenant_id=w.tenant_id AND u.id=w.data->>'unitId'
          WHERE w.tenant_id=$1 AND w.module_slug='hoa-property-management' AND u.module_slug=w.module_slug
            AND w.item_type='industry_v1:maintenance' AND u.item_type='industry_v1:unit'
            AND w.deleted_at IS NULL AND u.deleted_at IS NULL AND u.status='active'
            AND w.status IN ('reported','assigned','scheduled','awaiting_acceptance')
            AND ($2::varchar[] IS NULL OR w.id=ANY($2::varchar[]))
          ORDER BY w.data->>'dueDate',w.id LIMIT 51 FOR SHARE OF w,u
        `,[actor.tenantId,selected?selected.map(x=>x.workId):null]);
        if(selected&&(selected.length!==result.rows.length||selected.some(x=>!result.rows.some(r=>r.work_id===x.workId&&r.work_version===x.workVersion&&r.unit_id===x.unitId&&r.unit_version===x.unitVersion))))throw conflict();
        return {tenantId:actor.tenantId,more:result.rows.length>50,works:result.rows.slice(0,50).map(r=>({workId:r.work_id,workVersion:r.work_version,unitId:r.unit_id,unitVersion:r.unit_version,title:r.title,unitCode:r.unit_code,status:r.status,dueDate:r.due_date,
          // A neutral discussion topic, never a copied resolution, board decision,
          // resident statement, prior owner or result. No actual minutes yet.
          topic:('Maintenance review: '+r.unit_code+' · reference '+r.work_id+' v'+r.work_version).slice(0,150)}))};
      });
    },
    list(actor:PropertyActor){
      return managed(actor,async db=>{
        const result=await db.query<Meeting>(`
          SELECT meeting_id,meeting_on::text,title FROM hoa_board_meetings WHERE tenant_id=$1
          ORDER BY meeting_on DESC,meeting_id LIMIT 100
        `,[actor.tenantId]);
        return {meetings:result.rows.map(row=>({id:row.meeting_id,meetingOn:row.meeting_on,title:row.title}))};
      });
    },
    read(actor:PropertyActor,id:string){
      return managed(actor,async db=>{
        const m=await meeting(db,actor.tenantId,id);
        const result=await db.query<Revision>(`
          SELECT ${fields} FROM hoa_board_minute_revisions WHERE tenant_id=$1 AND meeting_id=$2 ORDER BY revision DESC LIMIT 100
        `,[actor.tenantId,id]);
        if(!result.rows[0])throw missing();
        const head=result.rows[0];
        return {current:view(m,head),history:result.rows.map(row=>({
          id:row.draft_id,revision:row.revision,signedAt:row.signed_at,createdAt:row.created_at,supersedesRevision:row.supersedes_revision,
        })),canSign:!head.signed_at&&head.author_id!==null&&head.author_id!==actor.userId};
      });
    },
    readVersion(actor:PropertyActor,id:string,revision:number){
      return managed(actor,async db=>{
        const m=await meeting(db,actor.tenantId,id);
        const result=await db.query<Revision>(`
          SELECT ${fields} FROM hoa_board_minute_revisions WHERE tenant_id=$1 AND meeting_id=$2 AND revision=$3
        `,[actor.tenantId,id,revision]);
        if(!result.rows[0])throw missing();
        return view(m,result.rows[0]);
      });
    },
    closeBundle(actor:PropertyActor,id:string,revision:number,expectedDigest:string){
      return managed(actor,async db=>{
        const m=await meeting(db,actor.tenantId,id);
        const row=(await db.query<Revision>(`SELECT ${fields} FROM hoa_board_minute_revisions
          WHERE tenant_id=$1 AND meeting_id=$2 AND revision=$3`,[actor.tenantId,id,revision])).rows[0];
        if(!row||!row.signed_at)throw missing();
        const seal=digest(m,row);
        if(seal!==expectedDigest)throw conflict();
        const latestSigned=(await db.query<{revision:number}>(`
          SELECT revision FROM hoa_board_minute_revisions WHERE tenant_id=$1 AND meeting_id=$2 AND signed_at IS NOT NULL
          ORDER BY revision DESC LIMIT 1`,[actor.tenantId,id])).rows[0];
        // A single SELECT provides one consistent point-in-time reading of the follow-through projection.
        const follow=(await db.query<{follow_id:string;item_id:string;source_digest:string;due_on:string;officer_id:string|null;ack:string|null;ack_at:Date|null}>(`
          SELECT follow_id,item_id,source_digest,due_on::text,officer_id,ack,ack_at
          FROM hoa_board_followthrough WHERE tenant_id=$1 AND meeting_id=$2 AND source_revision=$3
          ORDER BY item_id LIMIT 21
        `,[actor.tenantId,id,revision])).rows;
        if(follow.length>20||follow.some(f=>!row.items.some(i=>i.id===f.item_id&&i.action)))throw conflict();
        const completion=await boardCompletionRows(db,actor.tenantId,follow.map(item=>item.follow_id));
        const items=row.items.map((item,index)=>{
          const basic={ordinal:index+1,decision:item.decision};
          if(!item.action)return {...basic,followthrough:'no-signed-action' as const};
          const actual=follow.find(n=>n.item_id===item.id);
          if(!actual)return {...basic,followthrough:'not-routed' as const,dueOn:item.action.dueOn};
          const pinned=createHash('sha256').update(JSON.stringify([m.meeting_id,revision,row.signed_at!.toISOString(),
            item.id,item.topic,item.decision,item.action.ownerId,item.action.description,item.action.dueOn])).digest('hex');
          if(pinned!==actual.source_digest)return {...basic,followthrough:'source-unverified' as const,dueOn:item.action.dueOn};
          const evidence=boardCompletionState(actor.tenantId,actual,completion);
          const followthrough=evidence.proof?.status==='internally-reviewed'?'internally-reviewed-completion' as const:
            evidence.proof?.status==='submitted'?'internal-completion-review-pending' as const:
              evidence.proof?.status==='returned'?'acknowledged-not-verified-complete' as const:
            evidence.stored?'source-unverified' as const:
            actual.ack_at?'acknowledged-not-verified-complete' as const:'routed-unacknowledged' as const;
          return {...basic,followthrough,dueOn:actual.due_on,receiptId:actual.follow_id,acknowledgedAt:actual.ack_at};
        });
        const signedStatus=latestSigned?.revision===revision?'current-signed-version':'historical-signed-version';
        const fingerprint=createHash('sha256').update(JSON.stringify(['hoa-board-close-bundle-v1',seal,signedStatus,items])).digest('hex');
        return {revision,meetingOn:m.meeting_on,signedAt:row.signed_at,sourceDigest:seal,bundleFingerprint:fingerprint,signedStatus,items,
          internalAuditOnly:true as const,noCompletionOrLegalCertification:true as const};
      });
    },
    save(actor:PropertyActor,id:string,draftId:string,input:Draft){
      return managed(actor,async db=>{
        if(input.expectedRevision===null){
          await db.query(`
            INSERT INTO hoa_board_meetings(tenant_id,meeting_id,meeting_on,title)
            VALUES($1,$2,$3::date,$4) ON CONFLICT(tenant_id,meeting_id) DO NOTHING
          `,[actor.tenantId,id,input.meetingOn,input.title]);
        }
        const m=await meeting(db,actor.tenantId,id,true);
        if(m.title!==input.title||m.meeting_on!==input.meetingOn)throw conflict();
        const exact=await db.query<Revision>(`
          SELECT ${fields} FROM hoa_board_minute_revisions WHERE tenant_id=$1 AND meeting_id=$2 AND draft_id=$3
        `,[actor.tenantId,id,draftId]);
        if(exact.rows[0]){
          const row=exact.rows[0];
          if(row.expected_revision!==input.expectedRevision||row.correction_reason!==input.correctionReason||
            JSON.stringify(ordered(row.items))!==JSON.stringify(ordered(input.items)))throw conflict();
          return {created:false,revision:view(m,row)};
        }
        const head=await latest(db,actor.tenantId,id);
        if((head?.revision??null)!==input.expectedRevision)throw conflict();
        const supersedes=head?.signed_at?head.revision:head?.supersedes_revision??null;
        if((supersedes===null)!==(input.correctionReason===null))throw conflict();
        if(input.items.some(item=>item.action&&item.action.dueOn<input.meetingOn))throw conflict();
        await eligible(db,actor.tenantId,input.items);
        const result=await db.query<Revision>(`
          INSERT INTO hoa_board_minute_revisions(tenant_id,meeting_id,revision,draft_id,expected_revision,items,correction_reason,supersedes_revision,author_id)
          VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9) RETURNING ${fields}
        `,[actor.tenantId,id,(head?.revision??0)+1,draftId,input.expectedRevision,JSON.stringify(input.items),
          input.correctionReason,supersedes,actor.userId]);
        return {created:true,revision:view(m,result.rows[0])};
      });
    },
    sign(actor:PropertyActor,id:string,revision:number,snapshotDigest:string){
      return managed(actor,async db=>{
        const m=await meeting(db,actor.tenantId,id,true);
        const head=await latest(db,actor.tenantId,id);
        if(!head||head.revision!==revision||digest(m,head)!==snapshotDigest)throw conflict();
        if(head.signed_at)return view(m,head);
        if(!head.author_id||head.author_id===actor.userId||head.items.some(item=>!item.minutes))throw conflict();
        await eligible(db,actor.tenantId,head.items);
        const result=await db.query<Revision>(`
          UPDATE hoa_board_minute_revisions SET signed_at=now(),signed_by=$4
          WHERE tenant_id=$1 AND meeting_id=$2 AND revision=$3 RETURNING ${fields}
        `,[actor.tenantId,id,revision,actor.userId]);
        return view(m,result.rows[0]);
      });
    },
  };
}
