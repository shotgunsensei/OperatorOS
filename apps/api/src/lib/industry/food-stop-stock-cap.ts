import type {Pool} from 'pg';
import {createHash} from 'node:crypto';
import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {databasePool,db} from '../../db.js';
import {readLockedPickupCapacity,PickupCapacityError,type PickupPlanningScope as Scope,type PickupPlanningTransaction as Tx} from './food-pickup-capacity.js';
import {readPickupMenuInTransaction} from './food-pickup-menu.js';
import {stationHasOfflineHold} from './food-register-offline-hold.js';

const id=z.string().uuid().transform(x=>x.toLowerCase()), rev=z.number().int().min(1).max(2147483647);
const item=z.string().regex(/^[A-Za-z0-9_-]{1,48}$/);
export const stopStockCapInput=z.object({menuId:id,itemId:item,planRevision:rev,countRevision:rev,
  quantity:z.number().int().min(1).max(10000),internalOnly:z.literal(true)}).strict();
export const stopStockClaimInput=z.discriminatedUnion('action',[
  z.object({action:z.literal('claim'),capId:id,orderVersion:rev,allocationRevision:rev}).strict(),
  z.object({action:z.literal('release'),capId:id,orderVersion:rev,claimId:id}).strict(),
]);
type CapIn=z.infer<typeof stopStockCapInput>;
type ClaimIn=z.infer<typeof stopStockClaimInput>;
type Cap={id:string;menuId:string;itemId:string;planRevision:number;countRevision:number;quantity:number;
  date:string;countAt:Date|string;actor:string|null};
type Event={id:string;capId:string;action:'claim'|'release';orderVersion:number;allocationRevision:number;claimId:string|null;
  quantity:number;drawerId:string;orderId:string;actor:string|null;recordedAt:Date|string;stopId:string;stationId:string};
const iso=(x:Date|string)=>new Date(x).toISOString();
const caps=sql`id,menu_id AS "menuId",item_id AS "itemId",plan_revision AS "planRevision",count_revision AS "countRevision",
  quantity,to_char(local_date,'YYYY-MM-DD') AS date,count_at AS "countAt",actor_id AS actor`;
const events=sql`id,cap_id AS "capId",action,order_version AS "orderVersion",allocation_revision AS "allocationRevision",
  claim_id AS "claimId",quantity,drawer_id AS "drawerId",order_id AS "orderId",
  actor_id AS actor,recorded_at AS "recordedAt",stop_id AS "stopId",station_id AS "stationId"`;
