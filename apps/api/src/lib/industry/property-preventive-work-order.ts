import {createHash,randomUUID} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {isPropertyPortalOnly,propertyModuleSlug} from './property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';
import {propertyContract} from './property.js';
type Query=Pick<PoolClient,'query'>;
type Plan={unit_id:string|null;asset_label:string;check_scope:string;interval_days:number;first_due:string;next_due:string;today:string};
type Receipt={due_on:string;unit_key:string;source_digest:string;work_key:string;recorded_at:Date};
type Occurrence={planId:string;dueOn:string};
type PinnedOccurrence=Occurrence&{sourceDigest:string};
type Completion={completed_at:Date;completed_by:string|null;observation:string};
type Correction={sourceDigest:string;correctionDue:string};
const privateBatchKind='private_hoa_preventive_order_batch_v1';
function ordered<T extends Occurrence>(occurrences:T[]){
 if(occurrences.length<2||occurrences.length>8||new Set(occurrences.map(row=>row.planId)).size!==occurrences.length)throw conflict();
 return [...occurrences].sort((a,b)=>a.planId.localeCompare(b.planId,'en'));
}
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const hash=(values:unknown[])=>createHash('sha256').update(JSON.stringify(values)).digest('hex');
const correctiveDigest=(completedSource:string,dueDate:string)=>
 hash(['hoa-preventive-corrective-work-v1',completedSource,dueDate,'standard','reported']);
const fields='due_on::text,unit_key,source_digest,work_key,recorded_at';
const view=(r:Receipt)=>({dueOn:r.due_on,unitId:r.unit_key,sourceDigest:r.source_digest,
 workOrderId:r.work_key,recordedAt:r.recorded_at,initialState:'reported' as const});
