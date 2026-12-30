import {createHash} from 'node:crypto';
import {z} from 'zod';
import type {Pool,PoolClient} from 'pg';
import {isPropertyPortalOnly,propertyModuleSlug} from './property-case-fence.js';
import {resolveTenantModuleAccess} from '../tenant-entitlements.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';

type Query=Pick<PoolClient,'query'>;
type Choice={id:string;label:string};
export const advisoryCancellationReasons=['scope_changed','duplicate','eligibility_concern','superseded'] as const;
type CancellationReason=typeof advisoryCancellationReasons[number];
type Result={suppressed:boolean;counts:Array<{choiceId:string;count:number}>|null;cancelled?:true;cancellationReason?:CancellationReason};
type Poll={poll_id:string;question:string;choices:Choice[];author_id:string|null;opened_at:Date;closed_at:Date|null;result:Result|null};
const fields='poll_id,question,choices,author_id,opened_at,closed_at,result';
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const publicView=(row:Poll)=>({id:row.poll_id,question:row.question,choices:row.choices,openedAt:row.opened_at,closedAt:row.closed_at,
  status:row.closed_at?'closed':'open',result:row.closed_at?row.result:null});
export const pollInput=z.object({question:z.string().trim().min(8).max(300),
  choices:z.array(z.object({id:z.string().uuid().transform(id=>id.toLowerCase()),label:z.string().trim().min(2).max(80)}).strict()).min(2).max(5),
  officerIds:z.array(z.string().uuid().transform(id=>id.toLowerCase())).min(5).max(50)}).strict();
type PollInput=z.infer<typeof pollInput>;
const uniquePoll=(p:PollInput)=>new Set(p.choices.map(c=>c.id)).size===p.choices.length&&
  new Set(p.choices.map(c=>c.label.toLowerCase())).size===p.choices.length&&new Set(p.officerIds).size===p.officerIds.length;
const draftKind='private_hoa_reviewed_advisory_draft_v1';
const returnEvidence=z.object({reason:z.string().trim().min(8).max(500),digest:z.string().regex(/^[a-f0-9]{64}$/),
  reviewerId:z.string().uuid(),fromVersion:z.number().int().positive(),returnedAt:z.string().datetime()}).strict();
