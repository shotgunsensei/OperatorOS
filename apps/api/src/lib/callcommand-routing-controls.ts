import { sql } from 'drizzle-orm';
import { db } from '../db.js';
import { CallCommandPhase35Error } from './callcommand-phase35.js';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Serialize retirement/assignment against the existing managed-number purchase and recovery lock. */
export async function withCallCommandRoutingLock<T>(tenant: string, operation: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async tx => {
    const result = await tx.execute(sql`SELECT pg_try_advisory_xact_lock(hashtextextended(${'callcommand-number-purchase:'+tenant},0)) AS acquired`);
    if (result.rows[0]?.acquired !== true) throw new CallCommandPhase35Error('Another phone number or routing change is in progress. Refresh and try again.', 'CALLCOMMAND_ROUTING_BUSY', 409);
    return operation(tx);
  });
}

/** Archived rows, versions, receipts and historical calls remain available to their existing readers. */
export async function archiveGeneralCallCommandRoute(tenant: string, kind: 'profile'|'flow', id: string): Promise<void> {
  await withCallCommandRoutingLock(tenant, async tx => {
    const table = sql.identifier(kind==='profile'?'callcommand_profiles':'callcommand_flows');
    const column = sql.identifier(kind==='profile'?'profile_id':'active_flow_id');
    const source = sql.identifier(kind==='profile'?'profile_id':'flow_id');
    const requested = sql.identifier(kind==='profile'?'requested_profile_id':'requested_flow_id');
    const found = await tx.execute(sql`SELECT status FROM ${table} WHERE tenant_id=${tenant} AND id=${id} AND product_mode='general' AND deleted_at IS NULL FOR UPDATE`);
    if (!found.rows[0]) throw new CallCommandPhase35Error('This general-purpose configuration was not found.', 'CALLCOMMAND_ROUTE_NOT_FOUND', 404);
    if (found.rows[0].status==='archived') return;
    const bound = await tx.execute(sql`SELECT 1 FROM callcommand_channels WHERE tenant_id=${tenant} AND ${column}=${id} AND deleted_at IS NULL AND status<>'archived' AND lifecycle_state<>'RELEASED' LIMIT 1`);
    if (bound.rows[0]) throw new CallCommandPhase35Error('This configuration is still assigned to a saved number. Assign a replacement on that phone line first.', 'CALLCOMMAND_ROUTE_ASSIGNED', 409);
    const pending = await tx.execute(sql`SELECT 1 FROM callcommand_setup_orders WHERE tenant_id=${tenant} AND ${source}=${id} AND status NOT IN ('ready','canceled')
      UNION ALL SELECT 1 FROM callcommand_number_orders WHERE tenant_id=${tenant} AND ${requested}=${id} AND operation_type='provision' AND provisioning_state NOT IN ('ACTIVE','RELEASED') LIMIT 1`);
    if (pending.rows[0]) throw new CallCommandPhase35Error('This configuration belongs to an unfinished number setup. Complete or resolve that setup first.', 'CALLCOMMAND_ROUTE_PENDING_SETUP', 409);
    const ongoing = await tx.execute(sql`SELECT 1 FROM callcommand_calls WHERE tenant_id=${tenant} AND ${source}=${id} AND status IN ('queued','ringing','in_progress') LIMIT 1`);
    if (ongoing.rows[0]) throw new CallCommandPhase35Error('This configuration is still used by an open call. Wait until the carrier outcome has been reconciled.', 'CALLCOMMAND_ROUTE_OPEN_CALL', 409);
    if (kind==='profile') await tx.execute(sql`UPDATE callcommand_profiles SET status='archived',is_default=FALSE,version=version+1,updated_at=NOW() WHERE tenant_id=${tenant} AND id=${id}`);
    else await tx.execute(sql`UPDATE callcommand_flows SET status='archived',updated_at=NOW() WHERE tenant_id=${tenant} AND id=${id}`);
  });
}
