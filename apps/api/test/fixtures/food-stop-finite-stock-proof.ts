import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {db,databasePool} from '../../src/db.js';
import {disposablePilotDatabase} from '../../src/lib/industry/food-register-offline.js';
import {stationHasOfflineHold} from '../../src/lib/industry/food-register-offline-hold.js';
import {PickupCapacityError,readLockedPickupCapacity,type PickupPlanningScope} from '../../src/lib/industry/food-pickup-capacity.js';
import {readPickupMenuInTransaction} from '../../src/lib/industry/food-pickup-menu.js';

const id=z.string().uuid();
const rev=z.number().int().min(1).max(2147483647);
const body=z.object({commandId:id,menuId:id,itemId:z.string().regex(/^[A-Za-z0-9_-]{1,48}$/),
  date:z.string().regex(/^20\d{2}-\d{2}-\d{2}$/),planRevision:rev,allocationRevision:rev,orderVersion:rev,countRevision:rev}).strict();
type Scope=PickupPlanningScope&{drawer:string;order:string};
const pilot=(tenant:string)=>process.env.OPERATOROS_FOOD_STOP_STOCK_PROOF==='1'?disposablePilotDatabase(tenant):null;

export async function ensureDisposableStopStock(tenant:string){
  const name=pilot(tenant);
  if(!name)throw new Error('Exact disposable Food stop test required');
  const r=await databasePool.query<{ok:boolean}>(`SELECT current_database()=$1 AND
    (inet_server_addr()<<='127.0.0.0/8'::inet OR inet_server_addr()='::1'::inet) AS ok`,[name]);
  if(!r.rows[0]?.ok)throw new Error('Not the selected disposable loopback database');
  await databasePool.query(`CREATE TABLE IF NOT EXISTS food_test_stop_stock_claims (
    tenant_id varchar(36) NOT NULL,stop_id varchar(36) NOT NULL,station_id varchar(36) NOT NULL,drawer_id varchar(36) NOT NULL,
    order_id varchar(36) NOT NULL,command_id uuid NOT NULL,actor_id varchar(36) NOT NULL,local_date date NOT NULL,
    plan_revision integer NOT NULL,menu_id varchar(36) NOT NULL,item_id varchar(48) NOT NULL,stock_revision integer NOT NULL,
    order_version integer NOT NULL,allocation_revision integer NOT NULL,quantity integer NOT NULL,cap integer NOT NULL,
    slot_start timestamptz NOT NULL,recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    PRIMARY KEY(tenant_id,stop_id,station_id,drawer_id,order_id,item_id),UNIQUE(tenant_id,command_id),
    FOREIGN KEY(tenant_id,drawer_id,order_id) REFERENCES food_register_orders(tenant_id,drawer_id,id) ON DELETE CASCADE,
    FOREIGN KEY(tenant_id,stop_id,station_id,plan_revision) REFERENCES food_pickup_capacity_plans(tenant_id,stop_id,station_id,revision) ON DELETE CASCADE,
    CHECK(quantity BETWEEN 1 AND 5000 AND cap BETWEEN 1 AND 10000 AND quantity<=cap)
  )`);
}
type Claim={stopId:string;stationId:string;drawerId:string;orderId:string;menuId:string;itemId:string;date:string;actor:string;
  planRevision:number;allocationRevision:number;orderVersion:number;countRevision:number;quantity:number;slotStart:string|Date;recordedAt:string|Date};
const cols=sql`stop_id AS "stopId",station_id AS "stationId",drawer_id AS "drawerId",order_id AS "orderId",menu_id AS "menuId",
  item_id AS "itemId",to_char(local_date,'YYYY-MM-DD') AS date,actor_id AS actor,plan_revision AS "planRevision",
  allocation_revision AS "allocationRevision",order_version AS "orderVersion",stock_revision AS "countRevision",quantity,
  slot_start AS "slotStart",recorded_at AS "recordedAt"`;
const expose=({actor:_,...row}:Claim)=>({...row,kind:'finite_stop_reservation_proof' as const,tendered:false,
  slotStart:new Date(row.slotStart).toISOString(),recordedAt:new Date(row.recordedAt).toISOString()});