export const followUpSource=z.object({pollId:z.string().uuid().transform(id=>id.toLowerCase()),digest:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
type FollowUpSource=z.infer<typeof followUpSource>;
const followUpDigest=(row:Poll)=>createHash('sha256').update(JSON.stringify(['hoa-advisory-follow-up-v1',row.poll_id,row.question,row.choices.map(c=>[c.id,c.label]),row.closed_at?.toISOString()])).digest('hex');
const withdrawalEvidence=z.object({reason:z.string().trim().min(8).max(500),digest:z.string().regex(/^[a-f0-9]{64}$/),fromVersion:z.number().int().positive(),previousStatus:z.enum(['draft','reviewed','returned']),withdrawnAt:z.string().datetime()}).strict();
const storedDraft=pollInput.extend({followUpOf:followUpSource.optional(),reviewerId:z.string().uuid(),approvedDigest:z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  returned:returnEvidence.optional(),withdrawn:withdrawalEvidence.optional()}).strict().refine(uniquePoll);
type DraftData=z.infer<typeof storedDraft>;
const reviewerRecoveryKind='private_hoa_advisory_reviewer_recovery_v1';
type ReviewerRecoveryInput={requestId:string;expectedVersion:number;expectedDigest:string;previousReviewerId:string;replacementReviewerId:string;reason:string};
const reviewerRecoveryReceipt=z.object({draftId:z.string().uuid(),requestId:z.string().uuid(),previousVersion:z.number().int().positive(),previousDigest:z.string().regex(/^[a-f0-9]{64}$/),previousReviewerId:z.string().uuid(),replacementReviewerId:z.string().uuid(),newVersion:z.number().int().positive(),newDigest:z.string().regex(/^[a-f0-9]{64}$/),previousStatus:z.enum(['draft','reviewed']),reason:z.string().min(8).max(500),recordedAt:z.string().datetime()}).strict();
type ReviewerRecoveryReceipt=z.infer<typeof reviewerRecoveryReceipt>;
const recoveryHash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const recoveryKey=(tenant:string,actor:string,id:string,requestId:string)=>{const h=recoveryHash([reviewerRecoveryKind,tenant,actor,id,requestId]);return h.slice(0,8)+'-'+h.slice(8,12)+'-5'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);};
type DraftRow={id:string;created_by_user_id:string;version:number;status:'draft'|'reviewed'|'returned'|'frozen'|'withdrawn';data:DraftData};
const draftDigest=(row:DraftRow)=>createHash('sha256').update(JSON.stringify([draftKind,row.id,row.created_by_user_id,row.data.question,
  row.data.choices.map(c=>[c.id,c.label]),[...row.data.officerIds].sort(),row.data.reviewerId,...(row.data.followUpOf?[row.data.followUpOf.pollId,row.data.followUpOf.digest]:[])])).digest('hex');
const draftView=(row:DraftRow,actor:PropertyActor)=>({id:row.id,version:row.version,status:row.status,question:row.data.question,
  choices:row.data.choices,officerIds:row.data.officerIds,reviewerId:row.data.reviewerId,digest:draftDigest(row),
  canEdit:row.created_by_user_id===actor.userId&&!['frozen','withdrawn'].includes(row.status),canWithdraw:row.created_by_user_id===actor.userId&&!['frozen','withdrawn'].includes(row.status),canReview:row.data.reviewerId===actor.userId&&row.status==='draft',
  canFreeze:row.created_by_user_id===actor.userId&&row.status==='reviewed',...(row.data.followUpOf?{followUpOf:row.data.followUpOf}:{}),...(row.data.returned?{returnReason:row.data.returned.reason}: {}),...(row.data.withdrawn?{withdrawalReason:row.data.withdrawn.reason}: {})});
const MIN_VOTES=5;
const MIN_NONEMPTY_CHOICE=2;

export async function applyPropertyAdvisoryPollSchema(db:Query){
  await db.query(`
    CREATE TABLE IF NOT EXISTS hoa_advisory_polls(
      tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      poll_id uuid NOT NULL,
      question text NOT NULL CHECK(char_length(question) BETWEEN 8 AND 300),
      choices jsonb NOT NULL,
      author_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      opened_at timestamptz NOT NULL DEFAULT now(),
      closed_at timestamptz,
      result jsonb,
      PRIMARY KEY(tenant_id,poll_id),
      CONSTRAINT hoa_advisory_polls_choices CHECK(CASE WHEN jsonb_typeof(choices)='array' THEN jsonb_array_length(choices) BETWEEN 2 AND 5 ELSE false END),
      CONSTRAINT hoa_advisory_polls_closed CHECK((closed_at IS NULL AND result IS NULL) OR
        (closed_at IS NOT NULL AND result IS NOT NULL AND jsonb_typeof(result)='object'))
    );
    CREATE TABLE IF NOT EXISTS hoa_advisory_eligibility(
      tenant_id varchar(36) NOT NULL,
      poll_id uuid NOT NULL,
      officer_key varchar(36) NOT NULL,
      account_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      PRIMARY KEY(tenant_id,poll_id,officer_key),
      CONSTRAINT hoa_advisory_eligibility_valid CHECK(account_id IS NULL OR account_id=officer_key),
      CONSTRAINT hoa_advisory_eligibility_poll_fk FOREIGN KEY(tenant_id,poll_id) REFERENCES hoa_advisory_polls(tenant_id,poll_id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS hoa_advisory_ballots(
      tenant_id varchar(36) NOT NULL,
      poll_id uuid NOT NULL,
      officer_key varchar(36) NOT NULL,
      choice_id uuid NOT NULL,
      PRIMARY KEY(tenant_id,poll_id,officer_key),
      CONSTRAINT hoa_advisory_ballots_eligible_fk FOREIGN KEY(tenant_id,poll_id,officer_key)
        REFERENCES hoa_advisory_eligibility(tenant_id,poll_id,officer_key) ON DELETE CASCADE
    );
  `);
}
export async function verifyPropertyAdvisoryPollSchema(db:Query){
  const result=await db.query<{ready:boolean}>(`
    SELECT NOT EXISTS(
      SELECT 1 FROM (VALUES
        ('hoa_advisory_polls','hoa_advisory_polls_pkey','p',NULL),('hoa_advisory_polls','hoa_advisory_polls_tenant_id_fkey','f','c'),
        ('hoa_advisory_polls','hoa_advisory_polls_author_id_fkey','f','n'),('hoa_advisory_polls','hoa_advisory_polls_choices','c',NULL),
        ('hoa_advisory_polls','hoa_advisory_polls_closed','c',NULL),('hoa_advisory_eligibility','hoa_advisory_eligibility_pkey','p',NULL),
        ('hoa_advisory_eligibility','hoa_advisory_eligibility_valid','c',NULL),('hoa_advisory_eligibility','hoa_advisory_eligibility_poll_fk','f','c'),
        ('hoa_advisory_eligibility','hoa_advisory_eligibility_account_id_fkey','f','n'),('hoa_advisory_ballots','hoa_advisory_ballots_pkey','p',NULL),
        ('hoa_advisory_ballots','hoa_advisory_ballots_eligible_fk','f','c')
      ) AS required(table_name,name,kind,del) LEFT JOIN pg_constraint c ON c.conrelid=to_regclass(required.table_name) AND c.convalidated
        AND c.conname=required.name AND c.contype::text=required.kind AND (required.del IS NULL OR c.confdeltype::text=required.del)
      WHERE c.oid IS NULL
    ) AS ready
  `);
  if(!result.rows[0]?.ready)throw new Error('Database release verification failed: HOA advisory poll schema is incomplete');
}
export function propertyAdvisoryPollService(pool:Pick<Pool,'connect'>){
  async function managed<T>(actor:PropertyActor,op:(db:PoolClient)=>Promise<T>){
    if(!actor.manager)throw noManager();
    const db=await pool.connect();
    try{
      await db.query('BEGIN');
      const auth=await db.query(`
        SELECT 1 FROM tenant_users m JOIN users u ON u.id=m.user_id
        WHERE m.tenant_id=$1 AND m.user_id=$2 AND m.role IN ('owner','admin')
          AND u.status='active' AND u.deleted_at IS NULL FOR SHARE OF m,u
      `,[actor.tenantId,actor.userId]);
      if(auth.rows.length!==1||await isPropertyPortalOnly(db,actor.tenantId,actor.userId))throw noManager();
      const output=await op(db);await db.query('COMMIT');return output;
    }catch(error){await db.query('ROLLBACK');throw error;}
    finally{db.release();}
  }
  async function selected(db:Query,tenant:string,ids:string[]){
    const auth=await db.query(`
      SELECT u.id FROM tenant_users m JOIN users u ON u.id=m.user_id
      WHERE m.tenant_id=$1 AND m.user_id=ANY($2::varchar[]) AND m.role IN ('owner','admin')
        AND u.status='active' AND u.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM hoa_case_portal_principals p WHERE p.tenant_id=$1 AND p.user_id=u.id)
      ORDER BY u.id FOR SHARE OF m,u
    `,[tenant,ids]);
    if(auth.rows.length!==ids.length)return false;
    for(const id of ids){
      const grant=await resolveTenantModuleAccess(id,tenant,propertyModuleSlug,{requireTenantGrants:true});
      if(!grant.hasAccess||(grant.accessLevel!=='user'&&grant.accessLevel!=='manager'))return false;
    }
    return true;
  }
  async function poll(db:Query,tenant:string,id:string,mode:'plain'|'share'|'write'='share'){
    const found=await db.query<Poll>(`
      SELECT ${fields} FROM hoa_advisory_polls WHERE tenant_id=$1 AND poll_id=$2
      ${mode==='share'?'FOR SHARE':mode==='write'?'FOR UPDATE':''}
    `,[tenant,id]);
    return found.rows[0]??null;
  }
  async function eligible(db:Query,tenant:string,id:string,user:string){
    const found=await db.query(`
      SELECT 1 FROM hoa_advisory_eligibility WHERE tenant_id=$1 AND poll_id=$2 AND officer_key=$3 AND account_id=$3
    `,[tenant,id,user]);
    return found.rows.length===1;
  }
  async function ballot(db:Query,tenant:string,id:string,user:string){
    const found=await db.query<{choice_id:string}>(`
      SELECT choice_id FROM hoa_advisory_ballots WHERE tenant_id=$1 AND poll_id=$2 AND officer_key=$3
    `,[tenant,id,user]);
    return found.rows[0]??null;
  }
  async function createOn(db:PoolClient,actor:PropertyActor,id:string,input:PollInput){
        const ids=[...input.officerIds].sort();
        if(ids.length<MIN_VOTES||ids.length>50||new Set(ids).size!==ids.length)throw conflict();
        const exact=async(existing:Poll)=>{
          if(existing.author_id!==actor.userId||existing.question!==input.question||
            JSON.stringify(existing.choices.map(c=>[c.id,c.label]))!==JSON.stringify(input.choices.map(c=>[c.id,c.label])))throw conflict();
          const frozen=await db.query<{officer_key:string}>(`
            SELECT officer_key FROM hoa_advisory_eligibility WHERE tenant_id=$1 AND poll_id=$2 ORDER BY officer_key
          `,[actor.tenantId,id]);
          if(JSON.stringify(frozen.rows.map(e=>e.officer_key))!==JSON.stringify(ids))throw conflict();
          return {created:false,poll:publicView(existing)};
        };
        const prior=await poll(db,actor.tenantId,id,'plain');
        if(prior)return exact(prior);
        if(!(await selected(db,actor.tenantId,ids)))throw conflict();
        const newPoll=await db.query<Poll>(`
          INSERT INTO hoa_advisory_polls(tenant_id,poll_id,question,choices,author_id) VALUES($1,$2,$3,$4::jsonb,$5)
          ON CONFLICT DO NOTHING RETURNING ${fields}
        `,[actor.tenantId,id,input.question,JSON.stringify(input.choices),actor.userId]);
        if(!newPoll.rows[0]){
          const raced=await poll(db,actor.tenantId,id,'plain');
          if(!raced)throw conflict();
          return exact(raced);
        }
        await db.query(`
          INSERT INTO hoa_advisory_eligibility(tenant_id,poll_id,officer_key,account_id)
          SELECT $1,$2,which.id,which.id FROM unnest($3::varchar[]) which(id)
        `,[actor.tenantId,id,ids]);
        return {created:true,poll:publicView(newPoll.rows[0])};
  }
  async function draft(db:Query,tenant:string,id:string,write=false){
    const rows=await db.query<Omit<DraftRow,'data'>&{data:unknown}>(`SELECT id,created_by_user_id,version,status,data FROM module_workflow_items
      WHERE tenant_id=$1 AND id=$2 AND module_slug=$3 AND item_type=$4 AND deleted_at IS NULL ${write?'FOR UPDATE':'FOR SHARE'}`,
      [tenant,id,propertyModuleSlug,draftKind]);
    if(!rows.rows[0])return null;
    const row=rows.rows[0],parsed=storedDraft.safeParse(row.data);
    if(!parsed.success||!['draft','reviewed','returned','frozen','withdrawn'].includes(row.status)||!row.created_by_user_id)throw conflict();
    const priorStatus=row.status==='withdrawn'?parsed.data.withdrawn?.previousStatus:row.status;
    if(!priorStatus||(row.status==='withdrawn')!==Boolean(parsed.data.withdrawn)||(['draft','returned'].includes(priorStatus)?parsed.data.approvedDigest!==null:parsed.data.approvedDigest===null))throw conflict();
    const saved={...row,data:parsed.data};
    if(parsed.data.followUpOf){
      const source=parsed.data.followUpOf,predecessor=await poll(db,tenant,source.pollId);
      if(!predecessor||source.pollId===row.id||predecessor.author_id!==row.created_by_user_id||!predecessor.closed_at||!predecessor.result||predecessor.result.cancelled||
        followUpDigest(predecessor)!==source.digest||parsed.data.choices.some(c=>predecessor.choices.some(old=>old.id===c.id)))throw conflict();
    }
    if(parsed.data.withdrawn&&(parsed.data.withdrawn.fromVersion!==row.version-1||parsed.data.withdrawn.digest!==draftDigest(saved)))throw conflict();
    if(priorStatus==='returned'){
      const r=parsed.data.returned;
      if(!r||r.reviewerId!==parsed.data.reviewerId||r.fromVersion!==row.version-(row.status==='withdrawn'?2:1)||r.digest!==draftDigest(saved))throw conflict();
    }else if(parsed.data.returned)throw conflict();
    return saved;
  }
  async function reviewerRecovery(db:Query,actor:PropertyActor,row:DraftRow,requestId:string){
    const marker=(await db.query<{created_by_user_id:string|null;status:string;version:number;deleted_at:Date|null;data:{receipt?:unknown;prior?:unknown;digest?:string}}>(`SELECT created_by_user_id,status,version,deleted_at,data FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND module_slug=$3 AND item_type=$4 FOR SHARE`,[actor.tenantId,recoveryKey(actor.tenantId,actor.userId,row.id,requestId),propertyModuleSlug,reviewerRecoveryKind])).rows[0];
    if(!marker)return null;const p=reviewerRecoveryReceipt.safeParse(marker.data.receipt),prior=storedDraft.safeParse(marker.data.prior);
    if(!p.success||!prior.success||marker.created_by_user_id!==actor.userId||marker.status!=='recorded'||marker.version!==1||marker.deleted_at||prior.data.returned||prior.data.withdrawn||marker.data.digest!==recoveryHash([p.data,prior.data]))throw conflict();
    const r=p.data,before:DraftRow={id:row.id,created_by_user_id:actor.userId,version:r.previousVersion,status:r.previousStatus,data:prior.data};
    const next:DraftRow={...before,version:r.newVersion,status:'draft',data:{...prior.data,reviewerId:r.replacementReviewerId,approvedDigest:null}};
    if(r.draftId!==row.id||r.requestId!==requestId||r.previousReviewerId!==prior.data.reviewerId||r.replacementReviewerId===r.previousReviewerId||r.replacementReviewerId===actor.userId||r.newVersion!==r.previousVersion+1||row.version<r.newVersion||draftDigest(before)!==r.previousDigest||draftDigest(next)!==r.newDigest||(r.previousStatus==='reviewed'?prior.data.approvedDigest!==r.previousDigest:prior.data.approvedDigest!==null))throw conflict();
    return r;
  }
  async function reviewerRecoveryHistory(db:Query,actor:PropertyActor,row:DraftRow){
    const records=(await db.query<{request_id:string}>(`SELECT data->'receipt'->>'requestId' AS request_id FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND created_by_user_id=$4 AND data->'receipt'->>'draftId'=$5 ORDER BY created_at,id LIMIT 21`,[actor.tenantId,propertyModuleSlug,reviewerRecoveryKind,actor.userId,row.id])).rows;
    if(records.length>20)throw conflict();const retained:ReviewerRecoveryReceipt[]=[];
    for(const entry of records){const receipt=await reviewerRecovery(db,actor,row,entry.request_id);if(!receipt)throw conflict();retained.push(receipt);}
    return retained.sort((a,b)=>a.previousVersion-b.previousVersion);
  }
  async function canReplaceReviewer(db:Query,actor:PropertyActor,row:DraftRow){
    return row.created_by_user_id===actor.userId&&['draft','reviewed'].includes(row.status)&&row.version<1000&&
      !await selected(db,actor.tenantId,[row.data.reviewerId])&&await selected(db,actor.tenantId,[...new Set([actor.userId,...row.data.officerIds])].sort());
  }
  async function lockDraft(db:Query,tenant:string,id:string){
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[draftKind+':'+tenant+':'+id]);
  }
  return{
    async governanceSource(db:PoolClient,actor:PropertyActor,id:string){
      const r=await draft(db,actor.tenantId,id,true);
      if(!r||!['draft','reviewed'].includes(r.status)||![r.created_by_user_id,r.data.reviewerId].includes(actor.userId)||r.created_by_user_id===r.data.reviewerId||!await selected(db,actor.tenantId,[...new Set([r.created_by_user_id,r.data.reviewerId,...r.data.officerIds])]))throw missing();
      return {digest:draftDigest(r),revision:r.version,authorId:r.created_by_user_id,reviewerId:r.data.reviewerId,officerIds:r.data.officerIds};
    },
    access(actor:PropertyActor){return managed(actor,async()=>({enabled:true as const}));},
    overview(actor:PropertyActor){
      return managed(actor,async db=>{
        const polls=await db.query<Poll>(`
          SELECT ${fields} FROM hoa_advisory_polls p WHERE p.tenant_id=$1
            AND (p.author_id=$2 OR EXISTS(SELECT 1 FROM hoa_advisory_eligibility e
              WHERE e.tenant_id=p.tenant_id AND e.poll_id=p.poll_id AND e.account_id=$2))
          ORDER BY opened_at DESC,poll_id LIMIT 100
        `,[actor.tenantId,actor.userId]);
        const candidates=await db.query<{id:string;name:string}>(`
          SELECT u.id,u.name FROM tenant_users m JOIN users u ON u.id=m.user_id
          WHERE m.tenant_id=$1 AND m.role IN ('owner','admin') AND u.deleted_at IS NULL AND u.status='active'
            AND NOT EXISTS(SELECT 1 FROM hoa_case_portal_principals p WHERE p.tenant_id=m.tenant_id AND p.user_id=u.id)
          ORDER BY u.name,u.id LIMIT 100
        `,[actor.tenantId]);
        return {polls:polls.rows.map(row=>({...publicView(row),canFollowUp:row.author_id===actor.userId&&!!row.closed_at&&!!row.result&&!row.result.cancelled})),officers:candidates.rows};
      });
    },
    create(actor:PropertyActor,id:string,input:PollInput){
      if(process.env.OPERATOROS_HOA_GOVERNANCE_POLL_REQUIRED==='1')throw conflict();
      return managed(actor,async db=>{
        await lockDraft(db,actor.tenantId,id);
        if(await draft(db,actor.tenantId,id))throw conflict();
        return createOn(db,actor,id,input);
      });
    },
    drafts(actor:PropertyActor){
      return managed(actor,async db=>{
        const rows=await db.query<{id:string}>(`SELECT id FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2
          AND item_type=$3 AND deleted_at IS NULL AND (created_by_user_id=$4 OR (status<>'withdrawn' AND data->>'reviewerId'=$4)) ORDER BY updated_at DESC,id LIMIT 100`,
          [actor.tenantId,propertyModuleSlug,draftKind,actor.userId]);
        const drafts=[];
        for(const id of rows.rows){const row=await draft(db,actor.tenantId,id.id);if(!row||!(row.created_by_user_id===actor.userId||row.status!=='withdrawn'&&row.data.reviewerId===actor.userId))continue;
          const view=draftView(row,actor),history=row.created_by_user_id===actor.userId?await reviewerRecoveryHistory(db,actor,row):[],canRecover=history.length<20&&await canReplaceReviewer(db,actor,row);
          drafts.push({...view,...(canRecover?{canFreeze:false,canReplaceUnavailable:true}:{}),...(history.length?{reviewerRecoveryHistory:history}:{})});}

        return {drafts};
      });
    },
    followUpSource(actor:PropertyActor,id:string){
      return managed(actor,async db=>{
        const row=await poll(db,actor.tenantId,id);
        if(!row||row.author_id!==actor.userId)throw missing();
        if(!row.closed_at||!row.result||row.result.cancelled)throw conflict();
        return {pollId:row.poll_id,digest:followUpDigest(row),question:row.question,choiceLabels:row.choices.map(c=>c.label),closedAt:row.closed_at};
      });
    },
    replaceUnavailableReviewer(actor:PropertyActor,id:string,input:ReviewerRecoveryInput){
      return managed(actor,async db=>{
        await lockDraft(db,actor.tenantId,id);const row=await draft(db,actor.tenantId,id,true);
        if(!row||row.created_by_user_id!==actor.userId)throw missing();
        const original=await reviewerRecovery(db,actor,row,input.requestId);
        if(original){if(original.previousVersion!==input.expectedVersion||original.previousDigest!==input.expectedDigest||original.previousReviewerId!==input.previousReviewerId||original.replacementReviewerId!==input.replacementReviewerId||original.reason!==input.reason)throw conflict();return {created:false,receipt:original};}
        if((await reviewerRecoveryHistory(db,actor,row)).length>=20||row.version!==input.expectedVersion||draftDigest(row)!==input.expectedDigest||row.data.reviewerId!==input.previousReviewerId||
          input.replacementReviewerId===actor.userId||input.replacementReviewerId===input.previousReviewerId||await poll(db,actor.tenantId,id,'plain')||!await canReplaceReviewer(db,actor,row)||
          !await selected(db,actor.tenantId,[...new Set([...row.data.officerIds,actor.userId,input.replacementReviewerId])].sort()))throw conflict();
        if(row.status!=='draft'&&row.status!=='reviewed'||row.status==='reviewed'&&row.data.approvedDigest!==input.expectedDigest)throw conflict();
        const nextData:DraftData={...row.data,reviewerId:input.replacementReviewerId,approvedDigest:null};
        const receipt:ReviewerRecoveryReceipt={draftId:id,requestId:input.requestId,previousVersion:row.version,previousDigest:input.expectedDigest,previousReviewerId:input.previousReviewerId,replacementReviewerId:input.replacementReviewerId,newVersion:row.version+1,newDigest:draftDigest({...row,data:nextData}),previousStatus:row.status,reason:input.reason,recordedAt:new Date().toISOString()};
        await db.query(`UPDATE module_workflow_items SET data=$3::jsonb,status='draft',version=version+1,updated_at=now() WHERE tenant_id=$1 AND id=$2`,[actor.tenantId,id,JSON.stringify(nextData)]);
        await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data) VALUES($1,$2,$3,$4,$5,'Private unavailable advisory reviewer recovery','recorded',$6::jsonb)`,[recoveryKey(actor.tenantId,actor.userId,id,input.requestId),actor.tenantId,actor.userId,propertyModuleSlug,reviewerRecoveryKind,JSON.stringify({receipt,prior:row.data,digest:recoveryHash([receipt,row.data])})]);
        return {created:true,receipt};
      });
    },
    recoverReviewerReplacement(actor:PropertyActor,id:string,requestId:string){return managed(actor,async db=>{
      const row=await draft(db,actor.tenantId,id);
      if(!row||row.created_by_user_id!==actor.userId)throw missing();
      const receipt=await reviewerRecovery(db,actor,row,requestId);if(!receipt)throw missing();return receipt;
    });},
    saveDraft(actor:PropertyActor,id:string,version:number,input:PollInput&{reviewerId:string;followUpOf?:FollowUpSource}){
      return managed(actor,async db=>{
        if(!uniquePoll(input)||input.reviewerId===actor.userId)throw conflict();
        await lockDraft(db,actor.tenantId,id);
        if(await poll(db,actor.tenantId,id,'plain'))throw conflict();
        const prior=await draft(db,actor.tenantId,id,true);
        if(prior&&prior.created_by_user_id!==actor.userId)throw missing();
        const source=prior?.data.followUpOf??input.followUpOf;
        if(input.followUpOf&&prior&&(!prior.data.followUpOf||input.followUpOf.pollId!==prior.data.followUpOf.pollId||input.followUpOf.digest!==prior.data.followUpOf.digest))throw conflict();
        if(source){
          const predecessor=await poll(db,actor.tenantId,source.pollId);
          if(!predecessor||predecessor.author_id!==actor.userId)throw missing();
          if(source.pollId===id||!predecessor.closed_at||!predecessor.result||predecessor.result.cancelled||followUpDigest(predecessor)!==source.digest||
            input.choices.some(c=>predecessor.choices.some(old=>old.id===c.id)))throw conflict();
        }
        const nextData:DraftData={...(source?{followUpOf:source}:{}),question:input.question,choices:input.choices,officerIds:[...input.officerIds].sort(),reviewerId:input.reviewerId,approvedDigest:null};
        const nextDigest=draftDigest({id,created_by_user_id:actor.userId,version,status:'draft',data:nextData});
        if(prior?.status==='draft'&&prior.version===version+1&&draftDigest(prior)===nextDigest)return draftView(prior,actor);
        if((prior?.version??0)!==version||(prior?.status==='frozen'||prior?.status==='withdrawn'))throw conflict();
        if(prior?.status==='returned'&&draftDigest(prior)===nextDigest)throw conflict();
        if(!await selected(db,actor.tenantId,[...new Set([...input.officerIds,input.reviewerId])].sort()))throw conflict();
        if(prior){
          await db.query(`UPDATE module_workflow_items SET data=$3::jsonb,status='draft',version=version+1,updated_at=now()
            WHERE tenant_id=$1 AND id=$2`,[actor.tenantId,id,JSON.stringify(nextData)]);
        }else{
          const inserted=await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
            VALUES($1,$2,$3,$4,$5,'Private advisory review draft','draft',$6::jsonb) ON CONFLICT(id) DO NOTHING RETURNING id`,
            [id,actor.tenantId,actor.userId,propertyModuleSlug,draftKind,JSON.stringify(nextData)]);
          if(inserted.rowCount!==1)throw conflict();
        }
        const saved=await draft(db,actor.tenantId,id);if(!saved)throw conflict();return draftView(saved,actor);
      });
    },
    reviewDraft(actor:PropertyActor,id:string,version:number,digest:string){
      return managed(actor,async db=>{
        await lockDraft(db,actor.tenantId,id);
        const row=await draft(db,actor.tenantId,id,true);
        if(!row||row.status==='withdrawn'||row.data.reviewerId!==actor.userId||row.created_by_user_id===actor.userId)throw missing();
        if(draftDigest(row)!==digest||!await selected(db,actor.tenantId,[...new Set([...row.data.officerIds,row.created_by_user_id,actor.userId])].sort()))throw conflict();
        if(row.status==='reviewed'&&row.version===version+1&&row.data.approvedDigest===digest)return draftView(row,actor);
        if(row.status!=='draft'||row.version!==version)throw conflict();
        await db.query(`UPDATE module_workflow_items SET data=$3::jsonb,status='reviewed',version=version+1,updated_at=now()
          WHERE tenant_id=$1 AND id=$2`,[actor.tenantId,id,JSON.stringify({...row.data,approvedDigest:digest})]);
        const saved=await draft(db,actor.tenantId,id);if(!saved)throw conflict();return draftView(saved,actor);
      });
    },
    returnDraft(actor:PropertyActor,id:string,version:number,digest:string,reason:string){
      return managed(actor,async db=>{
        await lockDraft(db,actor.tenantId,id);
        const row=await draft(db,actor.tenantId,id,true);
        if(!row||row.status==='withdrawn'||row.data.reviewerId!==actor.userId||row.created_by_user_id===actor.userId)throw missing();
        if(draftDigest(row)!==digest||!await selected(db,actor.tenantId,[row.created_by_user_id,actor.userId].sort()))throw conflict();
        if(row.status==='returned'&&row.version===version+1&&row.data.returned?.reason===reason&&row.data.returned.digest===digest)return draftView(row,actor);
        if(row.status!=='draft'||row.version!==version||await poll(db,actor.tenantId,id,'plain'))throw conflict();
        const returned={reason,digest,reviewerId:actor.userId,fromVersion:version,returnedAt:new Date().toISOString()};
        // Retain the private correction action without copying the proposed roster or ballot content.
        await db.query(`INSERT INTO module_workflow_items(tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
          VALUES($1,$2,$3,'private_hoa_advisory_draft_return_v1','Private advisory draft correction','recorded',$4::jsonb)`,
          [actor.tenantId,actor.userId,propertyModuleSlug,JSON.stringify({draftId:id,authorId:row.created_by_user_id,...returned})]);
        await db.query(`UPDATE module_workflow_items SET data=$3::jsonb,status='returned',version=version+1,updated_at=now()
          WHERE tenant_id=$1 AND id=$2`,[actor.tenantId,id,JSON.stringify({...row.data,returned})]);
        const saved=await draft(db,actor.tenantId,id);if(!saved)throw conflict();return draftView(saved,actor);
      });
    },
    withdrawDraft(actor:PropertyActor,id:string,version:number,digest:string,reason:string){
      return managed(actor,async db=>{
        await lockDraft(db,actor.tenantId,id);
        const row=await draft(db,actor.tenantId,id,true);
        if(!row||row.created_by_user_id!==actor.userId)throw missing();
        if(draftDigest(row)!==digest||await poll(db,actor.tenantId,id,'plain'))throw conflict();
        if(row.status==='withdrawn'&&row.version===version+1&&row.data.withdrawn?.reason===reason&&row.data.withdrawn.digest===digest)return draftView(row,actor);
        if(row.status==='withdrawn'||row.status==='frozen'||row.version!==version)throw conflict();
        const withdrawn={reason,digest,fromVersion:version,previousStatus:row.status,withdrawnAt:new Date().toISOString()};
        await db.query(`UPDATE module_workflow_items SET data=$3::jsonb,status='withdrawn',version=version+1,updated_at=now() WHERE tenant_id=$1 AND id=$2`,[actor.tenantId,id,JSON.stringify({...row.data,withdrawn})]);
        const saved=await draft(db,actor.tenantId,id);if(!saved)throw conflict();return draftView(saved,actor);
      });
    },
    freezeDraft(actor:PropertyActor,id:string,version:number,digest:string){
      return managed(actor,async db=>{
        await lockDraft(db,actor.tenantId,id);
        const row=await draft(db,actor.tenantId,id,true);
        if(!row||row.created_by_user_id!==actor.userId)throw missing();
        if(draftDigest(row)!==digest||row.data.approvedDigest!==digest)throw conflict();
        if(row.status==='frozen'&&row.version===version+1){
          const retained=await poll(db,actor.tenantId,id);
          if(!retained)throw conflict();
          const confirmed=await createOn(db,actor,id,row.data);return {draft:draftView(row,actor),poll:confirmed.poll};
        }
        if(row.status!=='reviewed'||row.version!==version||!await selected(db,actor.tenantId,
          [...new Set([...row.data.officerIds,row.data.reviewerId,actor.userId])].sort()))throw conflict();
        if(process.env.OPERATOROS_HOA_GOVERNANCE_POLL_REQUIRED==='1'){
          const {propertyGovernanceReview}=await import('./property-governance-review.js');
          await propertyGovernanceReview(pool).assertAdvisory(db,actor,id,digest,version);
        }
        const result=await createOn(db,actor,id,row.data);
        if(!result.created)throw conflict();
        await db.query(`UPDATE module_workflow_items SET status='frozen',version=version+1,updated_at=now()
          WHERE tenant_id=$1 AND id=$2`,[actor.tenantId,id]);
        const saved=await draft(db,actor.tenantId,id);if(!saved)throw conflict();
        return {draft:draftView(saved,actor),poll:result.poll};
      });
    },
    read(actor:PropertyActor,id:string){
      return managed(actor,async db=>{
        const row=await poll(db,actor.tenantId,id);
        if(!row)throw missing();
        const canParticipate=await eligible(db,actor.tenantId,id,actor.userId),isAuthor=row.author_id===actor.userId;
        if(!isAuthor&&!canParticipate)throw missing();
        const submitted=Boolean(canParticipate&&await ballot(db,actor.tenantId,id,actor.userId));
        return {poll:publicView(row),submitted,canVote:canParticipate&&!row.closed_at&&!submitted,canClose:isAuthor&&!row.closed_at};
      });
    },
    vote(actor:PropertyActor,id:string,choiceId:string){
      return managed(actor,async db=>{
        const row=await poll(db,actor.tenantId,id);
        if(!row||!await eligible(db,actor.tenantId,id,actor.userId))throw missing();
        const before=await ballot(db,actor.tenantId,id,actor.userId);
        if(before){
          if(before.choice_id!==choiceId)throw conflict();
          return {created:false,receipt:{pollId:id,submitted:true}};
        }
        if(row.closed_at||!row.choices.some(choice=>choice.id===choiceId))throw conflict();
        const result=await db.query(`
          INSERT INTO hoa_advisory_ballots(tenant_id,poll_id,officer_key,choice_id) VALUES($1,$2,$3,$4)
          ON CONFLICT DO NOTHING RETURNING poll_id
        `,[actor.tenantId,id,actor.userId,choiceId]);
        if(!result.rows.length&&(await ballot(db,actor.tenantId,id,actor.userId))?.choice_id!==choiceId)throw conflict();
        return {created:result.rows.length===1,receipt:{pollId:id,submitted:true}};
      });
    },
    cancel(actor:PropertyActor,id:string,expectedDigest:string,reason:CancellationReason){
      return managed(actor,async db=>{
        const row=await poll(db,actor.tenantId,id,'write');if(!row||row.author_id!==actor.userId)throw missing();
        const exact=createHash('sha256').update(JSON.stringify(['hoa-advisory-cancel-v1',row.poll_id,row.question,row.choices.map(c=>[c.id,c.label])])).digest('hex');
        if(exact!==expectedDigest||!advisoryCancellationReasons.includes(reason))throw conflict();
        if(row.closed_at){if(row.result?.cancelled!==true||row.result.cancellationReason!==reason||row.result.suppressed!==true||row.result.counts!==null)throw conflict();return publicView(row);}
        // This deliberately never reads ballots. Closure without tally preserves the frozen roster and original submissions.
        const result:Result={suppressed:true,counts:null,cancelled:true,cancellationReason:reason};
        const closed=await db.query<Poll>(`UPDATE hoa_advisory_polls SET closed_at=now(),result=$3::jsonb WHERE tenant_id=$1 AND poll_id=$2 RETURNING ${fields}`,[actor.tenantId,id,JSON.stringify(result)]);
        return publicView(closed.rows[0]);
      });
    },
    close(actor:PropertyActor,id:string){
      return managed(actor,async db=>{
        const row=await poll(db,actor.tenantId,id,'write');
        if(!row||row.author_id!==actor.userId)throw missing();
        if(row.closed_at){if(row.result?.cancelled)throw conflict();return publicView(row);}
        const count=await db.query<{choice_id:string;votes:number}>(`
          SELECT choice_id,count(*)::int AS votes FROM hoa_advisory_ballots WHERE tenant_id=$1 AND poll_id=$2 GROUP BY choice_id
        `,[actor.tenantId,id]);
        const counts=row.choices.map(choice=>({choiceId:choice.id,count:count.rows.find(r=>r.choice_id===choice.id)?.votes??0}));
        const suppressed=count.rows.some(c=>!row.choices.some(choice=>choice.id===c.choice_id))||
          counts.reduce((n,r)=>n+r.count,0)<MIN_VOTES||counts.some(r=>r.count>0&&r.count<MIN_NONEMPTY_CHOICE);
        const result:Result={suppressed,counts:suppressed?null:counts};
        const closed=await db.query<Poll>(`
          UPDATE hoa_advisory_polls SET closed_at=now(),result=$3::jsonb WHERE tenant_id=$1 AND poll_id=$2 RETURNING ${fields}
        `,[actor.tenantId,id,JSON.stringify(result)]);
        return publicView(closed.rows[0]);
      });
    },
  };
}
