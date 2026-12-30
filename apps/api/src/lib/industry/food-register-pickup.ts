import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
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
const entriesScope=(s:Pick<Scope,'tenant'|'station'>)=>sql`e.tenant_id=${s.tenant} AND e.station_id=${s.station}`;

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
export const registerPickupAdmissionEligible=sql`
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
      WHERE d.tenant_id=${s.tenant} AND d.station_id=${s.station} AND p.receipt_id=${receiptId} AND ${registerPickupAdmissionEligible}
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
      WHERE ${entriesScope(s)} AND ${live} AND ${registerPickupAdmissionEligible}`)).rows[0];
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
      WHERE ${entriesScope(s)} AND ${live} AND ${registerPickupAdmissionEligible} AND ${ready}
      ORDER BY e.admitted_at,e.code LIMIT ${capacity}`);
    // Wire contract has no receipt/order IDs, time, station labels, lines or metadata.
    return {ready:result.rows.map(row=>row.code)};
  });
}

// A staff-only operational queue; the customer-facing ready display stays anonymous ready-only.
export async function readRegisterPickupStaffQueue(s:Scope){
  return db.transaction(async tx=>{
    await authorize(tx,s,false);
    const result=await tx.execute<{code:string;state:'preparing'|'ready'|'collected'|'dismissed'|'refunded'|'drawer-closed'|'expired'|'unavailable';
      waitingMinutes:number;canCollect:boolean;canDismiss:boolean;removalReason:string|null}>(sql`
      SELECT e.code,CASE WHEN e.terminal_action IN ('collected','dismissed') THEN e.terminal_action
        WHEN EXISTS(SELECT 1 FROM food_register_cash_refunds f WHERE f.tenant_id=p.tenant_id AND f.drawer_id=p.drawer_id AND f.receipt_id=p.receipt_id) THEN 'refunded'
        WHEN d.closed_at IS NOT NULL THEN 'drawer-closed'
        WHEN p.posted_at<=statement_timestamp()-${openWindow} THEN 'expired'
        WHEN NOT COALESCE((${registerPickupAdmissionEligible}),false) THEN 'unavailable'
        WHEN ${ready} THEN 'ready' ELSE 'preparing' END AS state,
        greatest(0,floor(extract(epoch FROM statement_timestamp()-e.admitted_at)/60))::int AS "waitingMinutes",
        COALESCE((${live}) AND (${registerPickupAdmissionEligible}) AND (${ready}),false)::boolean AS "canCollect",
        (${live})::boolean AS "canDismiss",
        CASE WHEN e.terminal_action='dismissed' AND r.data->'input'->>'reason' IN ('customer_no_show','customer_declined','staff_verified_no_handoff') THEN r.data->'input'->>'reason' ELSE NULL END AS "removalReason"
      ${entryJoin} LEFT JOIN module_workflow_items r ON r.tenant_id=e.tenant_id AND r.id=e.terminal_command::text
       AND r.module_slug='food-truck-ops' AND r.item_type='private_food_pickup_reviewed_removal_v1' AND r.status='recorded' AND r.version=1 AND r.deleted_at IS NULL
       AND r.created_by_user_id=e.terminal_by AND r.data->>'stationId'=e.station_id AND r.data->>'code'=e.code WHERE ${entriesScope(s)} AND e.admitted_at>statement_timestamp()-${openWindow}
      ORDER BY (e.terminal_action IS NOT NULL),CASE WHEN e.terminal_action IS NULL THEN e.admitted_at END ASC,
        CASE WHEN e.terminal_action IS NOT NULL THEN e.terminal_at END DESC,e.code LIMIT 61`);
    return {entries:result.rows.slice(0,60).map(({removalReason,...row})=>({...row,...(removalReason?{removalReason}:{})})),truncated:result.rows.length>60};
  });
}

/** Private staff recovery desk: recent eligible paid receipts for which no
 * pickup code was ever admitted. Keep the public board anonymous and unchanged.
 * This is a read; the existing current-only admission rechecks all fences. */
export async function readUnadmittedRegisterPickups(s:Scope){
 return db.transaction(async tx=>{
  await authorize(tx,s,false);
  const r=await tx.execute<{receiptId:string;orderId:string;paidAt:string|Date;ready:boolean}>(sql`
   SELECT p.receipt_id AS "receiptId",o.id AS "orderId",p.posted_at AS "paidAt",(${ready}) AS ready
   FROM food_register_drawers d
   JOIN food_register_cash_postings p ON p.tenant_id=d.tenant_id AND p.drawer_id=d.id
   JOIN food_register_orders o ON o.tenant_id=p.tenant_id AND o.drawer_id=p.drawer_id AND o.id=p.order_id AND o.station_id=d.station_id
   WHERE d.tenant_id=${s.tenant} AND d.station_id=${s.station} AND ${registerPickupAdmissionEligible}
   AND NOT EXISTS (SELECT 1 FROM food_register_pickup_display e WHERE e.tenant_id=d.tenant_id AND e.station_id=d.station_id AND e.receipt_id=p.receipt_id)
   ORDER BY p.posted_at,p.receipt_id LIMIT 31`);
  return {stationId:s.station,entries:r.rows.slice(0,30).map(row=>({receiptId:row.receiptId,orderId:row.orderId,paidAt:new Date(row.paidAt).toISOString(),ready:row.ready})),truncated:r.rows.length>30};
 });
}

/** Read one anonymous code in the existing station grant and pickup window. */
export async function readRegisterPickupStatus(s:Scope,code:string) {
  return db.transaction(async tx=>{
    await authorize(tx,s,false);
    const row=(await tx.execute<{state:'collected'|'dismissed'|'ready'|'preparing'|null}>(sql`
      SELECT CASE WHEN e.terminal_action IN ('collected','dismissed') THEN e.terminal_action
        WHEN NOT COALESCE((${registerPickupAdmissionEligible}),false) THEN NULL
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
        COALESCE((${live}) AND (${input.action}='dismissed' OR ((${registerPickupAdmissionEligible}) AND (${ready}))),false) AS "retryAllowed"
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

