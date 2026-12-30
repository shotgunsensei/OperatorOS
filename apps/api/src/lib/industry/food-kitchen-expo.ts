import {createHash} from 'node:crypto';
import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../../db.js';
import {expoPackingEvidence,projectPacking} from './food-kitchen-packing.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Scope={tenant:string;station:string;actor:string};
const kind='private_food_expo_assembly_v1',walkUpKind='private_food_expo_walk_up_handoff_v1';
const id=z.string().uuid();
const lane=z.enum(['hot','cold']);
const text=z.string().min(1).max(100);
const line=z.object({name:text,variantName:text,quantity:z.number().int().min(1).max(999),allergyNotes:z.string().max(300),modifiers:z.array(z.string().min(1).max(100)).max(64)}).strict();
const soldLine=line.extend({modifiers:z.array(z.object({name:text}).passthrough()).max(64),prepLane:lane.optional()}).passthrough();
const soldQuote=z.object({lines:z.array(soldLine).min(1).max(50)}).passthrough();
const prepRow=z.object({lane,revision:z.number().int().min(0).max(2147483647),readyAt:z.string().nullable(),recovery:z.enum(['pending','sent','fulfilled']).nullable(),lines:z.array(line).min(1).max(50)}).strict();
const basisHash=z.string().regex(/^[a-f0-9]{64}$/);
export const expoAssemblyInput=z.object({basis:basisHash,observed:z.literal(true)}).strict();
const assemblyData=z.object({stationId:id,drawerId:id,orderId:id,receiptId:id,basis:basisHash,actorId:id,assembledAt:z.string().datetime(),
  lanes:z.array(z.object({lane,revision:z.number().int().min(1),readyAt:z.string().datetime()}).strict()).min(1).max(2)}).strict();
type AssemblyData=z.infer<typeof assemblyData>;
export const expoWalkUpInput=z.object({basis:basisHash,assemblyId:id.nullable(),expectedActorId:id,observedHandoff:z.literal(true)}).strict();
const walkUpData=z.object({stationId:id,drawerId:id,orderId:id,receiptId:id,assemblyId:id.nullable(),basis:basisHash,actorId:id,handedOffAt:z.string().datetime()}).strict();

