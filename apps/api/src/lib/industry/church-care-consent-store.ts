import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import { churchCareAudience } from './church-care-audience.js';

type Scope = { tenantId: string; caseId: string };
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
  recipient_name: string; expires_at: Date; action: Action | null;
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

const activeRosterWhere = `r.active AND r.valid_until>statement_timestamp()
  AND u.status='active' AND u.deleted_at IS NULL AND m.role IN ('owner','admin','member')`;
const rosterJoins = `JOIN public.users u ON u.id::text=r.recipient_id
  JOIN public.tenant_users m ON m.user_id=u.id AND m.tenant_id::text=r.tenant_id`;
const assignedRosterWhere = `r.tenant_id=c.tenant_id AND r.id=c.assignment_roster_id AND r.recipient_id=c.assignee_id`;
const assignedRosterAvailable = `(c.assignment_roster_id IS NULL OR EXISTS (
  SELECT 1 FROM church_care_pilot.recipients r WHERE ${assignedRosterWhere} AND r.active
    AND r.valid_until>statement_timestamp()
))`;
const assignedRosterActive = `(c.assignment_roster_id IS NULL OR EXISTS (
  SELECT 1 FROM church_care_pilot.recipients r ${rosterJoins} WHERE ${assignedRosterWhere} AND ${activeRosterWhere}
))`;
const safeDisplayName = (name: string) => {
  const value = name.trim();
  return value && value.length <= 100 && !/[@\p{Cc}\p{Cf}]/u.test(value) ? value : null;
};
const currentEventWhere = `e.tenant_id=c.tenant_id AND e.case_id=c.id AND e.case_version=c.version
  AND e.assignment_id=c.assignment_id AND e.assignment_version=c.assignment_version`;

// A subject opens only their own opaque request. No assignment, content or
// dispatch side effects. The seven-day access window is synthetic pilot policy,
// not authorization to delete data or a production retention promise.
export async function openChurchCareIntake(db: Query, tenantId: string, actor: Actor, requestId: string) {
  if (!validIdentity(tenantId, actor) || !id(requestId)) return null;
  type IntakeRow = { id: string; created_at: Date; retention_until: Date };
  const key = [tenantId, actor.actorId, requestId];
  const added = await row<IntakeRow>(db, `INSERT INTO church_care_pilot.cases
    (tenant_id,subject_id,intake_request_id,id,version,created_at,retention_until,assignment_active)
    VALUES ($1,$2,$3,$4,1,statement_timestamp(),statement_timestamp()+interval '168 hours',false)
    ON CONFLICT (tenant_id,subject_id,intake_request_id) DO NOTHING
    RETURNING id,created_at,retention_until`, [...key, randomUUID()]);
  const intake = added ?? await row<IntakeRow>(db, `SELECT id,created_at,retention_until FROM church_care_pilot.cases
    WHERE tenant_id=$1 AND subject_id=$2 AND intake_request_id=$3 AND status='open'
      AND retention_until>statement_timestamp()`, key);
  if (!intake) return null;
  return { created: !!added, receipt: { caseId: intake.id, requestId,
    openedAt: intake.created_at.toISOString(), retentionUntil: intake.retention_until.toISOString() } };
}

