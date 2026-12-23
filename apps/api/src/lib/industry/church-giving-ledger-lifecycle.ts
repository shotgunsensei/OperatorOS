import {sql} from 'drizzle-orm';
import type {db} from '../../db.js';
type Executor=Pick<typeof db,'execute'>;

/** No default retention period or audit rewrite is inferred. */
export class ChurchGivingRetentionDecisionRequired extends Error{
 readonly code='CHURCH_GIVING_RETENTION_DECISION_REQUIRED';
 constructor(){super('The user has surviving church giving audit links. Resolve the organization retention decision before permanent account deletion.');}
}

/**
 * Call only in the existing, explicitly authorized user hard-delete transaction,
 * after personal tenants are purged but before further account data deletion.
 * Do not call for ordinary member removal, suspend or soft account deletion.
 * Tenant hard-delete cascades its own ledger; any remaining history is owned by
 * another tenant. Preserve that immutable evidence and do not claim erasure
 * until the approved financial audit/identity policy is implemented.
 */
export async function assertChurchGivingHardDeleteRetentionResolved(executor:Executor,userId:string){
 const table=await executor.execute(sql`SELECT to_regclass('church_giving_events') IS NOT NULL AS present`);
 if(table.rows[0]?.present===false)return;
 if(table.rows[0]?.present!==true)throw new Error('Church giving audit presence could not be verified.');
 // Finance grants/revocations take FOR SHARE on the affected user. A FOR
 // UPDATE lock prevents a new target grant event racing this history check.
 const locked=await executor.execute(sql`SELECT id FROM users WHERE id=${userId} FOR UPDATE`);
 if(locked.rows.length!==1)throw new Error('Could not lock the exact user for church giving audit review.');
 const result=await executor.execute(sql`
  SELECT EXISTS(SELECT 1 FROM church_giving_events
   WHERE actor_id=${userId} OR (kind='grant' AND command->>'targetUserId'=${userId})) AS retained
 `);
 if(result.rows[0]?.retained===true)throw new ChurchGivingRetentionDecisionRequired();
 if(result.rows[0]?.retained!==false)throw new Error('Church giving audit retention could not be verified.');
}