async function endRegisterPickupInTx(tx:Parameters<Parameters<typeof db.transaction>[0]>[0],s:Scope,code:string,input:{action:PickupTerminal;commandId:string;expectedActorId?:string}) {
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
        AND ${live} AND ${registerPickupAdmissionEligible} AND ${ready}`);
      if(!staged.rows.length)throw new RegisterPickupError('REGISTER_PICKUP_NOT_READY');
    }
    const updated=await tx.execute(sql`UPDATE food_register_pickup_display AS e
      SET terminal_action=${input.action},terminal_command=${input.commandId}::uuid,
        terminal_by=${s.actor},terminal_at=statement_timestamp()
      WHERE ${entriesScope(s)} AND e.code=${code} AND e.terminal_action IS NULL RETURNING code`);
    if(!updated.rows.length)throw new RegisterPickupError('REGISTER_PICKUP_CONFLICT');
    return {created:true,value:{code,action:input.action}};
}
export async function endRegisterPickup(s:Scope,code:string,input:{action:PickupTerminal;commandId:string;expectedActorId?:string}){return db.transaction(async tx=>{await authorize(tx,s,true);return endRegisterPickupInTx(tx,s,code,input);});}

const removalState=z.enum(['ready','preparing','refunded','drawer-closed','expired']);
type RemovalState=z.infer<typeof removalState>;
// Keep the original admission window and current station role. A late receipt
// exception may be documented as no handoff only, never collected or refunded.
const currentRemovalState=sql`CASE WHEN EXISTS(SELECT 1 FROM food_register_cash_refunds f WHERE f.tenant_id=p.tenant_id AND f.drawer_id=p.drawer_id AND f.receipt_id=p.receipt_id) THEN 'refunded'
 WHEN d.closed_at IS NOT NULL THEN 'drawer-closed'
 WHEN p.posted_at<=statement_timestamp()-${openWindow} THEN 'expired'
 WHEN NOT COALESCE((${registerPickupAdmissionEligible}),false) THEN NULL
 WHEN ${ready} THEN 'ready' ELSE 'preparing' END`;
const reviewedRemovalKind='private_food_pickup_reviewed_removal_v1';
const removalReason=z.enum(['customer_no_show','customer_declined','staff_verified_no_handoff']);
export const reviewedPickupRemovalInput=z.object({expectedActorId:z.string().uuid(),expectedState:removalState,reason:removalReason,confirmedNotHandedOff:z.literal(true)}).strict()
 .refine(v=>(v.reason!=='customer_no_show'||v.expectedState==='ready')&&(['ready','preparing'].includes(v.expectedState)||v.reason==='staff_verified_no_handoff'));
type RemovalInput=z.infer<typeof reviewedPickupRemovalInput>;
const removalRecord=z.object({commandId:z.string().uuid(),stationId:z.string().uuid(),actorId:z.string().uuid(),code:z.string().regex(/^[2-9A-HJKMNP-Z]{6}$/),
 input:reviewedPickupRemovalInput,action:z.literal('dismissed'),recordedAt:z.string().datetime()}).strict();
/** Recover exact reviewed removal evidence without repeating the physical disposition. */
export async function readReviewedPickupRemoval(s:Scope,code:string,commandId:string,input:{expectedActorId:string;expectedState:RemovalState}){return db.transaction(async tx=>{
 await authorize(tx,s,false);if(input.expectedActorId!==s.actor)throw notFound();
 const prior=(await tx.execute<{data:unknown;actorId:string;status:string;version:number}>(sql`SELECT data,created_by_user_id AS "actorId",status,version FROM module_workflow_items WHERE tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${reviewedRemovalKind} AND deleted_at IS NULL AND id=${commandId}`)).rows[0];
 const base={tenantId:s.tenant,stationId:s.station,actorId:s.actor,code,commandId};
 if(prior){const saved=removalRecord.safeParse(prior.data);if(!saved.success||prior.actorId!==s.actor||prior.status!=='recorded'||prior.version!==1||saved.data.actorId!==s.actor||saved.data.stationId!==s.station||saved.data.code!==code||saved.data.commandId!==commandId||saved.data.input.expectedState!==input.expectedState)throw notFound();
   const disposition=(await tx.execute(sql`SELECT 1 FROM food_register_pickup_display e WHERE ${entriesScope(s)} AND e.code=${code} AND terminal_action='dismissed' AND terminal_command=${commandId}::uuid AND terminal_by=${s.actor}`)).rows[0];if(!disposition)throw notFound();return {...base,state:'recorded' as const,retryAllowed:false,receipt:saved.data};}
 const entry=(await tx.execute<{terminal:string|null;retryAllowed:boolean}>(sql`SELECT e.terminal_action AS terminal,COALESCE((${live}) AND (${currentRemovalState})=${input.expectedState},false) AS "retryAllowed" ${entryJoin} WHERE ${entriesScope(s)} AND e.code=${code}`)).rows[0];
 if(!entry||entry.terminal)throw notFound();return {...base,state:'not_recorded' as const,retryAllowed:entry.retryAllowed,receipt:null};
});}
/** Reviewed terminal disposition of a currently eligible paid pickup, with an immutable reason.
 * Never alter tender, refunds, stock or prep tickets; no customer messaging. */
export async function removeReviewedPickup(s:Scope,code:string,commandId:string,input:RemovalInput){return db.transaction(async tx=>{
 await authorize(tx,s,true);if(input.expectedActorId!==s.actor)throw notFound();
 const prior=(await tx.execute<{data:unknown;actorId:string;status:string;version:number}>(sql`SELECT data,created_by_user_id AS "actorId",status,version FROM module_workflow_items
 WHERE tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${reviewedRemovalKind} AND deleted_at IS NULL AND id=${commandId}`)).rows[0];
 if(prior){const saved=removalRecord.safeParse(prior.data);if(!saved.success||prior.actorId!==s.actor||prior.status!=='recorded'||prior.version!==1||saved.data.actorId!==s.actor||saved.data.stationId!==s.station||saved.data.code!==code||saved.data.commandId!==commandId||JSON.stringify(saved.data.input)!==JSON.stringify(input))throw new RegisterPickupError('REGISTER_PICKUP_CONFLICT');
  const disposition=(await tx.execute(sql`SELECT 1 FROM food_register_pickup_display e WHERE ${entriesScope(s)} AND e.code=${code} AND terminal_action='dismissed' AND terminal_command=${commandId}::uuid AND terminal_by=${s.actor}`)).rows[0];
  if(!disposition)throw new RegisterPickupError('REGISTER_PICKUP_CONFLICT');return {created:false,value:saved.data};}
 const locked=await tx.execute(sql`SELECT d.id FROM food_register_drawers d JOIN food_register_pickup_display e ON e.tenant_id=d.tenant_id AND e.station_id=d.station_id AND e.drawer_id=d.id
  WHERE ${entriesScope(s)} AND e.code=${code} FOR SHARE OF d`);if(!locked.rows.length)throw notFound();
 const row=(await tx.execute<{state:RemovalState}>(sql`SELECT ${currentRemovalState} AS state ${entryJoin}
 WHERE ${entriesScope(s)} AND e.code=${code} AND ${live}`)).rows[0];
 if(!row||row.state!==input.expectedState)throw new RegisterPickupError('REGISTER_PICKUP_NOT_READY');
 const saved=await endRegisterPickupInTx(tx,s,code,{action:'dismissed',commandId,expectedActorId:s.actor});if(!saved.created)throw new RegisterPickupError('REGISTER_PICKUP_CONFLICT');
 const data=removalRecord.parse({commandId,stationId:s.station,actorId:s.actor,code,input,action:'dismissed',recordedAt:new Date().toISOString()});
 const marker=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
 VALUES(${commandId},${s.tenant},${s.actor},'food-truck-ops',${reviewedRemovalKind},'Reviewed pickup removal without handoff','recorded',${JSON.stringify(data)}::jsonb,1) ON CONFLICT DO NOTHING RETURNING id`);
 if(marker.rows.length!==1)throw new RegisterPickupError('REGISTER_PICKUP_CONFLICT');return {created:true,value:data};
});}

