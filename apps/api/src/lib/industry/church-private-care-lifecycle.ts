import {sql} from 'drizzle-orm';
import type {db} from '../../db.js';
type Executor=Pick<typeof db,'execute'>;

// Call within the preexisting authorized tenant hard-delete transaction, not from a normal care route.
export async function deleteChurchPrivateCareTenantData(executor:Executor,tenantId:string){
 const exists=await executor.execute(sql`SELECT to_regclass('church_private_care.cases') IS NOT NULL AS present`);
 if(exists.rows[0]?.present!==true)return;
 await executor.execute(sql`DELETE FROM church_private_care.consent_events WHERE tenant_id=${tenantId}`);
 await executor.execute(sql`DELETE FROM church_private_care.cases WHERE tenant_id=${tenantId}`);
 await executor.execute(sql`DELETE FROM church_private_care.recipients WHERE tenant_id=${tenantId}`);
 await executor.execute(sql`DELETE FROM church_private_care.policies WHERE tenant_id=${tenantId}`);
}

// A confirmed account privacy purge removes the subject's private body/record and invalidates
// their recipient assignments on other subjects without deleting those other subjects' text.
// Use scopeTenant when called for an authorized tenant-only erasure; normal membership
// removal need not trigger erasure because the live SQL immediately denies access.
export async function deleteChurchPrivateCareUserData(executor:Executor,userId:string,scopeTenant?:string){
 const exists=await executor.execute(sql`SELECT to_regclass('church_private_care.cases') IS NOT NULL AS present`);
 if(exists.rows[0]?.present!==true)return;
 const scoped=scopeTenant??null;
 await executor.execute(sql`DELETE FROM church_private_care.consent_events
  WHERE (${scoped}::text IS NULL OR tenant_id=${scoped}) AND (subject_id=${userId} OR assignee_id=${userId})`);
 await executor.execute(sql`DELETE FROM church_private_care.cases WHERE (${scoped}::text IS NULL OR tenant_id=${scoped}) AND subject_id=${userId}`);
 await executor.execute(sql`UPDATE church_private_care.cases SET version=version+1,assignment_id=NULL,assignment_version=NULL,
   assignment_roster_id=NULL,assignment_request_id=NULL,assignee_id=NULL,assigned_at=NULL,assignment_until=NULL,assignment_active=false
  WHERE (${scoped}::text IS NULL OR tenant_id=${scoped}) AND assignee_id=${userId}`);
 await executor.execute(sql`DELETE FROM church_private_care.recipients WHERE (${scoped}::text IS NULL OR tenant_id=${scoped}) AND recipient_id=${userId}`);
 await executor.execute(sql`UPDATE church_private_care.recipients SET version=version+1,active=false,approved_at=NULL,approved_by=NULL,approved_membership_id=NULL,
  valid_until=NULL,withdrawn_at=coalesce(withdrawn_at,statement_timestamp())
  WHERE (${scoped}::text IS NULL OR tenant_id=${scoped}) AND approved_by=${userId}`);
}