export async function churchCareRecipientOptions(db: Query, scope: Scope, actor: Actor) {
  if (!allowedActor(scope, actor)) return null;
  const { rows } = await db.query<RosterRow>(`SELECT c.version,o.*
    FROM church_care_pilot.cases c
    LEFT JOIN LATERAL (
      SELECT r.id AS roster_id,r.recipient_id,u.name AS recipient_name,
        least(r.valid_until,c.retention_until) AS available_until
      FROM church_care_pilot.recipients r ${rosterJoins}
      WHERE r.tenant_id=c.tenant_id AND r.recipient_id<>c.subject_id AND ${activeRosterWhere}
      ORDER BY u.name,r.id LIMIT 30
    ) o ON true
    WHERE c.tenant_id=$1 AND c.id=$2 AND c.subject_id=$3 AND c.status='open'
      AND c.assignment_id IS NULL AND c.retention_until>statement_timestamp()`,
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
  const selected = await row<AssignmentRow>(db, `UPDATE church_care_pilot.cases c SET
      assignment_id=$8,assignment_version=1,assignment_roster_id=r.id,assignment_request_id=$7,
      assignee_id=r.recipient_id,assigned_at=statement_timestamp(),
      assignment_until=least(c.retention_until,r.valid_until),assignment_active=true
    FROM church_care_pilot.recipients r ${rosterJoins}
    WHERE c.tenant_id=$1 AND c.id=$2 AND c.subject_id=$3 AND c.version=$4
      AND c.status='open' AND c.assignment_id IS NULL AND c.retention_until>statement_timestamp()
      AND r.tenant_id=c.tenant_id AND r.id=$5 AND r.recipient_id=$6 AND r.recipient_id<>c.subject_id
      AND ${activeRosterWhere} AND char_length(trim(u.name)) BETWEEN 1 AND 100 AND u.name !~ '[@[:cntrl:]]'
    RETURNING c.assignment_id,c.assignment_version,c.assignee_id,c.assigned_at,c.assignment_until`, [...key, randomUUID()]);
  const saved = selected ?? await row<AssignmentRow>(db, `SELECT assignment_id,assignment_version,assignee_id,
      assigned_at,assignment_until FROM church_care_pilot.cases c
    WHERE c.tenant_id=$1 AND c.id=$2 AND c.subject_id=$3 AND c.version=$4
      AND c.assignment_roster_id=$5 AND c.assignee_id=$6 AND c.assignment_request_id=$7
      AND c.status='open' AND c.assignment_active AND c.assignment_until>statement_timestamp()
      AND c.retention_until>statement_timestamp() AND ${assignedRosterActive}`, key);
  if (!saved) return null;
  return { created: !!selected, receipt: {
    requestId: input.requestId, assignmentId: saved.assignment_id, assignmentVersion: saved.assignment_version,
    recipientId: saved.assignee_id, selectedAt: saved.assigned_at.toISOString(), expiresAt: saved.assignment_until.toISOString(),
  } };
}

// Deliberately unregistered pilot storage. Read authority, never content.
export async function churchCareAccess(db: Query, scope: Scope, actor: Actor): Promise<Audience> {
  if (!allowedActor(scope, actor)) return 'withhold';
  const state = await row<Snapshot>(db, `SELECT c.*, clock_timestamp() observed_at, d.decision, ${assignedRosterAvailable} AS assignment_eligible
    FROM church_care_pilot.cases c
    LEFT JOIN LATERAL (
      SELECT json_build_object('action',e.action,'subject_id',e.subject_id,'assignee_id',e.assignee_id,
        'recorded_ms',floor(extract(epoch from e.recorded_at)*1000),
        'expires_ms',floor(extract(epoch from e.expires_at)*1000)) AS decision
      FROM church_care_pilot.consent_events e WHERE ${currentEventWhere} ORDER BY e.ordinal DESC LIMIT 1
    ) d ON true
    WHERE c.tenant_id=$1 AND c.id=$2`, [scope.tenantId, scope.caseId]);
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
      recipient.name AS recipient_name, least(c.retention_until,c.assignment_until,
        coalesce(d.expires_at,c.assignment_until)) AS expires_at, d.action
    FROM church_care_pilot.cases c
    JOIN public.users recipient ON recipient.id::text=c.assignee_id
      AND recipient.status='active' AND recipient.deleted_at IS NULL
    JOIN public.tenant_users membership ON membership.user_id=recipient.id AND membership.tenant_id::text=c.tenant_id
      AND membership.role IN ('owner','admin','member')
    LEFT JOIN LATERAL (
      SELECT e.action,e.expires_at,e.recorded_at,e.subject_id,e.assignee_id
      FROM church_care_pilot.consent_events e WHERE ${currentEventWhere} ORDER BY e.ordinal DESC LIMIT 1
    ) d ON true
    WHERE c.tenant_id=$1 AND c.id=$2 AND c.subject_id=$3 AND c.status='open' AND c.assignment_active
      AND c.assigned_at<=statement_timestamp() AND ${assignedRosterActive}
      AND least(c.retention_until,c.assignment_until,coalesce(d.expires_at,c.assignment_until))>statement_timestamp()
      AND (d.action IS NULL OR (d.subject_id=c.subject_id AND d.assignee_id=c.assignee_id
        AND d.recorded_at>=c.assigned_at AND d.recorded_at<=statement_timestamp()))`,
    [scope.tenantId, scope.caseId, actor.actorId]);
  if (!preview) return null;
  const recipientDisplayName = safeDisplayName(preview.recipient_name);
  if (!recipientDisplayName) return null;
  return {
    caseVersion: preview.version,
    assignmentId: preview.assignment_id,
    assignmentVersion: preview.assignment_version,
    expectedAssigneeId: preview.assignee_id,
    recipientDisplayName,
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
  const state = await row<CaseRow>(db, `SELECT * FROM church_care_pilot.cases
    WHERE tenant_id=$1 AND id=$2 AND subject_id=$3 FOR UPDATE`, [...key, actor.actorId]);
  if (!state || state.status !== 'open' || !state.assignment_active || state.version !== request.caseVersion ||
    state.assignment_id !== request.assignmentId || state.assignment_version !== request.assignmentVersion ||
    state.assignee_id !== request.expectedAssigneeId || !state.assigned_at || !state.assignment_until) return null;

  // A cancelled roster offer immediately withholds staff reads and new
  // grants. The subject can still sign an explicit revocation.
  if (request.action === 'grant' && state.assignment_roster_id && !await row(db, `SELECT 1
    FROM church_care_pilot.recipients r ${rosterJoins} WHERE r.tenant_id=$1 AND r.id=$2
      AND r.recipient_id=$3 AND ${activeRosterWhere} FOR SHARE OF r,u,m`,
    [scope.tenantId, state.assignment_roster_id, state.assignee_id])) return null;
  const now = (await row<{ at: Date }>(db, 'SELECT clock_timestamp() AS at', []))?.at;
  const expiresAt = new Date(Math.min(state.retention_until.getTime(), state.assignment_until.getTime()));
  if (!now || now < state.assigned_at || now >= expiresAt) return null;
  const exact = [...key, state.version, state.assignment_id, state.assignment_version];
  const prior = await row<EventRow>(db, `SELECT request_id, action, recorded_at, expires_at, assignee_id, subject_id
    FROM church_care_pilot.consent_events WHERE tenant_id=$1 AND case_id=$2 AND case_version=$3
      AND assignment_id=$4 AND assignment_version=$5 ORDER BY ordinal DESC LIMIT 1`, exact);
  if (prior && (prior.subject_id !== state.subject_id || prior.assignee_id !== state.assignee_id)) return null;
  if (prior?.request_id === request.requestId) {
    return prior.action === request.action && now < prior.expires_at ? prior : null;
  }
  if (request.action === 'grant' ? !!prior : prior?.action !== 'grant') return null;
  return row<EventRow>(db, `INSERT INTO church_care_pilot.consent_events
    (tenant_id,case_id,case_version,assignment_id,assignment_version,assignee_id,subject_id,request_id,action,recorded_at,expires_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
    ON CONFLICT (tenant_id,case_id,request_id) DO NOTHING
    RETURNING request_id,action,recorded_at,expires_at,assignee_id,subject_id`,
    [...exact, state.assignee_id, state.subject_id, request.requestId, request.action, now, expiresAt]);
}
