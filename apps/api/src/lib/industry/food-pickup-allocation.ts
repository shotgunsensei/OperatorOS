import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../../db.js';
import {voidRegisterOrderInTx} from './food-register-void.js';
import {createOrderInTransaction,registerOrderInput} from './food-register-orders.js';
import {drawerHasOfflineHold} from './food-register-offline-hold.js';
import {PickupCapacityError,readLockedPickupCapacity,validatePersistedPickupCapacity,
  type PickupPlanningScope as Scope,type PickupPlanningTransaction as Tx} from './food-pickup-capacity.js';
import {readPickupMenuInTransaction,resolvePickupMenuWindow} from './food-pickup-menu.js';

const revision=z.number().int().min(0).max(2147483646);
const base=z.object({revision,orderVersion:z.number().int().min(1).max(2147483647),expectedActorId:z.string().uuid().optional()}).strict();
export const pickupAllocationInput=z.discriminatedUnion('action',[
  base.extend({action:z.literal('allocate'),planRevision:z.number().int().min(1).max(2147483647),
    slotStart:z.string().regex(/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/)}),
  base.extend({action:z.literal('release')}),
]);
type Input=z.infer<typeof pickupAllocationInput>;
type Code='PICKUP_ALLOCATION_NOT_FOUND'|'PICKUP_ALLOCATION_NOT_HELD'|'PICKUP_ALLOCATION_OFFLINE'|'PICKUP_ALLOCATION_CHANGED'|
  'PICKUP_ALLOCATION_CONFLICT'|'PICKUP_ALLOCATION_STOCK_CLAIM'|'PICKUP_ALLOCATION_PLAN'|'PICKUP_ALLOCATION_MENU'|'PICKUP_ALLOCATION_FULL';
export class PickupAllocationError extends Error{constructor(readonly code:Code){super(code);}}
const reject=(code:Code)=>new PickupAllocationError(code);
type Event={revision:number;planRevision:number;action:'allocate'|'release';orderVersion:number;stopId:string;stationId:string;
  drawerId:string;orderId:string;slotStart:string|Date;slotEnd:string|Date;localStart:string;actor:string|null;recordedAt:string|Date};
type Held={drawerId:string;orderId:string;version:number;menuId:string;cashierId:string|null;open:boolean;voided:boolean;untendered:boolean};
const fields=sql`revision,plan_revision AS "planRevision",action,order_version AS "orderVersion",
  stop_id AS "stopId",station_id AS "stationId",drawer_id AS "drawerId",order_id AS "orderId",slot_start AS "slotStart",
  slot_end AS "slotEnd",local_start AS "localStart",recorded_by AS actor,recorded_at AS "recordedAt"`;
const iso=(time:string|Date)=>new Date(time).toISOString();
const value=(e:Event)=>({revision:e.revision,planRevision:e.planRevision,action:e.action,localStart:e.localStart,
  slotStart:iso(e.slotStart),slotEnd:iso(e.slotEnd),recordedAt:iso(e.recordedAt)});
const summaryFields=sql`o.drawer_id AS "drawerId",o.id AS "orderId",o.version,o.menu_id AS "menuId",d.cashier_id AS "cashierId",d.closed_at IS NULL AS open,
  o.voided_at IS NOT NULL AS voided,(o.total_cents>0 AND o.remaining_cents=o.total_cents AND NOT EXISTS (
    SELECT 1 FROM food_register_cash_postings p WHERE p.tenant_id=o.tenant_id AND p.drawer_id=o.drawer_id AND p.order_id=o.id)) AS untendered`;
const heldJoin=(s:Scope)=>sql`FROM food_register_orders o JOIN food_register_drawers d
  ON d.tenant_id=o.tenant_id AND d.id=o.drawer_id AND d.station_id=o.station_id
  WHERE o.tenant_id=${s.tenant} AND o.station_id=${s.station} AND o.menu_id IS NOT NULL AND o.create_request->>'channel'='pickup'
  AND (${s.manager} OR d.cashier_id=${s.actor})`;
const latest=(s:Scope)=>sql`SELECT DISTINCT ON (a.drawer_id,a.order_id) a.* FROM food_pickup_allocations a
  WHERE a.tenant_id=${s.tenant} AND a.station_id=${s.station}
  ORDER BY a.drawer_id,a.order_id,a.revision DESC`;
