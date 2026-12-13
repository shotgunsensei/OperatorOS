import type {Pool,PoolClient} from 'pg';
import {isPropertyPortalOnly,propertyModuleSlug} from './property-case-fence.js';
import {resolveTenantModuleAccess} from '../tenant-entitlements.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';

type Query=Pick<PoolClient,'query'>;
type Choice={id:string;label:string};
type Result={suppressed:boolean;counts:Array<{choiceId:string;count:number}>|null};
type Poll={poll_id:string;question:string;choices:Choice[];author_id:string|null;opened_at:Date;closed_at:Date|null;result:Result|null};
const fields='poll_id,question,choices,author_id,opened_at,closed_at,result';
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const publicView=(row:Poll)=>({id:row.poll_id,question:row.question,choices:row.choices,openedAt:row.opened_at,closedAt:row.closed_at,
  status:row.closed_at?'closed':'open',result:row.closed_at?row.result:null});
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
  return{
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
        return {polls:polls.rows.map(publicView),officers:candidates.rows};
      });
    },
    create(actor:PropertyActor,id:string,input:{question:string;choices:Choice[];officerIds:string[]}){
      return managed(actor,async db=>{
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
    close(actor:PropertyActor,id:string){
      return managed(actor,async db=>{
        const row=await poll(db,actor.tenantId,id,'write');
        if(!row||row.author_id!==actor.userId)throw missing();
        if(row.closed_at)return publicView(row);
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