type RecordRow={id:string;actorId:string;data:unknown;status:string;version:number};
type Source={receiptId:string;orderId:string;drawerId:string;paidAt:Date|string;channel:string;quote:unknown;quoteMatches:boolean;refunded:boolean;terminal:boolean;prep:unknown;latest:RecordRow|null;packingEvidence:unknown;drawerOpen:boolean;offlineOrigin:boolean;walkUp:RecordRow|null};
export class FoodExpoError extends Error{constructor(readonly code:'EXPO_NOT_FOUND'|'EXPO_CHANGED'|'EXPO_ALREADY_ASSEMBLED'|'EXPO_CONFLICT'){super(code);}}
const missing=()=>new FoodExpoError('EXPO_NOT_FOUND');
const changed=()=>new FoodExpoError('EXPO_CHANGED');
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
function savedRecord(row:RecordRow|null|undefined){
  if(!row)return null;
  const d=assemblyData.safeParse(row.data);
  if(!d.success||!id.safeParse(row.id).success||row.status!=='assembled'||row.version!==1||row.actorId!==d.data.actorId)throw changed();
  return {id:row.id,...d.data};
}
function savedWalkUp(row:RecordRow|null|undefined){
 if(!row)return null;
 const parsed=walkUpData.safeParse(row.data);
 if(!parsed.success||!id.safeParse(row.id).success||row.actorId!==parsed.data.actorId||row.status!=='handed_off'||row.version!==1)throw changed();
 return {id:row.id,...parsed.data};
}
const walkUpScope=(s:Scope)=>sql`tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${walkUpKind} AND deleted_at IS NULL`;
const privateScope=(s:Scope)=>sql`tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${kind} AND deleted_at IS NULL`;
async function authorize(tx:Tx,s:Scope,write:boolean){
  const selected=(await tx.execute<{role:string}>(sql`SELECT m.role FROM food_register_stations st
    JOIN tenant_users m ON m.tenant_id=st.tenant_id AND m.user_id=${s.actor}
    JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
    WHERE st.tenant_id=${s.tenant} AND st.id=${s.station} AND m.role IN ('owner','admin','member')
    ${write?sql`FOR NO KEY UPDATE OF st FOR SHARE OF m,u`:sql`FOR SHARE OF st,m,u`}`)).rows[0];
  if(!selected)throw missing();
  if(selected.role==='member'&&!(await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
    WHERE a.tenant_id=${s.tenant} AND a.user_id=${s.actor} AND mod.slug='food-truck-ops' AND mod.archived_at IS NULL
    AND a.access_level IN ('manager','module_admin') FOR SHARE OF a`)).rows.length)throw missing();
}
const paidSourceScope=(s:Scope)=>sql`d.tenant_id=${s.tenant} AND d.station_id=${s.station} AND o.station_id=d.station_id
  AND o.remaining_cents=0 AND o.voided_at IS NULL AND o.menu_id IS NOT NULL AND p.receipt_id IS NOT NULL
  AND p.posted_at>statement_timestamp()-interval '24 hours'`;
const sourceScope=(s:Scope)=>sql`${paidSourceScope(s)}
  AND (jsonb_path_exists(p.receipt_quote, '$.lines[*] ? (@.prepLane == "hot" || @.prepLane == "cold")') OR EXISTS(SELECT 1 FROM food_register_kitchen_tickets k WHERE k.tenant_id=d.tenant_id AND k.station_id=d.station_id AND k.drawer_id=d.id AND k.order_id=o.id))`;
const from=sql`FROM food_register_drawers d JOIN food_register_cash_postings p ON p.tenant_id=d.tenant_id AND p.drawer_id=d.id
  JOIN food_register_orders o ON o.tenant_id=p.tenant_id AND o.drawer_id=p.drawer_id AND o.id=p.order_id`;
function sourceFields(s:Scope){return sql`p.receipt_id AS "receiptId",o.id AS "orderId",d.id AS "drawerId",p.posted_at AS "paidAt",
  o.create_request->>'channel' AS channel,p.receipt_quote AS quote,(p.receipt_quote=o.quote) AS "quoteMatches",
  d.closed_at IS NULL AS "drawerOpen",(p.operation_id LIKE 'offline-%') AS "offlineOrigin",
  (SELECT jsonb_build_object('id',w.id,'actorId',w.created_by_user_id,'status',w.status,'version',w.version,'data',w.data)
    FROM module_workflow_items w WHERE w.tenant_id=${s.tenant} AND w.module_slug='food-truck-ops' AND w.item_type=${walkUpKind} AND w.deleted_at IS NULL
    AND w.data->>'stationId'=d.station_id AND w.data->>'drawerId'=d.id AND w.data->>'orderId'=o.id AND w.data->>'receiptId'=p.receipt_id
    ORDER BY w.created_at DESC,w.id DESC LIMIT 1) AS "walkUp",
  ${expoPackingEvidence} AS "packingEvidence",
  EXISTS(SELECT 1 FROM food_register_cash_refunds f WHERE f.tenant_id=p.tenant_id AND f.drawer_id=p.drawer_id AND f.receipt_id=p.receipt_id) AS refunded,
  EXISTS(SELECT 1 FROM food_register_pickup_display e WHERE e.tenant_id=p.tenant_id AND e.station_id=d.station_id AND e.receipt_id=p.receipt_id AND e.terminal_action IS NOT NULL) AS terminal,
  (SELECT coalesce(jsonb_agg(jsonb_build_object('lane',k.lane,'revision',k.revision,'readyAt',k.ready_at,'recovery',k.offline_recovery_state,'lines',k.lines) ORDER BY k.lane),'[]'::jsonb)
    FROM food_register_kitchen_tickets k WHERE k.tenant_id=d.tenant_id AND k.station_id=d.station_id AND k.drawer_id=d.id AND k.order_id=o.id) AS prep,
  (SELECT jsonb_build_object('id',a.id,'actorId',a.created_by_user_id,'status',a.status,'version',a.version,'data',a.data)
    FROM module_workflow_items a WHERE a.tenant_id=${s.tenant} AND a.module_slug='food-truck-ops' AND a.item_type=${kind} AND a.deleted_at IS NULL
    AND a.data->>'stationId'=d.station_id AND a.data->>'drawerId'=d.id AND a.data->>'orderId'=o.id AND a.data->>'receiptId'=p.receipt_id
    ORDER BY a.created_at DESC,a.id DESC LIMIT 1) AS latest`;}
function project(s:Scope,row:Source){
  const paidAt=new Date(row.paidAt).toISOString(),saved=savedRecord(row.latest);
  const quote=soldQuote.safeParse(row.quote),prep=z.array(prepRow).max(2).safeParse(row.prep);
  const walkUp=savedWalkUp(row.walkUp);
  const base={stationId:s.station,drawerId:row.drawerId,orderId:row.orderId,receiptId:row.receiptId,paidAt,previous:saved,walkUpHandoff:walkUp};
  if(!row.quoteMatches||!quote.success||!prep.success||!['walk-up','pickup'].includes(row.channel))
    return {...base,channel:row.channel,lanes:[],counterItems:[],basis:null,status:'review-required' as const,canWalkUpHandoff:false};
  const expected=quote.data.lines.map(l=>({prepLane:l.prepLane,line:{name:l.name,variantName:l.variantName,quantity:l.quantity,allergyNotes:l.allergyNotes,modifiers:l.modifiers.map(m=>m.name)}}));
  const lanes=(['hot','cold'] as const).flatMap(l=>{
    const lines=expected.filter(x=>x.prepLane===l).map(x=>x.line),actual=prep.data.find(p=>p.lane===l);
    if(!lines.length&&!actual)return [];
    const verified=!!actual&&lines.length>0&&same(actual.lines,lines);
    const readyAt=actual?.readyAt&&Number.isFinite(Date.parse(actual.readyAt))?new Date(actual.readyAt).toISOString():null;
    return [{lane:l,lines,revision:actual?.revision??null,readyAt,state:!verified?'review-required' as const:actual.recovery!==null?'offline-review' as const:
      readyAt&&actual.revision>0?'ready' as const:'preparing' as const}];
  });
  const counterItems=expected.filter(x=>!x.prepLane).map(x=>x.line);
  const packing=!row.refunded&&!row.terminal?projectPacking(row.packingEvidence,base):null;
  const complete=lanes.length>0&&lanes.every(l=>l.state==='ready');
  const basis=complete&&!row.refunded&&!row.terminal?createHash('sha256').update(JSON.stringify({stationId:s.station,drawerId:row.drawerId,orderId:row.orderId,
    receiptId:row.receiptId,paidAt,channel:row.channel,lanes,counterItems,...(packing?{packing}:{})})).digest('hex'):null;
  const status=row.refunded?'refunded' as const:row.terminal?'pickup-ended' as const:lanes.some(l=>l.state==='review-required'||l.state==='offline-review')?'review-required' as const:
    !basis?'preparing' as const:saved?.basis===basis?'assembled' as const:'ready-to-assemble' as const;
  return {...base,channel:row.channel,lanes,counterItems,basis,status,canWalkUpHandoff:row.drawerOpen&&row.channel==='walk-up'&&status==='assembled'&&!walkUp,...(packing?{packing}:{})};
}
export async function readFoodExpo(s:Scope,after?:string){
  return db.transaction(async tx=>{
    await authorize(tx,s,false);
    const scope=sourceScope(s);
    const page=await tx.execute<Source&{cursorValid:boolean}>(sql`WITH anchor AS (SELECT p.posted_at,p.receipt_id ${from} WHERE ${scope} AND p.receipt_id=${after??null}),
      page AS (SELECT ${sourceFields(s)} ${from} WHERE ${scope} AND (${after??null}::varchar IS NULL OR
        (p.posted_at,p.receipt_id)<(SELECT posted_at,receipt_id FROM anchor)) ORDER BY p.posted_at DESC,p.receipt_id DESC LIMIT 26)
      SELECT page.*,(${after??null}::varchar IS NULL OR EXISTS(SELECT 1 FROM anchor)) AS "cursorValid"
      FROM (SELECT 1) seed LEFT JOIN page ON true ORDER BY page."paidAt" DESC,page."receiptId" DESC`);
    if(!page.rows[0]?.cursorValid)throw missing();
    const rows=page.rows.filter(r=>r.receiptId).slice(0,25).map(row=>project(s,row));
    return {stationId:s.station,currentActorId:s.actor,orders:rows,nextCursor:page.rows.length>25?rows.at(-1)?.receiptId??null:null};
  });
}
async function assembleFoodExpoInTx(tx:Tx,s:Scope,drawer:string,order:string,commandId:string,input:z.infer<typeof expoAssemblyInput>){
    const previous=savedRecord((await tx.execute<RecordRow>(sql`SELECT id,created_by_user_id AS "actorId",status,version,data FROM module_workflow_items
      WHERE ${privateScope(s)} AND id=${commandId}`)).rows[0]);
    if(previous){
      if(previous.actorId!==s.actor||previous.stationId!==s.station||previous.drawerId!==drawer||previous.orderId!==order||previous.basis!==input.basis)
        throw new FoodExpoError('EXPO_CONFLICT');
      return {created:false,value:previous};
    }
    // Station fencing serializes kitchen Ready/Recall; drawer fencing serializes final cash/refund.
    const locked=await tx.execute(sql`SELECT id FROM food_register_drawers WHERE tenant_id=${s.tenant} AND station_id=${s.station} AND id=${drawer} FOR SHARE`);
    if(locked.rows.length!==1)throw missing();
    const rows=(await tx.execute<Source>(sql`SELECT ${sourceFields(s)} ${from} WHERE ${sourceScope(s)} AND d.id=${drawer} AND o.id=${order} LIMIT 2`)).rows;
    if(rows.length!==1)throw missing();
    const current=project(s,rows[0]);
    if(current.basis!==input.basis||!current.basis||current.walkUpHandoff)throw changed();
    if(current.status==='assembled')throw new FoodExpoError('EXPO_ALREADY_ASSEMBLED');
    if(current.status!=='ready-to-assemble')throw changed();
    const data:AssemblyData={stationId:s.station,drawerId:drawer,orderId:order,receiptId:current.receiptId,basis:input.basis,actorId:s.actor,
      assembledAt:new Date().toISOString(),lanes:current.lanes.map(l=>({lane:l.lane,revision:l.revision!,readyAt:l.readyAt!}))};
    const saved=savedRecord((await tx.execute<RecordRow>(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
      VALUES (${commandId},${s.tenant},${s.actor},'food-truck-ops',${kind},'Private expo assembly','assembled',${JSON.stringify(data)}::jsonb,1)
      ON CONFLICT(id) DO NOTHING RETURNING id,created_by_user_id AS "actorId",status,version,data`)).rows[0]);
    if(!saved)throw new FoodExpoError('EXPO_CONFLICT');return {created:true,value:saved};
}
export async function assembleFoodExpo(s:Scope,drawer:string,order:string,commandId:string,input:z.infer<typeof expoAssemblyInput>){
  return db.transaction(async tx=>{await authorize(tx,s,true);return assembleFoodExpoInTx(tx,s,drawer,order,commandId,input);});
}
async function originalWalkUp(tx:Tx,s:Scope,drawer:string,order:string,command:string){
 const r=savedWalkUp((await tx.execute<RecordRow>(sql`SELECT id,created_by_user_id AS "actorId",status,version,data FROM module_workflow_items
   WHERE ${walkUpScope(s)} AND id=${command}`)).rows[0]);
 if(r&&(r.actorId!==s.actor||r.stationId!==s.station||r.drawerId!==drawer||r.orderId!==order))throw missing();
 return r;
}
export async function readExpoWalkUpHandoff(s:Scope,drawer:string,order:string,command:string){
 return db.transaction(async tx=>{await authorize(tx,s,false);const r=await originalWalkUp(tx,s,drawer,order,command);if(!r)throw missing();return r;});
}
// No-routing counter orders do not need an invented kitchen assembly. A
// native online paid receipt is eligible only if every frozen item has no lane
// and no actual kitchen ticket/assembly exists.
function counterOnlyBasis(s:Scope,row:Source){
 const quote=soldQuote.safeParse(row.quote),prep=z.array(prepRow).max(2).safeParse(row.prep);
 if(!row.drawerOpen||row.offlineOrigin||row.channel!=='walk-up'||row.refunded||row.terminal||!row.quoteMatches||!quote.success||!prep.success||prep.data.length||row.latest||row.walkUp||quote.data.lines.some(l=>!!l.prepLane))return null;
 return createHash('sha256').update(JSON.stringify({type:'native-counter-only-walk-up-v1',stationId:s.station,drawerId:row.drawerId,orderId:row.orderId,receiptId:row.receiptId,
  paidAt:new Date(row.paidAt).toISOString(),quote:row.quote})).digest('hex');
}
async function recordWalkUpInTx(tx:Tx,s:Scope,drawer:string,order:string,command:string,input:z.infer<typeof expoWalkUpInput>,receipt?:string){
  if(input.expectedActorId!==s.actor)throw missing();
  const previous=await originalWalkUp(tx,s,drawer,order,command);
  if(previous){if(previous.basis!==input.basis||previous.assemblyId!==input.assemblyId||(receipt!==undefined&&previous.receiptId!==receipt))throw new FoodExpoError('EXPO_CONFLICT');return {created:false,value:previous};}
  const locked=await tx.execute(sql`SELECT id FROM food_register_drawers WHERE tenant_id=${s.tenant} AND station_id=${s.station} AND id=${drawer} AND closed_at IS NULL FOR SHARE`);
  if(locked.rows.length!==1)throw missing();
  const counterOnly=input.assemblyId===null;
  if(counterOnly&&receipt===undefined)throw changed();
  const rows=(await tx.execute<Source>(sql`SELECT ${sourceFields(s)} ${from} WHERE ${counterOnly?paidSourceScope(s):sourceScope(s)} AND d.id=${drawer} AND o.id=${order} LIMIT 2`)).rows;
  if(rows.length!==1)throw missing();const row=rows[0];
  if(receipt!==undefined&&row.receiptId!==receipt)throw missing();
  if(counterOnly){if(counterOnlyBasis(s,row)!==input.basis)throw changed();}
  else{const current=project(s,row);if(!current.canWalkUpHandoff||current.channel!=='walk-up'||current.status!=='assembled'||current.walkUpHandoff||current.basis!==input.basis||current.previous?.id!==input.assemblyId)throw changed();}
  const data=walkUpData.parse({stationId:s.station,drawerId:drawer,orderId:order,receiptId:row.receiptId,assemblyId:input.assemblyId,basis:input.basis,actorId:s.actor,handedOffAt:new Date().toISOString()});
  const saved=savedWalkUp((await tx.execute<RecordRow>(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
   VALUES (${command},${s.tenant},${s.actor},'food-truck-ops',${walkUpKind},'Private walk-up order handoff','handed_off',${JSON.stringify(data)}::jsonb,1)
   ON CONFLICT(id) DO NOTHING RETURNING id,created_by_user_id AS "actorId",status,version,data`)).rows[0]);
  if(!saved)throw new FoodExpoError('EXPO_CONFLICT');return {created:true,value:saved};
}
export async function recordExpoWalkUpHandoff(s:Scope,drawer:string,order:string,command:string,input:z.infer<typeof expoWalkUpInput>){
 return db.transaction(async tx=>{await authorize(tx,s,true);if(!input.assemblyId)throw changed();return recordWalkUpInTx(tx,s,drawer,order,command,input);});
}
type CashierScope=Scope&{drawer:string;receipt:string};
async function authorizeCashierHandoff(tx:Tx,s:CashierScope,write:boolean){
 const station=await tx.execute(sql`SELECT 1 FROM food_register_stations st JOIN tenant_users m ON m.tenant_id=st.tenant_id AND m.user_id=${s.actor}
 JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
 WHERE st.tenant_id=${s.tenant} AND st.id=${s.station} AND st.cashier_id=${s.actor} AND m.role IN ('owner','admin','member')
 ${write?sql`FOR NO KEY UPDATE OF st FOR SHARE OF m,u`:sql`FOR SHARE OF st,m,u`}`);
 if(station.rows.length!==1)throw missing();
 const drawer=await tx.execute(sql`SELECT 1 FROM food_register_drawers WHERE tenant_id=${s.tenant} AND station_id=${s.station} AND id=${s.drawer} AND cashier_id=${s.actor} FOR SHARE`);
 if(drawer.rows.length!==1)throw missing();
}
async function cashierReceiptOrder(tx:Tx,s:CashierScope){
 const rows=(await tx.execute<{orderId:string}>(sql`SELECT o.id AS "orderId" ${from}
 WHERE d.tenant_id=${s.tenant} AND d.station_id=${s.station} AND d.id=${s.drawer} AND p.receipt_id=${s.receipt}
 AND o.station_id=d.station_id AND o.remaining_cents=0 AND o.voided_at IS NULL AND o.create_request->>'channel'='walk-up' LIMIT 2`)).rows;
 if(rows.length!==1)throw missing();return rows[0].orderId;
}
export async function readCashierWalkUpHandoff(s:CashierScope){
 return db.transaction(async tx=>{
  await authorizeCashierHandoff(tx,s,false);const order=await cashierReceiptOrder(tx,s);
  const rows=(await tx.execute<Source>(sql`SELECT ${sourceFields(s)} ${from} WHERE ${paidSourceScope(s)} AND d.id=${s.drawer} AND o.id=${order} AND p.receipt_id=${s.receipt} LIMIT 2`)).rows;
  if(rows.length>1)throw changed();
  const row=rows[0],current=row?project(s,row):null;
  const counter=row?counterOnlyBasis(s,row):null;
  return {stationId:s.station,drawerId:s.drawer,receiptId:s.receipt,orderId:order,currentActorId:s.actor,
   state:current?.walkUpHandoff?'handed-off' as const:counter?'counter-ready' as const:current?.canWalkUpHandoff?'assembled' as const:current?.lanes.length&&current.status==='preparing'?'preparing' as const:'unavailable' as const,
   basis:counter??(current?.canWalkUpHandoff?current.basis:null),assemblyId:current?.canWalkUpHandoff?current.previous?.id??null:null,
   handedOffAt:current?.walkUpHandoff?.handedOffAt??null};
 });
}
export async function readCashierWalkUpReceipt(s:CashierScope,command:string){
 return db.transaction(async tx=>{await authorizeCashierHandoff(tx,s,false);const order=await cashierReceiptOrder(tx,s);
  const r=await originalWalkUp(tx,s,s.drawer,order,command);if(!r||r.receiptId!==s.receipt)throw missing();return r;});
}
export async function recordCashierWalkUpHandoff(s:CashierScope,command:string,input:z.infer<typeof expoWalkUpInput>){
 return db.transaction(async tx=>{await authorizeCashierHandoff(tx,s,true);const order=await cashierReceiptOrder(tx,s);
  return recordWalkUpInTx(tx,s,s.drawer,order,command,input,s.receipt);});
}
const batchKind='private_food_expo_assembly_batch_v1';
const batchEntry=z.object({drawerId:id,orderId:id,commandId:id,basis:basisHash,observed:z.literal(true)}).strict();
export const expoBatchInput=z.object({entries:z.array(batchEntry).min(2).max(12)}).strict().refine(({entries})=>
  new Set(entries.map(e=>e.drawerId+':'+e.orderId)).size===entries.length&&new Set(entries.map(e=>e.commandId)).size===entries.length);
const dataShape=z.object({stationId:id,actorId:id,entries:z.array(batchEntry).min(2).max(12),
  assemblies:z.array(assemblyData.extend({id})).min(2).max(12)}).strict();
export async function assembleFoodExpoBatch(s:Scope,commandId:string,input:z.infer<typeof expoBatchInput>){
  return db.transaction(async tx=>{
    await authorize(tx,s,true);
    if(input.entries.some(e=>e.commandId===commandId))throw new FoodExpoError('EXPO_CONFLICT');
    const entries=[...input.entries].sort((a,b)=>a.drawerId.localeCompare(b.drawerId)||a.orderId.localeCompare(b.orderId));
    const prior=(await tx.execute<RecordRow>(sql`SELECT id,created_by_user_id AS "actorId",status,version,data FROM module_workflow_items
      WHERE tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${batchKind} AND deleted_at IS NULL AND id=${commandId}`)).rows[0];
    if(prior){
      const parsed=dataShape.safeParse(prior.data);
      if(!parsed.success||prior.actorId!==s.actor||prior.status!=='assembled'||prior.version!==1||
        parsed.data.actorId!==s.actor||parsed.data.stationId!==s.station||!same(parsed.data.entries,entries))
        throw new FoodExpoError('EXPO_CONFLICT');
      return {created:false,value:{id:commandId,...parsed.data}};
    }
    // Lock every requested drawer in deterministic order before reading any source.
    for(const drawer of new Set(entries.map(e=>e.drawerId))){
      if(!(await tx.execute(sql`SELECT id FROM food_register_drawers WHERE tenant_id=${s.tenant} AND station_id=${s.station} AND id=${drawer} FOR SHARE`)).rows.length)throw missing();
    }
    const assemblies=[];
    for(const entry of entries){
      const saved=await assembleFoodExpoInTx(tx,s,entry.drawerId,entry.orderId,entry.commandId,entry);
      if(!saved.created)throw new FoodExpoError('EXPO_CONFLICT');
      assemblies.push(saved.value);
    }
    const data={stationId:s.station,actorId:s.actor,entries,assemblies};
    const inserted=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
      VALUES (${commandId},${s.tenant},${s.actor},'food-truck-ops',${batchKind},'Private expo assembly batch','assembled',${JSON.stringify(data)}::jsonb,1)
      ON CONFLICT(id) DO NOTHING RETURNING id`);
    if(!inserted.rows.length)throw new FoodExpoError('EXPO_CONFLICT');
    return {created:true,value:{id:commandId,...data}};
  });
}
