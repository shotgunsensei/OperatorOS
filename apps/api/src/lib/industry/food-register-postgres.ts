import type { Pool, PoolClient } from 'pg';
import { exactRegisterDiscountBasisSQL } from './food-register-discount-basis.js';
import { postRegisterSaleUsage } from './food-register-sale-usage.js';
import {
  postRegisterCash, RegisterSettlementError,
  type CashCommand, type CashPosting, type LockedCashOrder,
  type RegisterCashResult, type SettlementScope, type SettlementTransaction,
} from './food-register-settlement.js';

export class PgSettlementTransaction implements SettlementTransaction {
  constructor(private readonly client: PoolClient, private readonly mode: 'ordinary'|'offline-recovery' = 'ordinary') {}

  async lockAuthorizedOrder(s: SettlementScope, orderId: string): Promise<LockedCashOrder | null> {
    // Lock the assigned drawer before the order; closing must use the same
    // sequence. A live tenant membership is required even for exact retries.
    const drawer = await this.client.query<{ open: boolean }>(
      `SELECT d.closed_at IS NULL AS open
       FROM food_register_drawers d
       JOIN tenant_users m ON m.tenant_id = d.tenant_id AND m.user_id = d.cashier_id
       WHERE d.tenant_id = $1 AND d.id = $2 AND d.cashier_id = $3
         AND m.role IN ('owner','admin','member')
       FOR UPDATE OF d FOR SHARE OF m`, [s.tenantId,s.drawerId,s.actorId]);
    if (!drawer.rows[0]) return null;
    const order = await this.client.query<{ version: number; remaining_cents: number; voided: boolean; discounted: boolean; discount_split_allowed:boolean }>(
      `SELECT version, remaining_cents, voided_at IS NOT NULL AS voided,
       coalesce(quote->>'discountCents' ~ '^[1-9][0-9]{0,8}$',false) AS discounted,
       ${exactRegisterDiscountBasisSQL} AS discount_split_allowed FROM food_register_orders o
       WHERE tenant_id = $1 AND drawer_id = $2 AND id = $3 FOR UPDATE`,
      [s.tenantId,s.drawerId,orderId]);
    const row = order.rows[0];
    return row ? { version: row.version, remainingCents: row.remaining_cents, drawerOpen: drawer.rows[0].open, voided: row.voided, discounted:row.discounted,discountSplitAllowed:row.discount_split_allowed } : null;
  }

  async findPosting(s: SettlementScope, orderId: string, key: string): Promise<CashPosting | null> {
    const result = await this.client.query<{
      expected_version: number; received_cents: number; applied_cents: number;
      remaining_cents: number; receipt_id: string | null;
    }>(`SELECT expected_version, received_cents, applied_cents, remaining_cents, receipt_id
       FROM food_register_cash_postings
       WHERE tenant_id = $1 AND drawer_id = $2 AND order_id = $3 AND operation_id = $4`,
      [s.tenantId,s.drawerId,orderId,key]);
    const r = result.rows[0];
    return r ? { expectedVersion: r.expected_version, result: {
      receivedCents: r.received_cents,
      appliedCents: r.applied_cents,
      changeCents: r.received_cents - r.applied_cents,
      remainingCents: r.remaining_cents,
      version: r.expected_version + 1,
      receiptId: r.receipt_id,
    } } : null;
  }

