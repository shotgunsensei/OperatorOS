import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../../db.js';
import type {PrepLane} from './food-register-kitchen-access.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Scope={tenant:string;station:string;drawer:string;order:string;lane:PrepLane;actor:string};
const id=z.string().uuid().transform(s=>s.toLowerCase());
export const kitchenExpediteInput=z.object({
  action:z.enum(['request','approve','withdraw']),commandId:id,ticketRevision:z.number().int().min(0).max(2147483647),
  revision:z.number().int().min(0).max(2147483646),
  reason:z.string().trim().min(1).max(120).refine(s=>![...s].some(c=>c.charCodeAt(0)<32||c.charCodeAt(0)===127)),
}).strict();
type Input=z.infer<typeof kitchenExpediteInput>;
type Code='KITCHEN_EXPEDITE_NOT_FOUND'|'KITCHEN_EXPEDITE_TICKET_CHANGED'|'KITCHEN_EXPEDITE_CONFLICT'|
  'KITCHEN_EXPEDITE_REVIEWER_REQUIRED'|'KITCHEN_EXPEDITE_LANE_BUSY';
export class KitchenExpediteError extends Error{constructor(readonly code:Code){super(code);}}
const reject=(code:Code)=>new KitchenExpediteError(code);
type Event={stationId:string;drawerId:string;orderId:string;lane:PrepLane;revision:number;ticketRevision:number;
  actorId:string|null;reason:string;actedAt:Date|string;action:Input['action']};
const fields=sql`station_id AS "stationId",drawer_id AS "drawerId",order_id AS "orderId",lane,revision,ticket_revision AS "ticketRevision",
  actor_id AS "actorId",action,reason,acted_at AS "actedAt"`;
const serialize=(row:Event)=>({...row,actedAt:new Date(row.actedAt).toISOString()});
const scope=(s:Scope)=>sql`tenant_id=${s.tenant} AND station_id=${s.station} AND drawer_id=${s.drawer} AND order_id=${s.order} AND lane=${s.lane}`;
const k=(column:string)=>sql`k.${sql.identifier(column)}`;
export const activeExpediteTicket=sql`
  k.ready_at IS NULL AND (k.offline_recovery_state IS NULL OR k.offline_recovery_state='sent')
  AND EXISTS (SELECT 1 FROM food_register_cash_postings p WHERE p.tenant_id=${k('tenant_id')}
    AND p.drawer_id=${k('drawer_id')} AND p.order_id=${k('order_id')} AND p.receipt_id IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM food_register_cash_refunds f
      WHERE f.tenant_id=p.tenant_id AND f.drawer_id=p.drawer_id AND f.receipt_id=p.receipt_id))
`;
const latestJoin=sql`LEFT JOIN LATERAL (
  SELECT e.action,e.ticket_revision FROM food_kitchen_expedite_events e
  WHERE e.tenant_id=k.tenant_id AND e.station_id=k.station_id AND e.drawer_id=k.drawer_id AND e.order_id=k.order_id AND e.lane=k.lane
  ORDER BY e.revision DESC LIMIT 1
) priority ON true`;
export const kitchenExpediteJoin=latestJoin;
export const isKitchenExpedited=sql`COALESCE(priority.action='approve' AND priority.ticket_revision=k.revision AND (${activeExpediteTicket}),false)`;

async function actualManager(tx:Tx,tenant:string,actor:string){
  const member=(await tx.execute<{role:string}>(sql`SELECT m.role FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active'
    AND u.deleted_at IS NULL WHERE m.tenant_id=${tenant} AND m.user_id=${actor}
    AND m.role IN ('owner','admin','member') FOR SHARE OF m,u`)).rows[0];
  if(!member)return false;
  if(member.role!=='member')return true;
  return !!(await tx.execute(sql`SELECT 1 FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
    WHERE a.tenant_id=${tenant} AND a.user_id=${actor} AND mod.slug='food-truck-ops' AND mod.archived_at IS NULL
      AND a.access_level IN ('manager','module_admin') FOR SHARE OF a`)).rows.length;
}

