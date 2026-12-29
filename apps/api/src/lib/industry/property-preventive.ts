import type {Pool,PoolClient} from 'pg';
import {isPropertyPortalOnly} from './property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';

type Query=Pick<PoolClient,'query'>;
type Schedule={plan_id:string;unit_id:string|null;asset_label:string;check_scope:string;interval_days:number;first_due:string;next_due:string};
type Result={due_on:string;completed_at:Date;observation:string};
type ReviewedOccurrence={unitId:string;asOf:string;reviewDue:string|null};
type Create={unitId:string;assetLabel:string;checkScope:string;intervalDays:number;firstDue:string};
const absent=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const planView=(r:Schedule)=>({id:r.plan_id,unitId:r.unit_id,assetLabel:r.asset_label,checkScope:r.check_scope,
  intervalDays:r.interval_days,firstDue:r.first_due,nextDue:r.next_due});
const resultView=(r:Result)=>({dueOn:r.due_on,completedAt:r.completed_at,observation:r.observation});
const planSelect='plan_id,unit_id,asset_label,check_scope,interval_days,first_due::text,next_due::text';

export async function applyPropertyPreventiveSchema(db:Query){
  await db.query(`
    CREATE TABLE IF NOT EXISTS hoa_preventive_plans(
      tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      plan_id uuid NOT NULL,
      unit_id varchar(36) REFERENCES module_workflow_items(id) ON DELETE SET NULL,
      created_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      asset_label text NOT NULL CHECK(char_length(asset_label) BETWEEN 2 AND 100),
      check_scope text NOT NULL CHECK(char_length(check_scope) BETWEEN 8 AND 1000),
      interval_days integer NOT NULL CHECK(interval_days BETWEEN 1 AND 366),
      first_due date NOT NULL CHECK(first_due BETWEEN DATE '2000-01-01' AND DATE '2099-12-31'),
      next_due date NOT NULL,
      CONSTRAINT hoa_preventive_plans_due_order CHECK(next_due>=first_due),
      PRIMARY KEY(tenant_id,plan_id)
    );
    CREATE INDEX IF NOT EXISTS idx_hoa_preventive_due ON hoa_preventive_plans (tenant_id,next_due,plan_id);
    CREATE TABLE IF NOT EXISTS hoa_preventive_completions(
      tenant_id varchar(36) NOT NULL,
      plan_id uuid NOT NULL,
      due_on date NOT NULL,
      completed_at timestamptz NOT NULL DEFAULT now(),
      completed_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      observation text NOT NULL CHECK(char_length(observation) BETWEEN 8 AND 1500),
      PRIMARY KEY(tenant_id,plan_id,due_on),
      CONSTRAINT hoa_preventive_completion_plan_fk FOREIGN KEY (tenant_id,plan_id)
        REFERENCES hoa_preventive_plans(tenant_id,plan_id) ON DELETE CASCADE
    );
  `);
}
export async function verifyPropertyPreventiveSchema(db:Query){
  const result=await db.query<{ready:boolean}>(`
    SELECT NOT EXISTS (
      SELECT 1 FROM (VALUES
        ('hoa_preventive_plans','hoa_preventive_plans_pkey','p',NULL),
        ('hoa_preventive_plans','hoa_preventive_plans_tenant_id_fkey','f','c'),
        ('hoa_preventive_plans','hoa_preventive_plans_unit_id_fkey','f','n'),
        ('hoa_preventive_plans','hoa_preventive_plans_created_by_fkey','f','n'),
        ('hoa_preventive_plans','hoa_preventive_plans_asset_label_check','c',NULL),
        ('hoa_preventive_plans','hoa_preventive_plans_check_scope_check','c',NULL),
        ('hoa_preventive_plans','hoa_preventive_plans_interval_days_check','c',NULL),
        ('hoa_preventive_plans','hoa_preventive_plans_first_due_check','c',NULL),
        ('hoa_preventive_plans','hoa_preventive_plans_due_order','c',NULL),
        ('hoa_preventive_completions','hoa_preventive_completions_pkey','p',NULL),
        ('hoa_preventive_completions','hoa_preventive_completion_plan_fk','f','c'),
        ('hoa_preventive_completions','hoa_preventive_completions_completed_by_fkey','f','n'),
        ('hoa_preventive_completions','hoa_preventive_completions_observation_check','c',NULL)
      ) AS required(table_name,name,kind,del)
      LEFT JOIN pg_constraint c ON c.conrelid=to_regclass(required.table_name) AND c.convalidated
        AND c.conname=required.name AND c.contype::text=required.kind AND (required.del IS NULL OR c.confdeltype::text=required.del)
      WHERE c.oid IS NULL
    ) AND EXISTS (
      SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('idx_hoa_preventive_due')
        AND indrelid=to_regclass('hoa_preventive_plans') AND indisready AND indisvalid
    ) AS ready
  `);
  if(!result.rows[0]?.ready)throw new Error('Database release verification failed: HOA preventive schedule schema is incomplete');
}

