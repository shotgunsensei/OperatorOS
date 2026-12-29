import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db.js';
import { drawerHasOfflineHold } from './food-register-offline-hold.js';
import { discountLimit,frozenCompIndex,frozenRegisterComp,frozenRegisterCompLines,frozenRegisterDiscount,MAX_REGISTER_DISCOUNT_CENTS,readDiscountableRegisterQuote } from './food-register-discount-quote.js';

type Scope={tenant:string;actor:string;drawer:string};
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const evidence=z.object({
  expectedVersion:z.number().int().min(1).max(2147483646),
  reason:z.string().trim().min(1).max(240).refine(s=>![...s].some(c=>c.charCodeAt(0)<32||c.charCodeAt(0)===127)),
}).strict();
const approvalEvidence=evidence.extend({expectedActorId:z.string().uuid().optional()});
export const registerDiscountInput=z.union([
  approvalEvidence.extend({amountCents:z.number().int().min(1).max(MAX_REGISTER_DISCOUNT_CENTS)}),
  approvalEvidence.extend({compLineIndex:z.number().int().min(0).max(49)}),
  approvalEvidence.extend({amountCents:z.number().int().min(1).max(MAX_REGISTER_DISCOUNT_CENTS),requestId:z.string().uuid()}),
  approvalEvidence.extend({compLineIndex:z.number().int().min(0).max(49),requestId:z.string().uuid()}),
]);
type Command=z.infer<typeof registerDiscountInput>;
type ErrorCode='REGISTER_DISCOUNT_NOT_FOUND'|'REGISTER_DISCOUNT_CONFLICT'|'REGISTER_DISCOUNT_TENDER_PRESENT'|
  'REGISTER_DISCOUNT_OFFLINE_PENDING'|'REGISTER_DISCOUNT_DRAWER_CLOSED'|'REGISTER_DISCOUNT_VOIDED'|
  'REGISTER_DISCOUNT_ALREADY_APPROVED'|'REGISTER_DISCOUNT_PRICE_CHANGED'|'REGISTER_DISCOUNT_LIMIT'|'REGISTER_DISCOUNT_QUOTE_INVALID'|'REGISTER_COMP_LINE_INVALID'|'REGISTER_DISCOUNT_REQUEST_CHANGED'|'REGISTER_DISCOUNT_REQUEST_PENDING';
export class RegisterDiscountError extends Error {
  constructor(readonly code:ErrorCode){super(code);}
}
const unavailable=()=>new RegisterDiscountError('REGISTER_DISCOUNT_NOT_FOUND');
type Drawer={stationId:string;closed:boolean;role:string};
type Audit=z.infer<typeof evidence> & {id:string;orderId:string;actorId:string|null;approvedAt:Date|string;
  amountCents:number;originalQuote:unknown;discountedQuote:unknown};
type Held={orderId:string;version:number;quote:unknown;remainingCents:number;totalCents:number;voided:boolean};
const auditColumns=sql`operation_id AS id,order_id AS "orderId",actor_id AS "actorId",approved_at AS "approvedAt",
  original_version AS "expectedVersion",amount_cents AS "amountCents",reason,
  original_quote AS "originalQuote",discounted_quote AS "discountedQuote"`;
const auditValue=(row:Audit)=>({...row,approvedAt:new Date(row.approvedAt).toISOString(),version:row.expectedVersion+1});
const forDrawer=(s:Scope)=>sql`tenant_id=${s.tenant} AND drawer_id=${s.drawer}`;

