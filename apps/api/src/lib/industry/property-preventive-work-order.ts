import {createHash,randomUUID} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {z} from 'zod';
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
const acceptedDigest=z.string().regex(/^[a-f0-9]{64}$/);
const acceptedId=z.string().uuid().transform(id=>id.toLowerCase());
const acceptedDay=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>{const d=new Date(value+'T00:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===value;});
export const acceptedInspectionInput=z.object({workOrderId:acceptedId,workVersion:z.number().int().min(1).max(2147483647),
 sourceDigest:acceptedDigest,workDigest:acceptedDigest,observation:z.string().trim().min(8).max(1500),
 inspectionPerformedConfirmed:z.literal(true)}).strict();
type AcceptedInspectionInput=z.infer<typeof acceptedInspectionInput>;
const privateAcceptedKind='private_hoa_preventive_accepted_inspection_v1';
const acceptedMarker=z.object({planId:acceptedId,dueOn:acceptedDay,unitId:acceptedId,workOrderId:acceptedId,
 workVersion:z.number().int().positive(),sourceDigest:acceptedDigest,workDigest:acceptedDigest,observationDigest:acceptedDigest,
 completedAt:z.string().datetime(),nextDue:acceptedDay,recordedBy:acceptedId,submittedBy:acceptedId,acceptedBy:acceptedId}).strict();
type AcceptedMarker=z.infer<typeof acceptedMarker>;
const bindingKind='private_hoa_preventive_asset_binding_v1';
const bindingInput=z.object({planDigest:acceptedDigest,assetId:acceptedId,assetVersion:z.number().int().positive(),confirmed:z.literal(true)}).strict();
export const preventiveAssetBindingInput=bindingInput;
export const preventiveBoundPlanInput=z.object({unitId:acceptedId,assetId:acceptedId,assetVersion:z.number().int().positive(),
 assetLabel:z.string().trim().min(2).max(100),checkScope:z.string().trim().min(8).max(1000),intervalDays:z.number().int().min(1).max(366),
 firstDue:acceptedDay.refine(d=>d>='2000-01-01'&&d<='2099-12-31'),confirmed:z.literal(true)}).strict();
type BoundPlanInput=z.infer<typeof preventiveBoundPlanInput>;
export const preventiveBoundPlanBatchInput=preventiveBoundPlanInput.pick({unitId:true,checkScope:true,intervalDays:true,firstDue:true,confirmed:true}).extend({
 assets:z.array(preventiveBoundPlanInput.pick({assetId:true,assetVersion:true,assetLabel:true}).extend({planId:acceptedId}).strict()).min(2).max(8)
}).strict();
export const preventiveMultiLocationBoundPlanInput=preventiveBoundPlanInput.pick({checkScope:true,intervalDays:true,firstDue:true,confirmed:true}).extend({
 assets:z.array(preventiveBoundPlanInput.pick({unitId:true,assetId:true,assetVersion:true,assetLabel:true}).extend({planId:acceptedId,unitVersion:z.number().int().positive()}).strict()).min(2).max(8)
}).strict();
type MultiLocationBoundInput=z.infer<typeof preventiveMultiLocationBoundPlanInput>;
type BoundPlanBatchInput=z.infer<typeof preventiveBoundPlanBatchInput>;
const boundPlanBatchKind='private_hoa_bound_plan_setup_batch_v1';


type BindingInput=z.infer<typeof bindingInput>;
const bindingMarker=z.object({planId:acceptedId,unitId:acceptedId,assetId:acceptedId,assetVersion:z.number().int().positive(),
 planDigest:acceptedDigest}).strict();
const successorKind='private_hoa_preventive_replacement_plan_v1';
const cadenceKind='private_hoa_preventive_cadence_successor_v1';
export const preventiveCadenceInput=z.object({newPlanId:acceptedId,sourceDigest:acceptedDigest,assetVersion:z.number().int().positive(),
 assetLabel:z.string().trim().min(2).max(100),checkScope:z.string().trim().min(8).max(1000),intervalDays:z.number().int().min(1).max(366),
 reason:z.string().trim().min(8).max(500),confirmed:z.literal(true)}).strict();
type CadenceInput=z.infer<typeof preventiveCadenceInput>;
const cadenceStored=preventiveCadenceInput.omit({confirmed:true}).extend({oldPlanId:acceptedId,assetId:acceptedId,unitId:acceptedId,firstDue:acceptedDay,
 oldScope:z.string(),oldIntervalDays:z.number().int().positive(),bindingDigest:acceptedDigest,actorId:acceptedId}).strict();
const retirementKind='private_hoa_preventive_plan_retirement_v1';
export const preventiveRetirementInput=z.object({sourceDigest:acceptedDigest,assetVersion:z.number().int().positive(),reason:z.string().trim().min(8).max(500),confirmed:z.literal(true)}).strict();
type RetirementInput=z.infer<typeof preventiveRetirementInput>;
const retirementStored=preventiveRetirementInput.omit({confirmed:true}).extend({planId:acceptedId,unitId:acceptedId,assetId:acceptedId,assetTag:z.string().min(1),nextDue:acceptedDay,actorId:acceptedId}).strict();

const physicalReplacementKind='private_hoa_asset_replacement_v1';
const physicalReplacement=z.object({oldAssetId:acceptedId,oldTag:z.string(),oldVersion:z.number().int().positive(),retiredVersion:z.number().int().positive(),newAssetId:acceptedId,newTag:z.string(),newVersion:z.literal(1),unitId:acceptedId}).strict();
export const preventiveSuccessorInput=z.object({newPlanId:acceptedId,sourceDigest:acceptedDigest,replacementAssetId:acceptedId,replacementAssetVersion:z.number().int().positive(),assetLabel:z.string().trim().min(2).max(100),firstDue:acceptedDay.refine(d=>d>='2000-01-01'&&d<='2099-12-31'),confirmed:z.literal(true)}).strict();
type SuccessorInput=z.infer<typeof preventiveSuccessorInput>;
const successorStored=preventiveSuccessorInput.omit({confirmed:true}).extend({oldPlanId:acceptedId,unitId:acceptedId,oldAssetId:acceptedId,replacementReceiptId:acceptedId,checkScope:z.string().min(8).max(1000),intervalDays:z.number().int().min(1).max(366),bindingDigest:acceptedDigest,actorId:acceptedId}).strict();
const autoKind='private_hoa_preventive_auto_order_v1';
const autoMarker=z.object({planId:acceptedId,assetId:acceptedId,assetVersion:z.number().int().positive(),bindingDigest:acceptedDigest,
 enabled:z.boolean(),authorizedBy:acceptedId}).strict();
type AutoMarker=z.infer<typeof autoMarker>;
export const preventiveAutoConfigInput=z.object({expectedVersion:z.number().int().min(0).max(2147483646),
 planDigest:acceptedDigest,assetVersion:z.number().int().positive(),enabled:z.boolean(),confirmed:z.literal(true)}).strict();
type AutoInput=z.infer<typeof preventiveAutoConfigInput>;
const privateBatchKind='private_hoa_preventive_order_batch_v1';
function ordered<T extends Occurrence>(occurrences:T[]){
 if(occurrences.length<2||occurrences.length>8||new Set(occurrences.map(row=>row.planId)).size!==occurrences.length)throw conflict();
 return [...occurrences].sort((a,b)=>a.planId.localeCompare(b.planId,'en'));
}
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const hash=(values:unknown[])=>createHash('sha256').update(JSON.stringify(values)).digest('hex');
const observationSeal=(observation:string)=>hash(['hoa-preventive-accepted-inspection-observation-v1',observation]);
const acceptedKey=(tenantId:string,planId:string,dueOn:string)=>{
 const key=hash(['hoa-preventive-accepted-inspection-storage-v1',tenantId,planId,dueOn]);
 return key.slice(0,8)+'-'+key.slice(8,12)+'-5'+key.slice(13,16)+'-a'+key.slice(17,20)+'-'+key.slice(20,32);
};
const completionView=(r:AcceptedMarker)=>({planId:r.planId,dueOn:r.dueOn,unitId:r.unitId,workOrderId:r.workOrderId,
 workVersion:r.workVersion,sourceDigest:r.sourceDigest,workDigest:r.workDigest,observationDigest:r.observationDigest,
 completedAt:r.completedAt,nextDue:r.nextDue});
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

 function planDigest(tenant:string,id:string,plan:Plan){
  return hash(['hoa-preventive-asset-binding-v1',tenant,id,plan.unit_id,plan.asset_label,plan.check_scope,plan.interval_days,plan.first_due,plan.next_due]);
 }
 async function getBinding(db:Query,actor:PropertyActor,planId:string){
  const rows=(await db.query<{data:unknown}>(`SELECT data FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2
    AND item_type=$3 AND data->>'planId'=$4 AND status='recorded' AND deleted_at IS NULL LIMIT 2 FOR SHARE`,
   [actor.tenantId,propertyModuleSlug,bindingKind,planId])).rows;
  if(!rows.length)return null;
  const marker=bindingMarker.safeParse(rows[0].data);
  if(rows.length!==1||!marker.success||marker.data.planId!==planId)throw conflict();
  return marker.data;
 }
 async function physicalAsset(db:Query,actor:PropertyActor,unitId:string,assetId:string){
  return (await db.query<{id:string;version:number;title:string;assetTag:string}>(`SELECT id,version,title,data->>'assetTag' AS "assetTag"
   FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type='industry_v1:property_asset'
   AND id=$3 AND data->>'unitId'=$4 AND status='active' AND deleted_at IS NULL FOR SHARE`,
   [actor.tenantId,propertyModuleSlug,assetId,unitId])).rows[0]??null;
 }
 async function savedSuccessor(db:Query,actor:PropertyActor,planId:string,input?:SuccessorInput){
  const rows=(await db.query<{data:unknown;status:string;version:number;deleted_at:Date|null;created_by_user_id:string|null}>(`SELECT data,status,version,deleted_at,created_by_user_id FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND data->>'oldPlanId'=$4 LIMIT 2 FOR SHARE`,[actor.tenantId,propertyModuleSlug,successorKind,planId])).rows;
  if(!rows.length)return null;
  const row=rows[0],d=successorStored.safeParse(row.data);
  if(rows.length!==1||!d.success||row.version!==1||row.status!=='recorded'||row.deleted_at||row.created_by_user_id!==d.data.actorId||d.data.oldPlanId!==planId)throw conflict();
  const v=d.data;
  if(input&&(v.actorId!==actor.userId||Object.keys(input).some(k=>k!=='confirmed'&&input[k as keyof SuccessorInput]!==v[k as keyof typeof v])))throw conflict();
  const next=(await db.query<Plan>(`SELECT unit_id,asset_label,check_scope,interval_days,first_due::text,next_due::text FROM hoa_preventive_plans WHERE tenant_id=$1 AND plan_id=$2 FOR SHARE`,[actor.tenantId,v.newPlanId])).rows[0],binding=await getBinding(db,actor,v.newPlanId);
  if(!next||next.unit_id!==v.unitId||next.asset_label!==v.assetLabel||next.check_scope!==v.checkScope||next.interval_days!==v.intervalDays||next.first_due!==v.firstDue||
    !binding||binding.unitId!==v.unitId||binding.assetId!==v.replacementAssetId||binding.assetVersion!==v.replacementAssetVersion||binding.planDigest!==v.bindingDigest)throw conflict();
  const {actorId:_actor,...visible}=v;return visible;
 }
 async function retiredPlan(db:Query,actor:PropertyActor,planId:string,input?:RetirementInput){
  const rows=(await db.query<{data:unknown;status:string;version:number;deleted_at:Date|null;created_by_user_id:string|null}>(`SELECT data,status,version,deleted_at,created_by_user_id FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND data->>'planId'=$4 LIMIT 2 FOR SHARE`,[actor.tenantId,propertyModuleSlug,retirementKind,planId])).rows;
  if(!rows.length)return null;const row=rows[0],d=retirementStored.safeParse(row.data);
  if(rows.length!==1||!d.success||row.version!==1||row.status!=='recorded'||row.deleted_at||row.created_by_user_id!==d.data.actorId||d.data.planId!==planId)throw conflict();
  if(input&&(d.data.actorId!==actor.userId||d.data.sourceDigest!==input.sourceDigest||d.data.assetVersion!==input.assetVersion||d.data.reason!==input.reason))throw conflict();
  const {actorId:_actor,...receipt}=d.data;return receipt;
 }
 async function cadenceSuccessor(db:Query,actor:PropertyActor,planId:string,input?:CadenceInput){
  const rows=(await db.query<{data:unknown;status:string;version:number;deleted_at:Date|null;created_by_user_id:string|null}>(`SELECT data,status,version,deleted_at,created_by_user_id FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND data->>'oldPlanId'=$4 LIMIT 2 FOR SHARE`,[actor.tenantId,propertyModuleSlug,cadenceKind,planId])).rows;
  if(!rows.length)return null;
  const row=rows[0],parsed=cadenceStored.safeParse(row.data);
  if(rows.length!==1||!parsed.success||row.version!==1||row.status!=='recorded'||row.deleted_at||row.created_by_user_id!==parsed.data.actorId||parsed.data.oldPlanId!==planId)throw conflict();
  const v=parsed.data;
  if(input&&(v.actorId!==actor.userId||Object.keys(input).some(k=>k!=='confirmed'&&input[k as keyof CadenceInput]!==v[k as keyof typeof v])))throw conflict();
  const old=(await db.query<Plan>(`SELECT unit_id,check_scope,interval_days,next_due::text FROM hoa_preventive_plans WHERE tenant_id=$1 AND plan_id=$2 FOR SHARE`,[actor.tenantId,planId])).rows[0];
  const next=(await db.query<Plan>(`SELECT unit_id,asset_label,check_scope,interval_days,first_due::text,next_due::text FROM hoa_preventive_plans WHERE tenant_id=$1 AND plan_id=$2 FOR SHARE`,[actor.tenantId,v.newPlanId])).rows[0];
  const oldBinding=await getBinding(db,actor,planId),binding=await getBinding(db,actor,v.newPlanId);
  if(!old||old.unit_id!==v.unitId||old.check_scope!==v.oldScope||old.interval_days!==v.oldIntervalDays||old.next_due!==v.firstDue||
    !oldBinding||oldBinding.assetId!==v.assetId||!next||next.unit_id!==v.unitId||next.asset_label!==v.assetLabel||next.check_scope!==v.checkScope||
    next.interval_days!==v.intervalDays||next.first_due!==v.firstDue||!binding||binding.unitId!==v.unitId||binding.assetId!==v.assetId||
    binding.assetVersion!==v.assetVersion||binding.planDigest!==v.bindingDigest)throw conflict();
  const {actorId:_actor,...receipt}=v;return receipt;
 }
 async function cadenceReview(db:Query,actor:PropertyActor,planId:string){
  const plan=await currentPlan(db,actor,planId),binding=await getBinding(db,actor,planId);
  if(!binding||binding.unitId!==plan.unit_id||await retiredPlan(db,actor,planId)||await savedSuccessor(db,actor,planId))throw conflict();
  const saved=await cadenceSuccessor(db,actor,planId);if(saved)return {planId,unitId:binding.unitId,sourceDigest:null,candidate:null,successor:saved};
  const asset=await physicalAsset(db,actor,binding.unitId,binding.assetId);
  const unit=await db.query(`SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type='industry_v1:unit' AND id=$3 AND status='active' AND deleted_at IS NULL FOR SHARE`,[actor.tenantId,propertyModuleSlug,binding.unitId]);
  if(!asset||unit.rowCount!==1||plan.next_due<=plan.today)throw conflict();
  const auto=await autoConfigRow(db,actor,planId);if(auto?.data.enabled)throw conflict();
  const open=await db.query(`SELECT 1 FROM hoa_preventive_work_order_receipts w LEFT JOIN module_workflow_items i
    ON i.id=w.work_key AND i.tenant_id=w.tenant_id AND i.module_slug=$3 AND i.item_type='industry_v1:maintenance' AND i.deleted_at IS NULL
    WHERE w.tenant_id=$1 AND w.plan_id=$2 AND (i.id IS NULL OR i.status<>'accepted' OR w.due_on=$4::date) LIMIT 1`,[actor.tenantId,planId,propertyModuleSlug,plan.next_due]);
  const missed=await db.query(`SELECT 1 FROM hoa_preventive_exceptions WHERE tenant_id=$1 AND plan_id=$2 AND original_due=$3::date LIMIT 1`,[actor.tenantId,planId,plan.next_due]);
  if(open.rows.length||missed.rows.length)throw conflict();
  const sourceDigest=hash([cadenceKind,actor.tenantId,actor.userId,planDigest(actor.tenantId,planId,plan),binding,asset]);
  return {planId,unitId:binding.unitId,sourceDigest,candidate:{...asset,assetLabel:plan.asset_label,checkScope:plan.check_scope,intervalDays:plan.interval_days,nextDue:plan.next_due},successor:null};
 }
 async function retirementReview(db:Query,actor:PropertyActor,planId:string){
  const plan=await currentPlan(db,actor,planId),binding=await getBinding(db,actor,planId);
  if(!binding||binding.unitId!==plan.unit_id)throw conflict();
  const saved=await retiredPlan(db,actor,planId);if(saved){if(saved.unitId!==binding.unitId||saved.assetId!==binding.assetId||saved.nextDue!==plan.next_due)throw conflict();return {planId,unitId:binding.unitId,sourceDigest:null,asset:null,retirement:saved};}
  if(await savedSuccessor(db,actor,planId)||await cadenceSuccessor(db,actor,planId))throw conflict();
  const replacement=await db.query(`SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND data->>'oldAssetId'=$4 LIMIT 1`,[actor.tenantId,propertyModuleSlug,physicalReplacementKind,binding.assetId]);
  if(replacement.rows.length)throw conflict();
  const unit=await db.query(`SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type='industry_v1:unit' AND id=$3 AND status='active' AND deleted_at IS NULL FOR SHARE`,[actor.tenantId,propertyModuleSlug,binding.unitId]);if(unit.rowCount!==1)throw missing();
  const asset=(await db.query<{id:string;version:number;title:string;assetTag:string;retiredReason:string}>(`SELECT id,version,title,data->>'assetTag' AS "assetTag",data->>'retiredReason' AS "retiredReason" FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type='industry_v1:property_asset' AND id=$3 AND data->>'unitId'=$4 AND status='retired' AND deleted_at IS NULL FOR SHARE`,[actor.tenantId,propertyModuleSlug,binding.assetId,binding.unitId])).rows[0];
  if(!asset||asset.version<=binding.assetVersion||!asset.assetTag||!asset.retiredReason||asset.retiredReason.length<8)throw conflict();
  const auto=await autoConfigRow(db,actor,planId);if(auto?.data.enabled)throw conflict();
  const unresolved=await db.query(`SELECT 1 FROM hoa_preventive_work_order_receipts w LEFT JOIN module_workflow_items i ON i.id=w.work_key AND i.tenant_id=w.tenant_id AND i.module_slug=$3 AND i.item_type='industry_v1:maintenance' AND i.deleted_at IS NULL WHERE w.tenant_id=$1 AND w.plan_id=$2 AND (i.id IS NULL OR i.status<>'accepted' OR w.due_on=$4::date) LIMIT 1`,[actor.tenantId,planId,propertyModuleSlug,plan.next_due]);if(unresolved.rows.length)throw conflict();
  const sourceDigest=hash(['hoa-preventive-retirement-v1',actor.tenantId,actor.userId,planDigest(actor.tenantId,planId,plan),binding,asset]);
  return {planId,unitId:binding.unitId,sourceDigest,asset:{...asset,nextDue:plan.next_due},retirement:null};
 }
 async function replacementPlanReview(db:Query,actor:PropertyActor,planId:string){
  const plan=await currentPlan(db,actor,planId),binding=await getBinding(db,actor,planId);
  if(!binding||binding.unitId!==plan.unit_id||await retiredPlan(db,actor,planId)||await cadenceSuccessor(db,actor,planId))throw conflict();
  const saved=await savedSuccessor(db,actor,planId);if(saved)return {planId,unitId:binding.unitId,sourceDigest:null,replacement:null,successor:saved};
  const activeUnit=await db.query(`SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type='industry_v1:unit' AND id=$3 AND status='active' AND deleted_at IS NULL FOR SHARE`,[actor.tenantId,propertyModuleSlug,binding.unitId]);
  if(activeUnit.rowCount!==1)throw missing();
  if(await physicalAsset(db,actor,binding.unitId,binding.assetId))throw conflict();
  const auto=await autoConfigRow(db,actor,planId);if(auto?.data.enabled)throw conflict();
  const marker=(await db.query<{id:string;status:string;version:number;deleted_at:Date|null;data:{receipt?:string;receiptDigest?:string;oldAssetId?:string;newAssetId?:string}}>(`SELECT id,status,version,deleted_at,data FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND data->>'oldAssetId'=$4 LIMIT 2 FOR SHARE`,[actor.tenantId,propertyModuleSlug,physicalReplacementKind,binding.assetId])).rows;
  if(marker.length!==1||marker[0].status!=='recorded'||marker[0].deleted_at||marker[0].version!==1)throw conflict();
  const m=marker[0],r=physicalReplacement.safeParse(typeof m.data.receipt==='string'?JSON.parse(m.data.receipt):null);
  if(!r.success||createHash('sha256').update(JSON.stringify(r.data)).digest('hex')!==m.data.receiptDigest||r.data.oldAssetId!==binding.assetId||r.data.newAssetId!==m.data.newAssetId||r.data.unitId!==binding.unitId||r.data.retiredVersion!==r.data.oldVersion+1)throw conflict();
  const old=(await db.query<{version:number;status:string;data:Record<string,unknown>}>(`SELECT version,status,data FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type='industry_v1:property_asset' AND id=$3 AND deleted_at IS NULL FOR SHARE`,[actor.tenantId,propertyModuleSlug,binding.assetId])).rows[0];
  const asset=await physicalAsset(db,actor,binding.unitId,r.data.newAssetId),replacement=(await db.query<{data:Record<string,unknown>}>(`SELECT data FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND module_slug=$3 AND item_type='industry_v1:property_asset' AND status='active' AND deleted_at IS NULL FOR SHARE`,[actor.tenantId,r.data.newAssetId,propertyModuleSlug])).rows[0];
  if(!old||old.status!=='retired'||old.version!==r.data.retiredVersion||old.data.assetTag!==r.data.oldTag||old.data.unitId!==binding.unitId||
    !asset||!replacement||asset.assetTag!==r.data.newTag||replacement.data.locationKind!==old.data.locationKind||replacement.data.category!==old.data.category||asset.version<r.data.newVersion)throw conflict();
  // Never abandon unsatisfied generated work, or automatically move old
  // inspection evidence onto another physical asset.
  const open=await db.query(`SELECT 1 FROM hoa_preventive_work_order_receipts w LEFT JOIN module_workflow_items i ON i.id=w.work_key AND i.tenant_id=w.tenant_id AND i.module_slug=$3 AND i.item_type='industry_v1:maintenance' AND i.deleted_at IS NULL
    WHERE w.tenant_id=$1 AND w.plan_id=$2 AND (i.id IS NULL OR i.status<>'accepted' OR w.due_on=$4::date) LIMIT 1`,[actor.tenantId,planId,propertyModuleSlug,plan.next_due]);
  if(open.rows.length)throw conflict();
  const existing=await db.query(`SELECT 1 FROM module_workflow_items i JOIN hoa_preventive_plans p ON p.tenant_id=i.tenant_id AND p.plan_id::text=i.data->>'planId'
   WHERE i.tenant_id=$1 AND i.module_slug=$2 AND i.item_type=$3 AND i.data->>'assetId'=$4 AND p.check_scope=$5 AND p.interval_days=$6 LIMIT 1`,
   [actor.tenantId,propertyModuleSlug,bindingKind,asset.id,plan.check_scope,plan.interval_days]);
  if(existing.rows.length)throw conflict();
  const sourceDigest=hash(['hoa-replacement-plan-v1',actor.tenantId,actor.userId,planDigest(actor.tenantId,planId,plan),binding,m.id,m.data.receiptDigest,asset]);
  return {planId,unitId:binding.unitId,sourceDigest,replacement:{...asset,oldAssetId:binding.assetId,receiptId:m.id,checkScope:plan.check_scope,intervalDays:plan.interval_days,today:plan.today,oldNextDue:plan.next_due},successor:null};
 }
 async function autoAuthority(db:Query,actor:PropertyActor){
  // Automation intentionally narrower than interactive manager access:
  // actual owner/admin membership + explicit current write grant + explicit
  // active tenant entitlement. All witness rows are locked until commit.
  const auth=await db.query(`SELECT m.id FROM tenant_users m JOIN users u ON u.id=m.user_id
   JOIN tenants t ON t.id=m.tenant_id JOIN modules mod ON mod.slug=$3
   JOIN tenant_modules tm ON tm.tenant_id=t.id AND tm.module_id=mod.id
   JOIN tenant_user_module_access g ON g.tenant_id=t.id AND g.user_id=u.id AND g.module_id=mod.id
   WHERE m.tenant_id=$1 AND m.user_id=$2 AND m.role IN ('owner','admin') AND u.status='active' AND u.deleted_at IS NULL
    AND t.status='active' AND mod.archived_at IS NULL AND mod.status IN ('live','active','beta')
    AND tm.status IN ('enabled','trial','purchased','beta') AND g.access_level IN ('user','manager','module_user','module_admin')
   FOR SHARE OF m,u,t,mod,tm,g`,[actor.tenantId,actor.userId,propertyModuleSlug]);
  if(auth.rowCount!==1)throw noManager();
 }
 async function autoConfigRow(db:Query,actor:PropertyActor,planId:string){
  const rows=(await db.query<{id:string;version:number;data:unknown;created_by_user_id:string|null}>(`SELECT id,version,data,created_by_user_id FROM module_workflow_items
    WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND data->>'planId'=$4 AND status='recorded' AND deleted_at IS NULL
    LIMIT 2 FOR UPDATE`,[actor.tenantId,propertyModuleSlug,autoKind,planId])).rows;
  if(!rows.length)return null;
  const marker=autoMarker.safeParse(rows[0].data);
  if(rows.length!==1||!marker.success||marker.data.planId!==planId||marker.data.authorizedBy!==rows[0].created_by_user_id)throw conflict();
  return {id:rows[0].id,version:rows[0].version,data:marker.data};
 }
 async function currentPlan(db:Query,actor:PropertyActor,planId:string){
  const plan=(await db.query<Plan>(`SELECT unit_id,asset_label,check_scope,interval_days,first_due::text,next_due::text,((now() AT TIME ZONE 'UTC')::date)::text AS today
    FROM hoa_preventive_plans WHERE tenant_id=$1 AND plan_id=$2 FOR UPDATE`,[actor.tenantId,planId])).rows[0];
  if(!plan?.unit_id)throw missing();return plan;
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
  const binding=await getBinding(db,actor,planId);
  if(binding&&binding.unitId!==plan.unit_id)throw conflict();
  const asset=binding?await physicalAsset(db,actor,binding.unitId,binding.assetId):null;
  const pinned=prior&&binding?(await db.query<{asset_id:string;asset_version:string}>(`SELECT data->>'assetId' AS asset_id,data->>'assetVersion' AS asset_version FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND module_slug=$3 AND item_type='industry_v1:maintenance' AND deleted_at IS NULL`,[actor.tenantId,prior.work_key,propertyModuleSlug])).rows[0]:null;
  const version=prior&&binding?(pinned?.asset_id===binding.assetId&&/^[1-9]\d*$/.test(pinned.asset_version)?Number(pinned.asset_version):null):asset?.version??null;
  const baseDigest=hash(['hoa-preventive-order-source-v1',actor.tenantId,planId,dueOn,plan.unit_id,plan.asset_label,
   plan.check_scope,plan.interval_days,plan.first_due,held?.review_due??null,held?.recorded_at.toISOString()??null]);
  const digest=binding?hash(['hoa-preventive-physical-order-v1',baseDigest,binding.assetId,version]):baseDigest;
  const status=await retiredPlan(db,actor,planId)||binding&&!asset&&!prior?'asset-unavailable':!unit?'unit-unavailable':await cadenceSuccessor(db,actor,planId)?'occurrence-changed':plan.next_due!==dueOn?'occurrence-changed':
    dueOn>plan.today?'not-due':held&&held.review_due>plan.today?'internal-review-hold':'eligible';
  const work=prior&&unit&&plan.unit_id===prior.unit_key?(await db.query<{status:string;due_date:string|null}>(`SELECT status,data->>'dueDate' AS due_date FROM module_workflow_items
    WHERE tenant_id=$1 AND id=$2 AND module_slug=$3 AND item_type='industry_v1:maintenance'
    AND data->>'unitId'=$4 AND deleted_at IS NULL`,[actor.tenantId,prior.work_key,propertyModuleSlug,prior.unit_key])).rows[0]:undefined;
  return {plan,prior,digest,status,work,binding,asset,assetVersion:version};
 }
 async function completedBasis(db:Query,actor:PropertyActor,planId:string,dueOn:string,v:Awaited<ReturnType<typeof inspect>>){
  if(['unit-unavailable','asset-unavailable'].includes(v.status)||v.plan.next_due<=dueOn)return null;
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
      dueDate:correction?.dueDate??dueOn,...(v.binding?{assetId:v.binding.assetId,assetVersion:v.assetVersion,assetReviewConfirmed:true}:{}),assignee:null,scheduledDate:null,resolution:null,reviewNote:null});
    contract.validateState({status:contract.initial,data});
    if(v.binding){
     const duplicate=await db.query(`SELECT id FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type='industry_v1:maintenance'
      AND deleted_at IS NULL AND status<>'accepted' AND data->>'assetId'=$3 AND data->>'dueDate'=$4 AND data->>'category'=$5 AND data->>'description'=$6 LIMIT 1`,
      [actor.tenantId,propertyModuleSlug,v.binding.assetId,data.dueDate,data.category,data.description]);
     if(duplicate.rowCount)throw conflict();
    }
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
 // The existing native accepted work has a durable transition audit. Never
 // trust a free-text assignee as identity, a corrective receipt, or a later
 // re-written accepted version. The accepting manager must differ from the
 // authenticated submitting actor; so must the manager recording inspection.
 async function acceptedBasis(db:Query,actor:PropertyActor,planId:string,dueOn:string,v:Awaited<ReturnType<typeof inspect>>){
  if(!v.plan.unit_id||!v.prior||v.prior.unit_key!==v.plan.unit_id||v.prior.source_digest!==v.digest||
    !['eligible','occurrence-changed'].includes(v.status)||dueOn>v.plan.today)return null;
  const row=(await db.query<{id:string;title:string;version:number;status:string;data:unknown}>(`
    SELECT w.id,w.title,w.version,w.status,w.data FROM hoa_preventive_work_order_receipts r
    JOIN module_workflow_items w ON w.id=r.work_id AND w.id=r.work_key AND w.tenant_id=r.tenant_id
      AND w.module_slug=$4 AND w.item_type='industry_v1:maintenance' AND w.deleted_at IS NULL
      AND w.data->>'unitId'=r.unit_key
    WHERE r.tenant_id=$1 AND r.plan_id=$2 AND r.due_on=$3::date FOR SHARE OF r,w
  `,[actor.tenantId,planId,dueOn,propertyModuleSlug])).rows[0];
  if(!row||row.status!=='accepted'||row.id!==v.prior.work_key||row.version<3)return null;
  let data:ReturnType<typeof propertyContract.maintenance.parse>;
  try{
   data=propertyContract.maintenance.parse(row.data);propertyContract.maintenance.validateState({status:'accepted',data});
  }catch{return null;}
  if(v.binding&&(data.assetId!==v.binding.assetId||data.assetVersion!==v.assetVersion))return null;
  if(data.unitId!==v.plan.unit_id||data.priority!=='planned'||data.category!=='other'||data.dueDate!==dueOn||
    row.title!=='Preventive inspection work order'||data.description!=='Internal preventive inspection follow-up. Manager can verify the exact occurrence in the preventive schedule.'||
    typeof data.resolution!=='string'||typeof data.reviewNote!=='string')return null;
  const history=(await db.query<{user_id:string|null;version:string;from_state:string;to_state:string}>(`
    SELECT user_id,metadata->>'version' AS version,metadata->>'from' AS from_state,metadata->>'status' AS to_state
    FROM activity_feed WHERE tenant_id=$1 AND entity_id=$2 AND action=$3 AND entity_type='industry_v1:maintenance'
      AND metadata->>'moduleSlug'=$4 AND metadata->>'version'=ANY($5::text[]) FOR SHARE
  `,[actor.tenantId,row.id,propertyModuleSlug+'_industry_updated',propertyModuleSlug,[String(row.version-1),String(row.version)]])).rows;
  const submitted=history.find(e=>e.version===String(row.version-1)&&e.from_state==='scheduled'&&e.to_state==='awaiting_acceptance');
  const accepted=history.find(e=>e.version===String(row.version)&&e.from_state==='awaiting_acceptance'&&e.to_state==='accepted');
  if(history.length!==2||!submitted?.user_id||!accepted?.user_id||submitted.user_id===accepted.user_id||submitted.user_id===actor.userId)return null;
  const workDigest=hash(['hoa-preventive-accepted-inspection-source-v1',actor.tenantId,planId,dueOn,v.plan.unit_id,row.id,row.version,v.digest,
    row.title,data.unitId,data.category,data.priority,data.description,data.dueDate,data.assignee,data.scheduledDate,data.resolution,data.reviewNote,
    submitted.user_id,accepted.user_id]);
  return {planId,dueOn,unitId:v.plan.unit_id,workOrderId:row.id,workVersion:row.version,sourceDigest:v.digest,workDigest,
    resolution:data.resolution,reviewNote:data.reviewNote,submittedBy:submitted.user_id,acceptedBy:accepted.user_id};
 }
 async function linkedCompletion(db:Query,actor:PropertyActor,planId:string,dueOn:string){
  const r=await db.query<{created_by_user_id:string|null;data:unknown}>(`SELECT created_by_user_id,data FROM module_workflow_items
    WHERE tenant_id=$1 AND id=$2 AND module_slug=$3 AND item_type=$4 AND status='recorded' AND deleted_at IS NULL FOR SHARE`,
    [actor.tenantId,acceptedKey(actor.tenantId,planId,dueOn),propertyModuleSlug,privateAcceptedKind]);
  if(!r.rows.length)return null;
  const parsed=acceptedMarker.safeParse(r.rows[0].data);
  if(!parsed.success||parsed.data.recordedBy!==r.rows[0].created_by_user_id||parsed.data.planId!==planId||parsed.data.dueOn!==dueOn)throw conflict();
  return parsed.data;
 }
 function matchesAccepted(basis:NonNullable<Awaited<ReturnType<typeof acceptedBasis>>>,input:AcceptedInspectionInput){
  return basis.workOrderId===input.workOrderId&&basis.workVersion===input.workVersion&&basis.sourceDigest===input.sourceDigest&&basis.workDigest===input.workDigest;
 }
 async function restoreAcceptedInspection(db:Query,actor:PropertyActor,planId:string,dueOn:string,input:AcceptedInspectionInput,
   v:Awaited<ReturnType<typeof inspect>>,basis:NonNullable<Awaited<ReturnType<typeof acceptedBasis>>>,marker:AcceptedMarker){
  if(marker.recordedBy!==actor.userId||!matchesAccepted(basis,input)||marker.workOrderId!==basis.workOrderId||marker.workVersion!==basis.workVersion||
    marker.sourceDigest!==basis.sourceDigest||marker.workDigest!==basis.workDigest||marker.unitId!==basis.unitId||marker.submittedBy!==basis.submittedBy||
    marker.acceptedBy!==basis.acceptedBy||marker.observationDigest!==observationSeal(input.observation)||v.plan.next_due<marker.nextDue||v.plan.next_due<=dueOn)throw conflict();
  const old=(await db.query<Completion>(`SELECT completed_at,completed_by,observation FROM hoa_preventive_completions
    WHERE tenant_id=$1 AND plan_id=$2 AND due_on=$3::date FOR SHARE`,[actor.tenantId,planId,dueOn])).rows[0];
  const next=new Date(Date.parse(dueOn+'T00:00:00Z')+v.plan.interval_days*86400000).toISOString().slice(0,10);
  if(!old||old.completed_by!==actor.userId||old.completed_at.toISOString()!==marker.completedAt||observationSeal(old.observation)!==marker.observationDigest||next!==marker.nextDue)throw conflict();
  return completionView(marker);
 }
 async function recordAcceptedOn(db:Query,actor:PropertyActor,planId:string,dueOn:string,input:AcceptedInspectionInput,allowReplay:boolean){
    const v=await inspect(db,actor,planId,dueOn),basis=await acceptedBasis(db,actor,planId,dueOn,v);
    if(!basis||!matchesAccepted(basis,input))throw conflict();
    const marker=await linkedCompletion(db,actor,planId,dueOn);
    if(marker){if(!allowReplay)throw conflict();return {created:false,receipt:await restoreAcceptedInspection(db,actor,planId,dueOn,input,v,basis,marker)};}
    if(v.status!=='eligible')throw conflict();
    // Ordinary native completion and this explicit linked completion serialize on
    // the exact plan lock. An already completed inspection cannot be adopted.
    const prior=await db.query(`SELECT 1 FROM hoa_preventive_completions WHERE tenant_id=$1 AND plan_id=$2 AND due_on=$3::date`,[actor.tenantId,planId,dueOn]);
    if(prior.rowCount)throw conflict();
    const wrote=(await db.query<{completed_at:Date}>(`INSERT INTO hoa_preventive_completions(tenant_id,plan_id,due_on,completed_by,observation)
      VALUES($1,$2,$3::date,$4,$5) RETURNING completed_at`,[actor.tenantId,planId,dueOn,actor.userId,input.observation])).rows[0];
    const advanced=(await db.query<{next_due:string}>(`UPDATE hoa_preventive_plans SET next_due=next_due+interval_days
      WHERE tenant_id=$1 AND plan_id=$2 AND next_due=$3::date RETURNING next_due::text`,[actor.tenantId,planId,dueOn])).rows[0];
    if(!wrote||!advanced)throw conflict();
    const saved:AcceptedMarker={planId,dueOn,unitId:basis.unitId,workOrderId:basis.workOrderId,workVersion:basis.workVersion,sourceDigest:basis.sourceDigest,
      workDigest:basis.workDigest,observationDigest:observationSeal(input.observation),completedAt:wrote.completed_at.toISOString(),
      nextDue:advanced.next_due,recordedBy:actor.userId,submittedBy:basis.submittedBy,acceptedBy:basis.acceptedBy};
    await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
      VALUES($1,$2,$3,$4,$5,'Private linked performed preventive inspection','recorded',$6::jsonb)`,
      [acceptedKey(actor.tenantId,planId,dueOn),actor.tenantId,actor.userId,propertyModuleSlug,privateAcceptedKind,JSON.stringify(saved)]);
    return {created:true,receipt:completionView(saved)};
 }
 async function createBoundPlanOn(db:Query,actor:PropertyActor,planId:string,input:BoundPlanInput,mode:'normal'|'new'|'recover'){
    const unit=await db.query(`SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND id=$3
      AND item_type='industry_v1:unit' AND status='active' AND deleted_at IS NULL FOR SHARE`,[actor.tenantId,propertyModuleSlug,input.unitId]);
    if(unit.rowCount!==1)throw missing();
    const existing=(await db.query<Plan & {created_by:string|null}>(`SELECT unit_id,asset_label,check_scope,interval_days,first_due::text,next_due::text,created_by
      FROM hoa_preventive_plans WHERE tenant_id=$1 AND plan_id=$2 FOR UPDATE`,[actor.tenantId,planId])).rows[0];
    const initial={unit_id:input.unitId,asset_label:input.assetLabel,check_scope:input.checkScope,interval_days:input.intervalDays,first_due:input.firstDue,next_due:input.firstDue,today:input.firstDue};
    const binding={planId,unitId:input.unitId,assetId:input.assetId,assetVersion:input.assetVersion,planDigest:planDigest(actor.tenantId,planId,initial)};
    const receipt={planId,unitId:input.unitId,assetId:input.assetId,assetVersion:input.assetVersion,assetLabel:input.assetLabel,checkScope:input.checkScope,intervalDays:input.intervalDays,firstDue:input.firstDue,bindingDigest:binding.planDigest};
    const commandDigest=hash(['hoa-bound-plan-setup-v1',actor.tenantId,actor.userId,receipt]);
    if(existing){
     if(mode==='new')throw conflict();
     const marker=await db.query(`SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type='private_hoa_bound_plan_setup_v1'
       AND created_by_user_id=$3 AND data->>'planId'=$4 AND data->>'digest'=$5 AND status='recorded' AND version=1 AND deleted_at IS NULL FOR SHARE`,
       [actor.tenantId,propertyModuleSlug,actor.userId,planId,commandDigest]);
     if(marker.rows.length!==1)throw conflict();
     const saved=await getBinding(db,actor,planId);
     if(existing.created_by!==actor.userId||existing.unit_id!==initial.unit_id||existing.asset_label!==initial.asset_label||existing.check_scope!==initial.check_scope||
       existing.interval_days!==initial.interval_days||existing.first_due!==initial.first_due||!saved||JSON.stringify(saved)!==JSON.stringify(binding))throw conflict();
     return {created:false,receipt};
    }
    if(mode==='recover')throw conflict();
    const asset=await physicalAsset(db,actor,input.unitId,input.assetId);
    if(!asset||asset.version!==input.assetVersion)throw conflict();
    const duplicate=await db.query(`SELECT 1 FROM module_workflow_items b JOIN hoa_preventive_plans p ON p.tenant_id=b.tenant_id AND p.plan_id::text=b.data->>'planId'
      WHERE b.tenant_id=$1 AND b.module_slug=$2 AND b.item_type=$3 AND b.status='recorded' AND b.deleted_at IS NULL
       AND b.data->>'assetId'=$4 AND p.check_scope=$5 AND p.interval_days=$6 LIMIT 1`,[actor.tenantId,propertyModuleSlug,bindingKind,input.assetId,input.checkScope,input.intervalDays]);
    if(duplicate.rows.length)throw conflict();
    const created=await db.query(`INSERT INTO hoa_preventive_plans(tenant_id,plan_id,unit_id,created_by,asset_label,check_scope,interval_days,first_due,next_due)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8::date,$8::date) ON CONFLICT DO NOTHING RETURNING plan_id`,
      [actor.tenantId,planId,input.unitId,actor.userId,input.assetLabel,input.checkScope,input.intervalDays,input.firstDue]);
    if(created.rowCount!==1)throw conflict();
    await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
      VALUES($1,$2,$3,$4,$5,'Preventive physical asset binding','recorded',$6::jsonb)`,
      [randomUUID(),actor.tenantId,actor.userId,propertyModuleSlug,bindingKind,JSON.stringify(binding)]);
    await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
      VALUES($1,$2,$3,$4,'private_hoa_bound_plan_setup_v1','Reviewed atomic asset plan setup','recorded',$5::jsonb)`,
      [randomUUID(),actor.tenantId,actor.userId,propertyModuleSlug,JSON.stringify({planId,digest:commandDigest})]);
    return {created:true,receipt};
 }
 return {
  acceptedInspectionReview(actor:PropertyActor,planId:string,dueOn:string){
   return managed(actor,async db=>{
    await lockIndustry(db,actor);
    const v=await inspect(db,actor,planId,dueOn);
    if(v.status!=='eligible'||await linkedCompletion(db,actor,planId,dueOn))return {status:'unavailable',basis:null};
    const prior=await db.query(`SELECT 1 FROM hoa_preventive_completions WHERE tenant_id=$1 AND plan_id=$2 AND due_on=$3::date`,[actor.tenantId,planId,dueOn]);
    if(prior.rowCount)return {status:'unavailable',basis:null};
    const basis=await acceptedBasis(db,actor,planId,dueOn,v);
    if(!basis)return {status:'unavailable',basis:null};
    return {status:'reviewable',basis:{planId:basis.planId,dueOn:basis.dueOn,unitId:basis.unitId,workOrderId:basis.workOrderId,
      workVersion:basis.workVersion,sourceDigest:basis.sourceDigest,workDigest:basis.workDigest,resolution:basis.resolution,reviewNote:basis.reviewNote,
      nextDueIfRecorded:new Date(Date.parse(dueOn+'T00:00:00Z')+v.plan.interval_days*86400000).toISOString().slice(0,10)}};
   });
  },
  recordAcceptedInspection(actor:PropertyActor,planId:string,dueOn:string,input:AcceptedInspectionInput){
   return managed(actor,async db=>{await lockIndustry(db,actor);return recordAcceptedOn(db,actor,planId,dueOn,input,true);});
  },
  recordAcceptedInspectionBatch(actor:PropertyActor,entries:{planId:string;dueOn:string;inspection:AcceptedInspectionInput}[]){
   const selected=ordered(entries);
   return managed(actor,async db=>{
    await lockIndustry(db,actor);
    const receipts=[];
    // Every selected exact source has the original authority and observation checks. Transaction rollback protects all other occurrences if one fails.
    for(const entry of selected){const result=await recordAcceptedOn(db,actor,entry.planId,entry.dueOn,entry.inspection,false);receipts.push(result.receipt);}
    return {receipts};
   });
  },
  recoverAcceptedInspection(actor:PropertyActor,planId:string,dueOn:string,input:AcceptedInspectionInput){
   return managed(actor,async db=>{
    await lockIndustry(db,actor);
    const v=await inspect(db,actor,planId,dueOn),basis=await acceptedBasis(db,actor,planId,dueOn,v),marker=await linkedCompletion(db,actor,planId,dueOn);
    if(!basis||!marker)throw conflict();
    return restoreAcceptedInspection(db,actor,planId,dueOn,input,v,basis,marker);
   });
  },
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
  assetBinding(actor:PropertyActor,planId:string){
   return managed(actor,async db=>{
    await lockIndustry(db,actor);
    const plan=(await db.query<Plan>(`SELECT unit_id,asset_label,check_scope,interval_days,first_due::text,next_due::text
      FROM hoa_preventive_plans WHERE tenant_id=$1 AND plan_id=$2 FOR UPDATE`,[actor.tenantId,planId])).rows[0];
    if(!plan?.unit_id)throw missing();
    const existing=await getBinding(db,actor,planId);
    const eligible=(await db.query(`SELECT id FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND module_slug=$3
      AND item_type='industry_v1:unit' AND status='active' AND deleted_at IS NULL FOR SHARE`,[actor.tenantId,plan.unit_id,propertyModuleSlug])).rowCount===1;
    if(!eligible)throw missing();
    const history=await db.query(`SELECT 1 FROM hoa_preventive_work_order_receipts WHERE tenant_id=$1 AND plan_id=$2
      UNION ALL SELECT 1 FROM hoa_preventive_completions WHERE tenant_id=$1 AND plan_id=$2 LIMIT 1`,[actor.tenantId,planId]);
    const assets=existing||history.rowCount?[]:(await db.query<{id:string;version:number;title:string;assetTag:string}>(`SELECT id,version,title,data->>'assetTag' AS "assetTag"
      FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type='industry_v1:property_asset'
      AND data->>'unitId'=$3 AND status='active' AND deleted_at IS NULL ORDER BY title,id LIMIT 51`,[actor.tenantId,propertyModuleSlug,plan.unit_id])).rows;
    return {planId,unitId:plan.unit_id,planDigest:planDigest(actor.tenantId,planId,plan),binding:existing,
      currentAsset:existing?await physicalAsset(db,actor,plan.unit_id,existing.assetId):null,canBind:!existing&&!history.rowCount,
      assets:assets.slice(0,50),more:assets.length>50};
   });
  },
  boundPlanOptions(actor:PropertyActor,unitId:string){
   return managed(actor,async db=>{
    const unit=await db.query(`SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND id=$3
      AND item_type='industry_v1:unit' AND status='active' AND deleted_at IS NULL FOR SHARE`,[actor.tenantId,propertyModuleSlug,unitId]);
    if(unit.rowCount!==1)throw missing();
    const assets=(await db.query<{id:string;version:number;title:string;assetTag:string}>(`SELECT id,version,title,data->>'assetTag' AS "assetTag"
      FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type='industry_v1:property_asset'
      AND data->>'unitId'=$3 AND status='active' AND deleted_at IS NULL ORDER BY title,id LIMIT 51`,[actor.tenantId,propertyModuleSlug,unitId])).rows;
    return {unitId,assets:assets.slice(0,50),more:assets.length>50};
   });
  },
  multiLocationBoundOptions(actor:PropertyActor){
   return managed(actor,async db=>{
    const assets=(await db.query<{id:string;version:number;title:string;assetTag:string;unitId:string;unitVersion:number;propertyName:string;unitCode:string}>(`SELECT a.id,a.version,a.title,a.data->>'assetTag' AS "assetTag",u.id AS "unitId",u.version AS "unitVersion",u.data->>'propertyName' AS "propertyName",u.data->>'unitCode' AS "unitCode"
      FROM module_workflow_items a JOIN module_workflow_items u ON u.tenant_id=a.tenant_id AND u.id=a.data->>'unitId'
      WHERE a.tenant_id=$1 AND a.module_slug=$2 AND u.module_slug=a.module_slug AND a.item_type='industry_v1:property_asset' AND u.item_type='industry_v1:unit'
       AND a.status='active' AND u.status='active' AND a.deleted_at IS NULL AND u.deleted_at IS NULL ORDER BY u.data->>'propertyName',u.data->>'unitCode',a.title,a.id LIMIT 101`,[actor.tenantId,propertyModuleSlug])).rows;
    return {tenantId:actor.tenantId,assets:assets.slice(0,100),more:assets.length>100};
   });
  },
  createMultiLocationBoundPlans(actor:PropertyActor,batchId:string,input:MultiLocationBoundInput,recover=false){
   return managed(actor,async db=>{
    await lockIndustry(db,actor);
    const assets=[...input.assets].sort((a,b)=>a.assetId.localeCompare(b.assetId));
    if(new Set(assets.map(a=>a.assetId)).size!==assets.length||new Set(assets.map(a=>a.planId)).size!==assets.length||new Set(assets.map(a=>a.unitId)).size<2)throw conflict();
    const membership=(await db.query<{id:string}>('SELECT id FROM tenant_users WHERE tenant_id=$1 AND user_id=$2 FOR SHARE',[actor.tenantId,actor.userId])).rows[0];if(!membership)throw missing();
    const kind='private_hoa_multi_location_bound_plan_batch_v1',command={...input,assets};
    const commandDigest=hash([kind,actor.tenantId,actor.userId,membership.id,batchId,command]),h=hash([kind,actor.tenantId,actor.userId,membership.id,batchId]),marker=h.slice(0,8)+'-'+h.slice(8,12)+'-5'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);
    const old=(await db.query<{created_by_user_id:string|null;status:string;version:number;deleted_at:Date|null;data:{batchId?:string;digest?:string}}>(`SELECT created_by_user_id,status,version,deleted_at,data FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND id=$4 FOR SHARE`,[actor.tenantId,propertyModuleSlug,kind,marker])).rows[0];
    if(old||recover){if(!old||old.created_by_user_id!==actor.userId||old.status!=='recorded'||old.version!==1||old.deleted_at||old.data.batchId!==batchId||old.data.digest!==commandDigest)throw conflict();}
    if(!old)for(const a of assets){
     const current=await db.query(`SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type='industry_v1:unit' AND id=$3 AND version=$4 AND status='active' AND deleted_at IS NULL FOR SHARE`,[actor.tenantId,propertyModuleSlug,a.unitId,a.unitVersion]);
     if(current.rowCount!==1)throw conflict();
    }
    const receipts=[];
    for(const asset of assets){const {planId,unitVersion,...equipment}=asset;const result=await createBoundPlanOn(db,actor,planId,{checkScope:input.checkScope,intervalDays:input.intervalDays,firstDue:input.firstDue,confirmed:true,...equipment},old?'recover':'new');
     if(result.created===!!old)throw conflict();receipts.push({...result.receipt,unitVersion});}
    if(!old)await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data) VALUES($1,$2,$3,$4,$5,'Private reviewed multi-location preventive plan batch','recorded',$6::jsonb)`,[marker,actor.tenantId,actor.userId,propertyModuleSlug,kind,JSON.stringify({batchId,digest:commandDigest})]);
    return {created:!old,batchId,receipts};
   });
  },
  createBoundPlan(actor:PropertyActor,planId:string,input:BoundPlanInput){
   return managed(actor,async db=>{await lockIndustry(db,actor);return createBoundPlanOn(db,actor,planId,input,'normal');});
  },
  createBoundPlanBatch(actor:PropertyActor,batchId:string,input:BoundPlanBatchInput,recover=false){
   return managed(actor,async db=>{
    await lockIndustry(db,actor);
    const assets=[...input.assets].sort((a,b)=>a.assetId.localeCompare(b.assetId));
    if(new Set(assets.map(a=>a.assetId)).size!==assets.length||new Set(assets.map(a=>a.planId)).size!==assets.length)throw conflict();
    const command={...input,assets},commandDigest=hash([boundPlanBatchKind,actor.tenantId,actor.userId,batchId,command]),h=hash([boundPlanBatchKind,actor.tenantId,actor.userId,batchId]),marker=h.slice(0,8)+'-'+h.slice(8,12)+'-5'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);
    const old=(await db.query<{created_by_user_id:string|null;status:string;version:number;deleted_at:Date|null;data:{batchId?:string;digest?:string}}>(`SELECT created_by_user_id,status,version,deleted_at,data FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND id=$4 FOR SHARE`,[actor.tenantId,propertyModuleSlug,boundPlanBatchKind,marker])).rows[0];
    if(old||recover){if(!old||old.created_by_user_id!==actor.userId||old.status!=='recorded'||old.version!==1||old.deleted_at||old.data.batchId!==batchId||old.data.digest!==commandDigest)throw conflict();}
    const receipts=[];
    for(const asset of assets){const {planId,...equipment}=asset;const result=await createBoundPlanOn(db,actor,planId,{unitId:input.unitId,checkScope:input.checkScope,intervalDays:input.intervalDays,firstDue:input.firstDue,confirmed:true,...equipment},old?'recover':'new');
      if(result.created===!!old)throw conflict();receipts.push(result.receipt);}
    if(!old)await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data) VALUES($1,$2,$3,$4,$5,'Private reviewed bound preventive plan batch','recorded',$6::jsonb)`,[marker,actor.tenantId,actor.userId,propertyModuleSlug,boundPlanBatchKind,JSON.stringify({batchId,digest:commandDigest})]);
    return {created:!old,batchId,unitId:input.unitId,receipts};
   });
  },
  bindAsset(actor:PropertyActor,planId:string,input:BindingInput){
   return managed(actor,async db=>{
    await lockIndustry(db,actor);
    const plan=(await db.query<Plan>(`SELECT unit_id,asset_label,check_scope,interval_days,first_due::text,next_due::text
      FROM hoa_preventive_plans WHERE tenant_id=$1 AND plan_id=$2 FOR UPDATE`,[actor.tenantId,planId])).rows[0];
    if(!plan?.unit_id)throw missing();
    const existing=await getBinding(db,actor,planId);
    const data={planId,unitId:plan.unit_id,assetId:input.assetId,assetVersion:input.assetVersion,planDigest:input.planDigest};
    const unit=await db.query(`SELECT id FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND module_slug=$3
      AND item_type='industry_v1:unit' AND status='active' AND deleted_at IS NULL FOR SHARE`,[actor.tenantId,plan.unit_id,propertyModuleSlug]);
    if(unit.rowCount!==1)throw missing();
    if(existing){if(JSON.stringify(existing)!==JSON.stringify(data))throw conflict();return {created:false,binding:existing};}
    if(planDigest(actor.tenantId,planId,plan)!==input.planDigest)throw conflict();
    const history=await db.query(`SELECT 1 FROM hoa_preventive_work_order_receipts WHERE tenant_id=$1 AND plan_id=$2
      UNION ALL SELECT 1 FROM hoa_preventive_completions WHERE tenant_id=$1 AND plan_id=$2 LIMIT 1`,[actor.tenantId,planId]);
    const asset=await physicalAsset(db,actor,plan.unit_id,input.assetId);
    if(history.rowCount||!asset||asset.version!==input.assetVersion)throw conflict();
    await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
      VALUES($1,$2,$3,$4,$5,'Preventive physical asset binding','recorded',$6::jsonb)`,
      [randomUUID(),actor.tenantId,actor.userId,propertyModuleSlug,bindingKind,JSON.stringify(data)]);
    return {created:true,binding:data};
   });
  },
  reviewCadence(actor:PropertyActor,planId:string){return managed(actor,async db=>{await lockIndustry(db,actor);return cadenceReview(db,actor,planId);});},
  createCadenceSuccessor(actor:PropertyActor,planId:string,input:CadenceInput,recover=false){
   return managed(actor,async db=>{
    await lockIndustry(db,actor);await currentPlan(db,actor,planId);
    const prior=await cadenceSuccessor(db,actor,planId,input);if(prior)return {created:false,receipt:prior};
    if(recover||input.newPlanId===planId)throw conflict();
    const v=await cadenceReview(db,actor,planId),a=v.candidate;
    if(!a||v.sourceDigest!==input.sourceDigest||a.version!==input.assetVersion||(a.checkScope===input.checkScope&&a.intervalDays===input.intervalDays))throw conflict();
    const duplicate=await db.query(`SELECT 1 FROM module_workflow_items b JOIN hoa_preventive_plans p ON p.tenant_id=b.tenant_id AND p.plan_id::text=b.data->>'planId'
      WHERE b.tenant_id=$1 AND b.module_slug=$2 AND b.item_type=$3 AND b.status='recorded' AND b.deleted_at IS NULL
        AND b.data->>'assetId'=$4 AND p.check_scope=$5 AND p.interval_days=$6 AND p.plan_id<>$7
        AND NOT EXISTS(SELECT 1 FROM module_workflow_items s WHERE s.tenant_id=p.tenant_id AND s.module_slug=$2 AND
          ((s.item_type IN ('private_hoa_preventive_cadence_successor_v1','private_hoa_preventive_replacement_plan_v1') AND s.data->>'oldPlanId'=p.plan_id::text)
            OR (s.item_type='private_hoa_preventive_plan_retirement_v1' AND s.data->>'planId'=p.plan_id::text))) LIMIT 1`,
      [actor.tenantId,propertyModuleSlug,bindingKind,a.id,input.checkScope,input.intervalDays,planId]);
    if(duplicate.rows.length)throw conflict();
    const next=(await db.query<Plan>(`INSERT INTO hoa_preventive_plans(tenant_id,plan_id,unit_id,created_by,asset_label,check_scope,interval_days,first_due,next_due)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8::date,$8::date) ON CONFLICT DO NOTHING RETURNING unit_id,asset_label,check_scope,interval_days,first_due::text,next_due::text`,
      [actor.tenantId,input.newPlanId,v.unitId,actor.userId,input.assetLabel,input.checkScope,input.intervalDays,a.nextDue])).rows[0];
    if(!next)throw conflict();
    const bindingDigest=planDigest(actor.tenantId,input.newPlanId,next),binding={planId:input.newPlanId,unitId:v.unitId,assetId:a.id,assetVersion:a.version,planDigest:bindingDigest};
    await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
      VALUES($1,$2,$3,$4,$5,'Preventive physical asset binding','recorded',$6::jsonb)`,[randomUUID(),actor.tenantId,actor.userId,propertyModuleSlug,bindingKind,JSON.stringify(binding)]);
    const {confirmed:_confirmed,...command}=input,marker=cadenceStored.parse({...command,oldPlanId:planId,unitId:v.unitId,assetId:a.id,firstDue:a.nextDue,oldScope:a.checkScope,oldIntervalDays:a.intervalDays,bindingDigest,actorId:actor.userId});
    await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
      VALUES($1,$2,$3,$4,$5,'Private preventive cadence successor','recorded',$6::jsonb)`,[randomUUID(),actor.tenantId,actor.userId,propertyModuleSlug,cadenceKind,JSON.stringify(marker)]);
    const receipt=await cadenceSuccessor(db,actor,planId,input);if(!receipt)throw conflict();return {created:true,receipt};
   });
  },
  reviewRetirement(actor:PropertyActor,planId:string){return managed(actor,async db=>{await lockIndustry(db,actor);return retirementReview(db,actor,planId);});},
  retirePlan(actor:PropertyActor,planId:string,input:RetirementInput,recover=false){
   return managed(actor,async db=>{await lockIndustry(db,actor);await currentPlan(db,actor,planId);const prior=await retiredPlan(db,actor,planId,input);if(prior)return {created:false,receipt:prior};if(recover)throw conflict();
    const review=await retirementReview(db,actor,planId),a=review.asset;if(!a||review.sourceDigest!==input.sourceDigest||a.version!==input.assetVersion)throw conflict();
    const {confirmed:_confirmed,...command}=input,data=retirementStored.parse({...command,planId,unitId:review.unitId,assetId:a.id,assetTag:a.assetTag,nextDue:a.nextDue,actorId:actor.userId});
    await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data) VALUES($1,$2,$3,$4,$5,'Private retired preventive plan','recorded',$6::jsonb)`,[randomUUID(),actor.tenantId,actor.userId,propertyModuleSlug,retirementKind,JSON.stringify(data)]);
    const receipt=await retiredPlan(db,actor,planId,input);if(!receipt)throw conflict();return {created:true,receipt};
   });
  },
  reviewReplacementPlan(actor:PropertyActor,planId:string){
   return managed(actor,async db=>{await lockIndustry(db,actor);return replacementPlanReview(db,actor,planId);});
  },
  createReplacementPlan(actor:PropertyActor,planId:string,input:SuccessorInput,recover=false){
   return managed(actor,async db=>{await lockIndustry(db,actor);await currentPlan(db,actor,planId);
    const prior=await savedSuccessor(db,actor,planId,input);if(prior)return {created:false,receipt:prior};
    if(recover||input.newPlanId===planId)throw conflict();
    const v=await replacementPlanReview(db,actor,planId),r=v.replacement;
    if(!r||v.sourceDigest!==input.sourceDigest||r.id!==input.replacementAssetId||r.version!==input.replacementAssetVersion||input.firstDue<r.today)throw conflict();
    const next=(await db.query<Plan>(`INSERT INTO hoa_preventive_plans(tenant_id,plan_id,unit_id,created_by,asset_label,check_scope,interval_days,first_due,next_due)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8::date,$8::date) ON CONFLICT DO NOTHING RETURNING unit_id,asset_label,check_scope,interval_days,first_due::text,next_due::text`,
     [actor.tenantId,input.newPlanId,v.unitId,actor.userId,input.assetLabel,r.checkScope,r.intervalDays,input.firstDue])).rows[0];if(!next)throw conflict();
    const bindingDigest=planDigest(actor.tenantId,input.newPlanId,next),binding={planId:input.newPlanId,unitId:v.unitId,assetId:r.id,assetVersion:r.version,planDigest:bindingDigest};
    await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data) VALUES($1,$2,$3,$4,$5,'Preventive physical asset binding','recorded',$6::jsonb)`,[randomUUID(),actor.tenantId,actor.userId,propertyModuleSlug,bindingKind,JSON.stringify(binding)]);
    const {confirmed:_confirmed,...source}=input,data=successorStored.parse({...source,oldPlanId:planId,unitId:v.unitId,oldAssetId:r.oldAssetId,replacementReceiptId:r.receiptId,checkScope:r.checkScope,intervalDays:r.intervalDays,bindingDigest,actorId:actor.userId});
    await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data) VALUES($1,$2,$3,$4,$5,'Private preventive replacement plan lineage','recorded',$6::jsonb)`,[randomUUID(),actor.tenantId,actor.userId,propertyModuleSlug,successorKind,JSON.stringify(data)]);
    const receipt=await savedSuccessor(db,actor,planId,input);if(!receipt)throw conflict();return {created:true,receipt};
   });
  },
  autoConfiguration(actor:PropertyActor,planId:string){
   return managed(actor,async db=>{
    await lockIndustry(db,actor);
    const plan=await currentPlan(db,actor,planId),binding=await getBinding(db,actor,planId);
    const existing=await autoConfigRow(db,actor,planId);
    const current=binding?await physicalAsset(db,actor,binding.unitId,binding.assetId):null;
    let canAuthorize=true;try{await autoAuthority(db,actor);}catch{canAuthorize=false;}
    return {planId,unitId:plan.unit_id,planDigest:planDigest(actor.tenantId,planId,plan),nextDue:plan.next_due,
      assetId:binding?.assetId??null,assetVersion:current?.version??null,config:existing?{...existing.data,version:existing.version}:null,
      canAuthorize:canAuthorize&&!!binding&&!!current&&binding.unitId===plan.unit_id&&!await cadenceSuccessor(db,actor,planId)};
   });
  },
  configureAutomatic(actor:PropertyActor,planId:string,input:AutoInput){
   return managed(actor,async db=>{
    await lockIndustry(db,actor);
    const plan=await currentPlan(db,actor,planId),binding=await getBinding(db,actor,planId),existing=await autoConfigRow(db,actor,planId);
    if(!binding||binding.unitId!==plan.unit_id||planDigest(actor.tenantId,planId,plan)!==input.planDigest||(existing?.version??0)!==input.expectedVersion)throw conflict();
    if(input.enabled){
     if(await cadenceSuccessor(db,actor,planId))throw conflict();
     await autoAuthority(db,actor);
     const current=await physicalAsset(db,actor,binding.unitId,binding.assetId);
     if(!current||current.version!==input.assetVersion)throw conflict();
     const unit=await db.query(`SELECT id FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND module_slug=$3 AND item_type='industry_v1:unit' AND status='active' AND deleted_at IS NULL FOR SHARE`,[actor.tenantId,binding.unitId,propertyModuleSlug]);
     if(unit.rowCount!==1)throw conflict();
    }else if(!existing)throw conflict();
    const result:AutoMarker={planId,assetId:binding.assetId,assetVersion:input.enabled?input.assetVersion:existing!.data.assetVersion,bindingDigest:binding.planDigest,
      enabled:input.enabled,authorizedBy:actor.userId};
    if(existing){
     await db.query(`UPDATE module_workflow_items SET data=$3::jsonb,created_by_user_id=$4,version=version+1,updated_at=NOW() WHERE tenant_id=$1 AND id=$2`,
       [actor.tenantId,existing.id,JSON.stringify(result),actor.userId]);
    }else await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data) VALUES($1,$2,$3,$4,$5,'Automatic preventive order authorization','recorded',$6::jsonb)`,
      [randomUUID(),actor.tenantId,actor.userId,propertyModuleSlug,autoKind,JSON.stringify(result)]);
    return {...result,version:input.expectedVersion+1};
   });
  },
  async runAutomaticCycle(){
   // Narrow bounded work discovery only. Every creation repeats all checks
   // under the native industry lock; no worker impersonation is accepted from a caller.
   const discover=await pool.connect();
   let candidates:Array<{tenant_id:string;actor_id:string;plan_id:string;version:number}>;
   try{candidates=(await discover.query<{tenant_id:string;actor_id:string;plan_id:string;version:number}>(`
    SELECT a.tenant_id,a.created_by_user_id AS actor_id,p.plan_id,a.version FROM module_workflow_items a
    JOIN hoa_preventive_plans p ON p.tenant_id=a.tenant_id AND p.plan_id::text=a.data->>'planId'
    JOIN module_workflow_items asset ON asset.tenant_id=p.tenant_id AND asset.id=a.data->>'assetId'
      AND asset.module_slug=$1 AND asset.item_type='industry_v1:property_asset' AND asset.status='active' AND asset.deleted_at IS NULL
      AND asset.version::text=a.data->>'assetVersion' AND asset.data->>'unitId'=p.unit_id
    JOIN module_workflow_items unit ON unit.tenant_id=p.tenant_id AND unit.id=p.unit_id AND unit.module_slug=$1
      AND unit.item_type='industry_v1:unit' AND unit.status='active' AND unit.deleted_at IS NULL
    JOIN tenant_users m ON m.tenant_id=a.tenant_id AND m.user_id=a.created_by_user_id AND m.role IN ('owner','admin')
    JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
    JOIN tenants t ON t.id=a.tenant_id AND t.status='active' JOIN modules mod ON mod.slug=$1 AND mod.archived_at IS NULL AND mod.status IN ('live','active','beta')
    JOIN tenant_modules tm ON tm.tenant_id=t.id AND tm.module_id=mod.id AND tm.status IN ('enabled','trial','purchased','beta')
    JOIN tenant_user_module_access g ON g.tenant_id=t.id AND g.user_id=u.id AND g.module_id=mod.id AND g.access_level IN ('user','manager','module_user','module_admin')
    WHERE a.module_slug=$1 AND a.item_type=$2 AND a.data->>'enabled'='true' AND a.status='recorded' AND a.deleted_at IS NULL
      AND p.next_due<=(now() AT TIME ZONE 'UTC')::date
      AND NOT EXISTS (SELECT 1 FROM hoa_case_portal_principals portal WHERE portal.tenant_id=a.tenant_id AND portal.user_id=a.created_by_user_id)
      AND NOT EXISTS (SELECT 1 FROM module_workflow_items w WHERE w.tenant_id=p.tenant_id AND w.module_slug=$1 AND w.item_type='industry_v1:maintenance' AND w.deleted_at IS NULL AND w.status<>'accepted' AND w.data->>'assetId'=asset.id AND w.data->>'dueDate'=p.next_due::text AND w.data->>'category'='other' AND w.data->>'description'='Internal preventive inspection follow-up. Manager can verify the exact occurrence in the preventive schedule.')
      AND NOT EXISTS (SELECT 1 FROM hoa_preventive_work_order_receipts r WHERE r.tenant_id=p.tenant_id AND r.plan_id=p.plan_id AND r.due_on=p.next_due)
      AND NOT EXISTS (SELECT 1 FROM hoa_preventive_exceptions e WHERE e.tenant_id=p.tenant_id AND e.plan_id=p.plan_id AND e.original_due=p.next_due AND e.review_due>(now() AT TIME ZONE 'UTC')::date)
    ORDER BY p.next_due,p.tenant_id,p.plan_id LIMIT 25`,[propertyModuleSlug,autoKind])).rows;}finally{discover.release();}
   let created=0,withheld=0;
   for(const candidate of candidates){
    const actor={tenantId:candidate.tenant_id,userId:candidate.actor_id,manager:true};
    try{
     const recorded=await managed(actor,async db=>{
      await lockIndustry(db,actor);await autoAuthority(db,actor);
      const plan=await currentPlan(db,actor,candidate.plan_id),config=await autoConfigRow(db,actor,candidate.plan_id);
      if(!config||!config.data.enabled||config.version!==candidate.version||config.data.authorizedBy!==actor.userId)return false;
      const v=await inspect(db,actor,candidate.plan_id,plan.next_due);
      if(v.prior||v.status!=='eligible'||!v.binding||!v.asset||v.binding.planDigest!==config.data.bindingDigest||
        v.binding.assetId!==config.data.assetId||v.asset.version!==config.data.assetVersion)return false;
      await createOn(db,actor,candidate.plan_id,plan.next_due,v);return true;
     });
     if(recorded)created++;else withheld++;
    }catch(error){if(error instanceof PropertyCaseError){withheld++;continue;}throw error;}
   }
   return {created,withheld};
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
      canCreate:Boolean(basis&&!v.prior&&!await cadenceSuccessor(db,actor,planId))};
   });
  },
  createCorrection(actor:PropertyActor,planId:string,dueOn:string,input:Correction){
   return managed(actor,async db=>{
    await lockIndustry(db,actor);
    const v=await inspect(db,actor,planId,dueOn);
    const basis=await completedBasis(db,actor,planId,dueOn,v);
    if(!basis||basis.sourceDigest!==input.sourceDigest||!v.plan.unit_id||(v.binding&&!v.asset))throw conflict();
    const digest=correctiveDigest(basis.sourceDigest,input.correctionDue);
    if(v.prior){
     if(v.prior.source_digest!==digest||v.prior.unit_key!==v.plan.unit_id||!v.work)throw conflict();
     return {created:false,receipt:view(v.prior)};
    }
    if(input.correctionDue<v.plan.today||await cadenceSuccessor(db,actor,planId))throw conflict();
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
