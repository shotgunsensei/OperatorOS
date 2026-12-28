import { createCipheriv,createDecipheriv,createHmac,randomBytes,randomUUID,timingSafeEqual } from 'node:crypto';
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import { churchCareAudience } from './church-care-audience.js';

type Scope = { tenantId: string; caseId: string };
type Key = { value: Buffer; version: string };
type Keyring = { current: Key; read: ReadonlyMap<string,Key> };
const validKeyVersion=(version:string)=>/^[-\w.]{1,60}$/.test(version);
function decodeCareKey(encoded:string):Buffer|null {
 if(/^[a-f0-9]{64}$/i.test(encoded))return Buffer.from(encoded,'hex');
 // Buffer's permissive base64 decoder accepts junk and mixed alphabets. A
 // dedicated key must be exactly 32 bytes and canonically encoded.
 if(!/^[A-Za-z0-9+/]{43}=?$/.test(encoded)&&!/^[A-Za-z0-9_-]{43}=?$/.test(encoded))return null;
 const value=Buffer.from(encoded,'base64');
 if(value.length!==32)return null;
 const unpadded=encoded.replace(/=$/,'');
 return unpadded===value.toString('base64').replace(/=$/,'')||unpadded===value.toString('base64url')?value:null;
}
// Current write key remains the existing dedicated pair. Optional historical
// read keys are explicit [version,key] tuples, never used for new encryption.
// An invalid or ambiguous configuration makes the entire pilot unavailable.
// Never log, expose, or fall back to shared/application secrets.
export function churchCareKeyring(env:Record<string,string|undefined>=process.env):Keyring|null {
 const encoded=env.CHURCH_CARE_ENCRYPTION_KEY?.trim();
 const version=env.CHURCH_CARE_ENCRYPTION_KEY_VERSION?.trim();
 if(!encoded||!version||!validKeyVersion(version))return null;
 const value=decodeCareKey(encoded);
 if(!value)return null;
 const current={value,version},read=new Map<string,Key>([[version,current]]);
 const previous=env.CHURCH_CARE_PREVIOUS_READ_KEYS;
 if(previous!==undefined){
  if(previous.length>8192)return null;
  let entries:unknown;
  try{entries=JSON.parse(previous);}catch{return null;}
  if(!Array.isArray(entries)||entries.length>16)return null;
  for(const entry of entries){
   if(!Array.isArray(entry)||entry.length!==2||typeof entry[0]!=='string'||typeof entry[1]!=='string'||
      !validKeyVersion(entry[0])||read.has(entry[0]))return null;
   const historical=decodeCareKey(entry[1]);
   if(!historical||[...read.values()].some(k=>timingSafeEqual(k.value,historical)))return null;
   read.set(entry[0],{version:entry[0],value:historical});
  }
 }
 return {current,read};
}
const aad=(tenant:string,caseId:string,subject:string,version:string)=>Buffer.from(JSON.stringify(['church-private-care-v1',tenant,caseId,subject,version]));
export function sealChurchCare(text:string,tenant:string,caseId:string,subject:string,key:Key){
 const iv=randomBytes(12);const cipher=createCipheriv('aes-256-gcm',key.value,iv);const binding=aad(tenant,caseId,subject,key.version);cipher.setAAD(binding);
 const ciphertext=Buffer.concat([cipher.update(text,'utf8'),cipher.final()]);
 return {ciphertext,iv,tag:cipher.getAuthTag(),digest:createHmac('sha256',key.value).update(binding).update('\0').update(text).digest(),keyVersion:key.version};
}
export function unsealChurchCare(sealed:{ciphertext:Buffer;iv:Buffer;tag:Buffer;key_version:string},tenant:string,caseId:string,subject:string,key:Key){
 if(sealed.key_version!==key.version)throw Error('Unavailable care key version');
 const decipher=createDecipheriv('aes-256-gcm',key.value,sealed.iv);decipher.setAAD(aad(tenant,caseId,subject,key.version));decipher.setAuthTag(sealed.tag);
 return Buffer.concat([decipher.update(sealed.ciphertext),decipher.final()]).toString('utf8');
}
const safeCareText=(value:unknown):value is string=>typeof value==='string'&&value.trim()===value&&value.length>0&&value.length<=2000&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
// Internal-only: derive these fields from a verified, current membership,
// never from a request body or an elevated platform role.
type Actor = Parameters<typeof churchCareAudience>[1];
type Audience = ReturnType<typeof churchCareAudience>;
type Action = 'grant' | 'revoke';
type ConsentRequest = {
  caseVersion: number;
  assignmentId: string;
  assignmentVersion: number;
  expectedAssigneeId: string;
  requestId: string;
  action: Action;
};
type Decision = { requestId: string; action: Action; recordedAt: string; expiresAt: string };
type CaseRow = {
  subject_id: string; version: number; status: 'open' | 'withdrawn' | 'closed';
  retention_until: Date; assignment_id: string | null; assignment_version: number | null;
  assignment_roster_id: string | null;
  assignee_id: string | null; assigned_at: Date | null; assignment_until: Date | null; assignment_active: boolean;
};
type EventRow = {
  request_id: string; action: Action; recorded_at: Date; expires_at: Date;
  assignee_id: string; subject_id: string;
};
type Snapshot = CaseRow & { observed_at: Date; assignment_eligible: boolean; decision: {
  action: Action; subject_id: string; assignee_id: string; recorded_ms: number; expires_ms: number;
} | null };
type PreviewRow = {
  version: number; assignment_id: string; assignment_version: number; assignee_id: string;
  recipient_name: string | null; expires_at: Date; action: Action | null; recipient_available:boolean;
};
type RosterRow = {
  version: number; roster_id: string | null; recipient_id: string | null; recipient_name: string | null;
  available_until: Date | null;
};
type AssignmentRequest = { caseVersion: number; rosterId: string; expectedAssigneeId: string; requestId: string };
type AssignmentRow = {
  assignment_id: string; assignment_version: number; assignee_id: string;
  assigned_at: Date; assignment_until: Date;
};
type Query = Pick<PoolClient, 'query'>;
const id = (value: unknown) => typeof value === 'string' && /^[\w-]{1,80}$/.test(value);
const revision = (value: number) => Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647;
const validIdentity = (tenantId: string, actor: Actor) => actor.active === true &&
  tenantId === actor.tenantId && [tenantId, actor.actorId].every(id);