export async function claimDisposableStopStock(s:Scope,raw:unknown){
  const name=pilot(s.tenant), parsed=body.safeParse(raw);
  if(!name||!parsed.success)return {status:'unavailable' as const};
  const c=parsed.data;
  return db.transaction(async tx=>{
    if(!(await tx.execute<{ok:boolean}>(sql`SELECT current_database()=${name} AND
      (inet_server_addr()<<='127.0.0.0/8'::inet OR inet_server_addr()='::1'::inet) AS ok`)).rows[0]?.ok)return {status:'unavailable' as const};
    try{
      // Same namespace/ordering as actual private pickup allocation: tenant lock → current station/stop →
      // order only. Never attempt a drawer lock while owning station, because cash takes drawer first.
      const capacity=await readLockedPickupCapacity(tx,s,true,true);
      const original=(await tx.execute<{qty:number|null;version:number;menuId:string;payable:boolean}>(sql`
        SELECT o.version,o.menu_id AS "menuId",o.voided_at IS NULL AND d.closed_at IS NULL
          AND o.total_cents>0 AND o.remaining_cents=o.total_cents
          AND NOT EXISTS(SELECT 1 FROM food_register_cash_postings x WHERE x.tenant_id=o.tenant_id AND x.drawer_id=o.drawer_id AND x.order_id=o.id) AS payable,
          (SELECT sum((line->>'quantity')::int)::int FROM jsonb_array_elements(o.quote->'lines') line WHERE line->>'itemId'=${c.itemId}) AS qty
        FROM food_register_orders o JOIN food_register_drawers d
        ON d.tenant_id=o.tenant_id AND d.id=o.drawer_id AND d.station_id=o.station_id
        WHERE o.tenant_id=${s.tenant} AND o.station_id=${s.station} AND o.drawer_id=${s.drawer} AND o.id=${s.order}
          AND d.cashier_id=${s.actor} AND o.create_request->>'channel'='pickup' FOR UPDATE OF o`)).rows[0];
      if(!original)return {status:'unavailable' as const};
      const prior=(await tx.execute<Claim>(sql`SELECT ${cols} FROM food_test_stop_stock_claims
        WHERE tenant_id=${s.tenant} AND command_id=${c.commandId}::uuid`)).rows[0];
      if(prior){
        if(prior.actor!==s.actor||prior.stopId!==s.stop||prior.stationId!==s.station||prior.drawerId!==s.drawer||prior.orderId!==s.order
          ||prior.menuId!==c.menuId||prior.itemId!==c.itemId||prior.date!==c.date||prior.planRevision!==c.planRevision
          ||prior.allocationRevision!==c.allocationRevision||prior.orderVersion!==c.orderVersion||prior.countRevision!==c.countRevision)
          return {status:'conflict' as const};
        return {status:'replay' as const,claim:expose(prior)};
      }
      if(!capacity.available||capacity.row?.revision!==c.planRevision||capacity.row.date!==c.date)return {status:'plan-changed' as const};
      if(!original.payable||original.version!==c.orderVersion||original.menuId!==c.menuId||!original.qty
        ||await stationHasOfflineHold(tx,s.tenant,s.station))return {status:'order-changed' as const};
      const menu=await readPickupMenuInTransaction(tx,s);
      if(menu.status!=='reviewed'||menu.menu.id!==c.menuId)return {status:'plan-changed' as const};
      const slot=(await tx.execute<{slot:Date|string;valid:boolean}>(sql`SELECT slot_start AS slot,
        stop_id=${s.stop} AND plan_revision=${c.planRevision} AND revision=${c.allocationRevision}
        AND order_version=${c.orderVersion} AND action='allocate' AND slot_end>statement_timestamp() AS valid
        FROM food_pickup_allocations WHERE tenant_id=${s.tenant} AND station_id=${s.station}
          AND drawer_id=${s.drawer} AND order_id=${s.order} ORDER BY revision DESC LIMIT 1`)).rows[0];
      if(!slot?.valid)return {status:'allocation-changed' as const};
      const stock=(await tx.execute<{units:number;matched:boolean}>(sql`SELECT a.counted_units AS units,
        a.menu_id=${c.menuId} AND a.revision=${c.countRevision} AND NOT a.sold_out AS matched
        FROM food_register_availability a WHERE a.tenant_id=${s.tenant} AND a.station_id=${s.station} AND a.item_id=${c.itemId}
        ORDER BY a.revision DESC LIMIT 1`)).rows[0];
      if(!stock?.matched||!stock.units)return {status:'stock-changed' as const};
      const totals=(await tx.execute<{used:string;same:boolean}>(sql`SELECT coalesce(sum(quantity),0)::text AS used,
        coalesce(bool_and(menu_id=${c.menuId} AND stock_revision=${c.countRevision} AND cap=${stock.units}
          AND to_char(local_date,'YYYY-MM-DD')=${c.date} AND plan_revision=${c.planRevision}),true) AS same
        FROM food_test_stop_stock_claims WHERE tenant_id=${s.tenant} AND station_id=${s.station} AND stop_id=${s.stop}
          AND item_id=${c.itemId}`)).rows[0];
      if(!totals?.same)return {status:'stock-changed' as const};
      if(BigInt(totals.used)+BigInt(original.qty)>BigInt(stock.units))return {status:'capacity' as const};
      const saved=(await tx.execute<Claim>(sql`INSERT INTO food_test_stop_stock_claims
        (tenant_id,stop_id,station_id,drawer_id,order_id,command_id,actor_id,local_date,plan_revision,menu_id,item_id,
          stock_revision,order_version,allocation_revision,quantity,cap,slot_start)
        VALUES(${s.tenant},${s.stop},${s.station},${s.drawer},${s.order},${c.commandId}::uuid,${s.actor},${c.date}::date,
          ${c.planRevision},${c.menuId},${c.itemId},${c.countRevision},${c.orderVersion},${c.allocationRevision},${original.qty},
          ${stock.units},${new Date(slot.slot).toISOString()}::timestamptz)
        ON CONFLICT DO NOTHING RETURNING ${cols}`)).rows[0];
      return saved?{status:'reserved' as const,claim:expose(saved)}:{status:'conflict' as const};
    }catch(e){if(e instanceof PickupCapacityError)return {status:'unavailable' as const};throw e;}
  });
}
