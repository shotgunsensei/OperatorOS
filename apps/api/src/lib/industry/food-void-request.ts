import {createHash} from 'node:crypto';
import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../../db.js';
import {drawerHasOfflineHold} from './food-register-offline-hold.js';
import {voidRegisterOrderInTx} from './food-register-void.js';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Scope={tenant:string;drawer:string;actor:string;manager:boolean};
const kind='private_food_unpaid_void_request_v1';
const id=z.string().uuid(),digest=z.string().regex(/^[a-f0-9]{64}$/),reason=z.string().trim().min(1).max(240).refine(v=>![...v].some(c=>c.charCodeAt(0)<32||c.charCodeAt(0)===127));
const version=z.number().int().min(1).max(2147483646),cents=z.number().int().min(1).max(999999999);
export const voidRequestInput=z.object({expectedVersion:version,reason}).strict();
export const voidDecisionInput=z.object({basis:digest,outcome:z.enum(['approve','decline']),reason}).strict();
type Input=z.infer<typeof voidRequestInput>;type Decision=z.infer<typeof voidDecisionInput>;
const result=z.object({orderId:id,version:z.number().int().min(2).max(2147483647),voidedAt:z.string().datetime(),actorId:id,reason}).strict();
const dataShape=voidRequestInput.extend({stationId:id,drawerId:id,orderId:id,totalCents:cents,basis:digest,
  managerId:id.optional(),decisionReason:reason.optional(),decidedAt:z.string().datetime().optional(),voidReceipt:result.optional()}).strict();
type Row={id:string;actorId:string;status:string;version:number;data:unknown;createdAt:Date|string};
const fields=sql`id,created_by_user_id AS "actorId",status,version,data,created_at AS "createdAt"`;
export class VoidRequestError extends Error{constructor(readonly code:'VOID_REQUEST_NOT_FOUND'|'VOID_REQUEST_CHANGED'|'VOID_REQUEST_CONFLICT'|'VOID_REQUEST_INDEPENDENT'){super(code);}}
const fail=(code:VoidRequestError['code'])=>new VoidRequestError(code);
function parse(row:Row){
  const data=dataShape.safeParse(row.data);
  if(!data.success||!id.safeParse(row.actorId).success||!['pending','approved','declined'].includes(row.status)||
    (row.status==='pending'?(row.version!==1||!!data.data.managerId||!!data.data.voidReceipt):(row.version!==2||!data.data.managerId||data.data.managerId===row.actorId||!data.data.decidedAt||!data.data.decisionReason||
      (row.status==='approved'?(!data.data.voidReceipt||data.data.voidReceipt.actorId!==data.data.managerId||data.data.voidReceipt.orderId!==data.data.orderId||data.data.voidReceipt.version!==data.data.expectedVersion+1||data.data.voidReceipt.reason!==data.data.decisionReason):!!data.data.voidReceipt))))throw fail('VOID_REQUEST_CHANGED');
  return {...row,data:data.data};
}
type Saved=ReturnType<typeof parse>;
const view=(r:Saved,s:Scope,stale=false)=>({id:r.id,requesterId:r.actorId,requestedAt:new Date(r.createdAt).toISOString(),status:stale?'stale' as const:r.status,
  canReview:s.manager&&r.actorId!==s.actor&&r.status==='pending'&&!stale,canDecline:s.manager&&r.actorId!==s.actor&&r.status==='pending',...r.data});
