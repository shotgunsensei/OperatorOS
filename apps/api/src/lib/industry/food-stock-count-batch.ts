import {createHash} from 'node:crypto';
import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../../db.js';
import {authorizeFoodStockManager,recordStockMovementInTx,RegisterStockError,stockId,countBatchReasonPrefix} from './food-register-stock.js';

type Scope={tenant:string;station:string;actor:string};
const kind='private_food_stock_count_batch_v1';
const row=z.object({ingredientId:stockId,unit:z.enum(['g','mL','each']),revision:z.number().int().min(0).max(2147483646),priorOnHand:z.number().int().min(0).max(999999999).nullable(),quantity:z.number().int().min(0).max(999999999)}).strict();
const safeText=z.string().trim().min(1).max(120).refine(v=>![...v].some(c=>c.charCodeAt(0)<32||c.charCodeAt(0)===127));
export const stockCountBatchInput=z.object({reason:safeText,physicallyCounted:z.literal(true),measurements:z.array(row).min(2).max(12)
  .refine(rows=>new Set(rows.map(r=>r.ingredientId)).size===rows.length).transform(rows=>[...rows].sort((a,b)=>a.ingredientId.localeCompare(b.ingredientId)))}).strict();
type Input=z.infer<typeof stockCountBatchInput>;
const savedSchema=z.object({stationId:stockId,actorId:stockId,input:stockCountBatchInput,
  movements:z.array(row.extend({movementId:stockId,name:z.string(),onHand:z.number().int().min(0),delta:z.number().int(),recordedAt:z.string().datetime()})).min(2).max(12)}).strict();
const conflict=()=>new RegisterStockError('REGISTER_STOCK_CONFLICT');
const changed=()=>new RegisterStockError('REGISTER_STOCK_CHANGED');
const reason=(id:string,description:string)=>countBatchReasonPrefix+id+' / '+description;
function movementId(s:Scope,id:string,ingredient:string){
  const h=createHash('sha256').update(JSON.stringify([kind,s.tenant,s.station,id,ingredient])).digest('hex');
  return h.slice(0,8)+'-'+h.slice(8,12)+'-8'+h.slice(13,16)+'-8'+h.slice(17,20)+'-'+h.slice(20,32);
}
export async function recordStockCountBatch(s:Scope,id:string,input:Input){
  return db.transaction(async tx=>{
    await authorizeFoodStockManager(tx,s,true);
    const prior=(await tx.execute<{actorId:string;status:string;version:number;data:unknown}>(sql`SELECT created_by_user_id AS "actorId",status,version,data
      FROM module_workflow_items WHERE tenant_id=${s.tenant} AND id=${id} AND module_slug='food-truck-ops' AND item_type=${kind} AND deleted_at IS NULL`)).rows[0];
    if(prior){
      const parsed=savedSchema.safeParse(prior.data);
      if(!parsed.success||prior.actorId!==s.actor||parsed.data.actorId!==s.actor||parsed.data.stationId!==s.station||prior.status!=='recorded'||prior.version!==1||
        JSON.stringify(parsed.data.input)!==JSON.stringify(input)||parsed.data.movements.length!==input.measurements.length)throw conflict();
      for(const [index,m] of parsed.data.movements.entries()){
        const source=input.measurements[index];
        if(m.ingredientId!==source.ingredientId||m.unit!==source.unit||m.revision!==source.revision||m.quantity!==source.quantity||m.priorOnHand!==source.priorOnHand||m.onHand!==m.quantity||m.delta!==m.quantity-(m.priorOnHand??0)||m.movementId!==movementId(s,id,m.ingredientId))throw conflict();
        const actual=(await tx.execute<{kind:string;quantity:number;delta:number;revision:number;onHand:number;reason:string;actorId:string;recordedAt:Date|string}>(sql`
          SELECT kind,quantity,delta,revision,on_hand AS "onHand",reason,recorded_by AS "actorId",recorded_at AS "recordedAt"
          FROM food_register_stock_movements WHERE tenant_id=${s.tenant} AND station_id=${s.station} AND ingredient_id=${m.ingredientId} AND id=${m.movementId}`)).rows[0];
        if(!actual||actual.kind!=='count'||actual.quantity!==m.quantity||actual.delta!==m.delta||actual.revision!==m.revision+1||
          actual.onHand!==m.onHand||actual.reason!==reason(id,input.reason)||actual.actorId!==s.actor||new Date(actual.recordedAt).toISOString()!==m.recordedAt)throw conflict();
      }
      return {created:false,value:{commandId:id,...parsed.data}};
    }
    const movements=[];
    for(const m of input.measurements){
      const current=(await tx.execute<{name:string;unit:string;revision:number;onHand:number|null}>(sql`
        SELECT name,unit,revision,on_hand AS "onHand" FROM food_register_ingredients WHERE tenant_id=${s.tenant} AND station_id=${s.station} AND id=${m.ingredientId} FOR UPDATE`)).rows[0];
      if(!current||current.unit!==m.unit||current.revision!==m.revision||current.onHand!==m.priorOnHand)throw changed();
      const key=movementId(s,id,m.ingredientId);
      const out=await recordStockMovementInTx(tx,s,m.ingredientId,key,{kind:'count',quantity:m.quantity,revision:m.revision,reason:reason(id,input.reason)});
      if(!out.created)throw conflict();
      movements.push({...m,movementId:key,name:current.name,onHand:out.value.onHand,delta:out.value.delta,recordedAt:out.value.recordedAt});
    }
    const data=savedSchema.parse({stationId:s.station,actorId:s.actor,input,movements});
    const stored=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
      VALUES (${id},${s.tenant},${s.actor},'food-truck-ops',${kind},'Private measured physical count batch','recorded',${JSON.stringify(data)}::jsonb,1) ON CONFLICT(id) DO NOTHING RETURNING id`);
    if(stored.rows.length!==1)throw conflict();
    return {created:true,value:{commandId:id,...data}};
  });
}