const collectionBatchKind='private_food_pickup_disposition_batch_v1';
const batchIdSchema=z.string().uuid(),batchCode=z.string().regex(/^[2-9A-HJKMNP-Z]{6}$/);
const batchEntry=z.object({code:batchCode,action:z.enum(['collected','dismissed']),commandId:batchIdSchema,physicallyChecked:z.literal(true)}).strict();
export const pickupDispositionBatchInput=z.object({expectedActorId:batchIdSchema,entries:z.array(batchEntry).min(2).max(12)}).strict().refine(v=>
  new Set(v.entries.map(e=>e.code)).size===v.entries.length&&new Set(v.entries.map(e=>e.commandId)).size===v.entries.length);
const batchRecord=z.object({stationId:batchIdSchema,actorId:batchIdSchema,entries:z.array(batchEntry).min(2).max(12),
  dispositions:z.array(z.object({code:batchCode,action:z.enum(['collected','dismissed'])}).strict()).min(2).max(12)}).strict();
type BatchRow={id:string;actorId:string;status:string;version:number;data:unknown};
function parseDispositionBatch(row:BatchRow){
  const v=batchRecord.safeParse(row.data);
  if(!v.success||row.actorId!==v.data.actorId||row.version!==1||row.status!=='recorded'||v.data.entries.length!==v.data.dispositions.length||
    v.data.entries.some(e=>!v.data.dispositions.some(d=>d.code===e.code&&d.action===e.action)))throw new RegisterPickupError('REGISTER_PICKUP_CONFLICT');
  return {id:row.id,...v.data};
}
/** All reviewed anonymous code dispositions are recorded together or none are.
 * A database refusal is not evidence that a physical handoff did not happen. */
