import { createHash, createPublicKey, verify } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { databasePool } from '../../db.js';
import { resolveTenantModuleAccess } from '../tenant-entitlements.js';
import { registerMenuDefinition } from './food-register-menu.js';
import { quoteTicket, registerOrderInput, RegisterOrderError } from './food-register-orders.js';
import { disposablePilotDatabase, RegisterOfflineError } from './food-register-offline.js';
import { PgSettlementTransaction } from './food-register-postgres.js';
import { postRegisterCash } from './food-register-settlement.js';

type Scope = { tenant: string; actor: string; drawer: string };
const uuid = z.string().uuid().refine(value => value === value.toLowerCase());
const cents = z.number().int().min(1).max(999_999_999);
const saleInput = registerOrderInput.pick({ tipCents: true, lines: true }).extend({
  orderId: uuid, expectedTotalCents: cents, receivedCents: cents,
}).strict();
const payload = z.object({
  grantId: uuid, menuId: uuid, complete: z.literal(true), sales: z.array(saleInput).max(40),
  signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
}).strict();
type Batch = Omit<z.infer<typeof payload>, 'signature'>;
type BatchResult = { grantId: string; sales: Array<{
  orderId: string; receiptId: string; appliedCents: number; changeCents: number;
}> };

export function offlineCashMessage(scope: Scope, input: Batch) {
  return Buffer.from(JSON.stringify([
    'operatoros-food-offline-cash-v1', scope.tenant, scope.actor, scope.drawer, input.grantId, input.menuId,
    input.complete, input.sales.map(sale => [sale.orderId, sale.expectedTotalCents, sale.receivedCents, sale.tipCents,
      sale.lines.map(line => [line.itemId, line.variantId, line.quantity, [...line.modifierIds].sort()])]),
  ]), 'utf8');
}

function hasProof(message: Buffer, publicKey: string, signature: string) {
  try {
    const keyBytes = Buffer.from(publicKey, 'base64url');
    const key = createPublicKey({key:keyBytes,format:'der',type:'spki'});
    const bytes = Buffer.from(signature, 'base64url');
    return key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1' &&
      keyBytes.toString('base64url') === publicKey && key.export({type:'spki',format:'der'}).equals(keyBytes) &&
      bytes.length === 64 && bytes.toString('base64url') === signature &&
      verify('sha256',message,{key,dsaEncoding:'ieee-p1363'},bytes);
  } catch { return false; }
}