const allowedActor = (scope: Scope, actor: Actor) => validIdentity(scope.tenantId, actor) && id(scope.caseId);
const row = async <T extends QueryResultRow>(db: Query, sql: string, values: unknown[]) =>
  (await db.query<T>(sql, values)).rows[0];

const activeRosterWhere = `r.active AND r.withdrawn_at IS NULL AND r.approved_at IS NOT NULL AND r.valid_until>statement_timestamp()
  AND u.status='active' AND u.deleted_at IS NULL AND m.role IN ('owner','admin','member') AND r.approved_membership_id=m.id::text`;
const rosterJoins = `JOIN public.users u ON u.id::text=r.recipient_id
  JOIN public.tenant_users m ON m.user_id=u.id AND m.tenant_id::text=r.tenant_id`;
const assignedRosterWhere = `r.tenant_id=c.tenant_id AND r.id=c.assignment_roster_id AND r.recipient_id=c.assignee_id`;
const assignedRosterActive = `(c.assignment_roster_id IS NOT NULL AND EXISTS (
  SELECT 1 FROM church_private_care.recipients r ${rosterJoins} WHERE ${assignedRosterWhere} AND ${activeRosterWhere}
))`;
const safeDisplayName = (name: string) => {
  const value = name.trim();
  return value && value.length <= 100 && !/[@\p{Cc}\p{Cf}]/u.test(value) ? value : null;
};
const currentEventWhere = `e.tenant_id=c.tenant_id AND e.case_id=c.id AND e.case_version=c.version
  AND e.assignment_id=c.assignment_id AND e.assignment_version=c.assignment_version`;

type CarePolicy={retention_hours:number;roster_hours:number;purge_expired_content:boolean};
export async function churchCarePolicy(db:Query,tenantId:string){
 return row<CarePolicy>(db,`SELECT retention_hours,roster_hours,purge_expired_content FROM church_private_care.policies WHERE tenant_id=$1 AND enabled`,[tenantId]);
}
// Exactly one immutable request body, sealed to its tenant, case and signed subject.
export async function openChurchCareIntake(db:Query,tenantId:string,actor:Actor,requestId:string,content:string,keys:Keyring){
 const key=keys.current;
 if(!validIdentity(tenantId,actor)||!id(requestId)||!safeCareText(content))return null;
 type IntakeRow={id:string;created_at:Date;retention_until:Date;content_digest:Buffer;key_version:string};
 const caseId=randomUUID(),sealed=sealChurchCare(content,tenantId,caseId,actor.actorId,key);
 const ids=[tenantId,actor.actorId,requestId];
 const added=await row<IntakeRow>(db,`INSERT INTO church_private_care.cases
  (tenant_id,subject_id,subject_membership_id,intake_request_id,id,version,created_at,retention_until,assignment_active,
   ciphertext,iv,tag,content_digest,key_version)
  SELECT $1,$2,m.id::text,$3,$4,1,statement_timestamp(),statement_timestamp()+p.retention_hours*interval '1 hour',false,$5,$6,$7,$8,$9
  FROM church_private_care.policies p JOIN public.tenant_users m ON m.tenant_id::text=p.tenant_id AND m.user_id::text=$2
  JOIN public.users u ON u.id=m.user_id WHERE p.tenant_id=$1 AND p.enabled AND u.status='active' AND u.deleted_at IS NULL AND m.role IN ('owner','admin','member')
  ON CONFLICT (tenant_id,subject_id,intake_request_id) DO NOTHING RETURNING id,created_at,retention_until,content_digest,key_version`,
  [...ids,caseId,sealed.ciphertext,sealed.iv,sealed.tag,sealed.digest,key.version]);
 const saved=added??await row<IntakeRow>(db,`SELECT id,created_at,retention_until,content_digest,key_version FROM church_private_care.cases
   WHERE tenant_id=$1 AND subject_id=$2 AND intake_request_id=$3 AND status='open' AND retention_until>statement_timestamp()
    AND ciphertext IS NOT NULL AND EXISTS(SELECT 1 FROM church_private_care.policies p WHERE p.tenant_id=$1 AND p.enabled)
    AND EXISTS(SELECT 1 FROM public.tenant_users m WHERE m.tenant_id::text=$1 AND m.user_id::text=$2 AND m.id::text=subject_membership_id AND m.role IN ('owner','admin','member'))`,ids);
 if(!saved||!Buffer.isBuffer(saved.content_digest))return null;
 const receiptKey=keys.read.get(saved.key_version);
 if(!receiptKey)return null;
 const attempted=sealChurchCare(content,tenantId,saved.id,actor.actorId,receiptKey).digest;
 if(attempted.length!==saved.content_digest.length||!timingSafeEqual(attempted,saved.content_digest))return null;
 return {created:!!added,receipt:{caseId:saved.id,requestId,openedAt:saved.created_at.toISOString(),retentionUntil:saved.retention_until.toISOString()}};
}
export async function churchCareRecipientOptions(db: Query, scope: Scope, actor: Actor) {
  if (!allowedActor(scope, actor)) return null;
  const { rows } = await db.query<RosterRow>(`SELECT c.version,o.*
    FROM church_private_care.cases c
    LEFT JOIN LATERAL (
      SELECT r.id AS roster_id,r.recipient_id,u.name AS recipient_name,
        least(r.valid_until,c.retention_until) AS available_until
      FROM church_private_care.recipients r ${rosterJoins}
      WHERE r.tenant_id=c.tenant_id AND r.recipient_id<>c.subject_id AND ${activeRosterWhere}
      ORDER BY u.name,r.id LIMIT 30
    ) o ON true
    WHERE c.tenant_id=$1 AND c.id=$2 AND c.subject_id=$3 AND EXISTS(SELECT 1 FROM public.tenant_users sm JOIN public.users su ON su.id=sm.user_id WHERE sm.id::text=c.subject_membership_id AND sm.tenant_id::text=c.tenant_id AND sm.user_id::text=c.subject_id AND sm.role IN ('owner','admin','member') AND su.status='active' AND su.deleted_at IS NULL) AND c.status='open'
      AND c.assignment_id IS NULL AND c.retention_until>statement_timestamp() AND EXISTS(SELECT 1 FROM church_private_care.policies p WHERE p.tenant_id=c.tenant_id AND p.enabled)`,
    [scope.tenantId, scope.caseId, actor.actorId]);
  if (!rows.length) return null;
  return rows.flatMap(row => {
    const displayName = row.recipient_name && safeDisplayName(row.recipient_name);
    return row.roster_id && row.recipient_id && displayName && row.available_until ? [{
      rosterId: row.roster_id, recipientId: row.recipient_id, displayName,
      caseVersion: row.version, availableUntil: row.available_until.toISOString(),
    }] : [];
  });
}