async function authorize(tx:Tx,s:Scope,write:boolean){
  // Cash, close, void and offline enrollment share the drawer-first order.
  const chosen=(await tx.execute<Drawer>(sql`SELECT d.station_id AS "stationId",d.closed_at IS NOT NULL AS closed,m.role
    FROM food_register_drawers d JOIN tenant_users m ON m.tenant_id=d.tenant_id AND m.user_id=${s.actor}
    JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
    WHERE d.tenant_id=${s.tenant} AND d.id=${s.drawer} AND d.station_id IS NOT NULL AND m.role IN ('owner','admin','member')
    ${write?sql`FOR UPDATE OF d FOR SHARE OF m,u`:sql`FOR SHARE OF d,m,u`}`)).rows[0];
  if(!chosen)throw unavailable();
  if(!['owner','admin'].includes(chosen.role)){
    const grant=await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a
      JOIN modules mod ON mod.id=a.module_id AND mod.slug='food-truck-ops' AND mod.archived_at IS NULL
      WHERE a.tenant_id=${s.tenant} AND a.user_id=${s.actor} AND a.access_level IN ('manager','module_admin')
      FOR SHARE OF a`);
    if(!grant.rows.length)throw unavailable();
  }
  return chosen;
}

export async function approveRegisterDiscount(s:Scope,order:string,id:string,input:Command){
  return db.transaction(async tx=>{
    if(input.expectedActorId!==undefined&&input.expectedActorId!==s.actor)throw unavailable();
    const drawer=await authorize(tx,s,true);
    const prior=(await tx.execute<Audit>(sql`SELECT ${auditColumns} FROM food_register_order_discounts
      WHERE ${forDrawer(s)} AND operation_id=${id}::uuid`)).rows[0];
    if(prior){
      if(('requestId' in input?input.requestId:null)!==requestIdOf(prior.discountedQuote))throw new RegisterDiscountError('REGISTER_DISCOUNT_CONFLICT');
      if(prior.orderId!==order||prior.actorId!==s.actor||prior.expectedVersion!==input.expectedVersion||
        prior.reason!==input.reason||('compLineIndex' in input
          ?frozenCompIndex(prior.discountedQuote)!==input.compLineIndex
          :frozenCompIndex(prior.discountedQuote)!==null||prior.amountCents!==input.amountCents))
        throw new RegisterDiscountError('REGISTER_DISCOUNT_CONFLICT');
      return {created:false,value:auditValue(prior)};
    }
    const current=(await tx.execute<Held>(sql`SELECT id AS "orderId",version,quote,remaining_cents AS "remainingCents",
      total_cents AS "totalCents",voided_at IS NOT NULL AS voided FROM food_register_orders
      WHERE ${forDrawer(s)} AND id=${order} AND station_id=${drawer.stationId} AND menu_id IS NOT NULL FOR UPDATE`)).rows[0];
    if(!current)throw unavailable();
    if(drawer.closed)throw new RegisterDiscountError('REGISTER_DISCOUNT_DRAWER_CLOSED');
    if(await drawerHasOfflineHold(tx,s.tenant,s.drawer))throw new RegisterDiscountError('REGISTER_DISCOUNT_OFFLINE_PENDING');
    if(current.voided)throw new RegisterDiscountError('REGISTER_DISCOUNT_VOIDED');
    const money=await tx.execute(sql`SELECT 1 FROM food_register_cash_postings WHERE ${forDrawer(s)} AND order_id=${order} LIMIT 1`);
    if(money.rows.length||current.remainingCents===0||current.remainingCents!==current.totalCents)
      throw new RegisterDiscountError('REGISTER_DISCOUNT_TENDER_PRESENT');
    const applied=await tx.execute(sql`SELECT 1 FROM food_register_order_discounts WHERE ${forDrawer(s)} AND order_id=${order}`);
    if(applied.rows.length)throw new RegisterDiscountError('REGISTER_DISCOUNT_ALREADY_APPROVED');
    if(current.version!==input.expectedVersion)throw new RegisterDiscountError('REGISTER_DISCOUNT_PRICE_CHANGED');
    const initial=readDiscountableRegisterQuote(current.quote);
    if(!initial||initial.totalCents!==current.totalCents)throw new RegisterDiscountError('REGISTER_DISCOUNT_QUOTE_INVALID');
    const request='requestId' in input ? await matchingRequest(tx,s,drawer.stationId,order,id,input) : null;
    if(request&&(request.data.subtotalCents!==initial.subtotalCents||request.data.taxCents!==initial.taxCents||request.data.totalCents!==initial.totalCents||
      (request.data.compLineIndex!==undefined&&!matchingComp(request,frozenRegisterCompLines(initial)))))throw requestChanged();
    if(!request&&(await latestRequest(tx,s,order))?.status==='pending')throw new RegisterDiscountError('REGISTER_DISCOUNT_REQUEST_PENDING');
    const comp='compLineIndex' in input;
    const adjusted=comp?frozenRegisterComp(initial,input.compLineIndex):frozenRegisterDiscount(initial,input.amountCents);
    if(!adjusted)throw new RegisterDiscountError(comp?'REGISTER_COMP_LINE_INVALID':'REGISTER_DISCOUNT_LIMIT');
    const immutable=JSON.stringify(current.quote), sale=JSON.stringify(request?{...adjusted,discountRequestId:request.id}:adjusted);
    const recorded=(await tx.execute<Audit>(sql`INSERT INTO food_register_order_discounts
      (tenant_id,drawer_id,station_id,order_id,operation_id,actor_id,original_version,amount_cents,reason,original_quote,discounted_quote)
      VALUES (${s.tenant},${s.drawer},${drawer.stationId},${order},${id}::uuid,${s.actor},${input.expectedVersion},
        ${adjusted.discountCents},${input.reason},${immutable}::jsonb,${sale}::jsonb) RETURNING ${auditColumns}`)).rows[0];
    if(!recorded)throw new Error('Register discount approval did not commit');
    const changed=await tx.execute(sql`UPDATE food_register_orders SET total_cents=${adjusted.totalCents},
      remaining_cents=${adjusted.totalCents},quote=${sale}::jsonb,version=version+1,updated_at=statement_timestamp()
      WHERE ${forDrawer(s)} AND id=${order} AND version=${input.expectedVersion} AND voided_at IS NULL
        AND remaining_cents=total_cents RETURNING id`);
    if(changed.rows.length!==1)throw new RegisterDiscountError('REGISTER_DISCOUNT_PRICE_CHANGED');
    if(request){
      const decision=await tx.execute(sql`UPDATE module_workflow_items SET status='approved',version=2,
        data=data||jsonb_build_object('managerId',${s.actor}::text,'decidedAt',statement_timestamp()::text),updated_at=statement_timestamp()
        WHERE ${requestScope(s,order)} AND id=${request.id} AND status='pending' AND version=1 RETURNING id`);
      if(decision.rows.length!==1)throw new RegisterDiscountError('REGISTER_DISCOUNT_REQUEST_CHANGED');
    }
    return {created:true,value:auditValue(recorded)};
  });
}

export async function readRegisterDiscount(s:Scope,order:string) {
  return db.transaction(async tx=>{
    await authorize(tx,s,false);
    const audit=(await tx.execute<Audit>(sql`SELECT ${auditColumns} FROM food_register_order_discounts
      WHERE ${forDrawer(s)} AND order_id=${order}`)).rows[0];
    if(!audit)throw unavailable();
    return auditValue(audit);
  });
}

export async function listDiscountCandidates(s:Scope,after?:string){
  return db.transaction(async tx=>{
    const drawer=await authorize(tx,s,false);
    if(drawer.closed)throw new RegisterDiscountError('REGISTER_DISCOUNT_DRAWER_CLOSED');
    if(await drawerHasOfflineHold(tx,s.tenant,s.drawer))throw new RegisterDiscountError('REGISTER_DISCOUNT_OFFLINE_PENDING');
    const cursor=after??null;
    const rows=(await tx.execute<Held>(sql`SELECT o.id AS "orderId",o.version,o.quote,o.total_cents AS "totalCents"
      FROM food_register_orders o WHERE o.tenant_id=${s.tenant} AND o.drawer_id=${s.drawer} AND o.station_id=${drawer.stationId}
        AND o.menu_id IS NOT NULL AND o.voided_at IS NULL AND o.remaining_cents=o.total_cents AND o.total_cents>0
        AND (${cursor}::varchar IS NULL OR o.id>${cursor}) AND o.version<2147483647
        AND NOT EXISTS (SELECT 1 FROM food_register_cash_postings p WHERE p.tenant_id=o.tenant_id AND p.drawer_id=o.drawer_id AND p.order_id=o.id)
        AND NOT EXISTS (SELECT 1 FROM food_register_order_discounts a WHERE a.tenant_id=o.tenant_id AND a.drawer_id=o.drawer_id AND a.order_id=o.id)
      ORDER BY o.id LIMIT 26`)).rows;
    const selected=rows.slice(0,25);
    const tickets=selected.flatMap(row=>{
      const q=readDiscountableRegisterQuote(row.quote);
      if(!q||q.totalCents!==row.totalCents||discountLimit(q.subtotalCents)<=0)return [];
      const compLines=frozenRegisterCompLines(q);
      return [{orderId:row.orderId,version:row.version,subtotalCents:q.subtotalCents,taxCents:q.taxCents,
        totalCents:q.totalCents,limitCents:discountLimit(q.subtotalCents),...(compLines.length?{compLines}:{})}];
    });
    const requestRows=tickets.length?(await tx.execute<RequestRow>(sql`SELECT DISTINCT ON (data->>'orderId') ${requestColumns}
      FROM module_workflow_items WHERE tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${REQUEST_KIND}
      AND deleted_at IS NULL AND data->>'drawerId'=${s.drawer} AND data->>'orderId' IN (${sql.join(tickets.map(t=>sql`${t.orderId}`),sql`,`)})
      ORDER BY data->>'orderId',created_at DESC,id DESC`)).rows:[];
    const requests=new Map(requestRows.map(row=>{const item=parseRequest(row)!;return [item.data.orderId,item];}));
    const reviewed=tickets.map(ticket=>{
      const request=requests.get(ticket.orderId);
      return request?.status==='pending'&&request.data.expectedVersion===ticket.version&&(request.data.compLineIndex===undefined?request.data.amountCents<=ticket.limitCents:matchingComp(request,ticket.compLines??[]))
        &&request.data.subtotalCents===ticket.subtotalCents&&request.data.totalCents===ticket.totalCents&&request.data.taxCents===ticket.taxCents
        ?{...ticket,discountRequest:requestView(request,s.actor)}:ticket;
    });
    return {tickets:reviewed,nextCursor:rows.length>25?selected.at(-1)?.orderId??null:null};
  });
}

// Private request intent: no generic workflow route exposes this record. The
// original tender journal remains the sole authority for price changes.
const REQUEST_KIND='private_food_discount_request_v1';
const uuid=z.string().uuid();
const requestData=evidence.extend({stationId:uuid,drawerId:uuid,orderId:uuid,amountCents:z.number().int().min(1).max(MAX_REGISTER_DISCOUNT_CENTS),
  subtotalCents:z.number().int().positive(),taxCents:z.number().int().nonnegative(),totalCents:z.number().int().positive(),requesterName:z.string().max(200),
  compLineIndex:z.number().int().min(0).max(49).optional(),compLineName:z.string().min(1).max(200).optional(),compVariantName:z.string().max(200).nullable().optional(),
  managerId:uuid.optional(),decidedAt:z.string().optional(),declineReason:z.string().max(240).optional()}).strict();
export const registerDiscountRequestInput=z.union([evidence.extend({amountCents:z.number().int().min(1).max(MAX_REGISTER_DISCOUNT_CENTS)}),evidence.extend({compLineIndex:z.number().int().min(0).max(49)})]);
export const registerDiscountDeclineInput=evidence.extend({expectedActorId:uuid.optional()});
type RequestInput=z.infer<typeof registerDiscountRequestInput>;
type RequestRow={id:string;actorId:string;status:string;version:number;data:unknown;createdAt:Date|string};
type RequestRecord=Omit<RequestRow,'data'>&{data:z.infer<typeof requestData>};
const requestColumns=sql`id,created_by_user_id AS "actorId",status,version,data,created_at AS "createdAt"`;
const requestScope=(s:Scope,order:string)=>sql`tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${REQUEST_KIND}
  AND deleted_at IS NULL AND data->>'drawerId'=${s.drawer} AND data->>'orderId'=${order}`;
const requestChanged=()=>new RegisterDiscountError('REGISTER_DISCOUNT_REQUEST_CHANGED');
function parseRequest(row:RequestRow|undefined):RequestRecord|null{
  if(!row)return null;
  const data=requestData.safeParse(row.data);
  if(!data.success||!uuid.safeParse(row.id).success||!uuid.safeParse(row.actorId).success||!Number.isFinite(Date.parse(String(row.createdAt)))||
    (data.data.compLineIndex===undefined?(data.data.compLineName!==undefined||data.data.compVariantName!==undefined):(data.data.compLineName===undefined||data.data.compVariantName===undefined))||
    !(row.status==='pending'&&row.version===1&&!data.data.managerId&&!data.data.decidedAt||
      ['approved','declined'].includes(row.status)&&row.version===2&&data.data.managerId&&data.data.decidedAt&&
      Number.isFinite(Date.parse(data.data.decidedAt))))throw requestChanged();
  return {...row,data:data.data};
}
function requestIdOf(quote:unknown):string|null{
  return quote&&typeof quote==='object'&&'discountRequestId' in quote&&typeof quote.discountRequestId==='string'?quote.discountRequestId:null;
}
function requestView(r:RequestRecord,actor:string){return {id:r.id,requesterId:r.actorId,status:r.status as 'pending'|'approved'|'declined',
  canReview:r.status==='pending'&&r.actorId!==actor,requestedAt:new Date(r.createdAt).toISOString(),...r.data};}
async function latestRequest(tx:Tx,s:Scope,order:string,actorOnly=false){
  const rows=await tx.execute<RequestRow>(sql`SELECT ${requestColumns} FROM module_workflow_items WHERE ${requestScope(s,order)}
    AND (${actorOnly?sql`created_by_user_id=${s.actor}`:sql`true`}) ORDER BY created_at DESC,id DESC LIMIT 1`);
  return parseRequest(rows.rows[0]);
}
async function requestById(tx:Tx,s:Scope,order:string,id:string){
  const rows=await tx.execute<RequestRow>(sql`SELECT ${requestColumns} FROM module_workflow_items WHERE ${requestScope(s,order)} AND id=${id} FOR UPDATE`);
  return parseRequest(rows.rows[0]);
}
function matchingComp(request:RequestRecord,lines:ReturnType<typeof frozenRegisterCompLines>){
  return lines.some(line=>line.index===request.data.compLineIndex&&line.amountCents===request.data.amountCents&&
    line.name===request.data.compLineName&&line.variantName===request.data.compVariantName);
}
function matchesIntent(request:RequestRecord,input:RequestInput){
  return request.data.expectedVersion===input.expectedVersion&&request.data.reason===input.reason&&
    ('compLineIndex' in input?request.data.compLineIndex===input.compLineIndex:request.data.compLineIndex===undefined&&request.data.amountCents===input.amountCents);
}
async function matchingRequest(tx:Tx,s:Scope,station:string,order:string,id:string,input:Extract<Command,{requestId:string}>){
  const request=await requestById(tx,s,order,input.requestId);
  if(!request||request.id!==id||request.status!=='pending'||request.actorId===s.actor||request.data.stationId!==station||
    !matchesIntent(request,input))throw requestChanged();
  return request;
}
async function requestCashier(tx:Tx,s:Scope,write:boolean){
  const row=(await tx.execute<{stationId:string;closed:boolean;requesterName:string}>(sql`SELECT d.station_id AS "stationId",d.closed_at IS NOT NULL AS closed,u.name AS "requesterName"
    FROM food_register_drawers d JOIN tenant_users m ON m.tenant_id=d.tenant_id AND m.user_id=d.cashier_id
    JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
    WHERE d.tenant_id=${s.tenant} AND d.id=${s.drawer} AND d.cashier_id=${s.actor} AND d.station_id IS NOT NULL
      AND m.role IN ('owner','admin','member') ${write?sql`FOR UPDATE OF d FOR SHARE OF m,u`:sql`FOR SHARE OF d,m,u`}`)).rows[0];
  if(!row)throw unavailable();return row;
}
export async function createRegisterDiscountRequest(s:Scope,order:string,id:string,input:RequestInput){
  return db.transaction(async tx=>{
    const drawer=await requestCashier(tx,s,true);
    const prior=await requestById(tx,s,order,id);
    if(prior){
      if(prior.actorId!==s.actor||!matchesIntent(prior,input))throw requestChanged();
      return {created:false,value:requestView(prior,s.actor)};
    }
    if(drawer.closed)throw new RegisterDiscountError('REGISTER_DISCOUNT_DRAWER_CLOSED');
    if(await drawerHasOfflineHold(tx,s.tenant,s.drawer))throw new RegisterDiscountError('REGISTER_DISCOUNT_OFFLINE_PENDING');
    const held=(await tx.execute<Held>(sql`SELECT id AS "orderId",version,quote,remaining_cents AS "remainingCents",total_cents AS "totalCents",
      voided_at IS NOT NULL AS voided FROM food_register_orders WHERE ${forDrawer(s)} AND id=${order} AND station_id=${drawer.stationId} AND menu_id IS NOT NULL FOR SHARE`)).rows[0];
    if(!held)throw unavailable();
    if(held.voided||held.version!==input.expectedVersion)throw requestChanged();
    if(held.remainingCents!==held.totalCents||await tx.execute(sql`SELECT 1 FROM food_register_cash_postings WHERE ${forDrawer(s)} AND order_id=${order} LIMIT 1`).then(r=>r.rows.length>0))
      throw new RegisterDiscountError('REGISTER_DISCOUNT_TENDER_PRESENT');
    const quote=readDiscountableRegisterQuote(held.quote);
    if(!quote||quote.totalCents!==held.totalCents)throw requestChanged();
    const comp='compLineIndex' in input?frozenRegisterCompLines(quote).find(l=>l.index===input.compLineIndex):undefined;
    if('compLineIndex' in input&&!comp)throw new RegisterDiscountError('REGISTER_COMP_LINE_INVALID');
    if('amountCents' in input&&input.amountCents>discountLimit(quote.subtotalCents))throw new RegisterDiscountError('REGISTER_DISCOUNT_LIMIT');
    const existing=await latestRequest(tx,s,order);
    if(existing?.status==='pending')throw new RegisterDiscountError('REGISTER_DISCOUNT_REQUEST_PENDING');
    const data={...input,...(comp?{amountCents:comp.amountCents,compLineName:comp.name,compVariantName:comp.variantName}:{}),requesterName:drawer.requesterName.slice(0,200),stationId:drawer.stationId,drawerId:s.drawer,orderId:order,subtotalCents:quote.subtotalCents,taxCents:quote.taxCents,totalCents:quote.totalCents};
    const row=(await tx.execute<RequestRow>(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
      VALUES (${id},${s.tenant},${s.actor},'food-truck-ops',${REQUEST_KIND},'Private register discount request','pending',${JSON.stringify(data)}::jsonb,1)
      ON CONFLICT(id) DO NOTHING RETURNING ${requestColumns}`)).rows[0];
    const request=parseRequest(row);if(!request)throw requestChanged();
    return {created:true,value:requestView(request,s.actor)};
  });
}
export async function readRegisterDiscountRequest(s:Scope,order:string){
  return db.transaction(async tx=>{
    const drawer=await requestCashier(tx,s,false);
    const request=await latestRequest(tx,s,order,true);
    if(request&&request.data.stationId!==drawer.stationId)throw requestChanged();
    const current=request?.status==='pending'?(await tx.execute<{version:number;payable:boolean}>(sql`SELECT version,
      (voided_at IS NULL AND remaining_cents=total_cents AND total_cents>0) AS payable FROM food_register_orders
      WHERE ${forDrawer(s)} AND id=${order}`)).rows[0]:null;
    const view=request?requestView(request,s.actor):null;
    return {request:view&&request?.status==='pending'&&(drawer.closed||!current?.payable||current.version!==request.data.expectedVersion)
      ?{...view,status:'stale' as const}:view};
  });
}
/** Manager discovery of exact still-pending decisions, including requests now
 * stranded by a changed, paid, voided or closed ticket. No actual price write. */