  async commitPosting(s: SettlementScope, cmd: CashCommand, r: RegisterCashResult): Promise<void> {
    const update = await this.client.query<{ with_routed_lines: boolean; register_quote: boolean }>(
      `UPDATE food_register_orders SET remaining_cents = $1, version = $2, updated_at = now()
       WHERE tenant_id = $3 AND drawer_id = $4 AND id = $5 AND version = $6
       RETURNING jsonb_path_exists(quote, '$.lines[*] ? (@.prepLane == "hot" || @.prepLane == "cold")') AS with_routed_lines,
         jsonb_typeof(quote->'lines')='array' AND jsonb_array_length(CASE WHEN jsonb_typeof(quote->'lines')='array'
           THEN quote->'lines' ELSE '[]'::jsonb END)>0 AS register_quote`,
      [r.remainingCents,r.version,s.tenantId,s.drawerId,cmd.orderId,cmd.expectedVersion]);
    if (update.rowCount !== 1) throw new Error('Locked register order changed unexpectedly');
    // The append-only posting carries both the cash audit and final receipt
    // snapshot. A successful final posting never depends on a subsequent write.
    const posting = await this.client.query(
      `INSERT INTO food_register_cash_postings
       (tenant_id,drawer_id,order_id,operation_id,actor_id,expected_version,
        received_cents,applied_cents,remaining_cents,receipt_id,receipt_quote)
       SELECT tenant_id,drawer_id,id,$4,$5,$6,$7,$8,$9,$10::varchar,
         CASE WHEN $10::varchar IS NOT NULL THEN quote ELSE NULL END
       FROM food_register_orders WHERE tenant_id=$1 AND drawer_id=$2 AND id=$3`,
      [s.tenantId,s.drawerId,cmd.orderId,cmd.operationId,s.actorId,cmd.expectedVersion,
        r.receivedCents,r.appliedCents,r.remainingCents,r.receiptId]);
    if (posting.rowCount !== 1) throw new Error('Locked register posting was not inserted');

    // Use only the immutable original order. No price, identity, note, or
    // tender data enters the prep queue. Partial payment and exact replay do
    // not enter this branch. Failure to enqueue rolls payment back as well.
    if (r.receiptId !== null && update.rows[0]?.with_routed_lines) {
      const requiresReview=this.mode==='offline-recovery';
      const queued = await this.client.query(`
        INSERT INTO food_register_kitchen_tickets (tenant_id,station_id,drawer_id,order_id,lane,lines
          ${requiresReview?',offline_recovery_state,offline_receipt_id':''})
        SELECT o.tenant_id,o.station_id,o.drawer_id,o.id,parts.lane,parts.lines
          ${requiresReview?",'pending',$4":''}
        FROM food_register_orders o
        CROSS JOIN LATERAL (
          SELECT line->>'prepLane' AS lane, jsonb_agg(jsonb_build_object(
            'name',line->'name','variantName',line->'variantName',
            'quantity',line->'quantity','allergyNotes',line->'allergyNotes',
            'modifiers',coalesce((
              SELECT jsonb_agg(modifier->'name' ORDER BY position)
              FROM jsonb_array_elements(line->'modifiers') WITH ORDINALITY AS chosen(modifier,position)
            ),'[]'::jsonb)
          ) ORDER BY position) AS lines
          FROM jsonb_array_elements(o.quote->'lines') WITH ORDINALITY AS quoted(line,position)
          WHERE line->>'prepLane' IN ('hot','cold')
          GROUP BY line->>'prepLane'
        ) parts
        WHERE o.tenant_id=$1 AND o.drawer_id=$2 AND o.id=$3 AND o.station_id IS NOT NULL
      `, requiresReview?[s.tenantId,s.drawerId,cmd.orderId,r.receiptId]:[s.tenantId,s.drawerId,cmd.orderId]);
      if (!queued.rowCount) throw new Error('Paid routed ticket did not reach a prep lane');
    }
    // Keep old pre-station settlement fixtures and retained orders with empty
    // legacy quotes out of ingredient accounting; all modern accepted quotes
    // have a nonempty canonical lines array.
    if(r.receiptId!==null&&update.rows[0]?.register_quote){
      await postRegisterSaleUsage(this.client,{tenant:s.tenantId,drawer:s.drawerId,order:cmd.orderId,
        receipt:r.receiptId,actor:s.actorId,offline:this.mode==='offline-recovery'});
    }
  }
}

/** Only the trusted API session resolver may construct the scope. */
export async function registerCashInDatabase(pool: Pool, scope: SettlementScope, command: CashCommand) {
  const client = await pool.connect();
  let destroy = false;
  try {
    await client.query('BEGIN');
    const result = await postRegisterCash(new PgSettlementTransaction(client), scope, command);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); }
    catch (rollbackError) { destroy = true; throw new AggregateError([error, rollbackError], 'Register transaction rollback failed'); }
    throw error;
  } finally {
    client.release(destroy);
  }
}