// Assign one reviewed recipient without granting access. The row predicate
// prevents a second appointment even when requests race on different recipients.
export async function selectChurchCareRecipient(db: Query, scope: Scope, actor: Actor, input: AssignmentRequest) {
  if (!allowedActor(scope, actor) || !revision(input.caseVersion) ||
    ![input.rosterId, input.expectedAssigneeId, input.requestId].every(id)) return null;
  const key = [scope.tenantId, scope.caseId, actor.actorId, input.caseVersion,
    input.rosterId, input.expectedAssigneeId, input.requestId];
  const selected = await row<AssignmentRow>(db, `UPDATE church_private_care.cases c SET
      assignment_id=$8,assignment_version=1,assignment_roster_id=r.id,assignment_request_id=$7,
      assignee_id=r.recipient_id,assigned_at=statement_timestamp(),
      assignment_until=least(c.retention_until,r.valid_until),assignment_active=true
    FROM church_private_care.recipients r ${rosterJoins}
    WHERE c.tenant_id=$1 AND c.id=$2 AND c.subject_id=$3 AND EXISTS(SELECT 1 FROM public.tenant_users sm JOIN public.users su ON su.id=sm.user_id WHERE sm.id::text=c.subject_membership_id AND sm.tenant_id::text=c.tenant_id AND sm.user_id::text=c.subject_id AND sm.role IN ('owner','admin','member') AND su.status='active' AND su.deleted_at IS NULL) AND c.version=$4
      AND c.status='open' AND c.assignment_id IS NULL AND c.retention_until>statement_timestamp() AND EXISTS(SELECT 1 FROM church_private_care.policies p WHERE p.tenant_id=c.tenant_id AND p.enabled)
      AND r.tenant_id=c.tenant_id AND r.id=$5 AND r.recipient_id=$6 AND r.recipient_id<>c.subject_id
      AND ${activeRosterWhere} AND char_length(trim(u.name)) BETWEEN 1 AND 100 AND u.name !~ '[@[:cntrl:]]'
    RETURNING c.assignment_id,c.assignment_version,c.assignee_id,c.assigned_at,c.assignment_until`, [...key, randomUUID()]);
  const saved = selected ?? await row<AssignmentRow>(db, `SELECT assignment_id,assignment_version,assignee_id,
      assigned_at,assignment_until FROM church_private_care.cases c
    WHERE c.tenant_id=$1 AND c.id=$2 AND c.subject_id=$3 AND c.version=$4
      AND c.assignment_roster_id=$5 AND c.assignee_id=$6 AND c.assignment_request_id=$7
      AND c.status='open' AND c.assignment_active AND c.assignment_until>statement_timestamp()
      AND c.retention_until>statement_timestamp() AND EXISTS(SELECT 1 FROM church_private_care.policies p WHERE p.tenant_id=c.tenant_id AND p.enabled) AND ${assignedRosterActive}`, key);
  if (!saved) return null;
  return { created: !!selected, receipt: {
    requestId: input.requestId, assignmentId: saved.assignment_id, assignmentVersion: saved.assignment_version,
    recipientId: saved.assignee_id, selectedAt: saved.assigned_at.toISOString(), expiresAt: saved.assignment_until.toISOString(),
  } };
}