async function scope(tx:Tx,s:Scope,write:boolean){
  try{return await readLockedPickupCapacity(tx,s,write,true);}
  catch(e){if(e instanceof PickupCapacityError)throw reject('PICKUP_ALLOCATION_NOT_FOUND');throw e;}
}

// Claims and allocation writes hold the same tenant/station then order locks.
async function outstandingStockClaims(tx:Tx,s:Scope,tickets:Pick<Held,'drawerId'|'orderId'>[]){
  if(!tickets.length)return new Set<string>();
  const present=(await tx.execute<{present:boolean}>(sql`SELECT to_regclass('food_stop_stock_events') IS NOT NULL AS present`)).rows[0];
  if(!present?.present)return new Set<string>(); // older additive runtime has no ledger
  // Honor real unresolved claims even if the optional stock control was subsequently disabled.
  const rows=(await tx.execute<{drawerId:string;orderId:string}>(sql`
    SELECT DISTINCT e.drawer_id AS "drawerId",e.order_id AS "orderId" FROM food_stop_stock_events e
    JOIN jsonb_to_recordset(${JSON.stringify(tickets.map(({drawerId,orderId})=>({drawer:drawerId,ticket:orderId})))}::jsonb)
      AS x(drawer varchar,ticket varchar) ON x.drawer=e.drawer_id AND x.ticket=e.order_id
    WHERE e.tenant_id=${s.tenant} AND e.station_id=${s.station} AND e.action='claim'
      AND NOT EXISTS(SELECT 1 FROM food_stop_stock_events released WHERE released.tenant_id=e.tenant_id AND released.cap_id=e.cap_id
        AND released.claim_id=e.id AND released.action='release' AND released.drawer_id=e.drawer_id AND released.order_id=e.order_id
        AND released.station_id=e.station_id AND released.stop_id=e.stop_id AND released.quantity=e.quantity
        AND released.allocation_revision=e.allocation_revision)`)).rows;
  return new Set(rows.map(row=>row.drawerId+':'+row.orderId));
}

async function currentWindowOccupancy(tx:Tx,s:Scope,row:NonNullable<Awaited<ReturnType<typeof scope>>['row']>){
  const plan=validatePersistedPickupCapacity(row),choices=plan.slots;
  let occupancy:null|{start:string;end:string;limit:number;windowStart:string;windowEnd:string;used:number;remaining:number;future:boolean}[]=null;
  if(choices.length){
      const windows=[];
      for(const slot of choices){const w=await resolvePickupMenuWindow(tx,{...plan,slots:[slot]});if(!w){windows.length=0;break;}windows.push({...slot,windowStart:iso(w.start),windowEnd:iso(w.end)});}
      if(windows.length===choices.length){
        const rows=(await tx.execute<{start:string;end:string;limit:number;windowStart:Date|string;windowEnd:Date|string;used:number;future:boolean}>(sql`
          WITH latest AS (${latest(s)}), windows AS (
            SELECT x.* FROM jsonb_to_recordset(${JSON.stringify(windows)}::jsonb)
              AS x("start" text,"end" text,"limit" integer,"windowStart" timestamptz,"windowEnd" timestamptz))
          SELECT w."start",w."end",w."limit",w."windowStart",w."windowEnd",count(o.id)::int AS used,
            w."windowEnd">statement_timestamp() AS future FROM windows w
          LEFT JOIN latest a ON a.action='allocate' AND a.slot_start<w."windowEnd" AND a.slot_end>w."windowStart"
          LEFT JOIN food_register_orders o ON o.tenant_id=a.tenant_id AND o.drawer_id=a.drawer_id AND o.id=a.order_id AND o.voided_at IS NULL
          GROUP BY w."start",w."end",w."limit",w."windowStart",w."windowEnd" ORDER BY w."start"`)).rows;
        if(rows.length===choices.length&&rows.every(r=>Number.isSafeInteger(r.used)&&r.used>=0&&typeof r.future==='boolean'))
          occupancy=rows.map(r=>({...r,windowStart:iso(r.windowStart),windowEnd:iso(r.windowEnd),remaining:Math.max(0,r.limit-r.used)}));
      }
    }
  return occupancy;
}
// Anonymous aggregate availability for the exact assigned station/current stop.
export async function readPickupWindowAvailability(tx:Tx,s:Scope){
  const {row,available}=await scope(tx,s,false);
  const reviewed=available?await readPickupMenuInTransaction(tx,s):null;
  if(!row||reviewed?.status!=='reviewed')return null;
  const windows=await currentWindowOccupancy(tx,s,row);
  return windows?{planRevision:row.revision,menuId:reviewed.menu.id,windows}:null;
}