export async function applyPropertyPreventiveWorkOrderSchema(db:Query){
 await db.query(`CREATE TABLE IF NOT EXISTS hoa_preventive_work_order_receipts(
  tenant_id varchar(36) NOT NULL,plan_id uuid NOT NULL,due_on date NOT NULL,unit_key varchar(36) NOT NULL,
  work_key varchar(36) NOT NULL,work_id varchar(36) REFERENCES module_workflow_items(id) ON DELETE SET NULL,
  source_digest text NOT NULL CHECK(source_digest~'^[a-f0-9]{64}$'),recorded_by varchar(36) NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,plan_id,due_on),
  CONSTRAINT hoa_preventive_work_order_once UNIQUE(tenant_id,work_key),
  CONSTRAINT hoa_preventive_work_order_key CHECK(work_id IS NULL OR work_id=work_key),
  CONSTRAINT hoa_preventive_work_order_source_fk FOREIGN KEY(tenant_id,plan_id)
    REFERENCES hoa_preventive_plans(tenant_id,plan_id) ON DELETE CASCADE
 )`);
}
export async function verifyPropertyPreventiveWorkOrderSchema(db:Query){
 const r=await db.query<{total:number}>(`SELECT count(*)::int AS total FROM pg_constraint
 WHERE conrelid=to_regclass('hoa_preventive_work_order_receipts') AND convalidated AND conname IN
 ('hoa_preventive_work_order_receipts_pkey','hoa_preventive_work_order_once','hoa_preventive_work_order_key',
   'hoa_preventive_work_order_source_fk','hoa_preventive_work_order_receipts_work_id_fkey',
   'hoa_preventive_work_order_receipts_source_digest_check')`);
 if(r.rows[0]?.total!==6)throw new Error('HOA preventive occurrence work-order schema unavailable');
}
export function propertyPreventiveWorkOrderService(pool:Pick<Pool,'connect'>){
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

 async function inspect(db:Query,actor:PropertyActor,planId:string,dueOn:string){
  // Same occurrence row lock as completion and missed-review; take before reading dependent evidence.
  const plan=(await db.query<Plan>(`SELECT unit_id,asset_label,check_scope,interval_days,first_due::text,next_due::text,
    ((now() AT TIME ZONE 'UTC')::date)::text AS today
    FROM hoa_preventive_plans WHERE tenant_id=$1 AND plan_id=$2 FOR UPDATE`,[actor.tenantId,planId])).rows[0];
  if(!plan)throw missing();
  const prior=(await db.query<Receipt>(`SELECT ${fields} FROM hoa_preventive_work_order_receipts
    WHERE tenant_id=$1 AND plan_id=$2 AND due_on=$3::date`,[actor.tenantId,planId,dueOn])).rows[0];
  const unit=plan.unit_id?(await db.query(`SELECT id FROM module_workflow_items
    WHERE tenant_id=$1 AND id=$2 AND module_slug=$3 AND item_type='industry_v1:unit'
    AND status='active' AND deleted_at IS NULL FOR SHARE`,[actor.tenantId,plan.unit_id,propertyModuleSlug])).rowCount:0;
  const held=(await db.query<{review_due:string;recorded_at:Date}>(`SELECT review_due::text,recorded_at
    FROM hoa_preventive_exceptions WHERE tenant_id=$1 AND plan_id=$2 AND original_due=$3::date`,
    [actor.tenantId,planId,dueOn])).rows[0];
  const digest=hash(['hoa-preventive-order-source-v1',actor.tenantId,planId,dueOn,plan.unit_id,plan.asset_label,
   plan.check_scope,plan.interval_days,plan.first_due,held?.review_due??null,held?.recorded_at.toISOString()??null]);
  const status=!unit?'unit-unavailable':plan.next_due!==dueOn?'occurrence-changed':
    dueOn>plan.today?'not-due':held&&held.review_due>plan.today?'internal-review-hold':'eligible';
  const work=prior&&unit&&plan.unit_id===prior.unit_key?(await db.query<{status:string;due_date:string|null}>(`SELECT status,data->>'dueDate' AS due_date FROM module_workflow_items
    WHERE tenant_id=$1 AND id=$2 AND module_slug=$3 AND item_type='industry_v1:maintenance'
    AND data->>'unitId'=$4 AND deleted_at IS NULL`,[actor.tenantId,prior.work_key,propertyModuleSlug,prior.unit_key])).rows[0]:undefined;
  return {plan,prior,digest,status,work};
 }
 async function completedBasis(db:Query,actor:PropertyActor,planId:string,dueOn:string,v:Awaited<ReturnType<typeof inspect>>){
  if(v.status==='unit-unavailable'||v.plan.next_due<=dueOn)return null;
  const check=(await db.query<Completion>(`SELECT completed_at,completed_by,observation FROM hoa_preventive_completions
    WHERE tenant_id=$1 AND plan_id=$2 AND due_on=$3::date FOR SHARE`,[actor.tenantId,planId,dueOn])).rows[0];
  if(!check)return null;
  const completedAt=check.completed_at.toISOString();
  const sourceDigest=hash(['hoa-preventive-corrective-completion-v1',actor.tenantId,planId,dueOn,v.plan.unit_id,
    v.plan.asset_label,v.plan.check_scope,v.plan.interval_days,v.plan.first_due,completedAt,check.completed_by,check.observation]);
  return {completedAt,sourceDigest,observation:check.observation};
 }
 async function createOn(db:Query,actor:PropertyActor,planId:string,dueOn:string,v:Awaited<ReturnType<typeof inspect>>,
   correction?:{dueDate:string;digest:string}){
    // Native property work-order contract validates the existing entity and reported stage.
    // The generic board never receives the private asset label, scope, plan key, or review notes.
    const contract=propertyContract.maintenance;
    const data=contract.parse({unitId:v.plan.unit_id,category:'other',priority:correction?'standard':'planned',
      description:correction?'Internal corrective follow-up after a completed preventive inspection. Manager can verify the exact occurrence.':
        'Internal preventive inspection follow-up. Manager can verify the exact occurrence in the preventive schedule.',
      dueDate:correction?.dueDate??dueOn,assignee:null,scheduledDate:null,resolution:null,reviewNote:null});
    contract.validateState({status:contract.initial,data});
    const workId=randomUUID();
    await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
       VALUES($1,$2,$3,$4,'industry_v1:maintenance',$5,$6,$7::jsonb)`,
       [workId,actor.tenantId,actor.userId,propertyModuleSlug,correction?'Preventive correction work order':'Preventive inspection work order',
        contract.initial,JSON.stringify(data)]);
    await db.query(`INSERT INTO activity_feed(tenant_id,user_id,action,entity_type,entity_id,metadata)
      VALUES($1,$2,$3,'industry_v1:maintenance',$4,$5::jsonb)`,
      [actor.tenantId,actor.userId,propertyModuleSlug+'_industry_created',workId,
       JSON.stringify({moduleSlug:propertyModuleSlug,status:contract.initial})]);
    const r=(await db.query<Receipt>(`INSERT INTO hoa_preventive_work_order_receipts
      (tenant_id,plan_id,due_on,unit_key,work_key,work_id,source_digest,recorded_by)
      VALUES($1,$2,$3::date,$4,$5,$5,$6,$7) RETURNING ${fields}`,
      [actor.tenantId,planId,dueOn,v.plan.unit_id,workId,correction?.digest??v.digest,actor.userId])).rows[0];
    return view(r);
 }
 async function lockIndustry(db:Query,actor:PropertyActor){
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['industry-v1:'+actor.tenantId+':'+propertyModuleSlug]);
 }
 async function batchWitness(db:Query,actor:PropertyActor,requestId:string,sorted:PinnedOccurrence[]){
    const digest=hash(['hoa-preventive-order-batch-v1',actor.tenantId,actor.userId,requestId,
      sorted.map(row=>[row.planId,row.dueOn,row.sourceDigest])]);
    const stored=await db.query<{actor:string;digest:string;workKeys:unknown}>(`
      SELECT created_by_user_id AS actor, data->>'digest' AS digest,data->'workKeys' AS "workKeys"
      FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3
        AND data->>'requestId'=$4 AND status='recorded' AND deleted_at IS NULL LIMIT 2 FOR SHARE
    `,[actor.tenantId,propertyModuleSlug,privateBatchKind,requestId]);
    const prior=stored.rows[0];
    if(stored.rows.length>1||(prior&&(prior.actor!==actor.userId||prior.digest!==digest)))throw conflict();
    return {digest,prior};
 }
 return {
  origin(actor:PropertyActor,workOrderId:string,expectedVersion:number){
   return managed(actor,async db=>{
    const found=await db.query<{workOrderId:string;workVersion:number;unitId:string;planId:string;dueOn:string;sourceDigest:string;workState:string}>(`
      SELECT w.id AS "workOrderId",w.version AS "workVersion",u.id AS "unitId",p.plan_id AS "planId",
       r.due_on::text AS "dueOn",r.source_digest AS "sourceDigest",w.status AS "workState"
      FROM hoa_preventive_work_order_receipts r
      JOIN hoa_preventive_plans p ON p.tenant_id=r.tenant_id AND p.plan_id=r.plan_id AND p.unit_id=r.unit_key
      JOIN module_workflow_items w ON w.tenant_id=r.tenant_id AND w.id=r.work_id AND w.id=r.work_key AND w.module_slug=$4
       AND w.item_type='industry_v1:maintenance' AND w.data->>'unitId'=r.unit_key AND w.deleted_at IS NULL
      JOIN module_workflow_items u ON u.tenant_id=r.tenant_id AND u.id=r.unit_key AND u.module_slug=$4
       AND u.item_type='industry_v1:unit' AND u.deleted_at IS NULL AND u.status='active'
      WHERE r.tenant_id=$1 AND r.work_key=$2 AND w.version=$3 FOR SHARE OF r,p,w,u
    `,[actor.tenantId,workOrderId,expectedVersion,propertyModuleSlug]);
    if(found.rows.length!==1)throw missing();
    return found.rows[0];
   });
  },
  history(actor:PropertyActor,planId:string){
   return managed(actor,async db=>{
    const samePlan=await db.query('SELECT 1 FROM hoa_preventive_plans WHERE tenant_id=$1 AND plan_id=$2 FOR SHARE',[actor.tenantId,planId]);
    if(samePlan.rowCount!==1)throw missing();
    const archive=await db.query<Receipt&{work_status:string|null}>(`
     SELECT r.due_on::text,r.unit_key,r.source_digest,r.work_key,r.recorded_at,w.status AS work_status
     FROM hoa_preventive_work_order_receipts r
     LEFT JOIN module_workflow_items w ON w.tenant_id=r.tenant_id AND w.id=r.work_id AND w.module_slug=$3
      AND w.item_type='industry_v1:maintenance' AND w.data->>'unitId'=r.unit_key AND w.deleted_at IS NULL
      AND EXISTS(SELECT 1 FROM module_workflow_items u WHERE u.tenant_id=r.tenant_id AND u.id=r.unit_key
        AND u.module_slug=$3 AND u.item_type='industry_v1:unit' AND u.deleted_at IS NULL AND u.status='active')
     WHERE r.tenant_id=$1 AND r.plan_id=$2 ORDER BY r.due_on DESC LIMIT 101
    `,[actor.tenantId,planId,propertyModuleSlug]);
    return {receipts:archive.rows.slice(0,100).map(row=>({...view(row),workState:row.work_status??'work-order-unavailable'})),
      more:archive.rows.length>100};
   });
  },
  review(actor:PropertyActor,planId:string,dueOn:string){
   return managed(actor,async db=>{
    const v=await inspect(db,actor,planId,dueOn);
    return {status:v.status,sourceDigest:v.status==='eligible'?v.digest:null,receipt:v.prior?view(v.prior):null,
     workState:v.prior?(v.work?.status??'work-order-unavailable'):null,canCreate:v.status==='eligible'&&!v.prior};
   });
  },
  reviewCorrection(actor:PropertyActor,planId:string,dueOn:string){
   return managed(actor,async db=>{
    const v=await inspect(db,actor,planId,dueOn);
    const basis=await completedBasis(db,actor,planId,dueOn,v);
    // The current native due date is a witness only if the existing receipt seals it
    // together with this exact completed inspection. Ordinary orders cannot match.
    const workDue=v.work?.due_date;
    const correctionDue=basis&&workDue&&v.prior?.source_digest===correctiveDigest(basis.sourceDigest,workDue)?workDue:null;
    return {correctionDue,status:v.status==='unit-unavailable'?'unit-unavailable':basis?'completion-verified':'completion-not-verified',
      dueOn,unitId:v.plan.unit_id,today:v.plan.today,completedAt:basis?.completedAt??null,observation:basis?.observation??null,
      sourceDigest:basis?.sourceDigest??null,
      receipt:v.prior?view(v.prior):null,workState:v.prior?(v.work?.status??'work-order-unavailable'):null,
      canCreate:Boolean(basis&&!v.prior)};
   });
  },
  createCorrection(actor:PropertyActor,planId:string,dueOn:string,input:Correction){
   return managed(actor,async db=>{
    await lockIndustry(db,actor);
    const v=await inspect(db,actor,planId,dueOn);
    const basis=await completedBasis(db,actor,planId,dueOn,v);
    if(!basis||basis.sourceDigest!==input.sourceDigest||!v.plan.unit_id)throw conflict();
    const digest=correctiveDigest(basis.sourceDigest,input.correctionDue);
    if(v.prior){
     if(v.prior.source_digest!==digest||v.prior.unit_key!==v.plan.unit_id||!v.work)throw conflict();
     return {created:false,receipt:view(v.prior)};
    }
    if(input.correctionDue<v.plan.today)throw conflict();
    return {created:true,receipt:await createOn(db,actor,planId,dueOn,v,{digest,dueDate:input.correctionDue})};
   });
  },
  reviewBatch(actor:PropertyActor,occurrences:Occurrence[]){
   return managed(actor,async db=>{
    await lockIndustry(db,actor);
    const reviewed=[];
    for(const row of ordered(occurrences)){
      const v=await inspect(db,actor,row.planId,row.dueOn);
      reviewed.push({...row,status:v.prior?'order-already-recorded':v.status,sourceDigest:!v.prior&&v.status==='eligible'?v.digest:null});
    }
    return {occurrences:reviewed,canCreate:reviewed.every(row=>row.sourceDigest!==null)};
   });
  },
  recoverBatch(actor:PropertyActor,requestId:string,occurrences:PinnedOccurrence[]){
   return managed(actor,async db=>{
    // Serialize with native creation, but never create or change any records here.
    await lockIndustry(db,actor);
    const sorted=ordered(occurrences);
    const {prior}=await batchWitness(db,actor,requestId,sorted);
    if(!prior)throw missing();
    const keys=prior.workKeys;
    if(!Array.isArray(keys)||keys.length!==sorted.length||new Set(keys).size!==keys.length)throw conflict();
    const receipts=[];
    for(const [index,row] of sorted.entries()){
      const v=await inspect(db,actor,row.planId,row.dueOn).catch(error=>{
        if(error instanceof PropertyCaseError && error.code==='HOA_CASE_NOT_FOUND')throw conflict();
        throw error;
      });
      if(!v.prior||v.prior.source_digest!==row.sourceDigest||v.prior.work_key!==keys[index])throw conflict();
      // An original receipt may survive the unit or work being retired. The
      // current work state is a separate witness, not an implied open action.
      const current=v.status==='occurrence-changed'||(v.status==='eligible'&&v.digest===row.sourceDigest);
      receipts.push({planId:row.planId,...view(v.prior),workState:current?v.work?.status??'work-order-unavailable':'work-order-unavailable'});
    }
    return {requestId,receipts};
   });
  },
  createBatch(actor:PropertyActor,requestId:string,occurrences:PinnedOccurrence[]){
   return managed(actor,async db=>{
    await lockIndustry(db,actor);
    const sorted=ordered(occurrences);
    const {digest,prior}=await batchWitness(db,actor,requestId,sorted);
    const checked=[];
    for(const row of sorted)checked.push({row,v:await inspect(db,actor,row.planId,row.dueOn)});
    if(prior){
      const keys=prior.workKeys;
      if(!Array.isArray(keys)||keys.length!==checked.length||new Set(keys).size!==keys.length)throw conflict();
      const receipts=checked.map(({row,v},index)=>{
        if(!v.prior||!v.work||v.prior.source_digest!==row.sourceDigest||v.prior.work_key!==keys[index])throw conflict();
        return {planId:row.planId,...view(v.prior)};
      });
      return {created:false,body:{requestId,receipts}};
    }
    if(checked.some(({row,v})=>v.prior||v.status!=='eligible'||!v.plan.unit_id||v.digest!==row.sourceDigest))throw conflict();
    const receipts=[];
    for(const {row,v} of checked)receipts.push({planId:row.planId,...await createOn(db,actor,row.planId,row.dueOn,v)});
    await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
      VALUES($1,$2,$3,$4,$5,'Internal preventive batch receipt','recorded',$6::jsonb)`,
      [randomUUID(),actor.tenantId,actor.userId,propertyModuleSlug,privateBatchKind,
        JSON.stringify({requestId,digest,workKeys:receipts.map(receipt=>receipt.workOrderId)})]);
    return {created:true,body:{requestId,receipts}};
   });
  },
  create(actor:PropertyActor,planId:string,dueOn:string,expectedDigest:string){
   return managed(actor,async db=>{
    // Matches the generic industry's advisory transaction lock; ordinary work-order edits serialize with creation.
    await lockIndustry(db,actor);
    const v=await inspect(db,actor,planId,dueOn);
    if(v.prior){
      if(v.prior.source_digest!==expectedDigest)throw conflict();
      return {created:false,receipt:view(v.prior)};
    }
    if(v.status!=='eligible'||v.digest!==expectedDigest||!v.plan.unit_id)throw conflict();
    return {created:true,receipt:await createOn(db,actor,planId,dueOn,v)};
   });
  },
 };
}