// Deliberately unregistered pilot storage. Read authority, never content.
export async function churchCareAccess(db: Query, scope: Scope, actor: Actor): Promise<Audience> {
  if (!allowedActor(scope, actor)) return 'withhold';
  const state = await row<Snapshot>(db, `SELECT c.*, clock_timestamp() observed_at, d.decision, ${assignedRosterActive} AS assignment_eligible
    FROM church_private_care.cases c
    LEFT JOIN LATERAL (
      SELECT json_build_object('action',e.action,'subject_id',e.subject_id,'assignee_id',e.assignee_id,
        'recorded_ms',floor(extract(epoch from e.recorded_at)*1000),
        'expires_ms',floor(extract(epoch from e.expires_at)*1000)) AS decision
      FROM church_private_care.consent_events e WHERE ${currentEventWhere} ORDER BY e.ordinal DESC LIMIT 1
    ) d ON true
    WHERE c.tenant_id=$1 AND c.id=$2 AND EXISTS(SELECT 1 FROM church_private_care.policies p WHERE p.tenant_id=c.tenant_id AND p.enabled)`, [scope.tenantId, scope.caseId]);
  if (!state) return 'withhold';
  const assignment = state.assignment_id && state.assignment_version && state.assignee_id &&
    state.assigned_at && state.assignment_until ? {
      ...scope, caseVersion: state.version, assignmentId: state.assignment_id,
      assignmentVersion: state.assignment_version, assigneeId: state.assignee_id,
      assignedAt: state.assigned_at.getTime(), expiresAt: state.assignment_until.getTime(),
    } : null;
  const decision = state.decision;
  return churchCareAudience({
    ...scope, subjectId: state.subject_id, version: state.version, status: state.status,
    retentionUntil: state.retention_until.getTime(),
  }, actor, {
    assignments: assignment ? [{ ...assignment, role: 'care_assignee',
      status: state.assignment_active && state.assignment_eligible ? 'active' : 'revoked' }] : [],
    permissions: assignment && decision ? [{ ...assignment, assigneeId: decision.assignee_id, subjectId: decision.subject_id,
      consentedBy: decision.subject_id, purpose: 'assigned_care_followup',
      status: decision.action === 'grant' ? 'granted' : 'revoked',
      recordedAt: decision.recorded_ms, expiresAt: decision.expires_ms }] : [],
  }, state.observed_at.getTime());
}

// A subject must review one current, identifiable person before granting.
export async function churchCareConsentPreview(db: Query, scope: Scope, actor: Actor) {
  if (!allowedActor(scope, actor)) return null;
  const preview = await row<PreviewRow>(db, `SELECT c.version, c.assignment_id, c.assignment_version, c.assignee_id,
      recipient.name AS recipient_name, ${assignedRosterActive} AS recipient_available, least(c.retention_until,c.assignment_until,
        coalesce(d.expires_at,c.assignment_until)) AS expires_at, d.action
    FROM church_private_care.cases c
    LEFT JOIN public.users recipient ON recipient.id::text=c.assignee_id
      AND recipient.status='active' AND recipient.deleted_at IS NULL
    LEFT JOIN LATERAL (
      SELECT e.action,e.expires_at,e.recorded_at,e.subject_id,e.assignee_id
      FROM church_private_care.consent_events e WHERE ${currentEventWhere} ORDER BY e.ordinal DESC LIMIT 1
    ) d ON true
    WHERE c.tenant_id=$1 AND c.id=$2 AND c.subject_id=$3 AND EXISTS(SELECT 1 FROM public.tenant_users sm JOIN public.users su ON su.id=sm.user_id WHERE sm.id::text=c.subject_membership_id AND sm.tenant_id::text=c.tenant_id AND sm.user_id::text=c.subject_id AND sm.role IN ('owner','admin','member') AND su.status='active' AND su.deleted_at IS NULL) AND c.status='open' AND c.assignment_active
      AND c.assigned_at<=statement_timestamp() AND (${assignedRosterActive} OR d.action IN ('grant','revoke'))
      AND EXISTS(SELECT 1 FROM church_private_care.policies p WHERE p.tenant_id=c.tenant_id AND p.enabled)
      AND least(c.retention_until,c.assignment_until,coalesce(d.expires_at,c.assignment_until))>statement_timestamp()
      AND (d.action IS NULL OR (d.subject_id=c.subject_id AND d.assignee_id=c.assignee_id
        AND d.recorded_at>=c.assigned_at AND d.recorded_at<=statement_timestamp()))`,
    [scope.tenantId, scope.caseId, actor.actorId]);
  if (!preview) return null;
  const recipientDisplayName = preview.recipient_name ? safeDisplayName(preview.recipient_name) : null;
  if (!recipientDisplayName && preview.recipient_available) return null;
  return {
    caseVersion: preview.version,
    assignmentId: preview.assignment_id,
    assignmentVersion: preview.assignment_version,
    expectedAssigneeId: preview.assignee_id,
    recipientDisplayName:recipientDisplayName??'Previously selected recipient',
    recipientAvailable:preview.recipient_available,
    expiresAt: preview.expires_at.toISOString(),
    state: preview.action === 'grant' ? 'shared' as const :
      preview.action === 'revoke' ? 'revoked' as const : 'not-shared' as const,
  };
}