export function propertyPreventiveService(pool:Pick<Pool,'connect'>){
  async function managed<T>(actor:PropertyActor,command:(db:PoolClient)=>Promise<T>){
    if(!actor.manager)throw noManager();
    const db=await pool.connect();
    try{
      await db.query('BEGIN');
      const member=await db.query<{role:string}>(`
        SELECT m.role FROM tenant_users m JOIN users u ON u.id=m.user_id
        WHERE m.tenant_id=$1 AND m.user_id=$2 AND u.status='active' AND u.deleted_at IS NULL FOR SHARE OF m,u
      `,[actor.tenantId,actor.userId]);
      if(member.rows.length!==1||member.rows[0].role==='viewer'||await isPropertyPortalOnly(db,actor.tenantId,actor.userId))throw noManager();
      if(!['owner','admin'].includes(member.rows[0].role)){
        const activeGrant=await db.query(`
          SELECT a.id FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
          WHERE a.tenant_id=$1 AND a.user_id=$2 AND a.access_level IN ('manager','module_admin')
            AND mod.slug='hoa-property-management' AND mod.archived_at IS NULL
          FOR SHARE OF a
        `,[actor.tenantId,actor.userId]);
        if(!activeGrant.rows.length)throw noManager();
      }
      const result=await command(db);
      await db.query('COMMIT');
      return result;
    }catch(error){await db.query('ROLLBACK');throw error;}
    finally{db.release();}
  }
  async function activeUnit(db:Query,tenant:string,id:string){
    const result=await db.query(`
      SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND deleted_at IS NULL
        AND module_slug='hoa-property-management' AND item_type='industry_v1:unit' AND status='active' FOR SHARE
    `,[tenant,id]);
    if(result.rows.length!==1)throw absent();
  }
  async function plan(db:Query,tenant:string,id:string,lock=false){
    const result=await db.query<Schedule>(`
      SELECT ${planSelect} FROM hoa_preventive_plans WHERE tenant_id=$1 AND plan_id=$2
      ${lock?'FOR UPDATE':'FOR SHARE'}
    `,[tenant,id]);
    if(result.rows.length!==1)throw absent();
    return result.rows[0];
  }
  async function rejectSuperseded(db:Query,tenant:string,id:string){
    const found=await db.query(`SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND module_slug='hoa-property-management' AND ((item_type IN ('private_hoa_preventive_replacement_plan_v1','private_hoa_preventive_cadence_successor_v1') AND data->>'oldPlanId'=$2) OR (item_type='private_hoa_preventive_plan_retirement_v1' AND data->>'planId'=$2)) LIMIT 1`,[tenant,id]);
    if(found.rows.length)throw conflict();
  }
  return{
    create(actor:PropertyActor,id:string,input:Create){
      return managed(actor,async db=>{
        await activeUnit(db,actor.tenantId,input.unitId);
        const created=await db.query<Schedule>(`
          INSERT INTO hoa_preventive_plans(tenant_id,plan_id,unit_id,created_by,asset_label,check_scope,interval_days,first_due,next_due)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8::date,$8::date) ON CONFLICT(tenant_id,plan_id) DO NOTHING RETURNING ${planSelect}
        `,[actor.tenantId,id,input.unitId,actor.userId,input.assetLabel,input.checkScope,input.intervalDays,input.firstDue]);
        if(created.rows[0])return {created:true,plan:planView(created.rows[0])};
        const existing=await plan(db,actor.tenantId,id);
        if(existing.unit_id!==input.unitId||existing.asset_label!==input.assetLabel||existing.check_scope!==input.checkScope||
          existing.interval_days!==input.intervalDays||existing.first_due!==input.firstDue)throw conflict();
        return {created:false,plan:planView(existing)};
      });
    },
    createCohort(actor:PropertyActor,unitId:string,items:Array<Omit<Create,'unitId'>&{id:string}>){
      return managed(actor,async db=>{
        // Serializes cohorts with single-plan creation for this active unit, without altering it.
        const unit=await db.query(`SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND deleted_at IS NULL
          AND module_slug='hoa-property-management' AND item_type='industry_v1:unit' AND status='active' FOR UPDATE`,[actor.tenantId,unitId]);
        if(unit.rows.length!==1)throw absent();
        const ids=items.map(item=>item.id);
        const existing=await db.query<Schedule&{created_by:string|null}>(`SELECT ${planSelect},created_by FROM hoa_preventive_plans
          WHERE tenant_id=$1 AND plan_id=ANY($2::uuid[]) ORDER BY plan_id FOR UPDATE`,[actor.tenantId,ids]);
        if(existing.rows.length){
          if(existing.rows.length!==items.length)throw conflict();
          const exact=items.map(item=>existing.rows.find(row=>row.plan_id===item.id));
          if(exact.some((row,index)=>!row||row.created_by!==actor.userId||row.unit_id!==unitId||row.asset_label!==items[index].assetLabel||
            row.check_scope!==items[index].checkScope||row.interval_days!==items[index].intervalDays||row.first_due!==items[index].firstDue))throw conflict();
          return {created:false,plans:exact.map(row=>planView(row!))};
        }
        const saved=new Map<string,Schedule>();
        for(const item of [...items].sort((a,b)=>a.id.localeCompare(b.id))){
          const inserted=await db.query<Schedule>(`INSERT INTO hoa_preventive_plans(tenant_id,plan_id,unit_id,created_by,asset_label,check_scope,interval_days,first_due,next_due)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8::date,$8::date) ON CONFLICT(tenant_id,plan_id) DO NOTHING RETURNING ${planSelect}`,
            [actor.tenantId,item.id,unitId,actor.userId,item.assetLabel,item.checkScope,item.intervalDays,item.firstDue]);
          if(!inserted.rows[0])throw conflict();
          saved.set(item.id,inserted.rows[0]);
        }
        return {created:true,plans:items.map(item=>planView(saved.get(item.id)!))};
      });
    },
    queue(actor:PropertyActor){
      return managed(actor,async db=>{
        const result=await db.query<Schedule & {timing:string;superseded:boolean;retired:boolean}>(`
          SELECT p.plan_id,p.unit_id,p.asset_label,p.check_scope,p.interval_days,p.first_due::text,p.next_due::text,
            EXISTS(SELECT 1 FROM module_workflow_items m WHERE m.tenant_id=p.tenant_id AND m.module_slug='hoa-property-management' AND m.item_type IN ('private_hoa_preventive_replacement_plan_v1','private_hoa_preventive_cadence_successor_v1') AND m.data->>'oldPlanId'=p.plan_id::text) AS superseded,
            EXISTS(SELECT 1 FROM module_workflow_items m WHERE m.tenant_id=p.tenant_id AND m.module_slug='hoa-property-management' AND m.item_type='private_hoa_preventive_plan_retirement_v1' AND m.data->>'planId'=p.plan_id::text) AS retired,
            CASE WHEN u.id IS NULL OR EXISTS(SELECT 1 FROM module_workflow_items m WHERE m.tenant_id=p.tenant_id AND m.module_slug='hoa-property-management' AND ((m.item_type IN ('private_hoa_preventive_replacement_plan_v1','private_hoa_preventive_cadence_successor_v1') AND m.data->>'oldPlanId'=p.plan_id::text) OR (m.item_type='private_hoa_preventive_plan_retirement_v1' AND m.data->>'planId'=p.plan_id::text))) THEN 'blocked'
              WHEN p.next_due<(now() AT TIME ZONE 'UTC')::date THEN 'overdue'
              WHEN p.next_due=(now() AT TIME ZONE 'UTC')::date THEN 'due' ELSE 'upcoming' END AS timing
          FROM hoa_preventive_plans p LEFT JOIN module_workflow_items u ON u.id=p.unit_id AND u.tenant_id=p.tenant_id
            AND u.deleted_at IS NULL AND u.module_slug='hoa-property-management' AND u.item_type='industry_v1:unit' AND u.status='active'
          WHERE p.tenant_id=$1 ORDER BY (u.id IS NULL),p.next_due,p.plan_id LIMIT 150
        `,[actor.tenantId]);
        const units=await db.query<{id:string;name:string}>(`
          SELECT id,concat_ws(' · ',data->>'propertyName',data->>'unitCode') AS name
          FROM module_workflow_items WHERE tenant_id=$1 AND module_slug='hoa-property-management'
            AND item_type='industry_v1:unit' AND deleted_at IS NULL AND status='active'
          ORDER BY name,id LIMIT 200
        `,[actor.tenantId]);
        return {plans:result.rows.map(row=>({...planView(row),timing:row.timing,...(row.superseded?{superseded:true as const}:{}),...(row.retired?{retired:true as const}:{})})),units:units.rows};
      });
    },
    history(actor:PropertyActor,id:string){
      return managed(actor,async db=>{
        await plan(db,actor.tenantId,id);
        const result=await db.query<Result>(`
          SELECT due_on::text,completed_at,observation FROM hoa_preventive_completions
          WHERE tenant_id=$1 AND plan_id=$2 ORDER BY due_on DESC LIMIT 100
        `,[actor.tenantId,id]);
        return {checks:result.rows.map(resultView)};
      });
    },
    completeFieldCohort(actor:PropertyActor,items:Array<Create&{id:string;dueOn:string;observation:string}>){
      return managed(actor,async db=>{
        const sorted=[...items].sort((a,b)=>a.id.localeCompare(b.id));
        const found=new Map<string,Schedule>();
        const prior=new Map<string,Result&{completed_by:string|null}>();
        const clock=(await db.query<{today:string}>("SELECT ((now() AT TIME ZONE 'UTC')::date)::text AS today")).rows[0].today;
        // Lock each native occurrence before checking work and exception linkage, matching their writers.
        for(const item of sorted){
          const row=await plan(db,actor.tenantId,item.id,true);found.set(item.id,row);
          if(row.unit_id!==item.unitId||row.asset_label!==item.assetLabel||row.check_scope!==item.checkScope||row.interval_days!==item.intervalDays||row.first_due!==item.firstDue||item.dueOn>clock)throw conflict();
          await activeUnit(db,actor.tenantId,item.unitId);
          const linked=await db.query(`SELECT 1 FROM hoa_preventive_work_order_receipts WHERE tenant_id=$1 AND plan_id=$2 AND due_on=$3::date UNION ALL
            SELECT 1 FROM hoa_preventive_exceptions WHERE tenant_id=$1 AND plan_id=$2 AND original_due=$3::date`,[actor.tenantId,item.id,item.dueOn]);
          if(linked.rows.length)throw conflict();
          const existing=(await db.query<Result&{completed_by:string|null}>(`SELECT due_on::text,completed_at,observation,completed_by FROM hoa_preventive_completions
            WHERE tenant_id=$1 AND plan_id=$2 AND due_on=$3::date`,[actor.tenantId,item.id,item.dueOn])).rows[0];
          if(existing){if(existing.completed_by!==actor.userId||existing.observation!==item.observation)throw conflict();prior.set(item.id,existing);}
          else{if(row.next_due!==item.dueOn)throw conflict();await rejectSuperseded(db,actor.tenantId,item.id);}
        }
        if(prior.size){
          if(prior.size!==items.length||new Set([...prior.values()].map(row=>row.completed_at.valueOf())).size!==1)throw conflict();
          return {created:false,records:items.map(item=>({plan:planView(found.get(item.id)!),check:resultView(prior.get(item.id)!)}))};
        }
        const completed=new Map<string,Result>();
        for(const item of sorted){
          const wrote=(await db.query<Result>(`INSERT INTO hoa_preventive_completions(tenant_id,plan_id,due_on,completed_by,observation)
            VALUES($1,$2,$3::date,$4,$5) RETURNING due_on::text,completed_at,observation`,[actor.tenantId,item.id,item.dueOn,actor.userId,item.observation])).rows[0];
          const next=(await db.query<Schedule>(`UPDATE hoa_preventive_plans SET next_due=next_due+interval_days WHERE tenant_id=$1 AND plan_id=$2 RETURNING ${planSelect}`,[actor.tenantId,item.id])).rows[0];
          if(!wrote||!next)throw conflict();completed.set(item.id,wrote);found.set(item.id,next);
        }
        return {created:true,records:items.map(item=>({plan:planView(found.get(item.id)!),check:resultView(completed.get(item.id)!)}))};
      });
    },
    complete(actor:PropertyActor,id:string,dueOn:string,observation:string,review?:ReviewedOccurrence){
      return managed(actor,async db=>{
        const row=await plan(db,actor.tenantId,id,true);
        const prior=await db.query<Result&{completed_by:string|null;completed_on:string}>(`
          SELECT due_on::text,completed_at,observation,completed_by,((completed_at AT TIME ZONE 'UTC')::date)::text AS completed_on
          FROM hoa_preventive_completions WHERE tenant_id=$1 AND plan_id=$2 AND due_on=$3::date
        `,[actor.tenantId,id,dueOn]);
        const previous=prior.rows[0];
        if(review){
          if(row.unit_id!==review.unitId||dueOn>=review.asOf)throw conflict();
          await activeUnit(db,actor.tenantId,review.unitId);
          // The same native plan lock protects this source and serializes competing completion or follow-up writes.
          const source=await db.query<{today:string;review_due:string|null}>(`
            SELECT ((now() AT TIME ZONE 'UTC')::date)::text AS today,
              (SELECT review_due::text FROM hoa_preventive_exceptions WHERE tenant_id=$1 AND plan_id=$2 AND original_due=$3::date) AS review_due
          `,[actor.tenantId,id,dueOn]);
          const basis=source.rows[0];
          if(!basis||basis.review_due!==review.reviewDue||(basis.review_due&&basis.review_due>review.asOf))throw conflict();
          if(previous){
            if(previous.completed_by!==actor.userId||previous.completed_on!==review.asOf)throw conflict();
          }else if(basis.today!==review.asOf||row.next_due!==dueOn)throw conflict();
        }
        if(previous){
          if(previous.observation!==observation)throw conflict();
          return {created:false,check:resultView(previous),plan:planView(row)};
        }
        if(!row.unit_id||row.next_due!==dueOn)throw conflict();
        await rejectSuperseded(db,actor.tenantId,id);
        if(!review)await activeUnit(db,actor.tenantId,row.unit_id);
        const wrote=await db.query<Result>(`
          INSERT INTO hoa_preventive_completions(tenant_id,plan_id,due_on,completed_by,observation)
          SELECT $1,$2,$3::date,$4,$5 WHERE $3::date<=(now() AT TIME ZONE 'UTC')::date
          RETURNING due_on::text,completed_at,observation
        `,[actor.tenantId,id,dueOn,actor.userId,observation]);
        if(!wrote.rows[0])throw conflict();
        const next=await db.query<Schedule>(`
          UPDATE hoa_preventive_plans SET next_due=next_due+interval_days WHERE tenant_id=$1 AND plan_id=$2 RETURNING ${planSelect}
        `,[actor.tenantId,id]);
        return {created:true,check:resultView(wrote.rows[0]),plan:planView(next.rows[0])};
      });
    },
  };
}
