import {sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {uuid} from './property-journal-close-pilot-core.js';
type Executor=Pick<typeof db,'execute'>;

export class PropertyJournalLifecycleHold extends Error{
 readonly code='HOA_JOURNAL_RETENTION_REVIEW_REQUIRED';
 constructor(){super('HOA journal lifecycle requires separate approved retention review. Nothing was removed.');}
}
async function available(executor:Executor){
 // An uninstalled additive pilot is a no-op. Any partial/older installed
 // relation must fail closed rather than allowing an orphaned financial record.
 const namespace=await executor.execute(sql`SELECT to_regnamespace('hoa_journal_close_pilot') IS NOT NULL AS present`);
 if(namespace.rows[0]?.present===false)return false;
 if(namespace.rows[0]?.present!==true)throw new PropertyJournalLifecycleHold();
 const result=await executor.execute(sql`SELECT
  to_regclass('hoa_journal_close_pilot.members') IS NOT NULL AS members,
  to_regclass('hoa_journal_close_pilot.periods') IS NOT NULL AS periods,
  to_regclass('hoa_journal_close_pilot.events') IS NOT NULL AS events,
  to_regclass('hoa_journal_close_pilot.retention_policy') IS NOT NULL AS policy,
  to_regclass('hoa_journal_close_pilot.purge_permits') IS NOT NULL AS purge_permits,
  to_regclass('hoa_journal_close_pilot.unlink_permits') IS NOT NULL AS unlink_permits,
  to_regprocedure('hoa_journal_close_pilot.purge_tenant(text)') IS NOT NULL AS purge,
  to_regprocedure('hoa_journal_close_pilot.unlink_user(text)') IS NOT NULL AS unlink`);
 const row=result.rows[0];
 if(!row)throw new PropertyJournalLifecycleHold();
 const flags=['members','periods','events','policy','purge_permits','unlink_permits','purge','unlink'].map(key=>row[key]);
 if(flags.every(flag=>flag===false))return false;
 if(!flags.every(flag=>flag===true))throw new PropertyJournalLifecycleHold();
 return true;
}
/** ONLY inside the confirmed platform tenant hard-delete transaction.
 * Separately approved journal retention policy and an exact unchanged snapshot
 * are required for any financial-event purge, even by a platform super-admin.
 */
export async function deletePropertyJournalTenantData(executor:Executor,tenantId:string){
 if(!await available(executor))return;
 if(!uuid(tenantId))throw new PropertyJournalLifecycleHold();
 const context=await executor.execute(sql`SELECT current_setting('operatoros.tenant_hard_delete',true)='on' AS allowed`);
 if(context.rows[0]?.allowed!==true)throw new PropertyJournalLifecycleHold();
 await executor.execute(sql`SELECT set_config('operatoros.hoa_journal_purge_target',${tenantId},true)`);
 const result=await executor.execute(sql`SELECT hoa_journal_close_pilot.purge_tenant(${tenantId}::text) AS purged`);
 if(result.rows[0]?.purged!==true)throw new PropertyJournalLifecycleHold();
 // Clear exact target after success. Any failed statement or denied policy
 // throws to the caller's transaction rollback; never swallow a DB error.
 await executor.execute(sql`SELECT set_config('operatoros.hoa_journal_purge_target','',true)`);
}
/** ONLY inside the confirmed, already soft-deleted platform account erasure
 * transaction. This removes direct actor mapping(s), NOT retained event rows.
 * The DB additionally requires an explicit current historical-unlink policy.
 */
export async function deletePropertyJournalUserData(executor:Executor,userId:string){
 if(!await available(executor))return;
 if(!uuid(userId))throw new PropertyJournalLifecycleHold();
 // Do not lock the platform user before waiting on the journal tenant
 // lifecycle locks: a signed append takes tenant then user authority.
 const target=await executor.execute(sql`SELECT 1 FROM users WHERE id=${userId} AND status='deleted' AND deleted_at IS NOT NULL`);
 if(target.rows.length!==1)throw new PropertyJournalLifecycleHold();
 await executor.execute(sql`SELECT set_config('operatoros.hoa_journal_user_erase',${userId},true)`);
 const result=await executor.execute(sql`SELECT hoa_journal_close_pilot.unlink_user(${userId}::text) AS unlinked`);
 if(result.rows[0]?.unlinked!==true)throw new PropertyJournalLifecycleHold();
 // Recheck and lock AFTER all journal gates. If status changed, the caller
 // rolls back the mapping removal with the rest of the hard-delete transaction.
 const current=await executor.execute(sql`SELECT 1 FROM users WHERE id=${userId} AND status='deleted' AND deleted_at IS NOT NULL FOR UPDATE`);
 if(current.rows.length!==1)throw new PropertyJournalLifecycleHold();
 await executor.execute(sql`SELECT set_config('operatoros.hoa_journal_user_erase','',true)`);
}