// Caller authorizes the signed tenant actor; the locked record authorizes the
// exact subject, current assignment and single immutable grant/revoke pair.
export async function recordChurchCareConsent(
  pool: Pick<Pool, 'connect'>, scope: Scope, actor: Actor, request: ConsentRequest,
): Promise<Decision | null> {
  if (!allowedActor(scope, actor) || !id(request.requestId) || !id(request.assignmentId) ||
    !id(request.expectedAssigneeId) || !revision(request.caseVersion) || !revision(request.assignmentVersion) ||
    (request.action !== 'grant' && request.action !== 'revoke')) return null;
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    const saved = await recordLocked(client, scope, actor, request);
    await client.query('COMMIT');
    return saved ? { requestId: saved.request_id, action: saved.action,
      recordedAt: saved.recorded_at.toISOString(), expiresAt: saved.expires_at.toISOString() } : null;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { discard = true; }
    throw error;
  } finally {
    client.release(discard);
  }
}

async function recordLocked(db: Query, scope: Scope, actor: Actor, request: ConsentRequest) {
  const key = [scope.tenantId, scope.caseId];
  const state = await row<CaseRow>(db, `SELECT * FROM church_private_care.cases c
    WHERE tenant_id=$1 AND id=$2 AND subject_id=$3 AND EXISTS(SELECT 1 FROM public.tenant_users sm JOIN public.users su ON su.id=sm.user_id WHERE sm.id::text=c.subject_membership_id AND sm.tenant_id::text=c.tenant_id AND sm.user_id::text=c.subject_id AND sm.role IN ('owner','admin','member') AND su.status='active' AND su.deleted_at IS NULL) AND EXISTS(SELECT 1 FROM church_private_care.policies p WHERE p.tenant_id=$1 AND p.enabled) FOR UPDATE`, [...key, actor.actorId]);
  if (!state || state.status !== 'open' || !state.assignment_active || state.version !== request.caseVersion ||
    state.assignment_id !== request.assignmentId || state.assignment_version !== request.assignmentVersion ||
    state.assignee_id !== request.expectedAssigneeId || !state.assigned_at || !state.assignment_until) return null;

  // A cancelled roster offer immediately withholds staff reads and new
  // grants. The subject can still sign an explicit revocation.
  if (request.action === 'grant' && (!state.assignment_roster_id || !await row(db, `SELECT 1
    FROM church_private_care.recipients r ${rosterJoins} WHERE r.tenant_id=$1 AND r.id=$2
      AND r.recipient_id=$3 AND ${activeRosterWhere} FOR SHARE OF r,u,m`,
    [scope.tenantId, state.assignment_roster_id, state.assignee_id]))) return null;
  const now = (await row<{ at: Date }>(db, 'SELECT clock_timestamp() AS at', []))?.at;
  const expiresAt = new Date(Math.min(state.retention_until.getTime(), state.assignment_until.getTime()));
  if (!now || now < state.assigned_at || now >= expiresAt) return null;
  const exact = [...key, state.version, state.assignment_id, state.assignment_version];
  const prior = await row<EventRow>(db, `SELECT request_id, action, recorded_at, expires_at, assignee_id, subject_id
    FROM church_private_care.consent_events WHERE tenant_id=$1 AND case_id=$2 AND case_version=$3
      AND assignment_id=$4 AND assignment_version=$5 ORDER BY ordinal DESC LIMIT 1`, exact);
  if (prior && (prior.subject_id !== state.subject_id || prior.assignee_id !== state.assignee_id)) return null;
  if (prior?.request_id === request.requestId) {
    return prior.action === request.action && now < prior.expires_at ? prior : null;
  }
  if (request.action === 'grant' ? !!prior : prior?.action !== 'grant') return null;
  return row<EventRow>(db, `INSERT INTO church_private_care.consent_events
    (tenant_id,case_id,case_version,assignment_id,assignment_version,assignee_id,subject_id,request_id,action,recorded_at,expires_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
    ON CONFLICT (tenant_id,case_id,request_id) DO NOTHING
    RETURNING request_id,action,recorded_at,expires_at,assignee_id,subject_id`,
    [...exact, state.assignee_id, state.subject_id, request.requestId, request.action, now, expiresAt]);
}