/** Single read-consistent snapshot of the original online posting, scoped to
 * the current assigned drawer cashier. Absence is not proof cash was not taken. */
export async function readRegisterCashPosting(pool: Pool, s: SettlementScope, orderId: string, operationId: string) {
  const {rows}=await pool.query<{
    station_id:string;version:number;remaining_cents:number;drawer_open:boolean;voided:boolean;discounted:boolean;discount_split_allowed:boolean;
    operation_id:string|null;actor_id:string|null;expected_version:number|null;received_cents:number|null;
    applied_cents:number|null;posting_remaining:number|null;receipt_id:string|null;
  }>(`SELECT o.station_id,o.version,o.remaining_cents,d.closed_at IS NULL AS drawer_open,
      o.voided_at IS NOT NULL AS voided,coalesce(o.quote->>'discountCents' ~ '^[1-9][0-9]{0,8}$',false) AS discounted,
      ${exactRegisterDiscountBasisSQL} AS discount_split_allowed,
      p.operation_id,p.actor_id,p.expected_version,p.received_cents,p.applied_cents,p.remaining_cents AS posting_remaining,p.receipt_id
    FROM food_register_drawers d JOIN tenant_users m ON m.tenant_id=d.tenant_id AND m.user_id=d.cashier_id
    JOIN users u ON u.id=m.user_id AND u.status='active'
    JOIN food_register_orders o ON o.tenant_id=d.tenant_id AND o.drawer_id=d.id AND o.station_id=d.station_id
    LEFT JOIN food_register_cash_postings p ON p.tenant_id=o.tenant_id AND p.drawer_id=o.drawer_id AND p.order_id=o.id AND p.operation_id=$5
    WHERE d.tenant_id=$1 AND d.id=$2 AND d.cashier_id=$3 AND m.role IN ('owner','admin','member')
      AND o.id=$4 AND o.menu_id IS NOT NULL`, [s.tenantId,s.drawerId,s.actorId,orderId,operationId]);
  const row=rows[0];
  if(rows.length!==1||!row||row.operation_id!==null&&row.actor_id!==s.actorId)
    throw new RegisterSettlementError('REGISTER_ORDER_NOT_FOUND');
  const common={stationId:row.station_id,drawerId:s.drawerId,orderId,operationId};
  if(row.operation_id===null)return {...common,state:'absent' as const,version:row.version,
    remainingCents:row.remaining_cents,drawerOpen:row.drawer_open,voided:row.voided,discounted:row.discounted,...(row.discount_split_allowed?{discountSplitAllowed:true as const}:{})};
  const expected=row.expected_version!,received=row.received_cents!,applied=row.applied_cents!,remaining=row.posting_remaining!;
  if(![expected,received,applied,remaining].every(Number.isSafeInteger)||expected<1||received<1||applied<1||
     applied>received||remaining<0||expected+1>row.version||remaining>0&&(received!==applied||row.receipt_id!==null)||
     remaining===0&&!row.receipt_id)throw new Error('Original cash posting could not be verified');
  return {...common,state:'recorded' as const,result:{drawerId:s.drawerId,orderId,operationId,version:expected+1,
    receivedCents:received,appliedCents:applied,changeCents:received-applied,remainingCents:remaining,receiptId:row.receipt_id}};
}
/** A private, current partial-cash queue. The original postings are append-only;
 * this is not a paid receipt or authorization to collect an already posted amount. */
