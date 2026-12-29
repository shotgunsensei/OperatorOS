import {createHash} from 'node:crypto';
import type {PoolClient} from 'pg';
import {z} from 'zod';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';
import {propertyModuleSlug} from './property-case-fence.js';
type Query=Pick<PoolClient,'query'>;
const kind='private_hoa_vendor_routing_hold_v1',historyKind='private_hoa_vendor_routing_hold_event_v1';
const seal=z.string().regex(/^[a-f0-9]{64}$/),uuid=z.string().uuid();
const dataSchema=z.object({vendorId:uuid,paused:z.boolean(),reason:z.string().min(8).max(500),requestId:uuid,actorId:uuid,digest:seal}).strict();
type State=z.infer<typeof dataSchema>;
export const vendorRoutingHoldInput=z.object({expectedVersion:z.number().int().min(0).max(2147483646),paused:z.boolean(),
 reason:z.string().trim().min(8).max(500),requestId:uuid,confirmed:z.literal(true)}).strict();
type Input=z.infer<typeof vendorRoutingHoldInput>;
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const hash=(parts:unknown[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const key=(tenant:string,vendorId:string)=>{const d=hash([kind,tenant,vendorId]);return d.slice(0,8)+'-'+d.slice(8,12)+'-5'+d.slice(13,16)+'-a'+d.slice(17,20)+'-'+d.slice(20,32);};
function checked(tenant:string,vendorId:string,row:{id:string;version:number;status:string;deleted_at:Date|null;data:unknown}){
 const parsed=dataSchema.safeParse(row.data);
 if(row.id!==key(tenant,vendorId)||row.status!=='recorded'||row.deleted_at||!Number.isInteger(row.version)||row.version<1||!parsed.success||
   parsed.data.vendorId!==vendorId||parsed.data.digest!==hash([kind,tenant,vendorId,parsed.data.actorId,row.version-1,parsed.data.paused,parsed.data.reason,parsed.data.requestId]))throw conflict();
 return {version:row.version,...parsed.data};
}
const publicView=(vendorId:string,state:({version:number}&State)|null)=>({vendorId,version:state?.version??0,paused:state?.paused??false,reason:state?.reason??null,requestId:state?.requestId??null});
async function lock(db:Query,tenant:string,vendorId:string){
 await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[kind+':'+key(tenant,vendorId)]);
}
async function state(db:Query,tenant:string,vendorId:string){
 const found=(await db.query<{id:string;version:number;status:string;deleted_at:Date|null;data:unknown}>(`SELECT id,version,status,deleted_at,data
  FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND id=$4 FOR SHARE`,[tenant,propertyModuleSlug,kind,key(tenant,vendorId)])).rows[0];
 return found?checked(tenant,vendorId,found):null;
}
export async function readVendorRoutingHold(db:Query,tenant:string,vendorId:string){return publicView(vendorId,await state(db,tenant,vendorId));}
export async function assertVendorRoutingOpen(db:Query,tenant:string,vendorId:string){
 await lock(db,tenant,vendorId);if((await state(db,tenant,vendorId))?.paused)throw conflict();
}
export async function heldVendorIds(db:Query,tenant:string,vendorIds:string[]){
 if(!vendorIds.length)return [];
 const keys=new Map(vendorIds.map(id=>[key(tenant,id),id]));
 const rows=(await db.query<{id:string;version:number;status:string;deleted_at:Date|null;data:unknown}>(`SELECT id,version,status,deleted_at,data
  FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND id=ANY($4::varchar[])`,
  [tenant,propertyModuleSlug,kind,[...keys.keys()]])).rows;
 return rows.filter(row=>checked(tenant,keys.get(row.id)!,row).paused).map(row=>keys.get(row.id)!);
}
export async function saveVendorRoutingHold(db:Query,actor:PropertyActor,vendorId:string,input:Input){
 await lock(db,actor.tenantId,vendorId);
 const old=await state(db,actor.tenantId,vendorId);
 const digest=hash([kind,actor.tenantId,vendorId,actor.userId,input.expectedVersion,input.paused,input.reason,input.requestId]);
 if(old&&old.version===input.expectedVersion+1&&old.digest===digest)return publicView(vendorId,old);
 if((old?.version??0)!==input.expectedVersion||(old?.paused??false)===input.paused)throw conflict();
 const data:State={vendorId,paused:input.paused,reason:input.reason,requestId:input.requestId,actorId:actor.userId,digest};
 const id=key(actor.tenantId,vendorId);
 if(old){
  const updated=await db.query(`UPDATE module_workflow_items SET data=$3::jsonb,version=version+1,updated_at=now()
   WHERE id=$1 AND tenant_id=$2 AND version=$4 RETURNING id`,[id,actor.tenantId,JSON.stringify(data),input.expectedVersion]);
  if(updated.rowCount!==1)throw conflict();
 }else{
  const created=await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
    VALUES($1,$2,$3,$4,$5,'Private vendor routing hold','recorded',$6::jsonb) ON CONFLICT DO NOTHING RETURNING id`,
    [id,actor.tenantId,actor.userId,propertyModuleSlug,kind,JSON.stringify(data)]);
  if(created.rowCount!==1)throw conflict();
 }
 await db.query(`INSERT INTO module_workflow_items(tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
   VALUES($1,$2,$3,$4,'Private vendor routing hold event','recorded',$5::jsonb)`,
   [actor.tenantId,actor.userId,propertyModuleSlug,historyKind,JSON.stringify({...data,fromVersion:input.expectedVersion,version:input.expectedVersion+1,previousPaused:old?.paused??false})]);
 return publicView(vendorId,{...data,version:input.expectedVersion+1});
}