export async function readPickupAllocations(s:Scope){
  return db.transaction(async tx=>{
    const {row,available}=await scope(tx,s,false);
    const reviewed=available?await readPickupMenuInTransaction(tx,s):null;
    const menuId=reviewed?.status==='reviewed'?reviewed.menu.id:null;
    const choices=row&&menuId?validatePersistedPickupCapacity(row).slots:[];
    // Managers can see anonymous current capacity evidence from the very same
    // latest nonvoided overlapping allocations used by admission. Existing
    // held and paid allocations across earlier revisions remain counted.
    const occupancy=s.manager&&row&&menuId&&choices.length?await currentWindowOccupancy(tx,s,row):null;
    const matches=(await tx.execute<Held>(sql`SELECT ${summaryFields} ${heldJoin(s)}
      AND d.closed_at IS NULL AND o.voided_at IS NULL AND o.remaining_cents=o.total_cents AND o.total_cents>0
      AND NOT EXISTS(SELECT 1 FROM food_register_cash_postings p WHERE p.tenant_id=o.tenant_id AND p.drawer_id=o.drawer_id AND p.order_id=o.id)
      ORDER BY o.created_at DESC,o.id LIMIT 31`)).rows;
    const assignments=(await tx.execute<Event>(sql`WITH latest AS (${latest(s)})
      SELECT ${fields} FROM latest WHERE action='allocate' AND (drawer_id,order_id) IN (
        SELECT x.drawer,x.ticket FROM jsonb_to_recordset(${JSON.stringify(matches.slice(0,30).map(r=>({drawer:r.drawerId,ticket:r.orderId})))}::jsonb)
          AS x(drawer varchar,ticket varchar))`)).rows;
    const index=new Map(assignments.map(row=>[row.drawerId+':'+row.orderId,row]));
    const clock=(await tx.execute<{now:Date|string}>(sql`SELECT statement_timestamp() AS now`)).rows[0];
    const now=clock?iso(clock.now):null;
    const claimed=await outstandingStockClaims(tx,s,matches.slice(0,30));
    const tickets=matches.slice(0,30).map(ticket=>{
      const assigned=index.get(ticket.drawerId+':'+ticket.orderId);
      return {drawerId:ticket.drawerId,orderId:ticket.orderId,version:ticket.version,
        availableForMenu:ticket.menuId===menuId,assignedElsewhere:!!assigned&&assigned.stopId!==s.stop&&(!now||iso(assigned.slotEnd)>now),
        allocation:assigned?.stopId===s.stop?value(assigned):null,revision:0,
        canCancel:ticket.cashierId===s.actor&&assigned?.stopId===s.stop&&!claimed.has(ticket.drawerId+':'+ticket.orderId),
        stockClaimPending:claimed.has(ticket.drawerId+':'+ticket.orderId)};
    });
    // A released row's revision is still the CAS base for a subsequent allocation.
    const revisions=(await tx.execute<{drawerId:string;orderId:string;revision:number}>(sql`WITH latest AS (${latest(s)})
      SELECT drawer_id AS "drawerId",order_id AS "orderId",revision FROM latest WHERE (drawer_id,order_id) IN (
        SELECT x.drawer,x.ticket FROM jsonb_to_recordset(${JSON.stringify(tickets.map(r=>({drawer:r.drawerId,ticket:r.orderId})))}::jsonb)
          AS x(drawer varchar,ticket varchar))`)).rows;
    const revIndex=new Map(revisions.map(r=>[r.drawerId+':'+r.orderId,r.revision]));
    return {planRevision:row?.revision??0,canAllocate:!!menuId,choices,...(s.manager?{occupancy}:{}),truncated:matches.length>30,
      tickets:tickets.map(ticket=>({...ticket,revision:revIndex.get(ticket.drawerId+':'+ticket.orderId)??0}))};
  });
}

