import { randomInt } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db } from '../../db.js';

type Scope={tenant:string;station:string;actor:string;manager:boolean};
type Executor=Pick<typeof db,'execute'>;
export type PickupTerminal='collected'|'dismissed';
type Refusal='REGISTER_PICKUP_NOT_FOUND'|'REGISTER_PICKUP_NOT_READY'|'REGISTER_PICKUP_CONFLICT'|'REGISTER_PICKUP_BOARD_FULL';
export class RegisterPickupError extends Error {
  constructor(readonly code:Refusal){super(code);}
}
const notFound=()=>new RegisterPickupError('REGISTER_PICKUP_NOT_FOUND');
const alphabet='23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const allocate=()=>Array.from({length:6},()=>alphabet[randomInt(alphabet.length)]).join('');
const openWindow=sql`interval '4 hours'`;
const capacity=30;
const entriesScope=(s:Scope)=>sql`e.tenant_id=${s.tenant} AND e.station_id=${s.station}`;

// Both board reads and mutations keep the current station/actor grant through
// the query. A kitchen-only grant is not a pickup board grant.
async function authorize(tx:Executor,s:Scope,write:boolean) {
  const st=(await tx.execute<{cashierId:string|null;role:string}>(sql`
    SELECT st.cashier_id AS "cashierId",m.role FROM food_register_stations st
    JOIN tenant_users m ON m.tenant_id=st.tenant_id AND m.user_id=${s.actor}
    JOIN users u ON u.id=m.user_id AND u.status='active'
    WHERE st.tenant_id=${s.tenant} AND st.id=${s.station} AND m.role IN ('owner','admin','member')
    ${write?sql`FOR NO KEY UPDATE OF st FOR SHARE OF m,u`:sql`FOR SHARE OF st,m,u`}`)).rows[0];
  if(!st)throw notFound();
  if(st.cashierId===s.actor)return;
  if(!s.manager)throw notFound();
  if(['owner','admin'].includes(st.role))return;
  const explicit=await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a
    JOIN modules mod ON mod.id=a.module_id AND mod.slug='food-truck-ops' AND mod.archived_at IS NULL
    WHERE a.tenant_id=${s.tenant} AND a.user_id=${s.actor} AND a.access_level IN ('manager','module_admin')
    FOR SHARE OF a`);
  if(!explicit.rows.length)throw notFound();
}

// Never derive the lane list from editable menu definitions or counts alone.
const expectedLanes=sql`SELECT DISTINCT line->>'prepLane' AS lane
  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p.receipt_quote->'lines')='array'
    THEN p.receipt_quote->'lines' ELSE '[]'::jsonb END) line WHERE line->>'prepLane' IN ('hot','cold')`;
const eligible=sql`
  o.create_request->>'channel'='pickup' AND o.remaining_cents=0 AND o.voided_at IS NULL AND o.menu_id IS NOT NULL
  AND p.receipt_id IS NOT NULL AND d.closed_at IS NULL AND p.posted_at>statement_timestamp()-${openWindow}
  AND NOT EXISTS (SELECT 1 FROM food_register_cash_refunds f
    WHERE f.tenant_id=p.tenant_id AND f.drawer_id=p.drawer_id AND f.receipt_id=p.receipt_id)
  AND EXISTS(${expectedLanes})`;
const ready=sql`NOT EXISTS (
  SELECT 1 FROM (${expectedLanes}) expected
  WHERE NOT EXISTS (SELECT 1 FROM food_register_kitchen_tickets k
    WHERE k.tenant_id=p.tenant_id AND k.station_id=d.station_id AND k.drawer_id=p.drawer_id AND k.order_id=p.order_id
      AND k.lane=expected.lane AND k.ready_at IS NOT NULL AND k.offline_recovery_state IS NULL)
)`;
const entryJoin=sql`FROM food_register_pickup_display e
  JOIN food_register_drawers d ON d.tenant_id=e.tenant_id AND d.station_id=e.station_id AND d.id=e.drawer_id
  JOIN food_register_cash_postings p ON p.tenant_id=e.tenant_id AND p.drawer_id=e.drawer_id AND p.receipt_id=e.receipt_id
  JOIN food_register_orders o ON o.tenant_id=p.tenant_id AND o.drawer_id=p.drawer_id AND o.id=p.order_id AND o.station_id=e.station_id`;
const live=sql`e.terminal_action IS NULL AND e.admitted_at>statement_timestamp()-${openWindow}`;

export async function admitRegisterPickup(s:Scope,receiptId:string,currentOnly=false) {
  return db.transaction(async tx=>{
    await authorize(tx,s,true);
    const findPrior=async()=>(await tx.execute<{code:string;active:boolean}>(sql`
      SELECT e.code,(${live}) AS active FROM food_register_pickup_display e
      WHERE ${entriesScope(s)} AND e.receipt_id=${receiptId}`)).rows[0];
    if(!currentOnly){
      const prior=await findPrior();
      if(prior)return {created:false,value:{code:prior.code}};
    }else{
      // Do not carry the pre-lock statement snapshot into a current code
      // decision. Close/refund take the drawer lock, then commit their evidence.
      const drawer=await tx.execute(sql`SELECT d.id /* pickup_admission_drawer_fence */
        FROM food_register_drawers d JOIN food_register_cash_postings p
          ON p.tenant_id=d.tenant_id AND p.drawer_id=d.id
        WHERE d.tenant_id=${s.tenant} AND d.station_id=${s.station} AND p.receipt_id=${receiptId}
        FOR SHARE OF d`);
      if(!drawer.rows.length)throw notFound();
    }
    const order=(await tx.execute<{drawerId:string}>(sql`SELECT d.id AS "drawerId"
      FROM food_register_drawers d
      JOIN food_register_cash_postings p ON p.tenant_id=d.tenant_id AND p.drawer_id=d.id
      JOIN food_register_orders o ON o.tenant_id=p.tenant_id AND o.drawer_id=p.drawer_id AND o.id=p.order_id AND o.station_id=d.station_id
      WHERE d.tenant_id=${s.tenant} AND d.station_id=${s.station} AND p.receipt_id=${receiptId} AND ${eligible}
      ${currentOnly?sql``:sql`FOR SHARE OF d`}`)).rows[0];
    if(!order)throw notFound();
    if(currentOnly){
      const prior=await findPrior();
      if(prior){
        if(!prior.active)throw notFound();
        return {created:false,value:{code:prior.code}};
      }
    }
    const active=(await tx.execute<{count:number}>(sql`SELECT count(*)::int AS count ${entryJoin}
      WHERE ${entriesScope(s)} AND ${live} AND ${eligible}`)).rows[0];
    if((active?.count??0)>=capacity)throw new RegisterPickupError('REGISTER_PICKUP_BOARD_FULL');
    for(let attempt=0;attempt<6;attempt++){
      const inserted=(await tx.execute<{code:string}>(sql`INSERT INTO food_register_pickup_display
        (tenant_id,station_id,drawer_id,receipt_id,code,admitted_by)
        VALUES (${s.tenant},${s.station},${order.drawerId},${receiptId},${allocate()},${s.actor})
        ON CONFLICT (tenant_id,station_id,code) DO NOTHING RETURNING code`)).rows[0];
      if(inserted)return {created:true,value:{code:inserted.code}};
    }
    throw new Error('Could not allocate pickup code');
  });
}

export async function readRegisterPickupBoard(s:Scope) {
  return db.transaction(async tx=>{
    await authorize(tx,s,false);
    const result=await tx.execute<{code:string}>(sql`SELECT e.code ${entryJoin}
      WHERE ${entriesScope(s)} AND ${live} AND ${eligible} AND ${ready}
      ORDER BY e.admitted_at,e.code LIMIT ${capacity}`);
    // Wire contract has no receipt/order IDs, time, station labels, lines or metadata.
    return {ready:result.rows.map(row=>row.code)};
  });
}

/** Read one anonymous code in the existing station grant and pickup window. */
export async function readRegisterPickupStatus(s:Scope,code:string) {
  return db.transaction(async tx=>{
    await authorize(tx,s,false);
    const row=(await tx.execute<{state:'collected'|'dismissed'|'ready'|'preparing'|null}>(sql`
      SELECT CASE WHEN e.terminal_action IN ('collected','dismissed') THEN e.terminal_action
        WHEN NOT COALESCE((${eligible}),false) THEN NULL
        WHEN ${ready} THEN 'ready' ELSE 'preparing' END AS state
      ${entryJoin}
      WHERE ${entriesScope(s)} AND e.code=${code}
        AND e.admitted_at>statement_timestamp()-${openWindow}`)).rows[0];
    if(!row?.state)throw notFound();
    // Only return the disposition or prep state; no receipt, customer, staff or order data.
    return {state:row.state};
  });
}

/** An authorized actor can verify their exact terminal command without another write.
 * Absence is point-in-time only; the original native write still fences readiness. */
export async function readRegisterPickupDisposition(s:Scope,code:string,input:{action:PickupTerminal;commandId:string;expectedActorId?:string}) {
  return db.transaction(async tx=>{
    await authorize(tx,s,false);
    if(input.expectedActorId!==undefined&&input.expectedActorId!==s.actor)throw notFound();
    const entry=(await tx.execute<{action:PickupTerminal|null;command:string|null;actor:string|null;retryAllowed:boolean}>(sql`
      SELECT e.terminal_action AS action,e.terminal_command AS command,e.terminal_by AS actor,
        COALESCE((${live}) AND (${input.action}='dismissed' OR ((${eligible}) AND (${ready}))),false) AS "retryAllowed"
      ${entryJoin} WHERE ${entriesScope(s)} AND e.code=${code}`)).rows[0];
    if(!entry)throw notFound();
    const basis={tenantId:s.tenant,stationId:s.station,actorId:s.actor,code,action:input.action,commandId:input.commandId};
    if(entry.action){
      if(entry.command!==input.commandId||entry.action!==input.action||entry.actor!==s.actor)throw notFound();
      return {...basis,state:'recorded' as const,retryAllowed:false};
    }
    return {...basis,state:'not_recorded' as const,retryAllowed:entry.retryAllowed};
  });
}

export async function endRegisterPickup(s:Scope,code:string,input:{action:PickupTerminal;commandId:string;expectedActorId?:string}) {
  return db.transaction(async tx=>{
    await authorize(tx,s,true);
    if(input.expectedActorId!==undefined&&input.expectedActorId!==s.actor)throw notFound();
    const entry=(await tx.execute<{action:PickupTerminal|null;command:string|null;actor:string|null}>(sql`
      SELECT e.terminal_action AS action,e.terminal_command AS command,e.terminal_by AS actor
      FROM food_register_pickup_display e WHERE ${entriesScope(s)} AND e.code=${code}`)).rows[0];
    if(!entry)throw notFound();
    if(entry.action){
      if(entry.command!==input.commandId||entry.action!==input.action||entry.actor!==s.actor)
        throw new RegisterPickupError('REGISTER_PICKUP_CONFLICT');
      return {created:false,value:{code,action:entry.action}};
    }
    // Exact-recovery callers must still have a current pickup; keep the
    // previously shipped legacy dismissal contract unchanged.
    if(input.expectedActorId!==undefined&&input.action==='dismissed'){
      const current=await tx.execute(sql`SELECT 1 FROM food_register_pickup_display e WHERE ${entriesScope(s)} AND e.code=${code} AND ${live}`);
      if(!current.rows.length)throw new RegisterPickupError('REGISTER_PICKUP_NOT_READY');
    }
    if(input.action==='collected'){
      // Ready/recall share the station lock. Refund and close serialize on the drawer.
      // A new statement AFTER this lock is essential: a previous snapshot cannot see a
      // refund inserted by the drawer holder while we were waiting.
      const drawer=await tx.execute(sql`SELECT d.id /* pickup_handoff_drawer_fence */
        FROM food_register_drawers d JOIN food_register_pickup_display e
          ON e.tenant_id=d.tenant_id AND e.station_id=d.station_id AND e.drawer_id=d.id
        WHERE ${entriesScope(s)} AND e.code=${code} FOR SHARE OF d`);
      if(!drawer.rows.length)throw new RegisterPickupError('REGISTER_PICKUP_NOT_READY');
      const staged=await tx.execute(sql`SELECT 1 ${entryJoin} WHERE ${entriesScope(s)} AND e.code=${code}
        AND ${live} AND ${eligible} AND ${ready}`);
      if(!staged.rows.length)throw new RegisterPickupError('REGISTER_PICKUP_NOT_READY');
    }
    const updated=await tx.execute(sql`UPDATE food_register_pickup_display AS e
      SET terminal_action=${input.action},terminal_command=${input.commandId}::uuid,
        terminal_by=${s.actor},terminal_at=statement_timestamp()
      WHERE ${entriesScope(s)} AND e.code=${code} AND e.terminal_action IS NULL RETURNING code`);
    if(!updated.rows.length)throw new RegisterPickupError('REGISTER_PICKUP_CONFLICT');
    return {created:true,value:{code,action:input.action}};
  });
}