const scope=(s:Scope)=>sql`tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${kind} AND deleted_at IS NULL AND data->>'drawerId'=${s.drawer}`;
async function authorize(tx:Tx,s:Scope,write:boolean){
  const d=(await tx.execute<{stationId:string;closed:boolean;cashierId:string;role:string}>(sql`SELECT d.station_id AS "stationId",d.closed_at IS NOT NULL AS closed,d.cashier_id AS "cashierId",m.role
    FROM food_register_drawers d JOIN tenant_users m ON d.tenant_id=m.tenant_id AND m.user_id=${s.actor}
    JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL WHERE d.tenant_id=${s.tenant} AND d.id=${s.drawer}
      AND d.station_id IS NOT NULL AND (d.cashier_id=${s.actor} OR ${s.manager}) AND m.role IN ('owner','admin','member')
    ${write?sql`FOR UPDATE OF d FOR SHARE OF m,u`:sql`FOR SHARE OF d,m,u`}`)).rows[0];
  if(!d)throw fail('VOID_REQUEST_NOT_FOUND');
  if(s.manager&&!['owner','admin'].includes(d.role)&&!(await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id AND mod.slug='food-truck-ops' AND mod.archived_at IS NULL WHERE a.tenant_id=${s.tenant} AND a.user_id=${s.actor} AND a.access_level IN ('manager','module_admin') FOR SHARE OF a`)).rows.length)throw fail('VOID_REQUEST_NOT_FOUND');
  return d;
}
async function original(tx:Tx,s:Scope,d:Awaited<ReturnType<typeof authorize>>,order:string){
  const o=(await tx.execute<{version:number;totalCents:number;frozen:string;eligible:boolean}>(sql`SELECT o.version,o.total_cents AS "totalCents",o.quote::text AS frozen,
    (o.voided_at IS NULL AND o.remaining_cents=o.total_cents AND o.total_cents>0 AND NOT EXISTS(SELECT 1 FROM food_register_cash_postings p WHERE p.tenant_id=o.tenant_id AND p.drawer_id=o.drawer_id AND p.order_id=o.id)) AS eligible
    FROM food_register_orders o WHERE o.tenant_id=${s.tenant} AND o.drawer_id=${s.drawer} AND o.station_id=${d.stationId} AND o.id=${order} AND o.menu_id IS NOT NULL FOR SHARE`)).rows[0];
  return o&&!d.closed&&o.eligible&&version.safeParse(o.version).success?{version:o.version,totalCents:o.totalCents,basis:createHash('sha256').update(JSON.stringify([s.tenant,d.stationId,s.drawer,order,o.version,o.totalCents,o.frozen])).digest('hex')}:null;
}
const sameBasis=(r:Saved,o:Awaited<ReturnType<typeof original>>)=>o!==null&&r.data.basis===o.basis&&r.data.expectedVersion===o.version&&r.data.totalCents===o.totalCents;
async function latest(tx:Tx,s:Scope,order:string){
  const r=(await tx.execute<Row>(sql`SELECT ${fields} FROM module_workflow_items WHERE ${scope(s)} AND data->>'orderId'=${order} ORDER BY created_at DESC,id DESC LIMIT 1`)).rows[0];
  return r?parse(r):null;
}
export async function readVoidRequest(s:Scope,order:string){return db.transaction(async tx=>{
  const d=await authorize(tx,s,false);if(d.cashierId!==s.actor)throw fail('VOID_REQUEST_NOT_FOUND');
  const r=await latest(tx,s,order);if(!r)return {request:null};
  if(r.actorId!==s.actor||r.data.stationId!==d.stationId)throw fail('VOID_REQUEST_NOT_FOUND');
  return {request:view(r,s,r.status==='pending'&&(!sameBasis(r,await original(tx,s,d,order))||await drawerHasOfflineHold(tx,s.tenant,s.drawer)))};
});}
export async function createVoidRequest(s:Scope,order:string,command:string,input:Input){return db.transaction(async tx=>{
  const d=await authorize(tx,s,true);if(d.cashierId!==s.actor)throw fail('VOID_REQUEST_NOT_FOUND');
  const prior=(await tx.execute<Row>(sql`SELECT ${fields} FROM module_workflow_items WHERE ${scope(s)} AND id=${command}`)).rows[0];
  if(prior){const r=parse(prior);if(r.actorId!==s.actor||r.data.orderId!==order||r.data.expectedVersion!==input.expectedVersion||r.data.reason!==input.reason)throw fail('VOID_REQUEST_CONFLICT');return {created:false,value:view(r,s)};}
  const o=await original(tx,s,d,order);if(!o||o.version!==input.expectedVersion||await drawerHasOfflineHold(tx,s.tenant,s.drawer))throw fail('VOID_REQUEST_CHANGED');
  if((await latest(tx,s,order))?.status==='pending')throw fail('VOID_REQUEST_CONFLICT');
  const data={...input,stationId:d.stationId,drawerId:s.drawer,orderId:order,totalCents:o.totalCents,basis:o.basis};
  const inserted=(await tx.execute<Row>(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
    VALUES(${command},${s.tenant},${s.actor},'food-truck-ops',${kind},'Private unpaid void request','pending',${JSON.stringify(data)}::jsonb,1) ON CONFLICT DO NOTHING RETURNING ${fields}`)).rows[0];
  if(!inserted)throw fail('VOID_REQUEST_CONFLICT');return {created:true,value:view(parse(inserted),s)};
});}
export async function listVoidRequests(s:Scope,after?:string){return db.transaction(async tx=>{
  if(!s.manager)throw fail('VOID_REQUEST_NOT_FOUND');const d=await authorize(tx,s,false);
  const offline=await drawerHasOfflineHold(tx,s.tenant,s.drawer);
  const rows=(await tx.execute<Row>(sql`SELECT ${fields} FROM module_workflow_items WHERE ${scope(s)} AND status='pending' AND (${after??null}::varchar IS NULL OR id>${after??null}) ORDER BY id LIMIT 26`)).rows;
  const requests=[];for(const row of rows.slice(0,25)){const r=parse(row);if(r.data.stationId!==d.stationId)throw fail('VOID_REQUEST_CHANGED');
    requests.push(view(r,s,offline||!sameBasis(r,await original(tx,s,d,r.data.orderId))));}
  return {requests,nextCursor:rows.length>25?rows[24].id:null};
});}
export async function decideVoidRequest(s:Scope,command:string,input:Decision){return db.transaction(async tx=>{
  if(!s.manager)throw fail('VOID_REQUEST_NOT_FOUND');const d=await authorize(tx,s,true);
  const row=(await tx.execute<Row>(sql`SELECT ${fields} FROM module_workflow_items WHERE ${scope(s)} AND id=${command} FOR UPDATE`)).rows[0];
  if(!row)throw fail('VOID_REQUEST_NOT_FOUND');const r=parse(row);
  if(r.actorId===s.actor||d.cashierId===s.actor)throw fail('VOID_REQUEST_INDEPENDENT');
  if(r.data.stationId!==d.stationId||r.data.basis!==input.basis)throw fail('VOID_REQUEST_CHANGED');
  if(r.status!=='pending'){
    if(r.data.managerId!==s.actor||r.data.decisionReason!==input.reason||r.status!==(input.outcome==='approve'?'approved':'declined'))throw fail('VOID_REQUEST_CONFLICT');
    return {created:false,value:view(r,s)};
  }
  let voidReceipt;
  if(input.outcome==='approve'){
    if(!sameBasis(r,await original(tx,s,d,r.data.orderId))||await drawerHasOfflineHold(tx,s.tenant,s.drawer))throw fail('VOID_REQUEST_CHANGED');
    const saved=await voidRegisterOrderInTx(tx,s,r.data.orderId,{expectedVersion:r.data.expectedVersion,reason:input.reason});
    if(!saved.created)throw fail('VOID_REQUEST_CHANGED');voidReceipt=saved.value;
  }
  const data={...r.data,managerId:s.actor,decisionReason:input.reason,decidedAt:new Date().toISOString(),...(voidReceipt?{voidReceipt}:{})};
  const status=input.outcome==='approve'?'approved':'declined';
  const updated=(await tx.execute<Row>(sql`UPDATE module_workflow_items SET data=${JSON.stringify(data)}::jsonb,status=${status},version=2,updated_at=statement_timestamp()
    WHERE ${scope(s)} AND id=${command} AND status='pending' AND version=1 RETURNING ${fields}`)).rows[0];
  if(!updated)throw fail('VOID_REQUEST_CHANGED');return {created:true,value:view(parse(updated),s)};
});}