async function recordPickupAllocationInTx(tx:Tx,s:Scope,drawer:string,order:string,operation:string,input:Input,locked:Awaited<ReturnType<typeof scope>>){
    const {row,available}=locked;
    if(input.expectedActorId!==undefined&&input.expectedActorId!==s.actor)throw reject('PICKUP_ALLOCATION_NOT_FOUND');
    const prev=(await tx.execute<Event>(sql`SELECT ${fields} FROM food_pickup_allocations
      WHERE tenant_id=${s.tenant} AND operation_id=${operation}::uuid`)).rows[0];
    if(prev){
      if(prev.actor!==s.actor||prev.stationId!==s.station||prev.stopId!==s.stop||prev.drawerId!==drawer||prev.orderId!==order||
        prev.revision!==input.revision+1||prev.orderVersion!==input.orderVersion||prev.action!==input.action||
        (input.action==='allocate'&&(prev.planRevision!==input.planRevision||prev.localStart!==input.slotStart)))
        throw reject('PICKUP_ALLOCATION_CONFLICT');
      return {created:false,value:value(prev)};
    }
    // Hold only the order row. The drawer cannot close/enroll offline while an unpaid order exists.
    // Cash and void coordinate using the same order-row lock; this transaction never waits on a drawer lock.
    const ticket=(await tx.execute<Held>(sql`SELECT ${summaryFields} ${heldJoin(s)}
      AND o.drawer_id=${drawer} AND o.id=${order} FOR UPDATE OF o`)).rows[0];
    if(!ticket)throw reject('PICKUP_ALLOCATION_NOT_FOUND');
    if(!ticket.open||ticket.voided||!ticket.untendered)throw reject('PICKUP_ALLOCATION_NOT_HELD');
    if(ticket.version!==input.orderVersion)throw reject('PICKUP_ALLOCATION_CHANGED');
    if(await drawerHasOfflineHold(tx,s.tenant,drawer))throw reject('PICKUP_ALLOCATION_OFFLINE');
    const current=(await tx.execute<Event>(sql`SELECT ${fields} FROM food_pickup_allocations
      WHERE tenant_id=${s.tenant} AND drawer_id=${drawer} AND order_id=${order}
      ORDER BY revision DESC LIMIT 1`)).rows[0];
    if((current?.revision??0)!==input.revision)throw reject('PICKUP_ALLOCATION_CHANGED');
    if(current?.action==='allocate'&&current.stopId!==s.stop){
      const elapsed=(await tx.execute<{ended:boolean}>(sql`SELECT ${iso(current.slotEnd)}::timestamptz<=statement_timestamp() AS ended`)).rows[0];
      if(!elapsed?.ended||input.action==='release')throw reject('PICKUP_ALLOCATION_CONFLICT');
    }
    if((await outstandingStockClaims(tx,s,[{drawerId:drawer,orderId:order}])).size)
      throw reject('PICKUP_ALLOCATION_STOCK_CLAIM');
    let slotStart:string,slotEnd:string,localStart:string,planRevision:number;
    if(input.action==='release'){
      if(!current||current.action!=='allocate')throw reject('PICKUP_ALLOCATION_CHANGED');
      ({planRevision,localStart}=current);slotStart=iso(current.slotStart);slotEnd=iso(current.slotEnd);
    }else{
      if(!row||!available||row.revision!==input.planRevision)throw reject('PICKUP_ALLOCATION_PLAN');
      const pickupMenu=await readPickupMenuInTransaction(tx,s);
      if(pickupMenu.status!=='reviewed'||pickupMenu.menu.id!==ticket.menuId)throw reject('PICKUP_ALLOCATION_MENU');
      const plan=validatePersistedPickupCapacity(row),slot=plan.slots.find(slot=>slot.start===input.slotStart);
      const window=slot?await resolvePickupMenuWindow(tx,{...plan,slots:[slot]}):null;
      if(!slot||!window)throw reject('PICKUP_ALLOCATION_PLAN');
      slotStart=iso(window.start);slotEnd=iso(window.end);localStart=slot.start;planRevision=row.revision;
      const availability=(await tx.execute<{used:number;future:boolean}>(sql`
        WITH latest AS (${latest(s)})
        SELECT COUNT(*)::int AS used,${slotEnd}::timestamptz>statement_timestamp() AS future
        FROM latest a JOIN food_register_orders o ON o.tenant_id=a.tenant_id AND o.drawer_id=a.drawer_id AND o.id=a.order_id
        WHERE a.action='allocate' AND o.voided_at IS NULL
          AND (a.drawer_id,a.order_id)<>(${drawer},${order})
          AND a.slot_start<${slotEnd}::timestamptz AND a.slot_end>${slotStart}::timestamptz
      `)).rows[0];
      if(!availability?.future)throw reject('PICKUP_ALLOCATION_PLAN');
      if(availability.used>=slot.limit)throw reject('PICKUP_ALLOCATION_FULL');
    }
    const saved=(await tx.execute<Event>(sql`INSERT INTO food_pickup_allocations
      (tenant_id,drawer_id,order_id,stop_id,station_id,plan_revision,revision,operation_id,action,order_version,
       slot_start,slot_end,local_start,recorded_by)
      VALUES (${s.tenant},${drawer},${order},${s.stop},${s.station},${planRevision},${input.revision+1},${operation}::uuid,
        ${input.action},${input.orderVersion},${slotStart}::timestamptz,${slotEnd}::timestamptz,${localStart},${s.actor})
      ON CONFLICT DO NOTHING RETURNING ${fields}`)).rows[0];
    if(!saved)throw reject('PICKUP_ALLOCATION_CONFLICT');
    return {created:true,value:value(saved)};
}
/** Read the original actor's exact command without changing the allocation.
 * An absent command is not an authorization to bypass current write checks. */