const spot=(s:Scope)=>sql`tenant_id=${s.tenant} AND stop_id=${s.stop} AND station_id=${s.station}`;
const capWire=({actor:_,...c}:Cap)=>({...c,countAt:iso(c.countAt)});
const eventWire=({actor:_,...e}:Event)=>({...e,recordedAt:iso(e.recordedAt),planningOnly:true as const});
export class StopStockCapError extends Error{
  constructor(readonly code:'STOP_STOCK_NOT_FOUND'|'STOP_STOCK_STALE'|'STOP_STOCK_CONFLICT'|'STOP_STOCK_TENDER'|'STOP_STOCK_CAPACITY'){super(code);}
}
const fail=(c:StopStockCapError['code'])=>new StopStockCapError(c);
export async function ensureFoodStopStockCap(pool:Pick<Pool,'query'>=databasePool){
  await pool.query(`CREATE TABLE IF NOT EXISTS food_stop_stock_caps (
    tenant_id varchar(36) NOT NULL,stop_id varchar(36) NOT NULL,station_id varchar(36) NOT NULL,id uuid NOT NULL,menu_id varchar(36) NOT NULL,
    item_id varchar(48) NOT NULL,plan_revision integer NOT NULL,count_revision integer NOT NULL,quantity integer NOT NULL,
    local_date date NOT NULL,count_at timestamptz NOT NULL,actor_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
    PRIMARY KEY(tenant_id,id),UNIQUE(tenant_id,stop_id,station_id,item_id),UNIQUE(tenant_id,station_id,item_id,count_revision),
    FOREIGN KEY(tenant_id,stop_id,station_id,plan_revision) REFERENCES food_pickup_capacity_plans(tenant_id,stop_id,station_id,revision) ON DELETE CASCADE,
    CHECK(plan_revision>0 AND count_revision>0 AND quantity BETWEEN 1 AND 10000 AND item_id ~ '^[A-Za-z0-9_-]{1,48}$')
  );
  CREATE TABLE IF NOT EXISTS food_stop_stock_events (
    tenant_id varchar(36) NOT NULL,stop_id varchar(36) NOT NULL,station_id varchar(36) NOT NULL,cap_id uuid NOT NULL,id uuid NOT NULL,
    drawer_id varchar(36) NOT NULL,order_id varchar(36) NOT NULL,action varchar(7) NOT NULL,claim_id uuid,
    order_version integer NOT NULL,allocation_revision integer NOT NULL,quantity integer NOT NULL,
    actor_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    PRIMARY KEY(tenant_id,id),UNIQUE(tenant_id,cap_id,drawer_id,order_id,action),
    CONSTRAINT fss_events_claim_ref_uq UNIQUE(tenant_id,cap_id,id),
    CONSTRAINT fss_events_claim_fk FOREIGN KEY(tenant_id,cap_id,claim_id)
      REFERENCES food_stop_stock_events(tenant_id,cap_id,id) ON DELETE CASCADE,
    FOREIGN KEY(tenant_id,cap_id) REFERENCES food_stop_stock_caps(tenant_id,id) ON DELETE CASCADE,
    FOREIGN KEY(tenant_id,drawer_id,order_id) REFERENCES food_register_orders(tenant_id,drawer_id,id) ON DELETE CASCADE,
    CHECK(order_version>0 AND allocation_revision>0 AND quantity BETWEEN 1 AND 10000
      AND ((action='claim' AND claim_id IS NULL) OR (action='release' AND claim_id IS NOT NULL)))
  )`);
}
export async function verifyFoodStopStockCap(pool:Pick<Pool,'query'>=databasePool){
  const row=(await pool.query<{ok:boolean}>(`SELECT (SELECT count(*)=14 FROM pg_constraint
    WHERE conrelid IN(to_regclass('food_stop_stock_events'),to_regclass('food_stop_stock_caps'))
      AND convalidated AND contype IN ('p','u','f','c'))
    AND EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conname='fss_events_claim_fk'
      AND c.conrelid=to_regclass('food_stop_stock_events') AND c.confrelid=to_regclass('food_stop_stock_events') AND c.contype='f'
      AND c.confdeltype='c' AND c.convalidated
      AND (SELECT array_agg(a.attname::text ORDER BY k.position) FROM unnest(c.conkey) WITH ORDINALITY k(num,position)
        JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.num)=ARRAY['tenant_id','cap_id','claim_id']
      AND (SELECT array_agg(a.attname::text ORDER BY k.position) FROM unnest(c.confkey) WITH ORDINALITY k(num,position)
        JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.num)=ARRAY['tenant_id','cap_id','id'])
    AND EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conname='fss_events_claim_ref_uq'
      AND c.conrelid=to_regclass('food_stop_stock_events') AND c.contype='u' AND c.convalidated) AS ok`)).rows[0];
  if(!row?.ok)throw new Error('Stop stock reservation schema incomplete');
}
// Unmounted candidate: write only a successor planning witness, never enable stock or checkout.
export const stopStockSuccessorInput=stopStockCapInput.extend({
  priorCapId:id,priorBasisDigest:z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
type SuccessorIn=z.infer<typeof stopStockSuccessorInput>;
type Successor={id:string;priorCapId:string;menuId:string;itemId:string;planRevision:number;countRevision:number;quantity:number;
  date:string;countAt:Date|string;recordedAt:Date|string;basis:string;actor:string|null};
const successorFields=sql`id,root_cap_id AS "priorCapId",menu_id AS "menuId",item_id AS "itemId",
  plan_revision AS "planRevision",count_revision AS "countRevision",quantity,
  to_char(local_date,'YYYY-MM-DD') AS date,count_at AS "countAt",recorded_at AS "recordedAt",basis_digest AS basis,actor_id AS actor`;
const witnessView=({actor:_,basis:__,...x}:Successor)=>({...x,countAt:iso(x.countAt),recordedAt:iso(x.recordedAt),
  planningOnly:true as const,usableForClaims:false as const});
const capBasis=(s:Scope,c:Cap & {exactAt:string})=>createHash('sha256').update(JSON.stringify([
  s.tenant,s.stop,s.station,c.id,c.menuId,c.itemId,c.planRevision,c.countRevision,c.quantity,c.date,c.exactAt,
])).digest('hex');

// Disposable installation only, after base tables. No runtime initialization/route gate.
export async function ensureDisposableStopStockSuccessor(pool:Pick<Pool,'query'>=databasePool){
  await pool.query(`CREATE TABLE IF NOT EXISTS food_stop_stock_successor_proposals (
    tenant_id varchar(36) NOT NULL,stop_id varchar(36) NOT NULL,station_id varchar(36) NOT NULL,
    item_id varchar(48) NOT NULL,root_cap_id uuid NOT NULL,id uuid NOT NULL,menu_id varchar(36) NOT NULL,
    plan_revision integer NOT NULL,count_revision integer NOT NULL,quantity integer NOT NULL,
    local_date date NOT NULL,count_at timestamptz NOT NULL,basis_digest char(64) NOT NULL,
    actor_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    PRIMARY KEY(tenant_id,id),UNIQUE(tenant_id,root_cap_id),UNIQUE(tenant_id,station_id,item_id,count_revision),
    FOREIGN KEY(tenant_id,root_cap_id) REFERENCES food_stop_stock_caps(tenant_id,id) ON DELETE CASCADE,
    FOREIGN KEY(tenant_id,stop_id,station_id,plan_revision)
      REFERENCES food_pickup_capacity_plans(tenant_id,stop_id,station_id,revision) ON DELETE CASCADE,
    CHECK(plan_revision>0 AND count_revision>0 AND quantity BETWEEN 1 AND 10000 AND basis_digest ~ '^[a-f0-9]{64}$')
  )`);
}
export async function recordDisposableStopStockSuccessor(s:Scope,commandId:string,input:SuccessorIn){
  if(!s.manager)throw fail('STOP_STOCK_NOT_FOUND');
  if(!id.safeParse(commandId).success)throw fail('STOP_STOCK_CONFLICT');
  return db.transaction(async tx=>{
    // Exclusive pickup tenant lock serializes every existing cap/claim writer; station SHARE
    // conflicts with native availability/menu/offline writers acquiring FOR NO KEY UPDATE.
    const p=await site(tx,s,true);
    const existing=(await tx.execute<Successor>(sql`SELECT ${successorFields} FROM food_stop_stock_successor_proposals
      WHERE ${spot(s)} AND id=${commandId}::uuid`)).rows[0];
    if(existing){
      if(existing.actor!==s.actor||existing.priorCapId!==input.priorCapId||existing.basis!==input.priorBasisDigest||
        existing.menuId!==input.menuId||existing.itemId!==input.itemId||existing.planRevision!==input.planRevision||
        existing.countRevision!==input.countRevision||existing.quantity!==input.quantity)throw fail('STOP_STOCK_CONFLICT');
      return {created:false,value:witnessView(existing)};
    }
    const prior=(await tx.execute<Cap & {exactAt:string}>(sql`SELECT ${caps},
      to_char(count_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US') AS "exactAt"
      FROM food_stop_stock_caps WHERE ${spot(s)} AND id=${input.priorCapId}::uuid`)).rows[0];
    if(!prior)throw fail('STOP_STOCK_NOT_FOUND');
    if(prior.itemId!==input.itemId||capBasis(s,prior)!==input.priorBasisDigest||!p.available||
      input.countRevision<=prior.countRevision)throw fail('STOP_STOCK_STALE');
    const basis=await liveCap(tx,s,input);
    const saved=(await tx.execute<Successor>(sql`INSERT INTO food_stop_stock_successor_proposals
      (tenant_id,stop_id,station_id,item_id,root_cap_id,id,menu_id,plan_revision,count_revision,
       quantity,local_date,count_at,basis_digest,actor_id)
      SELECT ${s.tenant},${s.stop},${s.station},${input.itemId},${prior.id}::uuid,${commandId}::uuid,${input.menuId},
        ${input.planRevision},a.revision,${input.quantity},${basis.date}::date,a.recorded_at,${input.priorBasisDigest},${s.actor}
      FROM food_register_availability a
      WHERE a.tenant_id=${s.tenant} AND a.station_id=${s.station} AND a.item_id=${input.itemId}
        AND a.revision=${input.countRevision} AND a.menu_id=${input.menuId} AND NOT a.sold_out AND a.counted_units>=${input.quantity}
        AND NOT EXISTS(SELECT 1 FROM food_stop_stock_caps c WHERE c.tenant_id=a.tenant_id AND c.station_id=a.station_id
          AND c.item_id=a.item_id AND c.count_revision=a.revision)
        AND NOT EXISTS(SELECT 1 FROM food_stop_stock_events e WHERE e.tenant_id=${s.tenant} AND e.cap_id=${prior.id}::uuid
          AND e.action='claim' AND NOT EXISTS(SELECT 1 FROM food_stop_stock_events r WHERE r.tenant_id=e.tenant_id
            AND r.cap_id=e.cap_id AND r.action='release' AND r.claim_id=e.id AND r.drawer_id=e.drawer_id
            AND r.order_id=e.order_id AND r.quantity=e.quantity AND r.stop_id=e.stop_id AND r.station_id=e.station_id
            AND r.allocation_revision=e.allocation_revision))
      ON CONFLICT DO NOTHING RETURNING ${successorFields}`)).rows[0];
    if(!saved)throw fail('STOP_STOCK_CONFLICT');
    return {created:true,value:witnessView(saved)};
  });
}

async function site(tx:Tx,s:Scope,write:boolean){
  try{return await readLockedPickupCapacity(tx,s,write,true);}
  catch(e){if(e instanceof PickupCapacityError)throw fail('STOP_STOCK_NOT_FOUND');throw e;}
}
async function stock(tx:Tx,s:Scope,cap:Pick<Cap,'itemId'|'menuId'|'countRevision'>){
  const x=(await tx.execute<{units:number|null;at:Date|string;matched:boolean}>(sql`SELECT counted_units AS units,recorded_at AS at,
    menu_id=${cap.menuId} AND revision=${cap.countRevision} AND NOT sold_out AS matched FROM food_register_availability
    WHERE tenant_id=${s.tenant} AND station_id=${s.station} AND item_id=${cap.itemId} ORDER BY revision DESC LIMIT 1`)).rows[0];
  if(!x?.matched||!x.units)throw fail('STOP_STOCK_STALE');
  return {units:x.units,at:iso(x.at)};
}
async function liveCap(tx:Tx,s:Scope,cap:Pick<Cap,'itemId'|'menuId'|'countRevision'|'planRevision'|'quantity'>){
  const plan=await site(tx,s,false);
  if(!plan.available||!plan.row||plan.row.revision!==cap.planRevision||await stationHasOfflineHold(tx,s.tenant,s.station))
    throw fail('STOP_STOCK_STALE');
  const menu=await readPickupMenuInTransaction(tx,s);
  if(menu.status!=='reviewed'||menu.menu.id!==cap.menuId)throw fail('STOP_STOCK_STALE');
  const proof=await stock(tx,s,cap);
  if(proof.units<cap.quantity)throw fail('STOP_STOCK_STALE');
  return {date:plan.row.date,countAt:proof.at};
}
export async function reviewStopStockCap(s:Scope,commandId:string,input:CapIn){
  if(!s.manager)throw fail('STOP_STOCK_NOT_FOUND');
  return db.transaction(async tx=>{
    await site(tx,s,true);
    const prior=(await tx.execute<Cap>(sql`SELECT ${caps} FROM food_stop_stock_caps WHERE ${spot(s)} AND id=${commandId}::uuid`)).rows[0];
    if(prior){
      if(prior.actor!==s.actor||prior.menuId!==input.menuId||prior.itemId!==input.itemId||prior.planRevision!==input.planRevision||
        prior.countRevision!==input.countRevision||prior.quantity!==input.quantity)throw fail('STOP_STOCK_CONFLICT');
      return {created:false,value:capWire(prior)};
    }
    const basis=await liveCap(tx,s,input);
    const saved=(await tx.execute<Cap>(sql`INSERT INTO food_stop_stock_caps
      (tenant_id,stop_id,station_id,id,menu_id,item_id,plan_revision,count_revision,quantity,local_date,count_at,actor_id)
      SELECT ${s.tenant},${s.stop},${s.station},${commandId}::uuid,${input.menuId},${input.itemId},${input.planRevision},
        ${input.countRevision},${input.quantity},${basis.date}::date,a.recorded_at,${s.actor}
      FROM food_register_availability a WHERE a.tenant_id=${s.tenant} AND a.station_id=${s.station}
        AND a.item_id=${input.itemId} AND a.revision=${input.countRevision}
      ON CONFLICT DO NOTHING RETURNING ${caps}`)).rows[0];
    if(!saved)throw fail('STOP_STOCK_CONFLICT');
    return {created:true,value:capWire(saved)};
  });
}
export async function listStopStockCaps(s:Scope){
  return db.transaction(async tx=>{
    const p=await site(tx,s,false);
    const known=(await tx.execute<Cap>(sql`SELECT ${caps} FROM food_stop_stock_caps WHERE ${spot(s)} ORDER BY item_id LIMIT 26`)).rows;
    if(known.length>25)return {current:[],status:'too_many' as const};
    if(!p.available)return {current:[],status:'plan_unavailable' as const};
    const menu=await readPickupMenuInTransaction(tx,s);
    if(menu.status!=='reviewed'||await stationHasOfflineHold(tx,s.tenant,s.station))return {current:[],status:'plan_unavailable' as const};
    const all=[];
    for(const c of known){
      if(c.menuId!==menu.menu.id||c.planRevision!==p.row?.revision||c.date!==p.row?.date)continue;
      try{const x=await stock(tx,s,c);if(x.units>=c.quantity)all.push(capWire(c));}
      catch(e){if(!(e instanceof StopStockCapError)||e.code!=='STOP_STOCK_STALE')throw e;}
    }
    return {current:all,status:'planning_only' as const};
  });
}
export async function readStopStockDesk(s:Scope){
  return db.transaction(async tx=>{
    const p=await site(tx,s,false);
    const menu=p.available?await readPickupMenuInTransaction(tx,s):null;
    const active=menu?.status==='reviewed'&&!!p.row&&!await stationHasOfflineHold(tx,s.tenant,s.station);
    const date=p.row?.date??p.stop.date,planRevision=p.row?.revision??0;
    const context={stopId:s.stop,stationId:s.station,date,planRevision};
    const all=(await tx.execute<Cap>(sql`SELECT ${caps} FROM food_stop_stock_caps WHERE ${spot(s)} ORDER BY item_id LIMIT 26`)).rows;
    if(all.length>25)return {...context,status:'too_many' as const,plans:[],candidates:[],blockedCaps:[],tickets:[],truncated:false};
    const current:Cap[]=[];
    if(active){
      for(const cap of all){
        if(cap.menuId!==menu!.menu!.id||cap.planRevision!==planRevision||cap.date!==date)continue;
        try{if((await stock(tx,s,cap)).units>=cap.quantity)current.push(cap);}
        catch(e){if(!(e instanceof StopStockCapError)||e.code!=='STOP_STOCK_STALE')throw e;}
      }
    }
    const menuId=active?menu!.menu!.id:null;
    const candidates=active&&s.manager?(await tx.execute<{itemId:string;itemName:string;menuId:string;planRevision:number;
      countRevision:number;units:number;countAt:Date|string}>(sql`
      WITH latest AS(SELECT DISTINCT ON(item_id) * FROM food_register_availability a WHERE a.tenant_id=${s.tenant}
        AND a.station_id=${s.station} ORDER BY item_id,revision DESC)
      SELECT last.item_id AS "itemId", line->>'name' AS "itemName",m.id AS "menuId",${planRevision}::int AS "planRevision",
        last.revision AS "countRevision",last.counted_units AS units,last.recorded_at AS "countAt"
      FROM latest last JOIN food_register_menus m ON m.tenant_id=last.tenant_id AND m.station_id=last.station_id AND m.id=last.menu_id
      CROSS JOIN LATERAL jsonb_array_elements(m.definition->'items') line
      WHERE m.id=${menuId} AND line->>'id'=last.item_id AND last.counted_units>0 AND NOT last.sold_out
        AND NOT EXISTS(SELECT 1 FROM food_stop_stock_caps cap WHERE cap.tenant_id=last.tenant_id AND cap.station_id=last.station_id
          AND cap.item_id=last.item_id AND (cap.stop_id=${s.stop} OR cap.count_revision=last.revision))
      ORDER BY last.item_id LIMIT 25`)).rows.map(x=>({...x,countAt:iso(x.countAt)})):[];
    const currentIds=JSON.stringify(current.map(c=>c.id));
    const rows=(await tx.execute<{drawerId:string;orderId:string;orderVersion:number;capId:string;itemId:string;units:number;
      allocationRevision:number|null;localStart:string|null;claimId:string|null;canClaim:boolean;canRelease:boolean}>(sql`
      WITH eligible AS (
        SELECT o.drawer_id AS "drawerId",o.id AS "orderId",o.version AS "orderVersion",cap.id AS "capId",cap.item_id AS "itemId",
          coalesce(claim.quantity,items.qty) AS units, alloc.revision AS "allocationRevision",alloc.local_start AS "localStart",
          CASE WHEN released.id IS NULL THEN claim.id END AS "claimId",
          (EXISTS(SELECT 1 FROM jsonb_array_elements_text(${currentIds}::jsonb) x(id) WHERE x.id=cap.id::text) AND
            o.menu_id=cap.menu_id AND items.qty>0 AND claim.id IS NULL AND coalesce(alloc.matches,false)) AS "canClaim",
          claim.id IS NOT NULL AND released.id IS NULL AS "canRelease"
        FROM food_stop_stock_caps cap
        JOIN food_register_orders o ON o.tenant_id=cap.tenant_id AND o.station_id=cap.station_id AND o.menu_id=cap.menu_id
        JOIN food_register_drawers d ON d.tenant_id=o.tenant_id AND d.id=o.drawer_id AND d.station_id=o.station_id
        LEFT JOIN LATERAL(SELECT a.revision,a.local_start,a.stop_id=cap.stop_id AND a.plan_revision=cap.plan_revision AND a.action='allocate'
          AND a.order_version=o.version AND a.slot_end>statement_timestamp() AS matches FROM food_pickup_allocations a
          WHERE a.tenant_id=o.tenant_id AND a.drawer_id=o.drawer_id AND a.order_id=o.id ORDER BY a.revision DESC LIMIT 1) alloc ON true
        LEFT JOIN LATERAL(SELECT sum((x->>'quantity')::int)::int AS qty FROM jsonb_array_elements(o.quote->'lines') x
          WHERE x->>'itemId'=cap.item_id) items ON true
        LEFT JOIN food_stop_stock_events claim ON claim.tenant_id=cap.tenant_id AND claim.cap_id=cap.id AND claim.drawer_id=o.drawer_id
          AND claim.order_id=o.id AND claim.action='claim' AND claim.actor_id=${s.actor}
        LEFT JOIN food_stop_stock_events released ON released.tenant_id=claim.tenant_id AND released.cap_id=claim.cap_id
          AND released.claim_id=claim.id AND released.action='release'
        WHERE cap.tenant_id=${s.tenant} AND cap.station_id=${s.station} AND cap.stop_id=${s.stop}
          AND d.cashier_id=${s.actor} AND d.closed_at IS NULL AND o.voided_at IS NULL AND o.total_cents>0 AND o.remaining_cents=o.total_cents
          AND o.create_request->>'channel'='pickup' AND NOT EXISTS(SELECT 1 FROM food_register_cash_postings x
            WHERE x.tenant_id=o.tenant_id AND x.drawer_id=o.drawer_id AND x.order_id=o.id)
      ) SELECT * FROM eligible WHERE "canClaim" OR "canRelease" ORDER BY "orderId","capId" LIMIT 31`)).rows;
    return {...context,status:active?'planning_only' as const:'plan_unavailable' as const,
      plans:current.map(capWire),candidates,blockedCaps:s.manager?all.filter(cap=>!current.some(c=>c.id===cap.id)).map(capWire):[],tickets:rows.slice(0,30),truncated:rows.length>30};
  });
}

export async function readStopStockReplan(s:Scope,capId:string){
  if(!s.manager)throw fail('STOP_STOCK_NOT_FOUND');
  return db.transaction(async tx=>{
    const p=await site(tx,s,false);
    const cap=(await tx.execute<Cap & {exactAt:string}>(sql`SELECT ${caps},
      to_char(count_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US') AS "exactAt"
      FROM food_stop_stock_caps WHERE ${spot(s)} AND id=${capId}::uuid`)).rows[0];
    if(!cap)throw fail('STOP_STOCK_NOT_FOUND');
    const reviewed=p.available?await readPickupMenuInTransaction(tx,s):null;
    const active=reviewed?.status==='reviewed'?reviewed.menu.id:null;
    const offline=await stationHasOfflineHold(tx,s.tenant,s.station);
    const count=(await tx.execute<{menuId:string;revision:number;units:number|null;at:Date|string;markedSoldOut:boolean}>(sql`
      SELECT menu_id AS "menuId",revision,counted_units AS units,recorded_at AS at,sold_out AS "markedSoldOut"
      FROM food_register_availability WHERE tenant_id=${s.tenant} AND station_id=${s.station} AND item_id=${cap.itemId}
      ORDER BY revision DESC LIMIT 1`)).rows[0];
    const claims=(await tx.execute<{total:string;units:string;held:string;paidOrTendered:string;other:string}>(sql`
      WITH unresolved AS (
        SELECT e.quantity, CASE WHEN EXISTS(SELECT 1 FROM food_register_cash_postings cash
          WHERE cash.tenant_id=e.tenant_id AND cash.drawer_id=e.drawer_id AND cash.order_id=e.order_id)
          OR (o.total_cents>0 AND o.remaining_cents<o.total_cents) THEN 'tendered'
          WHEN o.id IS NOT NULL AND d.closed_at IS NULL AND o.voided_at IS NULL AND o.total_cents>0 AND o.remaining_cents=o.total_cents
          THEN 'held' ELSE 'other' END AS state
        FROM food_stop_stock_events e LEFT JOIN food_register_orders o
          ON o.tenant_id=e.tenant_id AND o.drawer_id=e.drawer_id AND o.id=e.order_id
        LEFT JOIN food_register_drawers d ON d.tenant_id=o.tenant_id AND d.id=o.drawer_id
        WHERE e.tenant_id=${s.tenant} AND e.stop_id=${s.stop} AND e.station_id=${s.station}
          AND e.cap_id=${capId}::uuid AND e.action='claim'
          AND NOT EXISTS(SELECT 1 FROM food_stop_stock_events x WHERE x.tenant_id=e.tenant_id AND x.cap_id=e.cap_id
            AND x.claim_id=e.id AND x.action='release')
      )
      SELECT count(*)::text AS total,coalesce(sum(quantity),0)::text AS units,
        (count(*) FILTER(WHERE state='held'))::text AS held,(count(*) FILTER(WHERE state='tendered'))::text AS "paidOrTendered",
        (count(*) FILTER(WHERE state='other'))::text AS other FROM unresolved`)).rows[0];
    const reasons:string[]=[];
    if(!p.available)reasons.push(p.row?.paused?'paused':'plan_unavailable');
    else if(p.row?.revision!==cap.planRevision)reasons.push('plan_revision_changed');
    if(!active)reasons.push('menu_unconfirmed');
    else if(active!==cap.menuId)reasons.push('menu_changed');
    if(offline)reasons.push('offline_pending');
    if(!count||!active||count.menuId!==active||count.units===null)reasons.push('no_exact_current_count');
    else{
      if(count.revision!==cap.countRevision)reasons.push('count_revision_changed');
      if(count.units===0)reasons.push('zero_count');
      if(count.markedSoldOut)reasons.push('marked_sold_out');
    }
    if(claims.total!=='0')reasons.push('unreleased_claims');
    const {exactAt,...capFacts}=cap;
    return {prior:capWire(capFacts),basisDigest:capBasis(s,{...capFacts,exactAt}),currentPlanRevision:p.row?.revision??0,reviewedMenuId:active,
      latestObservedCount:count&&active&&count.menuId===active&&count.units!==null?
        {revision:count.revision,units:count.units,countAt:iso(count.at),markedSoldOut:count.markedSoldOut}:null,
      outstanding:claims,reasons,successorSupported:false as const};
  });
}

export async function writeStopStockClaim(s:Scope,drawer:string,order:string,operation:string,input:ClaimIn){
  return db.transaction(async tx=>{
    // Same serializing tenant namespace as existing pickup allocation; lock only order after station.
    await site(tx,s,true);
    const cap=(await tx.execute<Cap>(sql`SELECT ${caps} FROM food_stop_stock_caps WHERE ${spot(s)} AND id=${input.capId}::uuid`)).rows[0];
    if(!cap)throw fail('STOP_STOCK_NOT_FOUND');
    const ticket=(await tx.execute<{version:number;menu:string;open:boolean;voided:boolean;untendered:boolean;units:number|null}>(sql`
      SELECT o.version,o.menu_id AS menu,d.closed_at IS NULL AS open,o.voided_at IS NOT NULL AS voided,
        (o.total_cents>0 AND o.remaining_cents=o.total_cents AND NOT EXISTS(SELECT 1 FROM food_register_cash_postings p
          WHERE p.tenant_id=o.tenant_id AND p.drawer_id=o.drawer_id AND p.order_id=o.id)) AS untendered,
        (SELECT sum((x->>'quantity')::int)::int FROM jsonb_array_elements(o.quote->'lines') x WHERE x->>'itemId'=${cap.itemId}) AS units
      FROM food_register_orders o JOIN food_register_drawers d ON d.tenant_id=o.tenant_id AND d.id=o.drawer_id
      WHERE o.tenant_id=${s.tenant} AND o.station_id=${s.station} AND d.station_id=o.station_id AND d.cashier_id=${s.actor}
        AND o.drawer_id=${drawer} AND o.id=${order} AND o.create_request->>'channel'='pickup' FOR UPDATE OF o`)).rows[0];
    if(!ticket)throw fail('STOP_STOCK_NOT_FOUND');
    const prior=(await tx.execute<Event>(sql`SELECT ${events} FROM food_stop_stock_events WHERE tenant_id=${s.tenant} AND id=${operation}::uuid`)).rows[0];
    if(prior){
      if(prior.actor!==s.actor||prior.capId!==cap.id||prior.drawerId!==drawer||prior.orderId!==order||prior.action!==input.action||
        prior.orderVersion!==input.orderVersion||(input.action==='release'?prior.claimId!==input.claimId:prior.allocationRevision!==input.allocationRevision))
        throw fail('STOP_STOCK_CONFLICT');
      return {created:false,value:eventWire(prior)};
    }
    if(!ticket.untendered)throw fail('STOP_STOCK_TENDER');
    if(ticket.version!==input.orderVersion||ticket.menu!==cap.menuId)throw fail('STOP_STOCK_STALE');
    let quantity:number,allocationRevision:number,claimId:string|null=null;
    if(input.action==='release'){
      const claim=(await tx.execute<Event>(sql`SELECT ${events} FROM food_stop_stock_events WHERE ${spot(s)} AND cap_id=${cap.id}::uuid
        AND id=${input.claimId}::uuid AND action='claim' AND order_id=${order} AND drawer_id=${drawer} AND actor_id=${s.actor}`)).rows[0];
      if(!claim)throw fail('STOP_STOCK_NOT_FOUND');
      ({quantity,allocationRevision}=claim);claimId=claim.id;
    }else{
      if(!ticket.open||ticket.voided||!ticket.units)throw fail('STOP_STOCK_STALE');
      await liveCap(tx,s,cap);
      const allocation=(await tx.execute<{matches:boolean}>(sql`SELECT stop_id=${s.stop} AND plan_revision=${cap.planRevision}
        AND revision=${input.allocationRevision} AND order_version=${input.orderVersion}
        AND action='allocate' AND slot_end>statement_timestamp() AS matches
        FROM food_pickup_allocations WHERE tenant_id=${s.tenant} AND station_id=${s.station}
          AND drawer_id=${drawer} AND order_id=${order} ORDER BY revision DESC LIMIT 1`)).rows[0];
      if(!allocation?.matches)throw fail('STOP_STOCK_STALE');
      const used=(await tx.execute<{qty:string}>(sql`SELECT coalesce(sum(e.quantity),0)::text AS qty FROM food_stop_stock_events e
        WHERE e.tenant_id=${s.tenant} AND e.cap_id=${cap.id}::uuid AND e.action='claim'
        AND NOT EXISTS(SELECT 1 FROM food_stop_stock_events x WHERE x.tenant_id=e.tenant_id AND x.cap_id=e.cap_id AND x.claim_id=e.id
          AND x.action='release')`)).rows[0];
      if(!used||BigInt(used.qty)+BigInt(ticket.units)>BigInt(cap.quantity))throw fail('STOP_STOCK_CAPACITY');
      quantity=ticket.units;allocationRevision=input.allocationRevision;
    }
    const saved=(await tx.execute<Event>(sql`INSERT INTO food_stop_stock_events
      (tenant_id,stop_id,station_id,cap_id,id,drawer_id,order_id,action,claim_id,order_version,allocation_revision,quantity,actor_id)
      VALUES(${s.tenant},${s.stop},${s.station},${cap.id}::uuid,${operation}::uuid,${drawer},${order},${input.action},
        ${claimId}::uuid,${input.orderVersion},${allocationRevision},${quantity},${s.actor}) ON CONFLICT DO NOTHING RETURNING ${events}`)).rows[0];
    if(!saved)throw fail('STOP_STOCK_CONFLICT');
    return {created:true,value:eventWire(saved)};
  });
}