export async function ensureFoodRegisterOfflineCash(pool: Pick<Pool,'query'> = databasePool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS food_register_offline_cash_batches (
      tenant_id varchar(36) NOT NULL, drawer_id varchar(36) NOT NULL, grant_id uuid NOT NULL,
      digest text NOT NULL, result jsonb NOT NULL, sealed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
      CONSTRAINT food_register_offline_cash_batches_pkey PRIMARY KEY (tenant_id,drawer_id,grant_id),
      CONSTRAINT food_register_offline_cash_grant_fkey FOREIGN KEY (tenant_id,drawer_id,grant_id)
        REFERENCES food_register_offline_grants(tenant_id,drawer_id,id),
      CONSTRAINT food_register_offline_cash_result_check CHECK (
        digest ~ '^[a-f0-9]{64}$' AND jsonb_typeof(result)='object' AND result ? 'sales'
        AND jsonb_typeof(result->'sales')='array' AND jsonb_array_length(result->'sales')<=40
      )
    );
  `);
}

export async function verifyFoodRegisterOfflineCash(pool: Pick<Pool,'query'> = databasePool) {
  const result = await pool.query<{present:boolean}>(`
    SELECT count(*)=3 AS present FROM pg_constraint
    WHERE conrelid=to_regclass('food_register_offline_cash_batches') AND convalidated
      AND ((conname='food_register_offline_cash_batches_pkey' AND contype='p')
      OR (conname='food_register_offline_cash_grant_fkey' AND contype='f' AND confdeltype='a'
        AND confrelid=to_regclass('food_register_offline_grants'))
      OR (conname='food_register_offline_cash_result_check' AND contype='c'))
  `);
  if (!result.rows[0]?.present) throw new Error('Database release verification failed: incomplete offline cash batch');
}

async function settle(client: PoolClient, scope: Scope, batch: Batch & {signature:string}, expectedDatabase: string): Promise<BatchResult> {
  const { tenant, actor, drawer } = scope;
  const actual = await client.query<{allowed:boolean}>(`SELECT current_database()=$1 AND
    (inet_server_addr()<<='127.0.0.0/8'::inet OR inet_server_addr()='::1'::inet) AS allowed`, [expectedDatabase]);
  if (!actual.rows[0]?.allowed) throw new RegisterOfflineError('REGISTER_OFFLINE_UNAVAILABLE');
  // Same first lock as close and online cash. This serializes retries and keeps
  // the online drawer held until the entire signed journal commits.
  const locked = (await client.query<{station_id:string;is_open:boolean}>(`
    SELECT d.station_id,d.closed_at IS NULL AS is_open
    FROM food_register_drawers d JOIN tenant_users m ON m.tenant_id=d.tenant_id AND m.user_id=d.cashier_id
    JOIN users u ON u.id=m.user_id AND u.status='active'
    WHERE d.tenant_id=$1 AND d.id=$2 AND d.cashier_id=$3 AND d.station_id IS NOT NULL
      AND m.role IN ('owner','admin','member') FOR UPDATE OF d FOR SHARE OF m,u`, [tenant,drawer,actor])).rows[0];
  if (!locked) throw new RegisterOfflineError('REGISTER_OFFLINE_UNAVAILABLE');
  const station = await client.query(`SELECT 1 FROM food_register_stations WHERE tenant_id=$1 AND id=$2
    AND cashier_id=$3 FOR NO KEY UPDATE`, [tenant,locked.station_id,actor]);
  if (!station.rowCount) throw new RegisterOfflineError('REGISTER_OFFLINE_UNAVAILABLE');
  const grant = (await client.query<{device_public_key:string;sold_out_item_ids:string[];reconciled_at:Date|null}>(`
    SELECT device_public_key,sold_out_item_ids,reconciled_at FROM food_register_offline_grants
    WHERE tenant_id=$1 AND drawer_id=$2 AND actor_id=$3 AND id=$4 AND menu_id=$5 AND station_id=$6 FOR UPDATE`,
    [tenant,drawer,actor,batch.grantId,batch.menuId,locked.station_id])).rows[0];
  if (!grant) throw new RegisterOfflineError('REGISTER_OFFLINE_UNAVAILABLE');
  const message = offlineCashMessage(scope,batch);
  if (!hasProof(message,grant.device_public_key,batch.signature)) throw new RegisterOfflineError('REGISTER_OFFLINE_DEVICE_PROOF');
  const digest = createHash('sha256').update(message).digest('hex');
  const stored = (await client.query<{digest:string;result:BatchResult}>(`SELECT digest,result FROM food_register_offline_cash_batches
    WHERE tenant_id=$1 AND drawer_id=$2 AND grant_id=$3`, [tenant,drawer,batch.grantId])).rows[0];
  if (stored) {
    if (stored.digest !== digest || !grant.reconciled_at) throw new RegisterOfflineError('REGISTER_OFFLINE_BATCH_CONFLICT');
    return stored.result;
  }
  if (!locked.is_open || grant.reconciled_at) throw new RegisterOfflineError('REGISTER_OFFLINE_BATCH_CONFLICT');
  const menu = (await client.query<{definition:unknown}>(`SELECT definition FROM food_register_menus
    WHERE tenant_id=$1 AND station_id=$2 AND id=$3`,[tenant,locked.station_id,batch.menuId])).rows[0];
  const definition = registerMenuDefinition.parse(menu?.definition);
  const result: BatchResult = {grantId:batch.grantId,sales:[]};
  const settlement = new PgSettlementTransaction(client,'offline-recovery');
  for (const sale of batch.sales) {
    if (sale.lines.some(line => grant.sold_out_item_ids.includes(line.itemId)))
      throw new RegisterOfflineError('REGISTER_OFFLINE_BATCH_INVALID');
    const order = { expectedMenuId:batch.menuId, channel:'walk-up' as const, note:'', tipCents:sale.tipCents, lines:sale.lines };
    let quote;
    try { quote = quoteTicket(definition,order); }
    catch (error) {
      if (error instanceof RegisterOrderError) throw new RegisterOfflineError('REGISTER_OFFLINE_BATCH_INVALID');
      throw error;
    }
    if (quote.totalCents !== sale.expectedTotalCents || sale.receivedCents < quote.totalCents)
      throw new RegisterOfflineError('REGISTER_OFFLINE_TOTAL_MISMATCH');
    const inserted = await client.query(`INSERT INTO food_register_orders
      (tenant_id,drawer_id,id,station_id,menu_id,create_request,total_cents,remaining_cents,quote)
      VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$7,$8::jsonb) ON CONFLICT (tenant_id,drawer_id,id) DO NOTHING`,
      [tenant,drawer,sale.orderId,locked.station_id,batch.menuId,JSON.stringify(order),quote.totalCents,JSON.stringify(quote)]);
    if (inserted.rowCount !== 1) throw new RegisterOfflineError('REGISTER_OFFLINE_BATCH_CONFLICT');
    const payment = await postRegisterCash(settlement,{tenantId:tenant,drawerId:drawer,actorId:actor},{
      orderId:sale.orderId,operationId:'offline-'+batch.grantId,expectedVersion:1,receivedCents:sale.receivedCents,
    });
    if (!payment.receiptId || payment.remainingCents !== 0) throw new Error('Offline cash not fully applied');
    result.sales.push({orderId:sale.orderId,receiptId:payment.receiptId,appliedCents:payment.appliedCents,changeCents:payment.changeCents});
  }
  // An expired grant may still reconcile retained money. The client clock is
  // not a source of authoritative capture timestamps and is not accepted here.
  await client.query(`INSERT INTO food_register_offline_cash_batches (tenant_id,drawer_id,grant_id,digest,result)
    VALUES ($1,$2,$3,$4,$5::jsonb)`,[tenant,drawer,batch.grantId,digest,JSON.stringify(result)]);
  const updated = await client.query(`UPDATE food_register_offline_grants SET reconciled_at=statement_timestamp()
    WHERE tenant_id=$1 AND drawer_id=$2 AND id=$3 AND reconciled_at IS NULL`,[tenant,drawer,batch.grantId]);
  if (updated.rowCount !== 1) throw new RegisterOfflineError('REGISTER_OFFLINE_BATCH_CONFLICT');
  return result;
}

// Internal disposable pilot only. Do not surface a route before a durable,
// exclusively owned browser journal can prove and retry its final seal.
export async function reconcileOfflineCash(scope: Scope, input: unknown): Promise<BatchResult> {
  const expectedDatabase = disposablePilotDatabase(scope.tenant);
  if (!expectedDatabase) throw new RegisterOfflineError('REGISTER_OFFLINE_UNAVAILABLE');
  const parsed = payload.safeParse(input);
  if (!parsed.success || new Set(parsed.data.sales.map(sale => sale.orderId)).size !== parsed.data.sales.length ||
    parsed.data.sales.reduce((total,sale) => total+sale.lines.length,0)>200)
    throw new RegisterOfflineError('REGISTER_OFFLINE_BATCH_INVALID');
  const access = await resolveTenantModuleAccess(scope.actor,scope.tenant,'food-truck-ops');
  if (!access.hasAccess || !['user','manager'].includes(access.accessLevel))
    throw new RegisterOfflineError('REGISTER_OFFLINE_UNAVAILABLE');

  const client = await databasePool.connect();
  let destroy = false;
  try {
    await client.query('BEGIN');
    const result = await settle(client,scope,parsed.data,expectedDatabase);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); }
    catch (rollbackError) {
      destroy = true;
      throw new AggregateError([error,rollbackError],'Offline cash rollback failed');
    }
    throw error;
  } finally { client.release(destroy); }
}

/** Read-only recovery of an already committed pilot batch. An unresolved
 * grant never grants collection, releases its hold or proves zero cash. */
export async function readOfflineCashRecovery(s:Scope){
  const expected=disposablePilotDatabase(s.tenant);
  if(!expected)throw new RegisterOfflineError('REGISTER_OFFLINE_UNAVAILABLE');
  const access=await resolveTenantModuleAccess(s.actor,s.tenant,'food-truck-ops');
  if(!access.hasAccess||!['user','manager'].includes(access.accessLevel))throw new RegisterOfflineError('REGISTER_OFFLINE_UNAVAILABLE');
  type Posting={orderId:string;receiptId:string|null;receivedCents:number;appliedCents:number;remainingCents:number;
    orderRemaining:number;orderTotal:number;quoteTotal:string;actorMatches:boolean;scopeMatches:boolean;voided:boolean};
  const {rows}=await databasePool.query<{stationId:string;grantId:string;menuId:string;reconciledAt:Date|null;digest:string|null;result:unknown;postings:Posting[]|null}>(`
    SELECT g.station_id AS "stationId",g.id AS "grantId",g.menu_id AS "menuId",g.reconciled_at AS "reconciledAt",
      b.digest,b.result,(SELECT json_agg(row_to_json(p)) FROM (
        SELECT c.order_id AS "orderId",c.receipt_id AS "receiptId",c.received_cents AS "receivedCents",c.applied_cents AS "appliedCents",
          c.remaining_cents AS "remainingCents",o.remaining_cents AS "orderRemaining",o.total_cents AS "orderTotal",
          c.receipt_quote->>'totalCents' AS "quoteTotal",c.actor_id=g.actor_id AS "actorMatches",
          (o.station_id=g.station_id AND o.menu_id=g.menu_id) AS "scopeMatches",o.voided_at IS NOT NULL AS voided
        FROM food_register_cash_postings c JOIN food_register_orders o ON o.tenant_id=c.tenant_id AND o.drawer_id=c.drawer_id AND o.id=c.order_id
        WHERE c.tenant_id=g.tenant_id AND c.drawer_id=g.drawer_id AND c.operation_id='offline-'||g.id::text
          LIMIT 41) p) AS postings
    FROM food_register_offline_grants g JOIN food_register_drawers d ON d.tenant_id=g.tenant_id AND d.id=g.drawer_id AND d.station_id=g.station_id
    JOIN food_register_stations st ON st.tenant_id=g.tenant_id AND st.id=g.station_id AND st.cashier_id=g.actor_id
    JOIN tenant_users m ON m.tenant_id=g.tenant_id AND m.user_id=g.actor_id AND m.role IN ('owner','admin','member')
    JOIN users u ON u.id=g.actor_id AND u.status='active'
    LEFT JOIN food_register_offline_cash_batches b ON b.tenant_id=g.tenant_id AND b.drawer_id=g.drawer_id AND b.grant_id=g.id
    WHERE g.tenant_id=$1 AND g.drawer_id=$2 AND g.actor_id=$3 AND d.cashier_id=$3
      AND current_database()=$4 AND (inet_server_addr()<<='127.0.0.0/8'::inet OR inet_server_addr()='::1'::inet)
    LIMIT 2`,[s.tenant,s.drawer,s.actor,expected]);
  if(rows.length!==1)throw new RegisterOfflineError('REGISTER_OFFLINE_UNAVAILABLE');
  const row=rows[0],base={tenant:s.tenant,actor:s.actor,drawer:s.drawer,station:row.stationId,grantId:row.grantId,menuId:row.menuId};
  if(!row.reconciledAt){
    if(row.digest!==null||row.result!==null||row.postings!==null)throw new RegisterOfflineError('REGISTER_OFFLINE_BATCH_CONFLICT');
    return {...base,state:'pending' as const};
  }
  const evidence=z.object({grantId:uuid,sales:z.array(z.object({orderId:uuid,receiptId:uuid,appliedCents:cents,
    changeCents:z.number().int().min(0).max(999_999_998)}).strict()).max(40)}).strict().safeParse(row.result);
  const postings=row.postings??[];
  if(!evidence.success||evidence.data.grantId!==row.grantId||!row.digest||!/^[a-f0-9]{64}$/.test(row.digest)||
    postings.length!==evidence.data.sales.length||new Set(evidence.data.sales.map(sale=>sale.orderId)).size!==postings.length||
    new Set(evidence.data.sales.map(sale=>sale.receiptId)).size!==postings.length)throw new RegisterOfflineError('REGISTER_OFFLINE_BATCH_CONFLICT');
  for(const sale of evidence.data.sales){
    const p=postings.find(record=>record.orderId===sale.orderId);
    if(!p||p.receiptId!==sale.receiptId||p.actorMatches!==true||p.scopeMatches!==true||p.voided||p.remainingCents!==0||p.orderRemaining!==0||
      p.orderTotal!==sale.appliedCents||p.quoteTotal!==String(sale.appliedCents)||p.appliedCents!==sale.appliedCents||
      p.receivedCents-p.appliedCents!==sale.changeCents)throw new RegisterOfflineError('REGISTER_OFFLINE_BATCH_CONFLICT');
  }
  return {...base,state:'reconciled' as const,reconciledAt:new Date(row.reconciledAt).toISOString(),sourceDigest:row.digest,sales:evidence.data.sales};
}


// Advertise historical recovery only to the original currently assigned cashier
// in the exact enabled disposable pilot, never to a generic manager or reader.
// This is discovery only; readOfflineCashRecovery re-verifies every receipt.
export async function findClosedOfflineRecoveryDrawers(s:Omit<Scope,'drawer'>,station:string,drawers:string[]):Promise<Set<string>>{
  const expected=disposablePilotDatabase(s.tenant);
  if(!expected||!drawers.length||drawers.length>25)return new Set();
  const access=await resolveTenantModuleAccess(s.actor,s.tenant,'food-truck-ops');
  if(!access.hasAccess||!['user','manager'].includes(access.accessLevel))return new Set();
  const {rows}=await databasePool.query<{drawerId:string}>(`
    SELECT DISTINCT d.id AS "drawerId" FROM food_register_offline_grants g
    JOIN food_register_drawers d ON d.tenant_id=g.tenant_id AND d.id=g.drawer_id AND d.station_id=g.station_id
    JOIN food_register_stations st ON st.tenant_id=g.tenant_id AND st.id=g.station_id AND st.cashier_id=g.actor_id
    JOIN tenant_users m ON m.tenant_id=g.tenant_id AND m.user_id=g.actor_id AND m.role IN ('owner','admin','member')
    JOIN users u ON u.id=g.actor_id AND u.status='active'
    JOIN food_register_offline_cash_batches b ON b.tenant_id=g.tenant_id AND b.drawer_id=g.drawer_id AND b.grant_id=g.id
    WHERE g.tenant_id=$1 AND g.station_id=$2 AND g.actor_id=$3 AND d.cashier_id=$3 AND d.closed_at IS NOT NULL
      AND g.reconciled_at IS NOT NULL AND d.id::text=ANY($4::text[]) AND current_database()=$5
      AND (inet_server_addr()<<='127.0.0.0/8'::inet OR inet_server_addr()='::1'::inet)
    LIMIT 25`,[s.tenant,station,s.actor,drawers,expected]);
  return new Set(rows.map(r=>r.drawerId));
}