export async function readPickupAllocationCommand(s:Scope,drawer:string,order:string,operation:string){
  return db.transaction(async tx=>{
    await scope(tx,s,false);
    const previous=(await tx.execute<Event>(sql`SELECT ${fields} FROM food_pickup_allocations
      WHERE tenant_id=${s.tenant} AND operation_id=${operation}::uuid`)).rows[0];
    const result={tenantId:s.tenant,stopId:s.stop,stationId:s.station,drawerId:drawer,orderId:order,operationId:operation,actorId:s.actor};
    if(previous){
      if(previous.actor!==s.actor||previous.stationId!==s.station||previous.stopId!==s.stop||previous.drawerId!==drawer||previous.orderId!==order)
        throw reject('PICKUP_ALLOCATION_NOT_FOUND');
      const input={revision:previous.revision-1,orderVersion:previous.orderVersion,action:previous.action,
        ...(previous.action==='allocate'?{planRevision:previous.planRevision,slotStart:previous.localStart}:{})};
      return {...result,state:'recorded' as const,input,value:value(previous)};
    }
    const allowed=(await tx.execute<Held>(sql`SELECT ${summaryFields} ${heldJoin(s)} AND o.drawer_id=${drawer} AND o.id=${order}`)).rows[0];
    if(!allowed)throw reject('PICKUP_ALLOCATION_NOT_FOUND');
    return {...result,state:'not_recorded' as const,input:null,value:null};
  });
}
export async function recordPickupAllocation(s:Scope,drawer:string,order:string,operation:string,input:Input){
  return db.transaction(async tx=>recordPickupAllocationInTx(tx,s,drawer,order,operation,input,await scope(tx,s,true)));
}
const batchKind='private_food_pickup_allocation_batch_v1',id=z.string().uuid();
const entryShape=z.object({drawerId:id,orderId:id,operationId:id,input:pickupAllocationInput}).strict();
export const pickupAllocationBatchInput=z.object({entries:z.array(entryShape).min(2).max(12),reviewed:z.literal(true)}).strict().refine(v=>
  new Set(v.entries.map(e=>e.drawerId+':'+e.orderId)).size===v.entries.length&&new Set(v.entries.map(e=>e.operationId)).size===v.entries.length);
const allocationValue=z.object({revision:z.number().int().min(1),planRevision:z.number().int().min(1),action:z.enum(['allocate','release']),
  localStart:z.string(),slotStart:z.string().datetime(),slotEnd:z.string().datetime(),recordedAt:z.string().datetime()}).strict();
