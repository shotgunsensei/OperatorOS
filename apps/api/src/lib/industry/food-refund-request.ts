import {createHash} from 'node:crypto';
import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../../db.js';
import {drawerHasOfflineHold} from './food-register-offline-hold.js';
import {recordRegisterCashRefundInTx,refundRequestKind,registerCashRefundInput,RegisterRefundError} from './food-register-refunds.js';
type Scope={tenant:string;drawer:string;actor:string;manager:boolean};
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const id=z.string().uuid(),digest=z.string().regex(/^[a-f0-9]{64}$/),cents=z.number().int().min(0).max(999999999),reason=registerCashRefundInput.shape.reason;
export const cashRefundRequestInput=registerCashRefundInput.extend({basis:digest,expectedActorId:id.optional()}).strict();
export const cashRefundDecisionInput=z.object({basis:digest,outcome:z.enum(['record-returned-cash','decline']),reason,physicallyReturned:z.boolean(),expectedActorId:id.optional()}).strict()
  .refine(v=>v.physicallyReturned===(v.outcome==='record-returned-cash'));
type Input=z.infer<typeof cashRefundRequestInput>;type Decision=z.infer<typeof cashRefundDecisionInput>;
const receiptShape=registerCashRefundInput.extend({id,receiptId:id,recordedBy:id,recordedAt:z.string().datetime()}).strict();
const document=cashRefundRequestInput.extend({stationId:id,drawerId:id,receiptId:id,totalCents:cents,refundedCents:cents,
  managerId:id.optional(),decisionReason:reason.optional(),decidedAt:z.string().datetime().optional(),refund:receiptShape.optional()}).strict();