export async function listStationDiscountRequests(s:Omit<Scope,'drawer'>&{station:string}){
  return db.transaction(async tx=>{
    const member=(await tx.execute<{role:string}>(sql`SELECT m.role FROM food_register_stations st
      JOIN tenant_users m ON m.tenant_id=st.tenant_id AND m.user_id=${s.actor}
      JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
      WHERE st.tenant_id=${s.tenant} AND st.id=${s.station} AND m.role IN ('owner','admin','member') FOR SHARE OF st,m,u`)).rows[0];
    if(!member)throw unavailable();
    if(!['owner','admin'].includes(member.role)){
      const grant=await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id AND mod.slug='food-truck-ops' AND mod.archived_at IS NULL
        WHERE a.tenant_id=${s.tenant} AND a.user_id=${s.actor} AND a.access_level IN ('manager','module_admin') FOR SHARE OF a`);
      if(!grant.rows.length)throw unavailable();
    }
    const rows=(await tx.execute<RequestRow>(sql`SELECT ${requestColumns} FROM module_workflow_items
      WHERE tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${REQUEST_KIND} AND deleted_at IS NULL
        AND status='pending' AND data->>'stationId'=${s.station} ORDER BY created_at,id LIMIT 51`)).rows;
    const requests=[];const offlineByDrawer=new Map<string,boolean>();
    for(const raw of rows.slice(0,50)){
      const request=parseRequest(raw);if(!request||request.data.stationId!==s.station)throw requestChanged();
      const chosen=(await tx.execute<{closed:boolean;version:number|null;quote:unknown;totalCents:number|null;remainingCents:number|null;voided:boolean;tendered:boolean;discounted:boolean}>(sql`
        SELECT d.closed_at IS NOT NULL AS closed,o.version,o.quote,o.total_cents AS "totalCents",o.remaining_cents AS "remainingCents",o.voided_at IS NOT NULL AS voided,
        EXISTS(SELECT 1 FROM food_register_cash_postings p WHERE p.tenant_id=o.tenant_id AND p.drawer_id=o.drawer_id AND p.order_id=o.id) AS tendered,
        EXISTS(SELECT 1 FROM food_register_order_discounts a WHERE a.tenant_id=o.tenant_id AND a.drawer_id=o.drawer_id AND a.order_id=o.id) AS discounted
        FROM food_register_drawers d LEFT JOIN food_register_orders o ON o.tenant_id=d.tenant_id AND o.drawer_id=d.id AND o.station_id=d.station_id AND o.id=${request.data.orderId} AND o.menu_id IS NOT NULL
        WHERE d.tenant_id=${s.tenant} AND d.station_id=${s.station} AND d.id=${request.data.drawerId}`)).rows[0];
      // No drawer scope means the existing decline route would also fail. Withhold action.
      let sourceState:'current'|'changed'|'drawer-closed'|'offline-held'|'unavailable'='unavailable';
      if(chosen){
        if(chosen.closed)sourceState='drawer-closed';
        else if(chosen.version===null)sourceState='unavailable';
        else {
          const q=readDiscountableRegisterQuote(chosen.quote);
          if(chosen.voided||chosen.tendered||chosen.discounted||chosen.totalCents!==chosen.remainingCents||chosen.version!==request.data.expectedVersion||!q||q.totalCents!==chosen.totalCents||q.subtotalCents!==request.data.subtotalCents||q.taxCents!==request.data.taxCents||q.totalCents!==request.data.totalCents||(request.data.compLineIndex===undefined?request.data.amountCents>discountLimit(q.subtotalCents):!matchingComp(request,frozenRegisterCompLines(q))))sourceState='changed';
          else {if(!offlineByDrawer.has(request.data.drawerId))offlineByDrawer.set(request.data.drawerId,await drawerHasOfflineHold(tx,s.tenant,request.data.drawerId));sourceState=offlineByDrawer.get(request.data.drawerId)?'offline-held':'current';}
        }
      }
      requests.push({...requestView(request,s.actor),sourceState,canReview:sourceState==='current'&&request.actorId!==s.actor,canDecline:!!chosen&&request.actorId!==s.actor});
    }
    return {stationId:s.station,actorId:s.actor,requests,truncated:rows.length>50};
  },{isolationLevel:'repeatable read'});
}
export async function declineRegisterDiscountRequest(s:Scope,order:string,id:string,input:z.infer<typeof registerDiscountDeclineInput>){
  return db.transaction(async tx=>{
    if(input.expectedActorId!==undefined&&input.expectedActorId!==s.actor)throw unavailable();
    const drawer=await authorize(tx,s,true);
    const request=await requestById(tx,s,order,id);
    if(!request||request.actorId===s.actor||request.data.stationId!==drawer.stationId||request.data.expectedVersion!==input.expectedVersion)throw requestChanged();
    if(request.status==='declined'&&request.data.managerId===s.actor&&request.data.declineReason===input.reason)return requestView(request,s.actor);
    if(request.status!=='pending')throw requestChanged();
    const updated=(await tx.execute<RequestRow>(sql`UPDATE module_workflow_items SET status='declined',version=2,
      data=data||jsonb_build_object('managerId',${s.actor}::text,'decidedAt',statement_timestamp()::text,'declineReason',${input.reason}::text),updated_at=statement_timestamp()
      WHERE ${requestScope(s,order)} AND id=${id} AND version=1 AND status='pending' RETURNING ${requestColumns}`)).rows[0];
    const saved=parseRequest(updated);if(!saved)throw requestChanged();return requestView(saved,s.actor);
  });
}