const batchData=z.object({stopId:id,stationId:id,actorId:id,entries:z.array(entryShape).min(2).max(12),
  results:z.array(z.object({drawerId:id,orderId:id,operationId:id,value:allocationValue}).strict()).min(2).max(12)}).strict();
type BatchRow={id:string;actorId:string;version:number;status:string;data:unknown};
function parseBatch(row:BatchRow){
  const v=batchData.safeParse(row.data);
  if(!v.success||row.actorId!==v.data.actorId||row.status!=='recorded'||row.version!==1||v.data.results.length!==v.data.entries.length||
    v.data.entries.some(e=>!v.data.results.some(r=>r.drawerId===e.drawerId&&r.orderId===e.orderId&&r.operationId===e.operationId&&
      r.value.revision===e.input.revision+1&&r.value.action===e.input.action&&(e.input.action!=='allocate'||r.value.planRevision===e.input.planRevision&&r.value.localStart===e.input.slotStart))))
    throw reject('PICKUP_ALLOCATION_CONFLICT');
  return {id:row.id,...v.data};
}
/** Apply reviewed independent internal slot changes as one transaction, releases first. */
export async function recordPickupAllocationBatch(s:Scope,batchId:string,input:z.infer<typeof pickupAllocationBatchInput>){
  return db.transaction(async tx=>{
    const locked=await scope(tx,s,true);
    if(input.entries.some(e=>e.operationId===batchId))throw reject('PICKUP_ALLOCATION_CONFLICT');
    const entries=[...input.entries].sort((a,b)=>Number(a.input.action!=='release')-Number(b.input.action!=='release')||
      a.drawerId.localeCompare(b.drawerId)||a.orderId.localeCompare(b.orderId));
    const prior=(await tx.execute<BatchRow>(sql`SELECT id,created_by_user_id AS "actorId",status,version,data FROM module_workflow_items
      WHERE tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${batchKind} AND deleted_at IS NULL AND id=${batchId}`)).rows[0];
    if(prior){
      if(!s.manager){for(const e of entries){
        if(!(await tx.execute(sql`SELECT 1 FROM food_register_drawers WHERE tenant_id=${s.tenant} AND station_id=${s.station} AND id=${e.drawerId} AND cashier_id=${s.actor}`)).rows.length)
          throw reject('PICKUP_ALLOCATION_NOT_FOUND');
      }}
      const saved=parseBatch(prior);
      if(saved.actorId!==s.actor||saved.stationId!==s.station||saved.stopId!==s.stop||JSON.stringify(saved.entries)!==JSON.stringify(entries))
        throw reject('PICKUP_ALLOCATION_CONFLICT');
      return {created:false,value:saved};
    }
    const results=[];
    for(const e of entries){
      const op=await recordPickupAllocationInTx(tx,s,e.drawerId,e.orderId,e.operationId,e.input,locked);
      if(!op.created)throw reject('PICKUP_ALLOCATION_CONFLICT');
      results.push({drawerId:e.drawerId,orderId:e.orderId,operationId:e.operationId,value:op.value});
    }
    const data={stopId:s.stop,stationId:s.station,actorId:s.actor,entries,results};
    const row=(await tx.execute<BatchRow>(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
      VALUES(${batchId},${s.tenant},${s.actor},'food-truck-ops',${batchKind},'Private pickup allocation batch','recorded',${JSON.stringify(data)}::jsonb,1)
      ON CONFLICT DO NOTHING RETURNING id,created_by_user_id AS "actorId",status,version,data`)).rows[0];
    if(!row)throw reject('PICKUP_ALLOCATION_CONFLICT');return {created:true,value:parseBatch(row)};
  });
}

const preorderKind='private_food_atomic_pickup_preorder_v1';
export const pickupPreorderInput=z.object({order:registerOrderInput,planRevision:z.number().int().min(1).max(2147483647),
  slotStart:z.string().regex(/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/),reviewed:z.literal(true)}).strict()
  .refine(v=>v.order.channel==='pickup');
type PreorderInput=z.infer<typeof pickupPreorderInput>;
const preorderDocument=z.object({stationId:id,drawerId:id,stopId:id,actorId:id,orderId:id,input:pickupPreorderInput,allocation:allocationValue}).strict();
/** Create the native held ticket and reserve its one reviewed slot together; no tender or kitchen admission. */
export async function createPickupPreorder(s:Scope,drawer:string,command:string,input:PreorderInput){
  return db.transaction(async tx=>{
    // Acquire the exclusive industry lock first, but no station/order lock before native drawer-first admission.
    // This avoids reversing the drawer/station order against ordinary cash and held-ticket creation.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenant+':food-truck-ops'},0))`);
    if(input.order.stopMenu&&(input.order.stopMenu.stopId!==s.stop||input.order.stopMenu.planRevision!==input.planRevision))throw reject('PICKUP_ALLOCATION_PLAN');
    const created=await createOrderInTransaction(tx,{tenant:s.tenant,actor:s.actor,drawer},command,input.order);
    if(created.value.stationId!==s.station)throw reject('PICKUP_ALLOCATION_NOT_FOUND');
    const prior=(await tx.execute<BatchRow>(sql`SELECT id,created_by_user_id AS "actorId",version,status,data FROM module_workflow_items
      WHERE tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${preorderKind} AND id=${command} AND deleted_at IS NULL`)).rows[0];
    const parsed=prior?preorderDocument.safeParse(prior.data):null;
    if(prior&&(!parsed?.success||prior.actorId!==s.actor||prior.status!=='recorded'||prior.version!==1||parsed.data.actorId!==s.actor||parsed.data.drawerId!==drawer||
      parsed.data.stationId!==s.station||parsed.data.stopId!==s.stop||parsed.data.orderId!==command||JSON.stringify(parsed.data.input)!==JSON.stringify(input)))throw reject('PICKUP_ALLOCATION_CONFLICT');
    if(created.created===!!prior)throw reject('PICKUP_ALLOCATION_CONFLICT');
    // The normal native creation above has already checked the exact current menu, sold-out state,
    // stock allowances and recipe snapshot; only assigned staff can use this same drawer.
    const strictScope={...s,manager:false},locked=await scope(tx,strictScope,true);
    const allocation=await recordPickupAllocationInTx(tx,strictScope,drawer,command,command,{action:'allocate',revision:0,orderVersion:1,
      planRevision:input.planRevision,slotStart:input.slotStart},locked);
    if(allocation.created===!!prior)throw reject('PICKUP_ALLOCATION_CONFLICT');
    const data=preorderDocument.parse({stationId:s.station,drawerId:drawer,stopId:s.stop,actorId:s.actor,orderId:command,input,allocation:allocation.value});
    if(parsed?.success){if(JSON.stringify(data)!==JSON.stringify(parsed.data))throw reject('PICKUP_ALLOCATION_CONFLICT');return {created:false,value:{commandId:command,...data}};}
    const stored=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
      VALUES(${command},${s.tenant},${s.actor},'food-truck-ops',${preorderKind},'Private atomic pickup preorder','recorded',${JSON.stringify(data)}::jsonb,1)
      ON CONFLICT DO NOTHING RETURNING id`);
    if(stored.rows.length!==1)throw reject('PICKUP_ALLOCATION_CONFLICT');
    return {created:true,value:{commandId:command,...data}};
  });
}

const cancellationKind='private_food_pickup_cancellation_v1';
export const pickupCancellationInput=z.object({orderVersion:z.number().int().min(1).max(2147483646),revision:z.number().int().min(1).max(2147483646),
  reason:z.string().trim().min(1).max(150).refine(v=>![...v].some(c=>c.charCodeAt(0)<32||c.charCodeAt(0)===127)),reviewed:z.literal(true)}).strict();
type CancellationInput=z.infer<typeof pickupCancellationInput>;
const cancelledVoid=z.object({orderId:id,version:z.number().int().min(2),voidedAt:z.string().datetime(),actorId:id,reason:z.string()}).strict();
const cancellationDocument=z.object({stationId:id,stopId:id,drawerId:id,orderId:id,actorId:id,input:pickupCancellationInput,allocation:allocationValue,voidReceipt:cancelledVoid}).strict();
function cancellationReason(command:string,reason:string){return 'Cancelled reserved pickup '+command+' / '+reason;}
/** Cancel an exact wholly unpaid assigned pickup and explicitly release its original capacity together. */
export async function cancelReservedPickup(s:Scope,drawer:string,order:string,command:string,input:CancellationInput){
 return db.transaction(async tx=>{
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenant+':food-truck-ops'},0))`);
    // Native drawer-first sequence; assigned cashier only, not an added manager or public authority.
    const original=(await tx.execute<{closed:boolean}>(sql`SELECT d.closed_at IS NOT NULL AS closed FROM food_register_drawers d
      JOIN tenant_users m ON m.tenant_id=d.tenant_id AND m.user_id=${s.actor} JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
      WHERE d.tenant_id=${s.tenant} AND d.id=${drawer} AND d.station_id=${s.station} AND d.cashier_id=${s.actor} AND m.role IN ('owner','admin','member') FOR UPDATE OF d FOR SHARE OF m,u`)).rows[0];
    if(!original)throw reject('PICKUP_ALLOCATION_NOT_FOUND');
    const strictScope={...s,manager:false},locked=await scope(tx,strictScope,true);
    const prior=(await tx.execute<BatchRow>(sql`SELECT id,created_by_user_id AS "actorId",version,status,data FROM module_workflow_items
      WHERE tenant_id=${s.tenant} AND module_slug='food-truck-ops' AND item_type=${cancellationKind} AND id=${command} AND deleted_at IS NULL`)).rows[0];
    const parsed=prior?cancellationDocument.safeParse(prior.data):null;
    if(prior&&(!parsed?.success||prior.actorId!==s.actor||prior.status!=='recorded'||prior.version!==1||parsed.data.actorId!==s.actor||parsed.data.drawerId!==drawer||
      parsed.data.stationId!==s.station||parsed.data.stopId!==s.stop||parsed.data.orderId!==order||JSON.stringify(parsed.data.input)!==JSON.stringify(input)))throw reject('PICKUP_ALLOCATION_CONFLICT');
    if(!prior){
      if(original.closed||await drawerHasOfflineHold(tx,s.tenant,drawer))throw reject('PICKUP_ALLOCATION_OFFLINE');
      if((await tx.execute(sql`SELECT 1 FROM module_workflow_items WHERE tenant_id=${s.tenant} AND module_slug='food-truck-ops'
        AND item_type IN ('private_food_discount_request_v1','private_food_unpaid_void_request_v1') AND deleted_at IS NULL AND status='pending'
        AND data->>'drawerId'=${drawer} AND data->>'orderId'=${order} LIMIT 1`)).rows.length)throw reject('PICKUP_ALLOCATION_CONFLICT');
    }
    // Native release verifies exact held version, prior reservation, and no outstanding stock claim.
    const release=await recordPickupAllocationInTx(tx,strictScope,drawer,order,command,{action:'release',revision:input.revision,orderVersion:input.orderVersion},locked);
    if(release.created===!!prior)throw reject('PICKUP_ALLOCATION_CONFLICT');
    const voided=await voidRegisterOrderInTx(tx,{tenant:s.tenant,actor:s.actor,drawer,manager:false},order,
      {expectedVersion:input.orderVersion,reason:cancellationReason(command,input.reason)});
    if(voided.created===!!prior)throw reject('PICKUP_ALLOCATION_CONFLICT');
    const data=cancellationDocument.parse({stationId:s.station,stopId:s.stop,drawerId:drawer,orderId:order,actorId:s.actor,input,allocation:release.value,voidReceipt:voided.value});
    if(parsed?.success){if(JSON.stringify(parsed.data)!==JSON.stringify(data))throw reject('PICKUP_ALLOCATION_CONFLICT');return {created:false,value:{commandId:command,...data}};}
    const stored=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
      VALUES(${command},${s.tenant},${s.actor},'food-truck-ops',${cancellationKind},'Private cancelled reserved pickup','recorded',${JSON.stringify(data)}::jsonb,1)
      ON CONFLICT DO NOTHING RETURNING id`);
    if(stored.rows.length!==1)throw reject('PICKUP_ALLOCATION_CONFLICT');
    return {created:true,value:{commandId:command,...data}};
 });
}
