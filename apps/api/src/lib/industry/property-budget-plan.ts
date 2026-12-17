import {createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {isPropertyPortalOnly} from './property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';

type Query=Pick<PoolClient,'query'>;
type Fund='operating'|'reserve';
type Direction='planned_inflow'|'planned_use';
type Item={id:string;fund:Fund;direction:Direction;category:string;cents:number;assumption:string|null};
type Plan={plan_id:string;title:string;starts_on:string;ends_on:string;author_id:string|null};
type Revision={draft_id:string;revision:number;expected_revision:number|null;items:Item[];revision_reason:string|null;supersedes_revision:number|null;
  author_id:string|null;approved_by:string|null;approved_at:Date|null;approval_hash:string|null};
type Draft={title:string;startsOn:string;endsOn:string;expectedRevision:number|null;revisionReason:string|null;items:Item[]};
const fields='draft_id,revision,expected_revision,items,revision_reason,supersedes_revision,author_id,approved_by,approved_at,approval_hash';
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const hash=(values:unknown[])=>createHash('sha256').update(JSON.stringify(values)).digest('hex');
const serialized=(items:Item[])=>items.map(item=>[item.id,item.fund,item.direction,item.category,item.cents,item.assumption]);
const digest=(p:Plan,r:Revision)=>hash([p.plan_id,p.title,p.starts_on,p.ends_on,r.draft_id,r.revision,r.revision_reason,r.supersedes_revision,serialized(r.items)]);
function planned(items:Item[]){
  const totals={operating:{plannedInflowCents:0,plannedUseCents:0},reserve:{plannedInflowCents:0,plannedUseCents:0}};
  for(const item of items)totals[item.fund][item.direction==='planned_inflow'?'plannedInflowCents':'plannedUseCents']+=item.cents;
  return totals;
}
const planView=(p:Plan)=>({id:p.plan_id,title:p.title,startsOn:p.starts_on,endsOn:p.ends_on});
const view=(p:Plan,r:Revision)=>({...planView(p),revision:r.revision,draftId:r.draft_id,items:r.items,planned:planned(r.items),
  revisionReason:r.revision_reason,supersedesRevision:r.supersedes_revision,digest:digest(p,r),approvedAt:r.approved_at,approvalHash:r.approval_hash});

export async function applyPropertyBudgetPlanSchema(db:Query){
  await db.query(`
    CREATE TABLE IF NOT EXISTS hoa_governance_budget_plans(
      tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      plan_id uuid NOT NULL,
      title text NOT NULL CHECK(char_length(title) BETWEEN 4 AND 120),
      starts_on date NOT NULL,
      ends_on date NOT NULL,
      author_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      PRIMARY KEY(tenant_id,plan_id),
      CONSTRAINT hoa_budget_plan_period CHECK(starts_on>=DATE '2000-01-01' AND ends_on<=DATE '2099-12-31'
        AND ends_on>=starts_on AND ends_on<=starts_on+370)
    );
    CREATE TABLE IF NOT EXISTS hoa_governance_budget_revisions(
      tenant_id varchar(36) NOT NULL,
      plan_id uuid NOT NULL,
      revision integer NOT NULL,
      draft_id uuid NOT NULL,
      expected_revision integer,
      items jsonb NOT NULL,
      revision_reason text,
      supersedes_revision integer,
      author_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      approved_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      approved_at timestamptz,
      approval_hash varchar(64),
      PRIMARY KEY(tenant_id,plan_id,revision),
      CONSTRAINT hoa_budget_draft_once UNIQUE(tenant_id,plan_id,draft_id),
      CONSTRAINT hoa_budget_draft_plan_fk FOREIGN KEY(tenant_id,plan_id) REFERENCES hoa_governance_budget_plans(tenant_id,plan_id) ON DELETE CASCADE,
      CONSTRAINT hoa_budget_supersedes_fk FOREIGN KEY(tenant_id,plan_id,supersedes_revision)
        REFERENCES hoa_governance_budget_revisions(tenant_id,plan_id,revision),
      CONSTRAINT hoa_budget_revisions_advance CHECK((revision=1 AND expected_revision IS NULL AND revision_reason IS NULL) OR
        (revision>1 AND expected_revision IS NOT NULL AND expected_revision=revision-1 AND revision_reason IS NOT NULL
          AND char_length(revision_reason) BETWEEN 8 AND 300)),
      CONSTRAINT hoa_budget_revisions_items CHECK(CASE WHEN jsonb_typeof(items)='array' THEN jsonb_array_length(items) BETWEEN 2 AND 40 ELSE false END),
      CONSTRAINT hoa_budget_revisions_prior CHECK(supersedes_revision IS NULL OR supersedes_revision<revision),
      CONSTRAINT hoa_budget_approval_state CHECK((approved_at IS NULL AND approved_by IS NULL AND approval_hash IS NULL) OR
        (approved_at IS NOT NULL AND approval_hash IS NOT NULL AND approval_hash ~ '^[a-f0-9]{64}$'
           AND (author_id IS NULL OR approved_by IS NULL OR approved_by<>author_id)))
    );
  `);
}
export async function verifyPropertyBudgetPlanSchema(db:Query){
  const result=await db.query<{ready:boolean}>(`
    SELECT NOT EXISTS(
      SELECT 1 FROM (VALUES ('hoa_governance_budget_plans','hoa_governance_budget_plans_pkey','p',NULL),
        ('hoa_governance_budget_plans','hoa_governance_budget_plans_tenant_id_fkey','f','c'),
        ('hoa_governance_budget_plans','hoa_governance_budget_plans_author_id_fkey','f','n'),('hoa_governance_budget_plans','hoa_budget_plan_period','c',NULL),
        ('hoa_governance_budget_revisions','hoa_governance_budget_revisions_pkey','p',NULL),('hoa_governance_budget_revisions','hoa_budget_draft_once','u',NULL),
        ('hoa_governance_budget_revisions','hoa_budget_draft_plan_fk','f','c'),('hoa_governance_budget_revisions','hoa_budget_supersedes_fk','f','a'),
        ('hoa_governance_budget_revisions','hoa_budget_revisions_advance','c',NULL),('hoa_governance_budget_revisions','hoa_budget_revisions_items','c',NULL),
        ('hoa_governance_budget_revisions','hoa_budget_approval_state','c',NULL)
      ) AS required(table_name,name,kind,del) LEFT JOIN pg_constraint c ON c.conrelid=to_regclass(required.table_name) AND c.convalidated
        AND c.conname=required.name AND c.contype::text=required.kind AND (required.del IS NULL OR c.confdeltype::text=required.del)
      WHERE c.oid IS NULL
    ) AS ready
  `);
  if(!result.rows[0]?.ready)throw new Error('Database release verification failed: HOA governance budget schema is incomplete');
}
export function propertyBudgetPlanService(pool:Pick<Pool,'connect'>){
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
      const output=await op(db);await db.query('COMMIT');return output;
    }catch(error){await db.query('ROLLBACK');throw error;}
    finally{db.release();}
  }
  async function plan(db:Query,tenant:string,id:string,write=false){
    const found=await db.query<Plan>(`
      SELECT plan_id,title,starts_on::text,ends_on::text,author_id FROM hoa_governance_budget_plans
      WHERE tenant_id=$1 AND plan_id=$2 ${write?'FOR UPDATE':'FOR SHARE'}
    `,[tenant,id]);
    if(!found.rows[0])throw missing();
    return found.rows[0];
  }
  async function latest(db:Query,tenant:string,id:string){
    const found=await db.query<Revision>(`
      SELECT ${fields} FROM hoa_governance_budget_revisions WHERE tenant_id=$1 AND plan_id=$2 ORDER BY revision DESC LIMIT 1
    `,[tenant,id]);
    return found.rows[0]??null;
  }
  return{
    access(actor:PropertyActor){return managed(actor,async()=>({enabled:true as const}));},
    list(actor:PropertyActor){
      return managed(actor,async db=>{
        const rows=await db.query<Plan>(`
          SELECT plan_id,title,starts_on::text,ends_on::text,author_id FROM hoa_governance_budget_plans
          WHERE tenant_id=$1 ORDER BY starts_on DESC,title,plan_id LIMIT 100
        `,[actor.tenantId]);
        return {plans:rows.rows.map(planView)};
      });
    },
    read(actor:PropertyActor,id:string){
      return managed(actor,async db=>{
        const p=await plan(db,actor.tenantId,id);
        const all=await db.query<Revision>(`
          SELECT ${fields} FROM hoa_governance_budget_revisions WHERE tenant_id=$1 AND plan_id=$2 ORDER BY revision DESC LIMIT 100
        `,[actor.tenantId,id]);
        const head=all.rows[0];
        if(!head)throw missing();
        return {current:view(p,head),history:all.rows.map(r=>({revision:r.revision,approvedAt:r.approved_at,approvalHash:r.approval_hash,
          supersedesRevision:r.supersedes_revision})),canRevise:p.author_id===actor.userId,
          canApprove:head.author_id!==null&&head.author_id!==actor.userId&&!head.approved_at};
      });
    },
    readVersion(actor:PropertyActor,id:string,revision:number){
      return managed(actor,async db=>{
        const p=await plan(db,actor.tenantId,id);
        const r=await db.query<Revision>(`
          SELECT ${fields} FROM hoa_governance_budget_revisions WHERE tenant_id=$1 AND plan_id=$2 AND revision=$3
        `,[actor.tenantId,id,revision]);
        if(!r.rows[0])throw missing();
        return view(p,r.rows[0]);
      });
    },
    save(actor:PropertyActor,id:string,draftId:string,input:Draft){
      return managed(actor,async db=>{
        if(input.expectedRevision===null)await db.query(`
          INSERT INTO hoa_governance_budget_plans(tenant_id,plan_id,title,starts_on,ends_on,author_id) VALUES($1,$2,$3,$4::date,$5::date,$6)
          ON CONFLICT DO NOTHING
        `,[actor.tenantId,id,input.title,input.startsOn,input.endsOn,actor.userId]);
        const p=await plan(db,actor.tenantId,id,true);
        if(p.author_id!==actor.userId||p.title!==input.title||p.starts_on!==input.startsOn||p.ends_on!==input.endsOn)throw missing();
        const retry=await db.query<Revision>(`
          SELECT ${fields} FROM hoa_governance_budget_revisions WHERE tenant_id=$1 AND plan_id=$2 AND draft_id=$3
        `,[actor.tenantId,id,draftId]);
        if(retry.rows[0]){
          const r=retry.rows[0];
          if(r.expected_revision!==input.expectedRevision||r.revision_reason!==input.revisionReason||
            JSON.stringify(serialized(r.items))!==JSON.stringify(serialized(input.items)))throw conflict();
          return {created:false,plan:view(p,r)};
        }
        const current=await latest(db,actor.tenantId,id);
        if((current?.revision??null)!==input.expectedRevision||((current===null)!==(input.revisionReason===null)))throw conflict();
        const supersedes=current?.approved_at?current.revision:current?.supersedes_revision??null;
        const next=await db.query<Revision>(`
          INSERT INTO hoa_governance_budget_revisions(tenant_id,plan_id,revision,draft_id,expected_revision,items,revision_reason,supersedes_revision,author_id)
          VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9) RETURNING ${fields}
        `,[actor.tenantId,id,(current?.revision??0)+1,draftId,input.expectedRevision,JSON.stringify(input.items),input.revisionReason,supersedes,actor.userId]);
        return {created:true,plan:view(p,next.rows[0])};
      });
    },
    approve(actor:PropertyActor,id:string,revision:number,snapshot:string){
      return managed(actor,async db=>{
        const p=await plan(db,actor.tenantId,id,true),r=await latest(db,actor.tenantId,id);
        if(!r||r.revision!==revision||digest(p,r)!==snapshot)throw conflict();
        if(r.approved_at)return view(p,r);
        if(!r.author_id||r.author_id===actor.userId)throw conflict();
        const approved=await db.query<Revision>(`
          UPDATE hoa_governance_budget_revisions SET approved_by=$4,approved_at=now(),approval_hash=$5
          WHERE tenant_id=$1 AND plan_id=$2 AND revision=$3 RETURNING ${fields}
        `,[actor.tenantId,id,revision,actor.userId,hash([snapshot,'internal_governance_approval'])]);
        return view(p,approved.rows[0]);
      });
    },
  };
}