type Row={id:string;actorId:string;status:string;version:number;data:unknown;createdAt:Date|string};
const fields=sql`id,created_by_user_id AS "actorId",status,version,data,created_at AS "createdAt"`;
const fail=(code:RegisterRefundError['code'])=>new RegisterRefundError(code);
const conflict=()=>fail('REGISTER_REFUND_CONFLICT');
const missing=()=>fail('REGISTER_REFUND_NOT_FOUND');
const scope=(s:Scope)=>sql`tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${refundRequestKind} AND deleted_at IS NULL AND data->>'drawerId'=${s.drawer}`;
function parse(row:Row){
  const p=document.safeParse(row.data);
  if(!p.success||!id.safeParse(row.actorId).success||p.data.expectedActorId!==undefined&&p.data.expectedActorId!==row.actorId||!['pending','recorded','declined'].includes(row.status)||
    p.data.amountCents+p.data.refundedCents>p.data.totalCents||
    (row.status==='pending'?(row.version!==1||!!p.data.managerId||!!p.data.refund):
      (row.version!==2||!p.data.managerId||p.data.managerId===row.actorId||!p.data.decisionReason||!p.data.decidedAt||
       (row.status==='recorded'?(!p.data.refund||p.data.refund.id!==row.id||p.data.refund.receiptId!==p.data.receiptId||p.data.refund.amountCents!==p.data.amountCents||p.data.refund.reason!==p.data.decisionReason||p.data.refund.recordedBy!==p.data.managerId):!!p.data.refund))))throw conflict();
  return {...row,data:p.data};
}
type Saved=ReturnType<typeof parse>;
async function auth(tx:Tx,s:Scope,write:boolean){
  const d=(await tx.execute<{stationId:string;cashierId:string;closed:boolean;role:string}>(sql`SELECT d.station_id AS "stationId",d.cashier_id AS "cashierId",d.closed_at IS NOT NULL AS closed,m.role
    FROM food_register_drawers d JOIN tenant_users m ON m.tenant_id=d.tenant_id AND m.user_id=${s.actor}
    JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL WHERE d.tenant_id=${s.tenant} AND d.id=${s.drawer}
      AND d.station_id IS NOT NULL AND (d.cashier_id=${s.actor} OR ${s.manager}) AND m.role IN ('owner','admin','member')
    ${write?sql`FOR UPDATE OF d FOR SHARE OF m,u`:sql`FOR SHARE OF d,m,u`}`)).rows[0];
  if(!d)throw missing();
  if(s.manager&&!['owner','admin'].includes(d.role)&&!(await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id AND mod.slug='food-truck-ops' AND mod.archived_at IS NULL
    WHERE a.tenant_id=${s.tenant} AND a.user_id=${s.actor} AND a.access_level IN ('manager','module_admin') FOR SHARE OF a`)).rows.length)throw missing();
  return d;
}
async function original(tx:Tx,s:Scope,d:Awaited<ReturnType<typeof auth>>,receipt:string){
  const row=(await tx.execute<{totalCents:number;paid:string;refunded:string;quote:string;matches:boolean}>(sql`SELECT o.total_cents AS "totalCents",p.receipt_quote::text AS quote,(p.receipt_quote=o.quote) AS matches,
    (SELECT sum(c.applied_cents)::bigint FROM food_register_cash_postings c WHERE c.tenant_id=o.tenant_id AND c.drawer_id=o.drawer_id AND c.order_id=o.id) AS paid,
    (SELECT coalesce(sum(r.amount_cents),0)::bigint FROM food_register_cash_refunds r WHERE r.tenant_id=p.tenant_id AND r.drawer_id=p.drawer_id AND r.receipt_id=p.receipt_id) AS refunded
    FROM food_register_cash_postings p JOIN food_register_orders o ON o.tenant_id=p.tenant_id AND o.drawer_id=p.drawer_id AND o.id=p.order_id
    WHERE p.tenant_id=${s.tenant} AND p.drawer_id=${s.drawer} AND p.receipt_id=${receipt} AND o.station_id=${d.stationId} AND o.menu_id IS NOT NULL AND o.remaining_cents=0 AND o.voided_at IS NULL`)).rows[0];
  if(!row||!row.matches||BigInt(row.paid)!==BigInt(row.totalCents)||BigInt(row.refunded)>BigInt(row.totalCents))throw missing();
  const refundedCents=Number(row.refunded),basis=createHash('sha256').update(JSON.stringify([s.tenant,s.drawer,d.stationId,receipt,row.totalCents,row.quote,refundedCents])).digest('hex');
  return {totalCents:row.totalCents,refundedCents,basis,open:!d.closed&&!await drawerHasOfflineHold(tx,s.tenant,s.drawer)};
}
async function latest(tx:Tx,s:Scope,receipt:string){
  const row=(await tx.execute<Row>(sql`SELECT ${fields} FROM module_workflow_items WHERE ${scope(s)} AND data->>'receiptId'=${receipt}
    ORDER BY created_at DESC,id DESC LIMIT 1`)).rows[0];return row?parse(row):null;
}
const view=(r:Saved,s:Scope,current:Awaited<ReturnType<typeof original>>)=>({id:r.id,requesterId:r.actorId,requestedAt:new Date(r.createdAt).toISOString(),status:r.status,
  canRecord:s.manager&&r.actorId!==s.actor&&r.status==='pending'&&current.open&&current.basis===r.data.basis,
  canDecline:s.manager&&r.actorId!==s.actor&&r.status==='pending',...r.data});
export async function readCashRefundRequest(s:Scope,receipt:string){return db.transaction(async tx=>{
  const d=await auth(tx,s,false),current=await original(tx,s,d,receipt),r=await latest(tx,s,receipt);
  if(r&&(r.data.stationId!==d.stationId||(!s.manager&&r.actorId!==s.actor)))throw missing();
  return {...current,currentActorId:s.actor,canRequest:d.cashierId===s.actor&&current.open&&current.totalCents>current.refundedCents&&r?.status!=='pending',request:r?view(r,s,current):null};
});}
/** Read original request/decision by exact immutable ID; never replay a cash command to learn whether it committed. */
export async function readExactCashRefundRequest(s:Scope,receipt:string,command:string,kind:'request'|'decision',expectedActorId?:string){
 return db.transaction(async tx=>{
  if(expectedActorId!==undefined&&expectedActorId!==s.actor)throw missing();
  const d=await auth(tx,s,false),current=await original(tx,s,d,receipt);
  const row=(await tx.execute<Row>(sql`SELECT ${fields} FROM module_workflow_items WHERE ${scope(s)} AND id=${command} AND data->>'receiptId'=${receipt}`)).rows[0];
  if(!row)throw missing();const r=parse(row);
  if(r.data.stationId!==d.stationId||kind==='request'&&r.actorId!==s.actor||
    kind==='decision'&&(!s.manager||r.actorId===s.actor||d.cashierId===s.actor||r.status!=='pending'&&r.data.managerId!==s.actor))throw missing();
  const native=(await tx.execute<{id:string;receiptId:string;recordedBy:string;recordedAt:Date|string;amountCents:number;reason:string}>(sql`
    SELECT operation_id AS id,receipt_id AS "receiptId",actor_id AS "recordedBy",recorded_at AS "recordedAt",amount_cents AS "amountCents",reason
    FROM food_register_cash_refunds WHERE tenant_id=${s.tenant} AND drawer_id=${s.drawer} AND operation_id=${command}::uuid`)).rows[0];
  if(r.status==='recorded'){
   if(!native||JSON.stringify(receiptShape.parse({...native,recordedAt:new Date(native.recordedAt).toISOString()}))!==JSON.stringify(receiptShape.parse(r.data.refund)))throw conflict();
  }else if(native)throw conflict();
  return {actorId:s.actor,request:view(r,s,current)};
 });
}
export async function createCashRefundRequest(s:Scope,receipt:string,command:string,input:Input){return db.transaction(async tx=>{
  const d=await auth(tx,s,true);if(d.cashierId!==s.actor||input.expectedActorId!==undefined&&input.expectedActorId!==s.actor)throw missing();
  const current=await original(tx,s,d,receipt);
  const prior=(await tx.execute<Row>(sql`SELECT ${fields} FROM module_workflow_items WHERE ${scope(s)} AND id=${command}`)).rows[0];
  if(prior){const r=parse(prior);if(r.actorId!==s.actor||r.data.receiptId!==receipt||r.data.basis!==input.basis||r.data.amountCents!==input.amountCents||r.data.reason!==input.reason)throw conflict();return {created:false,value:view(r,s,current)};}
  if(!current.open||current.basis!==input.basis||current.refundedCents+input.amountCents>current.totalCents|| (await latest(tx,s,receipt))?.status==='pending')throw conflict();
  const data={...input,stationId:d.stationId,drawerId:s.drawer,receiptId:receipt,totalCents:current.totalCents,refundedCents:current.refundedCents};
  const row=(await tx.execute<Row>(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
    VALUES(${command},${s.tenant},${s.actor},'food-truck-ops',${refundRequestKind},'Private cash refund request','pending',${JSON.stringify(data)}::jsonb,1)
    ON CONFLICT DO NOTHING RETURNING ${fields}`)).rows[0];if(!row)throw conflict();return {created:true,value:view(parse(row),s,current)};
});}
export async function decideCashRefundRequest(s:Scope,receipt:string,command:string,input:Decision){return db.transaction(async tx=>{
  if(!s.manager)throw fail('REGISTER_REFUND_MANAGER_REQUIRED');
  if(input.expectedActorId!==undefined&&input.expectedActorId!==s.actor)throw missing();
  const d=await auth(tx,s,true),current=await original(tx,s,d,receipt);
  const row=(await tx.execute<Row>(sql`SELECT ${fields} FROM module_workflow_items WHERE ${scope(s)} AND id=${command} AND data->>'receiptId'=${receipt}`)).rows[0];
  if(!row)throw missing();const r=parse(row);
  if(r.actorId===s.actor||d.cashierId===s.actor)throw fail('REGISTER_REFUND_MANAGER_REQUIRED');
  if(r.data.stationId!==d.stationId||r.data.basis!==input.basis)throw conflict();
  const status=input.outcome==='record-returned-cash'?'recorded':'declined';
  if(r.status!=='pending'){
    if(r.status!==status||r.data.managerId!==s.actor||r.data.decisionReason!==input.reason)throw conflict();
    if(r.data.refund){const native=await recordRegisterCashRefundInTx(tx,s,receipt,command,{amountCents:r.data.amountCents,reason:input.reason},command);if(native.created||JSON.stringify(receiptShape.parse(native.value))!==JSON.stringify(r.data.refund))throw conflict();}
    return {created:false,value:view(r,s,current)};
  }
  let refund;
  if(status==='recorded'){
    if(!current.open||current.basis!==r.data.basis)throw conflict();
    const native=await recordRegisterCashRefundInTx(tx,s,receipt,command,{amountCents:r.data.amountCents,reason:input.reason},command);
    if(!native.created)throw conflict();refund=native.value;
  }
  const data={...r.data,managerId:s.actor,decisionReason:input.reason,decidedAt:new Date().toISOString(),...(refund?{refund}:{})};
  const updated=(await tx.execute<Row>(sql`UPDATE module_workflow_items SET status=${status},data=${JSON.stringify(data)}::jsonb,version=2,updated_at=statement_timestamp()
    WHERE ${scope(s)} AND id=${command} AND status='pending' AND version=1 RETURNING ${fields}`)).rows[0];
  if(!updated)throw conflict();return {created:true,value:view(parse(updated),s,current)};
});}