export async function endRegisterPickupBatch(s:Scope,id:string,input:z.infer<typeof pickupDispositionBatchInput>){
  return db.transaction(async tx=>{
    await authorize(tx,s,true);
    if(input.expectedActorId!==s.actor||input.entries.some(e=>e.commandId===id))throw notFound();
    const entries=[...input.entries].sort((a,b)=>a.code.localeCompare(b.code));
    const prior=(await tx.execute<BatchRow>(sql`SELECT id,created_by_user_id AS "actorId",status,version,data FROM module_workflow_items
      WHERE tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${collectionBatchKind} AND deleted_at IS NULL AND id=${id}`)).rows[0];
    if(prior){
      const r=parseDispositionBatch(prior);
      if(r.actorId!==s.actor||r.stationId!==s.station||JSON.stringify(r.entries)!==JSON.stringify(entries))throw new RegisterPickupError('REGISTER_PICKUP_CONFLICT');
      return {created:false,value:r};
    }
    // Preserve station -> drawer fences, acquire drawer locks in deterministic order.
    await tx.execute(sql`SELECT d.id FROM food_register_drawers d WHERE d.tenant_id=${s.tenant} AND d.station_id=${s.station}
      AND EXISTS(SELECT 1 FROM food_register_pickup_display e WHERE ${entriesScope(s)} AND e.drawer_id=d.id AND e.code IN
        (${sql.join(entries.filter(e=>e.action==='collected').map(e=>sql`${e.code}`).concat([sql`''`]),sql`,`)})) ORDER BY d.id FOR SHARE OF d`);
    // The individual path still rechecks exact eligibility after locks; a missing source is rejected below.
    const dispositions=[];
    for(const e of entries){
      const saved=await endRegisterPickupInTx(tx,s,e.code,{action:e.action,commandId:e.commandId,expectedActorId:input.expectedActorId});
      if(!saved.created)throw new RegisterPickupError('REGISTER_PICKUP_CONFLICT');
      dispositions.push(saved.value);
    }
    const data={stationId:s.station,actorId:s.actor,entries,dispositions};
    const row=(await tx.execute<BatchRow>(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
      VALUES(${id},${s.tenant},${s.actor},'food-truck-ops',${collectionBatchKind},'Private pickup disposition batch','recorded',${JSON.stringify(data)}::jsonb,1)
      ON CONFLICT DO NOTHING RETURNING id,created_by_user_id AS "actorId",status,version,data`)).rows[0];
    if(!row)throw new RegisterPickupError('REGISTER_PICKUP_CONFLICT');return {created:true,value:parseDispositionBatch(row)};
  });
}

/** Explicit, short-lived bearer status for one native paid pickup. The private
 * workflow item has no generic workflow contract; its primary key is only a
 * lookup identifier, never a credential. The 256-bit secret is stored hashed. */
export const CUSTOMER_PICKUP_KIND='private_food_customer_status_grant_v1';
const fixedUuid=z.string().uuid().refine(v=>v===v.toLowerCase());
const tokenDigest=z.string().regex(/^[a-f0-9]{64}$/);
const grantData=z.object({stationId:fixedUuid,drawerId:fixedUuid,receiptId:fixedUuid,orderId:fixedUuid,
  code:z.string().regex(/^[2-9A-HJKMNP-Z]{6}$/),admittedAt:z.string().min(1).max(64),tokenHash:tokenDigest,
  expiresAt:z.string().datetime(),revokedBy:fixedUuid.optional(),revokedAt:z.string().datetime().optional()}).strict();
type GrantData=z.infer<typeof grantData>;
type GrantRow={id:string;actorId:string;status:string;version:number;data:unknown;now:Date|string};
type CustomerSource={drawerId:string;orderId:string;code:string;admittedAt:string;expiresAt:Date|string;state:'preparing'|'ready'};
type GrantReceipt={grantId:string;expiresAt:string;state:'issued'|'revoked'};
function parseGrant(row:GrantRow|undefined):GrantData|null{
  if(!row||!fixedUuid.safeParse(row.id).success||!fixedUuid.safeParse(row.actorId).success)return null;
  const parsed=grantData.safeParse(row.data);
  if(!parsed.success||!Number.isFinite(new Date(row.now).getTime()))return null;
  const data=parsed.data;
  if(row.status==='active'&&row.version===1&&!data.revokedBy&&!data.revokedAt)return data;
  if(row.status==='revoked'&&row.version===2&&data.revokedBy&&data.revokedAt)return data;
  return null;
}
const stillActive=(row:GrantRow,data:GrantData)=>row.status==='active'&&Date.parse(data.expiresAt)>new Date(row.now).getTime();
const sameHash=(a:string,b:string)=>tokenDigest.safeParse(a).success&&tokenDigest.safeParse(b).success&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
const grantReceipt=(row:GrantRow,data:GrantData):GrantReceipt=>({grantId:row.id,expiresAt:data.expiresAt,state:row.status==='revoked'?'revoked':'issued'});
const grantScope=(tenant:string)=>sql`tenant_id=${tenant} AND module_slug='food-truck-ops' AND item_type=${CUSTOMER_PICKUP_KIND} AND deleted_at IS NULL`;
async function currentModule(tx:Executor,tenant:string){
  const active=await tx.execute(sql`SELECT tm.id FROM tenants t JOIN tenant_modules tm ON tm.tenant_id=t.id
    JOIN modules mod ON mod.id=tm.module_id AND mod.slug='food-truck-ops' AND mod.archived_at IS NULL
    WHERE t.id=${tenant} AND t.status='active' AND tm.status IN ('enabled','trial','purchased','beta')
      AND mod.status IN ('beta','live','active') FOR SHARE OF t,tm,mod`);
  if(active.rows.length!==1)throw notFound();
}
async function currentStaffModule(tx:Executor,s:Scope){
  await currentModule(tx,s.tenant);
  const membership=(await tx.execute<{role:string;allowAll:boolean}>(sql`SELECT m.role,tm.allow_all_members AS "allowAll"
    FROM tenant_users m JOIN tenant_modules tm ON tm.tenant_id=m.tenant_id
    JOIN modules mod ON mod.id=tm.module_id AND mod.slug='food-truck-ops'
    WHERE m.tenant_id=${s.tenant} AND m.user_id=${s.actor} AND m.role IN ('owner','admin','member')
      AND tm.status IN ('enabled','trial','purchased','beta') FOR SHARE OF m,tm`)).rows[0];
  if(!membership)throw notFound();
  const grants=(await tx.execute<{level:string}>(sql`SELECT g.access_level AS level FROM tenant_user_module_access g
    JOIN modules mod ON mod.id=g.module_id AND mod.slug='food-truck-ops'
    WHERE g.tenant_id=${s.tenant} AND g.user_id=${s.actor} FOR SHARE OF g`)).rows;
  if(grants.length>1||grants.some(g=>!['user','manager','module_user','module_admin'].includes(g.level))||
    (!grants.length&&membership.role==='member'&&!membership.allowAll))throw notFound();
}
async function stationFence(tx:Executor,tenant:string,station:string){
  const found=await tx.execute(sql`SELECT id FROM food_register_stations WHERE tenant_id=${tenant} AND id=${station} FOR SHARE`);
  if(found.rows.length!==1)throw notFound();
}
async function sourceForCustomer(tx:Executor,s:{tenant:string;station:string},receiptId:string):Promise<CustomerSource>{
  // Match the pickup admission/handoff fence order: station (already held),
  // then drawer. Read the source after taking the drawer fence, so a refund,
  // close, or prep transition committed while waiting is not invisible.
  const drawer=await tx.execute(sql`SELECT d.id /* customer_pickup_drawer_fence */
    FROM food_register_drawers d JOIN food_register_pickup_display e
    ON e.tenant_id=d.tenant_id AND e.station_id=d.station_id AND e.drawer_id=d.id
    WHERE ${entriesScope(s)} AND e.receipt_id=${receiptId} FOR SHARE OF d`);
  if(drawer.rows.length!==1)throw notFound();
  const row=(await tx.execute<CustomerSource>(sql`
    SELECT e.drawer_id AS "drawerId",p.order_id AS "orderId",e.code,e.admitted_at::text AS "admittedAt",
      LEAST(statement_timestamp()+interval '45 minutes',
        e.admitted_at+interval '4 hours',p.posted_at+interval '4 hours') AS "expiresAt",
      CASE WHEN ${ready} THEN 'ready' ELSE 'preparing' END AS state
    ${entryJoin} WHERE ${entriesScope(s)} AND e.receipt_id=${receiptId} AND ${live} AND ${registerPickupAdmissionEligible}`)).rows[0];
  if(!row||!Number.isFinite(new Date(row.expiresAt).getTime())||!['preparing','ready'].includes(row.state))throw notFound();
  return row;
}
const sameSource=(data:GrantData,row:CustomerSource)=>data.drawerId===row.drawerId&&data.orderId===row.orderId&&
  data.code===row.code&&data.admittedAt===row.admittedAt;
async function grantById(tx:Executor,tenant:string,id:string){
  return (await tx.execute<GrantRow>(sql`SELECT id,created_by_user_id AS "actorId",status,version,data,statement_timestamp() AS now
    FROM module_workflow_items WHERE ${grantScope(tenant)} AND id=${id} FOR SHARE`)).rows[0];
}
async function currentGrant(tx:Executor,s:Scope,receiptId:string){
  // The station write lock serializes competing issue/revoke requests; never
  // infer unique authority from a limited list or silently rotate a live grant.
  const rows=(await tx.execute<GrantRow>(sql`SELECT id,created_by_user_id AS "actorId",status,version,data,statement_timestamp() AS now
    FROM module_workflow_items WHERE ${grantScope(s.tenant)} AND status='active'
      AND data->>'stationId'=${s.station} AND data->>'receiptId'=${receiptId}
      AND (data->>'expiresAt')::timestamptz>statement_timestamp() LIMIT 2 FOR SHARE`)).rows;
  if(rows.length>1)throw new RegisterPickupError('REGISTER_PICKUP_CONFLICT');
  if(!rows.length)return null;
  const row=rows[0],data=parseGrant(row);
  if(!data||!stillActive(row,data))throw notFound();
  return {row,data};
}
function staffGrant(row:GrantRow|undefined,s:Scope,receiptId:string){
  const data=parseGrant(row);
  if(!row||!data||data.stationId!==s.station||data.receiptId!==receiptId)throw notFound();
  return {row,data};
}

/** Safe metadata only. A new browser never receives the old secret or hash. */
export async function readCustomerPickupGrant(s:Scope,receiptId:string){
  return db.transaction(async tx=>{
    await authorize(tx,s,false);await currentStaffModule(tx,s);
    const source=await sourceForCustomer(tx,s,receiptId);
    const current=await currentGrant(tx,s,receiptId);
    if(current&&!sameSource(current.data,source))throw notFound();
    return {grant:current?grantReceipt(current.row,current.data):null};
  });
}
export async function issueCustomerPickupGrant(s:Scope,receiptId:string,command:{grantId:string;tokenHash:string}){
  return db.transaction(async tx=>{
    await authorize(tx,s,true);await currentStaffModule(tx,s);
    const source=await sourceForCustomer(tx,s,receiptId);
    const prior=await grantById(tx,s.tenant,command.grantId);
    if(prior){
      const {row,data}=staffGrant(prior,s,receiptId);
      if(row.actorId!==s.actor||!stillActive(row,data)||!sameHash(data.tokenHash,command.tokenHash)||!sameSource(data,source))
        throw new RegisterPickupError('REGISTER_PICKUP_CONFLICT');
      return {created:false,value:grantReceipt(row,data)};
    }
    if(await currentGrant(tx,s,receiptId))throw new RegisterPickupError('REGISTER_PICKUP_CONFLICT');
    const expiresAt=new Date(source.expiresAt).toISOString();
    const data:GrantData={stationId:s.station,drawerId:source.drawerId,receiptId,orderId:source.orderId,
      code:source.code,admittedAt:source.admittedAt,tokenHash:command.tokenHash,expiresAt};
    const row=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
      VALUES (${command.grantId},${s.tenant},${s.actor},'food-truck-ops',${CUSTOMER_PICKUP_KIND},'Private customer pickup status','active',${JSON.stringify(data)}::jsonb,1)
      ON CONFLICT (id) DO NOTHING RETURNING id`);
    if(row.rows.length!==1)throw new RegisterPickupError('REGISTER_PICKUP_CONFLICT');
    return {created:true,value:{grantId:command.grantId,expiresAt,state:'issued' as const}};
  });
}
/** Exact, non-mutating receipt lookup after a lost issue response. */
export async function verifyCustomerPickupGrant(s:Scope,receiptId:string,input:{grantId:string;tokenHash:string}){
  return db.transaction(async tx=>{
    await authorize(tx,s,false);await currentStaffModule(tx,s);
    const source=await sourceForCustomer(tx,s,receiptId);
    const {row,data}=staffGrant(await grantById(tx,s.tenant,input.grantId),s,receiptId);
    if(row.actorId!==s.actor||!stillActive(row,data)||!sameHash(data.tokenHash,input.tokenHash)||!sameSource(data,source))throw notFound();
    return grantReceipt(row,data);
  });
}
export async function revokeCustomerPickupGrant(s:Scope,receiptId:string,grantId:string){
  return db.transaction(async tx=>{
    await authorize(tx,s,true);await currentStaffModule(tx,s);
    const {row,data}=staffGrant(await grantById(tx,s.tenant,grantId),s,receiptId);
    if(row.status==='revoked')return grantReceipt(row,data);
    const updated=await tx.execute(sql`UPDATE module_workflow_items SET status='revoked',version=2,
      data=data||jsonb_build_object('revokedBy',${s.actor}::text,'revokedAt',${new Date(row.now).toISOString()}::text),updated_at=statement_timestamp()
      WHERE ${grantScope(s.tenant)} AND id=${grantId} AND version=1 AND status='active' RETURNING id`);
    if(updated.rows.length!==1)throw new RegisterPickupError('REGISTER_PICKUP_CONFLICT');
    return {grantId,expiresAt:data.expiresAt,state:'revoked' as const};
  });
}
export async function verifyCustomerPickupRevoked(s:Scope,receiptId:string,grantId:string){
  return db.transaction(async tx=>{
    await authorize(tx,s,false);await currentStaffModule(tx,s);
    const {row,data}=staffGrant(await grantById(tx,s.tenant,grantId),s,receiptId);
    if(row.status!=='revoked')throw notFound();
    return grantReceipt(row,data);
  });
}

/** No identifiers, codes, contents, prices, location or staff details cross this boundary. */
export async function readCustomerPickupStatus(tenant:string,grantId:string,secret:string){
  const digest=createHash('sha256').update(secret,'utf8').digest('hex');
  return db.transaction(async tx=>{
    // First check without taking a grant lock (station/drawer first), then
    // re-read the same exact grant under the fences. An unknown credential
    // gets the same denial as a revoked, expired, refunded or collected one.
    const initial=(await tx.execute<GrantRow>(sql`SELECT id,created_by_user_id AS "actorId",status,version,data,statement_timestamp() AS now
      FROM module_workflow_items WHERE ${grantScope(tenant)} AND id=${grantId}`)).rows[0];
    const first=parseGrant(initial);
    if(!initial||!first||!stillActive(initial,first)||!sameHash(first.tokenHash,digest))throw notFound();
    await stationFence(tx,tenant,first.stationId);await currentModule(tx,tenant);
    const source=await sourceForCustomer(tx,{tenant,station:first.stationId},first.receiptId);
    const row=await grantById(tx,tenant,grantId),data=parseGrant(row);
    if(!row||!data||!stillActive(row,data)||data.stationId!==first.stationId||data.receiptId!==first.receiptId||
      !sameHash(data.tokenHash,digest)||!sameSource(data,source))throw notFound();
    return {state:source.state};
  });
}