const visibleCareWhere=`c.status='open' AND c.retention_until>statement_timestamp() AND c.ciphertext IS NOT NULL
 AND EXISTS (SELECT 1 FROM public.users u JOIN public.tenant_users m ON m.user_id=u.id AND m.tenant_id::text=c.tenant_id
  WHERE u.id::text=c.subject_id AND m.id::text=c.subject_membership_id AND u.status='active' AND u.deleted_at IS NULL AND m.role IN ('owner','admin','member'))
 AND EXISTS (SELECT 1 FROM church_private_care.policies p WHERE p.tenant_id=c.tenant_id AND p.enabled)
 AND (c.subject_id=$2 OR (c.assignee_id=$2 AND c.assignment_active AND c.assignment_until>statement_timestamp()
   AND c.assigned_at<=statement_timestamp() AND ${assignedRosterActive}
   AND EXISTS (SELECT 1 FROM LATERAL (
      SELECT e.action,e.subject_id,e.assignee_id,e.recorded_at,e.expires_at
      FROM church_private_care.consent_events e WHERE ${currentEventWhere} ORDER BY e.ordinal DESC LIMIT 1
     ) d WHERE d.action='grant' AND d.subject_id=c.subject_id AND d.assignee_id=c.assignee_id 
      AND d.recorded_at>=c.assigned_at AND d.recorded_at<=statement_timestamp() AND d.expires_at>statement_timestamp())))`;
type ListCase={id:string;subject_id:string;version:number;created_at:Date;retention_until:Date};
const summary=(c:ListCase,actor:Actor)=>({caseId:c.id,access:c.subject_id===actor.actorId?'subject' as const:'assigned-care' as const,
 caseVersion:c.version,openedAt:c.created_at.toISOString(),retentionUntil:c.retention_until.toISOString()});
export async function listChurchCare(db:Query,tenantId:string,actor:Actor){
 if(!validIdentity(tenantId,actor))return null;
 const {rows}=await db.query<ListCase>(`SELECT c.id,c.subject_id,c.version,c.created_at,CASE WHEN c.subject_id=$2 THEN c.retention_until ELSE least(c.retention_until,c.assignment_until) END retention_until
  FROM church_private_care.cases c WHERE c.tenant_id=$1 AND ${visibleCareWhere} 
  ORDER BY c.created_at DESC,c.id LIMIT 101`,[tenantId,actor.actorId]);
 return {cases:rows.slice(0,100).map(c=>summary(c,actor)),truncated:rows.length>100};
}
export async function readChurchCare(db:Query,scope:Scope,actor:Actor,keys:Keyring){
 if(!allowedActor(scope,actor))return null;
 type ContentRow=ListCase&{ciphertext:Buffer;iv:Buffer;tag:Buffer;key_version:string};
 const found=await row<ContentRow>(db,`SELECT c.id,c.subject_id,c.version,c.created_at,CASE WHEN c.subject_id=$2 THEN c.retention_until ELSE least(c.retention_until,c.assignment_until) END retention_until,c.ciphertext,c.iv,c.tag,c.key_version
 FROM church_private_care.cases c WHERE c.tenant_id=$1 AND c.id=$3 AND ${visibleCareWhere}`,
 [scope.tenantId,actor.actorId,scope.caseId]);
 if(!found)return null;
 const key=keys.read.get(found.key_version);
 return key?{...summary(found,actor),content:unsealChurchCare(found,scope.tenantId,scope.caseId,found.subject_id,key)}:null;
}
// Read-only metadata projection. An unrelated manager never receives request
// rows; only an exact current subject membership or a currently consented
// recipient can review one. Historical/withdrawn rows are subject-only.
const exactReviewSubject=`c.subject_id=$2 AND EXISTS (
 SELECT 1 FROM public.users u JOIN public.tenant_users m ON m.user_id=u.id AND m.tenant_id::text=c.tenant_id
 WHERE u.id::text=c.subject_id AND m.id::text=c.subject_membership_id AND u.status='active'
 AND u.deleted_at IS NULL AND m.role IN ('owner','admin','member'))`;
type CareReviewRow={id:string;version:number;subject_id:string;status:string;created_at:Date;retention_until:Date;
 observed_at:Date;stored:boolean;withdrawn_at:Date|null;withdrawal_request_id:string|null;purged_at:Date|null;
 assignment_id:string|null;assignment_until:Date|null;assignment_active:boolean;assignment_eligible:boolean;
 assigned_at:Date|null;assignee_id:string|null;action:'grant'|'revoke'|null;
 decision_subject:string|null;decision_recipient:string|null;recorded_at:Date|null;expires_at:Date|null};