// Independent managers can find the actual queued requests without guessing
// receipt references. Current receipt/role decisions remain the native route.
export async function listStationCashRefundRequests(s:Omit<Scope,'drawer'>,station:string){return db.transaction(async tx=>{
 if(!s.manager)throw fail('REGISTER_REFUND_MANAGER_REQUIRED');
 const membership=(await tx.execute<{role:string}>(sql`SELECT m.role FROM food_register_stations st JOIN tenant_users m ON m.tenant_id=st.tenant_id AND m.user_id=${s.actor} JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL WHERE st.tenant_id=${s.tenant} AND st.id=${station} AND m.role IN ('owner','admin','member') FOR SHARE OF st,m,u`)).rows[0];if(!membership)throw missing();
 if(!['owner','admin'].includes(membership.role)&&!(await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id AND mod.slug='food-truck-ops' AND mod.archived_at IS NULL WHERE a.tenant_id=${s.tenant} AND a.user_id=${s.actor} AND a.access_level IN ('manager','module_admin') FOR SHARE OF a`)).rows.length)throw missing();
 const rows=(await tx.execute<Row>(sql`SELECT id,created_by_user_id AS "actorId",status,version,data,created_at AS "createdAt" FROM module_workflow_items WHERE tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${refundRequestKind} AND deleted_at IS NULL AND status='pending' AND data->>'stationId'=${station} ORDER BY created_at,id LIMIT 51`)).rows;
 const requests=[];
 for(const raw of rows.slice(0,50)){const r=parse(raw),exact={...s,drawer:r.data.drawerId};if(r.data.stationId!==station)throw conflict();
  try{const d=await auth(tx,exact,false);if(d.stationId!==station)throw conflict();const current=await original(tx,exact,d,r.data.receiptId);
   const actual=await latest(tx,exact,r.data.receiptId);if(!actual||actual.id!==r.id||actual.version!==r.version||actual.status!=='pending')continue;
   const decision=view(r,exact,current);requests.push({...decision,canRecord:decision.canRecord&&d.cashierId!==s.actor,canDecline:decision.canDecline&&d.cashierId!==s.actor,sourceState:current.open?(current.basis===r.data.basis?'current':'changed'):'drawer-closed-or-held'});
  }catch(e){if(e instanceof RegisterRefundError&&e.code==='REGISTER_REFUND_NOT_FOUND')requests.push({...r.data,id:r.id,requesterId:r.actorId,requestedAt:new Date(r.createdAt).toISOString(),status:'pending',canRecord:false,canDecline:false,sourceState:'unavailable'});else throw e;}
 }
 return {stationId:station,requests,truncated:rows.length>50};
});}
