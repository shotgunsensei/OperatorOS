import {createHash} from 'node:crypto';
import {z} from 'zod';
import type {PoolClient} from 'pg';
import {propertyModuleSlug} from './property-case-fence.js';
import {PropertyCaseError} from './property-cases.js';

type Query=Pick<PoolClient,'query'>;
export const vendorProgressKind='private_hoa_vendor_work_checkpoint_v1';
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
type Assignment={job_id:string;unit_id:string|null;vendor_id:string|null;instructions:string;dispatched_at:Date};
export const vendorProgressBasis=(tenant:string,row:Assignment)=>row.unit_id&&row.vendor_id?hash([vendorProgressKind,tenant,row.job_id,row.unit_id,row.vendor_id,row.instructions,row.dispatched_at.toISOString()]):null;
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const eventSchema=z.object({jobId:z.string().uuid(),basis:digest,requestId:z.string().uuid(),sequence:z.number().int().min(1).max(20),previousDigest:digest.nullable(),stage:z.enum(['working','parts_pending','site_blocked','verification_pending']),note:z.string().min(5).max(600),recordedAt:z.string().datetime(),digest}).strict();
export type VendorProgress=z.infer<typeof eventSchema>;
export type VendorProgressInput=Pick<VendorProgress,'basis'|'requestId'|'previousDigest'|'stage'|'note'>;
const eventDigest=(tenant:string,vendor:string|null,event:Omit<VendorProgress,'digest'>)=>hash([vendorProgressKind,tenant,vendor,event.jobId,event.basis,event.requestId,event.sequence,event.previousDigest,event.stage,event.note,event.recordedAt]);
export async function vendorProgressExists(db:Query,tenant:string,jobId:string){
  return (await db.query(`SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND data->>'jobId'=$4 LIMIT 1`,[tenant,propertyModuleSlug,vendorProgressKind,jobId])).rows.length>0;
}
export async function vendorProgressHistory(db:Query,tenant:string,row:Assignment){
  const basis=vendorProgressBasis(tenant,row);if(!basis)throw conflict();
  const records=(await db.query<{data:unknown;created_by_user_id:string|null;status:string;version:number;deleted_at:Date|null}>(`SELECT data,created_by_user_id,status,version,deleted_at FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND data->>'jobId'=$4 ORDER BY (data->>'sequence')::integer LIMIT 21 FOR SHARE`,[tenant,propertyModuleSlug,vendorProgressKind,row.job_id])).rows;
  if(records.length>20)throw conflict();const history:VendorProgress[]=[];
  for(const marker of records){const parsed=eventSchema.safeParse(marker.data);if(!parsed.success)throw conflict();const event=parsed.data;
    if(marker.created_by_user_id!==row.vendor_id||marker.status!=='recorded'||marker.version!==1||marker.deleted_at||event.jobId!==row.job_id||event.basis!==basis||event.sequence!==history.length+1||event.previousDigest!==(history.at(-1)?.digest??null)||event.digest!==eventDigest(tenant,row.vendor_id,event)||history.some(e=>e.requestId===event.requestId))throw conflict();
    history.push(event);}
  return {basis,history};
}
export async function appendVendorProgress(db:Query,tenant:string,row:Assignment,input:VendorProgressInput,canRecord:boolean,recover:boolean){
  const {basis,history}=await vendorProgressHistory(db,tenant,row);
  if(input.basis!==basis)throw conflict();
  const prior=history.find(e=>e.requestId===input.requestId);
  if(prior){if(prior.previousDigest!==input.previousDigest||prior.stage!==input.stage||prior.note!==input.note)throw conflict();return {created:false,event:prior};}
  if(recover||!canRecord||!row.vendor_id||history.length>=20||input.previousDigest!==(history.at(-1)?.digest??null))throw conflict();
  const data={jobId:row.job_id,...input,sequence:history.length+1,recordedAt:new Date().toISOString()},event=eventSchema.parse({...data,digest:eventDigest(tenant,row.vendor_id,data)});
  await db.query(`INSERT INTO module_workflow_items(tenant_id,created_by_user_id,module_slug,item_type,title,status,data) VALUES($1,$2,$3,$4,'Private vendor work checkpoint','recorded',$5::jsonb)`,[tenant,row.vendor_id,propertyModuleSlug,vendorProgressKind,JSON.stringify(event)]);
  return {created:true,event};
}