function projectCareReview(c:CareReviewRow,actor:Actor){
 const now=c.observed_at.getTime(),subject=c.subject_id===actor.actorId,expires=c.retention_until.getTime();
 const state=c.status==='withdrawn'&&!c.stored&&c.withdrawn_at&&c.withdrawal_request_id?'withdrawn' as const:
  c.status==='closed'&&!c.stored&&c.purged_at?'purged' as const:
  c.status==='open'&&expires<=now?'expired' as const:
  c.status==='open'&&c.stored?'open' as const:'closed' as const;
 const cutoff=c.assignment_until?Math.min(expires,c.assignment_until.getTime(),c.expires_at?.getTime()??Infinity):null;
 const validDecision=!c.action||!!c.recorded_at&&!!c.assigned_at&&c.decision_subject===c.subject_id&&c.decision_recipient===c.assignee_id&&
  c.recorded_at>=c.assigned_at&&c.recorded_at.getTime()<=now;
 const consent=state!=='open'?'inactive' as const:!c.assignment_id?'not-selected' as const:
  !validDecision||cutoff===null||!c.assigned_at||c.assigned_at.getTime()>now?'unconfirmed' as const:
  c.action==='revoke'?'revoked' as const:cutoff<=now?'expired' as const:
  !c.assignment_active||!c.assignment_eligible?'recipient-unavailable' as const:
  c.action==='grant'?'shared' as const:'not-shared' as const;
 return {caseId:c.id,caseVersion:c.version,access:subject?'subject' as const:'assigned-care' as const,
  openedAt:c.created_at.toISOString(),retentionUntil:new Date(subject?expires:cutoff??expires).toISOString(),
  checkedAt:c.observed_at.toISOString(),state,consent,consentUntil:state==='open'&&cutoff!==null?new Date(cutoff).toISOString():null,
  storedEncryptedText:c.stored,withdrawalReceipt:subject&&state==='withdrawn'&&c.withdrawn_at&&c.withdrawal_request_id?
   {caseId:c.id,caseVersion:c.version,requestId:c.withdrawal_request_id,withdrawnAt:c.withdrawn_at.toISOString()}:null,
  purgedAt:subject&&state==='purged'&&c.purged_at?c.purged_at.toISOString():null};
}
export async function reviewChurchCare(db:Query,tenantId:string,actor:Actor,caseId?:string){
 if(!validIdentity(tenantId,actor)||caseId!==undefined&&!id(caseId))return null;
 const {rows}=await db.query<CareReviewRow>(`SELECT c.id,c.version,c.subject_id,c.status,c.created_at,c.retention_until,
  statement_timestamp() AS observed_at,c.ciphertext IS NOT NULL AS stored,c.withdrawn_at,c.withdrawal_request_id,c.purged_at,
  c.assignment_id,c.assignment_until,c.assignment_active,${assignedRosterActive} AS assignment_eligible,c.assigned_at,c.assignee_id,
  d.action,d.subject_id AS decision_subject,d.assignee_id AS decision_recipient,d.recorded_at,d.expires_at
 FROM church_private_care.cases c LEFT JOIN LATERAL (
  SELECT e.action,e.subject_id,e.assignee_id,e.recorded_at,e.expires_at FROM church_private_care.consent_events e
  WHERE ${currentEventWhere} ORDER BY e.ordinal DESC LIMIT 1
 ) d ON true WHERE c.tenant_id=$1 AND ($3::text IS NULL OR c.id=$3)
 AND EXISTS(SELECT 1 FROM church_private_care.policies p WHERE p.tenant_id=c.tenant_id AND p.enabled)
 AND ((${exactReviewSubject}) OR (c.subject_id<>$2 AND ${visibleCareWhere}))
 ORDER BY c.created_at DESC,c.id LIMIT 101`,[tenantId,actor.actorId,caseId??null]);
 const records=rows.slice(0,100).map(c=>projectCareReview(c,actor)).filter(c=>c.access==='subject'||c.state==='open'&&c.consent==='shared');
 if(caseId!==undefined)return records.length===1?{records,truncated:false}:null;
 return {records,truncated:rows.length>100};
}
// Exact subject withdrawal removes encrypted text from the operational record; prior consent metadata is retained to audit.
export async function withdrawChurchCare(db:Query,scope:Scope,actor:Actor,caseVersion:number,requestId:string){
 if(!allowedActor(scope,actor)||!revision(caseVersion)||!id(requestId))return null;
 type Withdrawal={id:string;withdrawn_at:Date};
 const saved=await row<Withdrawal>(db,`UPDATE church_private_care.cases c SET status='withdrawn',assignment_active=false,
 ciphertext=NULL,iv=NULL,tag=NULL,content_digest=NULL,key_version=NULL,withdrawn_at=statement_timestamp(),withdrawal_request_id=$5
 WHERE c.tenant_id=$1 AND c.id=$2 AND c.subject_id=$3 AND c.version=$4 AND c.status='open' AND c.retention_until>statement_timestamp()
 AND (${exactReviewSubject.replaceAll('$2','$3')})
 AND EXISTS(SELECT 1 FROM church_private_care.policies p WHERE p.tenant_id=$1 AND p.enabled)
 RETURNING id,withdrawn_at`,[scope.tenantId,scope.caseId,actor.actorId,caseVersion,requestId]);
 const prior=saved??await row<Withdrawal>(db,`SELECT id,withdrawn_at FROM church_private_care.cases c
 WHERE c.tenant_id=$1 AND c.id=$2 AND c.subject_id=$3 AND c.version=$4 AND c.status='withdrawn' AND c.withdrawal_request_id=$5
 AND (${exactReviewSubject.replaceAll('$2','$3')})
 AND EXISTS(SELECT 1 FROM church_private_care.policies p WHERE p.tenant_id=$1 AND p.enabled)`,
 [scope.tenantId,scope.caseId,actor.actorId,caseVersion,requestId]);
 return prior?{caseId:prior.id,requestId,withdrawnAt:prior.withdrawn_at.toISOString()}:null;
}
// The authenticated subject volunteers; manager approval never creates private-case access. Revocation is terminal for this roster ID.
export async function selfCareRoster(db:Query,tenantId:string,actor:Actor){
 if(!validIdentity(tenantId,actor))return null;
 type R={id:string;version:number;active:boolean;valid_until:Date|null};
 const found=await row<R>(db,`SELECT id,version,active,valid_until FROM church_private_care.recipients
 WHERE tenant_id=$1 AND recipient_id=$2 AND withdrawn_at IS NULL ORDER BY volunteered_at DESC LIMIT 1`,[tenantId,actor.actorId]);
 return found?{rosterId:found.id,version:found.version,state:found.active?'approved':'pending',validUntil:found.valid_until?.toISOString()??null}:null;
}
export async function volunteerCareRoster(db:Query,tenantId:string,actor:Actor,requestId:string){
 if(!validIdentity(tenantId,actor)||!id(requestId))return null;
 const inserted=await row<{id:string}>(db,`INSERT INTO church_private_care.recipients(tenant_id,id,recipient_id,request_id)
 SELECT $1,$4,$2,$3 FROM church_private_care.policies p WHERE p.tenant_id=$1 AND p.enabled
 ON CONFLICT DO NOTHING RETURNING id`,[tenantId,actor.actorId,requestId,randomUUID()]);
 const current=await selfCareRoster(db,tenantId,actor);
 const exact=await row(db,`SELECT 1 FROM church_private_care.recipients WHERE tenant_id=$1 AND recipient_id=$2 AND request_id=$3
 AND withdrawn_at IS NULL`,[tenantId,actor.actorId,requestId]);
 return (inserted||exact)&&current?{...current,requestId}:null;
}
export async function listCareRoster(db:Query,tenantId:string){
 type R={id:string;recipient_id:string;name:string;version:number;active:boolean;valid_until:Date|null};
 const {rows}=await db.query<R>(`SELECT r.id,r.recipient_id,u.name,r.version,r.active,r.valid_until
 FROM church_private_care.recipients r ${rosterJoins} WHERE r.tenant_id=$1 AND r.withdrawn_at IS NULL
 AND u.status='active' AND u.deleted_at IS NULL AND m.role IN ('owner','admin','member')
 ORDER BY u.name,r.id LIMIT 100`,[tenantId]);
 return rows.flatMap(r=>{const name=safeDisplayName(r.name);return name?[{rosterId:r.id,recipientId:r.recipient_id,displayName:name,
 version:r.version,state:r.active?'approved':'pending',validUntil:r.valid_until?.toISOString()??null}]:[];});
}
export async function reviewCareRoster(db:Query,tenantId:string,actor:Actor,manager:boolean,rosterId:string,version:number,recipientId:string,action:'approve'|'withdraw'){
 if(!validIdentity(tenantId,actor)||![rosterId,recipientId].every(id)||!revision(version)||action==='approve'&&(!manager||actor.actorId===recipientId)
 ||action==='withdraw'&&(!manager&&actor.actorId!==recipientId))return null;
 type R={id:string;version:number;active:boolean;valid_until:Date|null};
 const saved=await row<R>(db,`UPDATE church_private_care.recipients r SET version=r.version+1,active=$6='approve',
  approved_at=CASE WHEN $6='approve' THEN statement_timestamp() ELSE r.approved_at END,
  approved_by=CASE WHEN $6='approve' THEN $7 ELSE r.approved_by END,
  approved_membership_id=CASE WHEN $6='approve' THEN (SELECT m.id::text FROM public.tenant_users m WHERE m.user_id::text=r.recipient_id AND m.tenant_id::text=r.tenant_id) ELSE r.approved_membership_id END,
  valid_until=CASE WHEN $6='approve' THEN statement_timestamp()+p.roster_hours*interval '1 hour' ELSE r.valid_until END,
  withdrawn_at=CASE WHEN $6='withdraw' THEN statement_timestamp() ELSE NULL END
 FROM church_private_care.policies p WHERE r.tenant_id=$1 AND p.tenant_id=r.tenant_id AND p.enabled
 AND r.id=$2 AND r.version=$3 AND r.recipient_id=$4 AND r.withdrawn_at IS NULL AND ($5::boolean OR r.recipient_id=$7)
 AND ($6='withdraw' OR (NOT r.active AND EXISTS(SELECT 1 FROM public.users u JOIN public.tenant_users m
 ON m.user_id=u.id AND m.tenant_id::text=r.tenant_id WHERE u.id::text=r.recipient_id AND u.status='active' AND u.deleted_at IS NULL
 AND m.role IN ('owner','admin','member')))) RETURNING r.id,r.version,r.active,r.valid_until`,
 [tenantId,rosterId,version,recipientId,manager,action,actor.actorId]);
 return saved?{rosterId:saved.id,version:saved.version,state:saved.active?'approved':'withdrawn',validUntil:saved.valid_until?.toISOString()??null}:null;
}
// Bounded batch, no schedule by default. Only explicitly configured tenant policies allow pruning encrypted expired bodies.
export async function purgeExpiredChurchCareContent(db:Query){
 const result=await db.query(`WITH expired AS (
 SELECT c.tenant_id,c.id FROM church_private_care.cases c JOIN church_private_care.policies p ON p.tenant_id=c.tenant_id
 WHERE p.purge_expired_content AND c.retention_until<=statement_timestamp() AND c.ciphertext IS NOT NULL
 ORDER BY c.retention_until LIMIT 200 FOR UPDATE OF c SKIP LOCKED)
 UPDATE church_private_care.cases c SET status='closed',assignment_active=false,ciphertext=NULL,iv=NULL,tag=NULL,
 content_digest=NULL,key_version=NULL,purged_at=statement_timestamp() FROM expired e WHERE c.tenant_id=e.tenant_id AND c.id=e.id
 `);
 return result.rowCount??0;
}
