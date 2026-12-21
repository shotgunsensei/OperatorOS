// Private care access prereq only. All inputs must be from one server-authorized
// database snapshot; the read endpoint may not accept these as trusted input.
// Never pass a prayer, name, contact detail, note, or attachment to this policy.
type Scope={tenantId:string;caseId:string};
type CareCase=Scope&{subjectId:string;version:number;status:'open'|'withdrawn'|'closed';retentionUntil:number};
type AssignmentIdentity={assignmentId:string;assignmentVersion:number};
type StaffAccess=Scope&AssignmentIdentity&{assigneeId:string;caseVersion:number;assignedAt:number;role:'care_assignee'|'coordinator';status:'active'|'revoked';expiresAt:number};
type Permission=Scope&AssignmentIdentity&{
  subjectId:string;consentedBy:string;assigneeId:string;caseVersion:number;
  status:'granted'|'revoked';purpose:'assigned_care_followup';recordedAt:number;expiresAt:number;
};
type Actor={tenantId:string;actorId:string;active:boolean};
const id=(v:unknown)=>typeof v==='string'&&/^[\w-]{1,80}$/.test(v);
const instant=(v:unknown):v is number=>Number.isSafeInteger(v)&&Number(v)>0;
const same=(a:Scope,b:Scope)=>a.tenantId===b.tenantId&&a.caseId===b.caseId;

export function churchCareAudience(care:CareCase,actor:Actor,
  rights:{assignments:readonly StaffAccess[];permissions:readonly Permission[]},now:number):'subject'|'assigned-care'|'withhold'{
  if(!instant(now)||![care.tenantId,care.caseId,care.subjectId,actor.actorId].every(id)||
    actor.active!==true||actor.tenantId!==care.tenantId||care.status!=='open'||!instant(care.version)||
    !instant(care.retentionUntil)||now>=care.retentionUntil)return 'withhold';
  if(actor.actorId===care.subjectId)return 'subject';
  // Business records can have old revisions, but there must be exactly one
  // current row of each kind for this subject, assignee and case revision.
  const assigned=rights.assignments.filter(row=>same(row,care)&&row.assigneeId===actor.actorId&&row.caseVersion===care.version);
  const permissions=rights.permissions.filter(row=>same(row,care)&&row.subjectId===care.subjectId&&
    row.assigneeId===actor.actorId&&row.caseVersion===care.version);
  if(assigned.length!==1||permissions.length!==1)return 'withhold';
  const [assignment]=assigned,[permission]=permissions;
  // A replacement assignment cannot inherit consent from an older grant,
  // even when its assignee and case revision did not change.
  return id(assignment.assignmentId)&&instant(assignment.assignmentVersion)&&
    permission.assignmentId===assignment.assignmentId&&permission.assignmentVersion===assignment.assignmentVersion&&
    instant(assignment.assignedAt)&&assignment.assignedAt<=now&&
    assignment.role==='care_assignee'&&assignment.status==='active'&&instant(assignment.expiresAt)&&now<assignment.expiresAt&&
    permission.consentedBy===care.subjectId&&permission.purpose==='assigned_care_followup'&&permission.status==='granted'&&
    instant(permission.recordedAt)&&assignment.assignedAt<=permission.recordedAt&&permission.recordedAt<=now&&instant(permission.expiresAt)&&now<permission.expiresAt
    ?'assigned-care':'withhold';
}