export async function readPartialRegisterCash(pool:Pool,s:SettlementScope,manager:boolean,orderId?:string) {
  const {rows}=await pool.query<{stationId:string;drawerId:string;orderId:string;version:number;totalCents:number;remainingCents:number;discounted:boolean;discountSplitAllowed:boolean;
    postings:{operationId:string;version:number;receivedCents:number;appliedCents:number;remainingCents:number;postedAt:string;receiptId:string|null;actorMatches:boolean}[]}>(`
    SELECT o.station_id AS "stationId",o.drawer_id AS "drawerId",o.id AS "orderId",o.version,
      o.total_cents AS "totalCents",o.remaining_cents AS "remainingCents",
      coalesce(o.quote->>'discountCents' ~ '^[1-9][0-9]{0,8}$',false) AS discounted,
      ${exactRegisterDiscountBasisSQL} AS "discountSplitAllowed",
      (SELECT json_agg(row_to_json(c) ORDER BY c.version) FROM (
        SELECT p.operation_id AS "operationId",p.expected_version+1 AS version,p.received_cents AS "receivedCents",
          p.applied_cents AS "appliedCents",p.remaining_cents AS "remainingCents",p.posted_at AS "postedAt",
          p.receipt_id AS "receiptId",p.actor_id=d.cashier_id AS "actorMatches"
        FROM food_register_cash_postings p WHERE p.tenant_id=o.tenant_id AND p.drawer_id=o.drawer_id AND p.order_id=o.id
        ORDER BY p.expected_version LIMIT 1001) c) AS postings
    FROM food_register_drawers d JOIN tenant_users m ON m.tenant_id=d.tenant_id AND m.user_id=$3
    JOIN users u ON u.id=m.user_id AND u.status='active'
    LEFT JOIN food_register_orders o ON o.tenant_id=d.tenant_id AND o.drawer_id=d.id AND o.station_id=d.station_id
       AND o.menu_id IS NOT NULL AND o.voided_at IS NULL AND o.remaining_cents>0 AND o.remaining_cents<o.total_cents
       AND ($5::varchar IS NULL OR o.id=$5)
    WHERE d.tenant_id=$1 AND d.id=$2 AND d.closed_at IS NULL AND d.station_id IS NOT NULL
      AND m.role IN ('owner','admin','member') AND ($4::boolean OR d.cashier_id=$3)
    ORDER BY o.id LIMIT 26`,[s.tenantId,s.drawerId,s.actorId,manager,orderId??null]);
  if(!rows.length||orderId&&!rows[0]?.orderId)throw new RegisterSettlementError('REGISTER_ORDER_NOT_FOUND');
  const verified=rows.filter(r=>r.orderId).slice(0,25).map(r=>{
    const {postings,discounted,discountSplitAllowed,...order}=r;
    if(!Number.isSafeInteger(r.totalCents)||r.totalCents<=0||!Number.isSafeInteger(r.remainingCents)||
      r.remainingCents<=0||r.remainingCents>=r.totalCents||!Array.isArray(postings)||!postings.length||postings.length>1000||discounted&&!discountSplitAllowed)
      throw Error('Partial cash ledger could not be verified');
    let remaining=r.totalCents;let version=discountSplitAllowed?2:1;const seen=new Set<string>();
    const installments=postings.map(p=>{
      if(p.version!==++version||p.actorMatches!==true||p.receiptId!==null||!Number.isSafeInteger(p.appliedCents)||
        p.appliedCents<1||p.receivedCents!==p.appliedCents||p.remainingCents!==remaining-p.appliedCents||
        p.remainingCents<=0||!/^[-_A-Za-z0-9]{1,96}$/.test(p.operationId)||seen.has(p.operationId)||!Number.isFinite(Date.parse(p.postedAt)))
        throw Error('Partial cash ledger could not be verified');
      remaining=p.remainingCents;seen.add(p.operationId);
      return {operationId:p.operationId,version:p.version,receivedCents:p.receivedCents,appliedCents:p.appliedCents,
        remainingCents:p.remainingCents,postedAt:new Date(p.postedAt).toISOString()};
    });
    if(remaining!==r.remainingCents||version!==r.version)throw Error('Partial cash ledger could not be verified');
    return {...order,...(discountSplitAllowed?{initialVersion:2 as const}:{}),appliedCents:r.totalCents-remaining,installments};
  });
  return {drawerId:s.drawerId,orders:verified,more:rows.length>25};
}
