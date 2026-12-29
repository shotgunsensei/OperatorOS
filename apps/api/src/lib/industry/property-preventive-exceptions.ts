import {createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {isPropertyPortalOnly} from './property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';
import {propertyPreventiveService} from './property-preventive.js';

type Query=Pick<PoolClient,'query'>;
type Receipt={original_due:string;review_due:string;reason:string;recorded_at:Date};
type ExactMissedReview={unitId:string;dueOn:string;asOf:string;reviewDue:string|null};
type QueueItem={plan_id:string;unit_id:string;unit_label:string;asset_label:string;due_on:string;review_due:string|null};
type CohortRow={planId:string;unitId:string;dueOn:string};
type CohortPin=CohortRow&{sourceDigest:string};
type CompletionPin=CohortRow&{reviewDue:string|null;sourceDigest:string;observation:string};
type CohortInput={asOf:string;reviewDue:string;reason:string;rows:CohortPin[]};
type CohortPlan={unit_id:string|null;unit_version:number;unit_label:string;asset_label:string;check_scope:string;
  interval_days:number;first_due:string;next_due:string;today:string};
const orderCohort=<T extends CohortRow>(rows:T[])=>{
  if(rows.length<2||rows.length>8||new Set(rows.map(row=>row.planId)).size!==rows.length)throw conflict();
  return [...rows].sort((a,b)=>a.planId.localeCompare(b.planId,'en'));
};
const queueLimit=50;
export async function applyPropertyPreventiveExceptionsSchema(db:Query){
 await db.query(`CREATE TABLE IF NOT EXISTS hoa_preventive_exceptions(
 tenant_id varchar(36) NOT NULL,plan_id uuid NOT NULL,original_due date NOT NULL,review_due date NOT NULL,
 recorded_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
 reason text NOT NULL CHECK(char_length(reason) BETWEEN 8 AND 500),
 recorded_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,plan_id,original_due),
 CONSTRAINT hoa_preventive_exception_plan_fk FOREIGN KEY(tenant_id,plan_id) REFERENCES hoa_preventive_plans(tenant_id,plan_id) ON DELETE CASCADE,
 CONSTRAINT hoa_preventive_exception_order CHECK(review_due>original_due)
 )`);
}
export async function verifyPropertyPreventiveExceptionsSchema(db:Query){
 const result=await db.query<{total:number}>(`SELECT count(*)::int AS total FROM pg_constraint
 WHERE conrelid=to_regclass('hoa_preventive_exceptions') AND convalidated AND conname IN
 ('hoa_preventive_exceptions_pkey','hoa_preventive_exception_plan_fk','hoa_preventive_exception_order',
 'hoa_preventive_exceptions_recorded_by_fkey','hoa_preventive_exceptions_reason_check')`);
 if(result.rows[0]?.total!==5)throw new Error('Incomplete HOA preventive exceptions schema');
}
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const absent=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const view=(r:Receipt)=>({originalDue:r.original_due,reviewDue:r.review_due,reason:r.reason,recordedAt:r.recorded_at});
export function propertyPreventiveExceptionsService(pool:Pick<Pool,'connect'>){
  const preventive=propertyPreventiveService(pool);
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

 async function unavailable(db:Query,tenant:string,id:string){
  return (await db.query(`SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND module_slug='hoa-property-management' AND ((item_type='private_hoa_preventive_plan_retirement_v1' AND data->>'planId'=$2) OR (item_type IN ('private_hoa_preventive_replacement_plan_v1','private_hoa_preventive_cadence_successor_v1') AND data->>'oldPlanId'=$2)) LIMIT 1`,[tenant,id])).rows.length>0;
 }
 const select='original_due::text,review_due::text,reason,recorded_at';
 async function inspect(db:PoolClient,tenant:string,id:string){
   const result=await db.query<{unit_id:string|null;next_due:string;today:string;check_scope:string}>(`SELECT unit_id,next_due::text,check_scope,
    ((now() AT TIME ZONE 'UTC')::date)::text AS today FROM hoa_preventive_plans
    WHERE tenant_id=$1 AND plan_id=$2 FOR UPDATE`,[tenant,id]);
   const row=result.rows[0];
   if(!row?.unit_id)throw absent();
   await activeUnit(db,tenant,row.unit_id);
   return row;
 }
 // Use native plan locks shared with completion, work-order and individual follow-up operations.
 async function cohortSource(db:PoolClient,actor:PropertyActor,row:CohortRow,asOf:string){
   const p=await db.query<Omit<CohortPlan,'unit_version'|'unit_label'>>(`SELECT unit_id,asset_label,check_scope,interval_days,
    first_due::text,next_due::text,((now() AT TIME ZONE 'UTC')::date)::text AS today FROM hoa_preventive_plans
    WHERE tenant_id=$1 AND plan_id=$2 FOR UPDATE`,[actor.tenantId,row.planId]);
   if(!p.rows[0]||p.rows[0].unit_id!==row.unitId||row.dueOn>=asOf)throw conflict();
   const u=await db.query<{unit_version:number;unit_label:string}>(`SELECT version AS unit_version,
     COALESCE(NULLIF(concat_ws(' / ',data->>'propertyName',data->>'unitCode'),''),'Active unit') AS unit_label
     FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND deleted_at IS NULL AND module_slug='hoa-property-management'
      AND item_type='industry_v1:unit' AND status='active' FOR SHARE`,[actor.tenantId,row.unitId]);
   if(!u.rows[0])throw conflict();
   const plan:CohortPlan={...p.rows[0],...u.rows[0]};
   const sourceDigest=createHash('sha256').update(JSON.stringify(['hoa-overdue-cohort-v1',actor.tenantId,row.planId,row.unitId,
    plan.unit_version,plan.asset_label,plan.check_scope,plan.interval_days,plan.first_due,row.dueOn,asOf])).digest('hex');
   const prior=(await db.query<Receipt&{recorded_by:string|null;recorded_day:string;transaction_stamp:string}>(`SELECT ${select},recorded_by,
     ((recorded_at AT TIME ZONE 'UTC')::date)::text AS recorded_day,recorded_at::text AS transaction_stamp FROM hoa_preventive_exceptions
     WHERE tenant_id=$1 AND plan_id=$2 AND original_due=$3::date`,[actor.tenantId,row.planId,row.dueOn])).rows[0]??null;
   const completed=(await db.query('SELECT 1 FROM hoa_preventive_completions WHERE tenant_id=$1 AND plan_id=$2 AND due_on=$3::date',
     [actor.tenantId,row.planId,row.dueOn])).rows.length>0;
   const blocked=await unavailable(db,actor.tenantId,row.planId);return {plan,sourceDigest,prior,blocked,eligible:!blocked&&plan.today===asOf&&plan.next_due===row.dueOn&&!prior&&!completed};
 }
 async function cohortReceipts(db:PoolClient,actor:PropertyActor,input:CohortInput,readOnly:boolean){
   const rows=orderCohort(input.rows),checked=[];
   if(input.reviewDue<=input.asOf)throw conflict();
   for(const row of rows){
     const current=await cohortSource(db,actor,row,input.asOf);
     if(current.sourceDigest!==row.sourceDigest)throw conflict();
     checked.push({row,current});
   }
   if(checked.some(({current})=>current.prior)||readOnly){
     const exact=checked.every(({current})=>current.prior&&current.prior.recorded_by===actor.userId&&
       current.prior.review_due===input.reviewDue&&current.prior.reason===input.reason&&current.prior.recorded_day===input.asOf);
     if(!exact||new Set(checked.map(({current})=>current.prior?.transaction_stamp)).size!==1)throw conflict();
     return {created:false,receipts:checked.map(({row,current})=>({...row,...view(current.prior!)}))};
   }
   if(checked.some(({current})=>!current.eligible))throw conflict();
   const receipts=[];
   for(const {row} of checked){
     const prior=(await db.query<Receipt>(`INSERT INTO hoa_preventive_exceptions(tenant_id,plan_id,original_due,review_due,reason,recorded_by)
       VALUES($1,$2,$3::date,$4::date,$5,$6) RETURNING ${select}`,[actor.tenantId,row.planId,row.dueOn,input.reviewDue,input.reason,actor.userId])).rows[0];
     if(!prior)throw conflict();
     receipts.push({...row,...view(prior)});
   }
   return {created:true,receipts};
 }
 return {
  access(actor:PropertyActor){return managed(actor,async()=>({enabled:true as const}));},
  reviewCohort(actor:PropertyActor,asOf:string,rows:CohortRow[]){
   return managed(actor,async db=>{
    const reviewed=[];
    for(const row of orderCohort(rows)){
      const source=await cohortSource(db,actor,row,asOf);
      if(!source.eligible)throw conflict();
      reviewed.push({...row,sourceDigest:source.sourceDigest,unitLabel:source.plan.unit_label,assetLabel:source.plan.asset_label,
        intervalDays:source.plan.interval_days,checkScope:source.plan.check_scope});
    }
    return {asOf,rows:reviewed};
   });
  },
  scheduleCohort(actor:PropertyActor,input:CohortInput){return managed(actor,db=>cohortReceipts(db,actor,input,false));},
  recoverCohort(actor:PropertyActor,input:CohortInput){return managed(actor,db=>cohortReceipts(db,actor,input,true));},
  reviewCompletionRound(actor:PropertyActor,asOf:string,rows:(CohortRow&{reviewDue:string|null})[]){
   return managed(actor,async db=>{
    const reviewed=[];
    for(const row of orderCohort(rows)){
      const source=await cohortSource(db,actor,row,asOf);
      if(source.blocked||source.plan.today!==asOf||source.plan.next_due!==row.dueOn||(source.prior?.review_due??null)!==row.reviewDue||row.reviewDue&&row.reviewDue>asOf)throw conflict();
      const linked=await db.query(`SELECT 1 FROM hoa_preventive_work_order_receipts WHERE tenant_id=$1 AND plan_id=$2 AND due_on=$3::date
        UNION ALL SELECT 1 FROM hoa_preventive_completions WHERE tenant_id=$1 AND plan_id=$2 AND due_on=$3::date`,[actor.tenantId,row.planId,row.dueOn]);
      if(linked.rows.length)throw conflict();
      reviewed.push({...row,sourceDigest:source.sourceDigest,assetLabel:source.plan.asset_label,unitLabel:source.plan.unit_label,checkScope:source.plan.check_scope,intervalDays:source.plan.interval_days});
    }
    return {asOf,rows:reviewed};
   });
  },
  completeRound(actor:PropertyActor,asOf:string,rows:CompletionPin[],recover=false){
   return managed(actor,async db=>{
    const checked=[];
    for(const row of orderCohort(rows)){
      const source=await cohortSource(db,actor,row,asOf);
      if(source.sourceDigest!==row.sourceDigest||(source.prior?.review_due??null)!==row.reviewDue||row.reviewDue&&row.reviewDue>asOf)throw conflict();
      const linked=await db.query('SELECT 1 FROM hoa_preventive_work_order_receipts WHERE tenant_id=$1 AND plan_id=$2 AND due_on=$3::date',[actor.tenantId,row.planId,row.dueOn]);
      if(linked.rows.length)throw conflict();
      const existing=(await db.query<{completed_at:Date;completed_by:string|null;observation:string;completed_on:string}>(`SELECT completed_at,completed_by,observation,
        ((completed_at AT TIME ZONE 'UTC')::date)::text AS completed_on FROM hoa_preventive_completions WHERE tenant_id=$1 AND plan_id=$2 AND due_on=$3::date`,[actor.tenantId,row.planId,row.dueOn])).rows[0];
      const next=(await db.query<{next:string}>(`SELECT ($1::date+$2::integer)::text AS next`,[row.dueOn,source.plan.interval_days])).rows[0].next;
      if(existing){if(existing.completed_by!==actor.userId||existing.observation!==row.observation||existing.completed_on!==asOf||source.plan.next_due!==next)throw conflict();}
      else if(source.blocked||source.plan.today!==asOf||source.plan.next_due!==row.dueOn)throw conflict();
      checked.push({row,source,existing,next});
    }
    const prior=checked.filter(r=>r.existing);
    const receipt=(row:CompletionPin,nextDue:string,completedAt:Date)=>({planId:row.planId,unitId:row.unitId,dueOn:row.dueOn,reviewDue:row.reviewDue,sourceDigest:row.sourceDigest,
      observation:row.observation,completedAt,nextDue});
    if(prior.length||recover){
      if(prior.length!==checked.length||new Set(prior.map(r=>r.existing!.completed_at.getTime())).size!==1)throw conflict();
      return {created:false,receipts:checked.map(r=>receipt(r.row,r.next,r.existing!.completed_at))};
    }
    const receipts=[];
    for(const {row,next} of checked){
      const saved=await db.query<{completed_at:Date}>(`INSERT INTO hoa_preventive_completions(tenant_id,plan_id,due_on,completed_by,observation)
        VALUES($1,$2,$3::date,$4,$5) RETURNING completed_at`,[actor.tenantId,row.planId,row.dueOn,actor.userId,row.observation]);
      const updated=await db.query<{next_due:string}>(`UPDATE hoa_preventive_plans SET next_due=next_due+interval_days WHERE tenant_id=$1 AND plan_id=$2 AND next_due=$3::date RETURNING next_due::text`,[actor.tenantId,row.planId,row.dueOn]);
      if(!saved.rows[0]||updated.rows[0]?.next_due!==next)throw conflict();
      receipts.push(receipt(row,next,saved.rows[0].completed_at));
    }
    return {created:true,receipts};
   });
  },
  queue(actor:PropertyActor){
   return managed(actor,async db=>{
    const clock=await db.query<{today:string}>(`SELECT ((now() AT TIME ZONE 'UTC')::date)::text AS today`);
    const today=clock.rows[0]?.today;
    if(!today)throw Error('HOA inspection date unavailable');
    const result=await db.query<QueueItem>(`
      SELECT p.plan_id,p.unit_id,p.asset_label,p.next_due::text AS due_on,e.review_due::text,
        COALESCE(NULLIF(concat_ws(' · ',u.data->>'propertyName',u.data->>'unitCode'),''),'Active unit') AS unit_label
      FROM hoa_preventive_plans p JOIN module_workflow_items u
        ON u.id=p.unit_id AND u.tenant_id=p.tenant_id AND u.module_slug='hoa-property-management'
        AND u.item_type='industry_v1:unit' AND u.status='active' AND u.deleted_at IS NULL
      LEFT JOIN hoa_preventive_exceptions e ON e.tenant_id=p.tenant_id AND e.plan_id=p.plan_id AND e.original_due=p.next_due
      WHERE p.tenant_id=$1 AND p.next_due<$2::date AND (e.review_due IS NULL OR e.review_due<=$2::date)
        AND NOT EXISTS(SELECT 1 FROM module_workflow_items m WHERE m.tenant_id=p.tenant_id AND m.module_slug='hoa-property-management' AND ((m.item_type='private_hoa_preventive_plan_retirement_v1' AND m.data->>'planId'=p.plan_id::text) OR (m.item_type IN ('private_hoa_preventive_replacement_plan_v1','private_hoa_preventive_cadence_successor_v1') AND m.data->>'oldPlanId'=p.plan_id::text)))
        AND NOT EXISTS(SELECT 1 FROM hoa_preventive_completions c
          WHERE c.tenant_id=p.tenant_id AND c.plan_id=p.plan_id AND c.due_on=p.next_due)
      ORDER BY COALESCE(e.review_due,p.next_due),p.next_due,p.plan_id LIMIT $3
    `,[actor.tenantId,today,queueLimit+1]);
    return {asOf:today,hasMore:result.rows.length>queueLimit,items:result.rows.slice(0,queueLimit).map(row=>({
      planId:row.plan_id,unitId:row.unit_id,unitLabel:row.unit_label,assetLabel:row.asset_label,dueOn:row.due_on,reviewDue:row.review_due,
    }))};
   });
  },
  history(actor:PropertyActor,id:string,expected?:ExactMissedReview){
   return managed(actor,async db=>{
    const plan=await inspect(db,actor.tenantId,id);
    if(expected){
      if(await unavailable(db,actor.tenantId,id)||plan.unit_id!==expected.unitId||plan.next_due!==expected.dueOn||plan.today!==expected.asOf||plan.next_due>=plan.today)throw conflict();
      const source=await db.query<{review_due:string|null;completed:boolean}>(`
        SELECT (SELECT review_due::text FROM hoa_preventive_exceptions WHERE tenant_id=$1 AND plan_id=$2 AND original_due=$3::date) AS review_due,
          EXISTS(SELECT 1 FROM hoa_preventive_completions WHERE tenant_id=$1 AND plan_id=$2 AND due_on=$3::date) AS completed
      `,[actor.tenantId,id,expected.dueOn]);
      const current=source.rows[0];
      if(!current||current.completed||current.review_due!==expected.reviewDue||(current.review_due&&current.review_due>plan.today))throw conflict();
    }
    const records=await db.query<Receipt>(`SELECT ${select} FROM hoa_preventive_exceptions
      WHERE tenant_id=$1 AND plan_id=$2 ORDER BY original_due DESC LIMIT 100`,[actor.tenantId,id]);
    return {currentDue:plan.next_due,today:plan.today,exceptions:records.rows.map(view),
      ...(expected?{inspectionInstructions:plan.check_scope}:{})};
   });
  },
  completeInspection(actor:PropertyActor,id:string,dueOn:string,
    input:{unitId:string;asOf:string;reviewDue:string|null;observation:string}){
   const {observation,...review}=input;
   return preventive.complete(actor,id,dueOn,observation,review);
  },
  ownInspectionReceipt(actor:PropertyActor,id:string,dueOn:string,input:Omit<ExactMissedReview,'dueOn'>){
   return managed(actor,async db=>{
    const plan=await inspect(db,actor.tenantId,id);
    if(plan.unit_id!==input.unitId||dueOn>=input.asOf||plan.next_due<=dueOn||
      (input.reviewDue&&input.reviewDue>input.asOf))throw absent();
    const saved=await db.query<{due_on:string;completed_at:Date;observation:string}>(`
      SELECT c.due_on::text,c.completed_at,c.observation FROM hoa_preventive_completions c
      LEFT JOIN hoa_preventive_exceptions e
        ON e.tenant_id=c.tenant_id AND e.plan_id=c.plan_id AND e.original_due=c.due_on
      WHERE c.tenant_id=$1 AND c.plan_id=$2 AND c.due_on=$3::date AND c.completed_by=$4
        AND (c.completed_at AT TIME ZONE 'UTC')::date=$5::date
        AND e.review_due IS NOT DISTINCT FROM $6::date
    `,[actor.tenantId,id,dueOn,actor.userId,input.asOf,input.reviewDue]);
    const receipt=saved.rows[0];
    if(!receipt)throw absent();
    return {check:{dueOn:receipt.due_on,completedAt:receipt.completed_at,observation:receipt.observation},
      plan:{id,unitId:plan.unit_id,nextDue:plan.next_due}};
   });
  },
  ownFollowupReceipt(actor:PropertyActor,id:string,originalDue:string,unitId?:string){
   return managed(actor,async db=>{
    const plan=await inspect(db,actor.tenantId,id);
    if(unitId&&plan.unit_id!==unitId)throw absent();
    const saved=await db.query<Receipt>(`SELECT ${select} FROM hoa_preventive_exceptions
      WHERE tenant_id=$1 AND plan_id=$2 AND original_due=$3::date AND recorded_by=$4`,
      [actor.tenantId,id,originalDue,actor.userId]);
    if(!saved.rows[0])throw absent();
    return view(saved.rows[0]);
   });
  },
  schedule(actor:PropertyActor,id:string,originalDue:string,reviewDue:string,reason:string){
   return managed(actor,async db=>{
    const plan=await inspect(db,actor.tenantId,id);
    const existing=await db.query<Receipt&{recorded_by:string|null}>(`SELECT ${select},recorded_by FROM hoa_preventive_exceptions
     WHERE tenant_id=$1 AND plan_id=$2 AND original_due=$3::date`,[actor.tenantId,id,originalDue]);
    const prior=existing.rows[0];
    if(prior){
     if(prior.recorded_by!==actor.userId||prior.review_due!==reviewDue||prior.reason!==reason)throw conflict();
     return {created:false,exception:view(prior)};
    }
    if(await unavailable(db,actor.tenantId,id)||plan.next_due!==originalDue||originalDue>=plan.today||reviewDue<=plan.today)throw conflict();
    const result=await db.query<Receipt>(`INSERT INTO hoa_preventive_exceptions
      (tenant_id,plan_id,original_due,review_due,reason,recorded_by) VALUES($1,$2,$3::date,$4::date,$5,$6)
      RETURNING ${select}`,[actor.tenantId,id,originalDue,reviewDue,reason,actor.userId]);
    return {created:true,exception:view(result.rows[0])};
   });
  },
 };
}