async function ticket(tx:Tx,s:Scope,write:boolean){
  if(!await actualManager(tx,s.tenant,s.actor))throw reject('KITCHEN_EXPEDITE_NOT_FOUND');
  // Same station-before-ticket lock order as Ready/Recall and lane-assignment changes. No drawer/cash lock.
  const station=await tx.execute(sql`SELECT 1 FROM food_register_stations WHERE tenant_id=${s.tenant} AND id=${s.station}
    ${write?sql`FOR UPDATE`:sql`FOR SHARE`}`);
  if(!station.rows.length)throw reject('KITCHEN_EXPEDITE_NOT_FOUND');
  const row=(await tx.execute<{revision:number;eligible:boolean}>(sql`SELECT k.revision,(${activeExpediteTicket}) AS eligible
    FROM food_register_kitchen_tickets k WHERE ${scope(s)} ${write?sql`FOR UPDATE OF k`:sql``}`)).rows[0];
  if(!row)throw reject('KITCHEN_EXPEDITE_NOT_FOUND');
  return row;
}
const events=async(tx:Tx,s:Scope)=>(await tx.execute<Event>(sql`SELECT ${fields} FROM food_kitchen_expedite_events
  WHERE ${scope(s)} ORDER BY revision DESC LIMIT 10`)).rows;

export async function readKitchenExpedite(s:Scope){
  return db.transaction(async tx=>{
    const t=await ticket(tx,s,false),rows=await events(tx,s),current=rows[0];
    const decision=current?.ticketRevision===t.revision?current:null;
    const canApprove=Boolean(t.eligible&&decision?.action==='request'&&decision.actorId&&decision.actorId!==s.actor&&
      await actualManager(tx,s.tenant,decision.actorId));
    return {ticketRevision:t.revision,eligible:t.eligible,canApprove,revision:current?.revision??0,
      current:decision?serialize(decision):null,
      audit:rows.map(serialize)};
  });
}

export async function changeKitchenExpedite(s:Scope,input:Input){
  return db.transaction(async tx=>{
    const t=await ticket(tx,s,true);
    const old=(await tx.execute<Event>(sql`SELECT ${fields} FROM food_kitchen_expedite_events
      WHERE tenant_id=${s.tenant} AND command_id=${input.commandId}::uuid`)).rows[0];
    if(old){
      if(old.actorId!==s.actor||old.stationId!==s.station||old.drawerId!==s.drawer||old.orderId!==s.order||old.lane!==s.lane||
        old.ticketRevision!==input.ticketRevision||old.revision!==input.revision+1||old.action!==input.action||old.reason!==input.reason)
        throw reject('KITCHEN_EXPEDITE_CONFLICT');
      return {created:false,value:serialize(old)};
    }
    const previous=(await events(tx,s))[0],live=previous?.ticketRevision===t.revision?previous:null;
    if(!t.eligible||input.ticketRevision!==t.revision||(previous?.revision??0)!==input.revision)
      throw reject('KITCHEN_EXPEDITE_TICKET_CHANGED');
    if(input.action==='request'&&live&&live.action!=='withdraw')throw reject('KITCHEN_EXPEDITE_TICKET_CHANGED');
    if(input.action==='withdraw'&&(!live||live.action==='withdraw'))throw reject('KITCHEN_EXPEDITE_TICKET_CHANGED');
    if(input.action==='approve'){
      if(!live||live.action!=='request')throw reject('KITCHEN_EXPEDITE_TICKET_CHANGED');
      if(!live.actorId||live.actorId===s.actor||!await actualManager(tx,s.tenant,live.actorId))
        throw reject('KITCHEN_EXPEDITE_REVIEWER_REQUIRED');
      const selected=await tx.execute(sql`SELECT 1 FROM food_register_kitchen_tickets k ${latestJoin}
        WHERE k.tenant_id=${s.tenant} AND k.station_id=${s.station} AND k.lane=${s.lane} AND (${isKitchenExpedited}) LIMIT 1`);
      if(selected.rows.length)throw reject('KITCHEN_EXPEDITE_LANE_BUSY');
    }
    const next=(await tx.execute<Event>(sql`INSERT INTO food_kitchen_expedite_events
      (tenant_id,station_id,drawer_id,order_id,lane,revision,ticket_revision,command_id,action,actor_id,reason)
      VALUES (${s.tenant},${s.station},${s.drawer},${s.order},${s.lane},${input.revision+1},${t.revision},${input.commandId}::uuid,
        ${input.action},${s.actor},${input.reason}) ON CONFLICT DO NOTHING RETURNING ${fields}`)).rows[0];
    if(!next)throw reject('KITCHEN_EXPEDITE_CONFLICT');
    return {created:true,value:serialize(next)};
  });
}
