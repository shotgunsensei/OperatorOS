/**
 * PW-08 test-only boundary. No route, storage adapter, receipt issuer or scanner imports this.
 * In a future mounted implementation the scope, assignment, proof, receipt and
 * scan must be loaded by the server under its transaction/lock, never from caller JSON.
 * A true result is one prerequisite, not authorization to share a file or a URL.
 */
type Job={tenantId:string;jobId:string};
type CorrectionKey=Job&{inspectionId:string;correctionId:string;correctionVersion:number};
type ExactEvidence=CorrectionKey&{assignmentId:string;assignmentVersion:number;workerId:string;evidenceId:string;evidenceVersion:number};
type HeldArtifact={artifactId:string;artifactVersion:number;sha256:string;validatedAs:'image/png'|'image/jpeg'|'sanitized_pdf'};
export type PermitPrivateEvidenceGuardSnapshot={
  expected:{proof:ExactEvidence;receiptId:string;receiptVersion:number};
  actor:{userId:string;tenantId:string;activeMembership:boolean;permitAccess:'none'|'viewer'|'user'|'manager'};
  correction:(CorrectionKey&{status:'assigned'|'submitted'|'verified'|'returned';assigneeId:string;submittedBy:string;submittedEvidenceId:string})|null;
  assignment:(CorrectionKey&{id:string;version:number;workerId:string;state:'active'|'revoked'|'replaced'})|null;
  evidence:(Job&{inspectionId:string;id:string;version:number;createdBy:string;kind:'inspection_evidence'|'other';active:boolean})|null;
  receipt:(ExactEvidence&HeldArtifact&{id:string;version:number;state:'held'|'revoked'|'replaced'})|null;
  scan:(Job&HeldArtifact&{receiptId:string;receiptVersion:number;status:'pending'|'clean'|'unavailable'|'infected'|'error';
    scannerAttested:boolean})|null;
};

const version=(value:number)=>Number.isSafeInteger(value)&&value>=1;
const id=(value:string)=>typeof value==='string'&&value.length>0&&value.length<=64&&/^[a-z0-9_-]+$/i.test(value);
const sameJob=(a:Job,b:Job)=>a.tenantId===b.tenantId&&a.jobId===b.jobId;
const sameCorrection=(a:CorrectionKey,b:CorrectionKey)=>sameJob(a,b)&&a.inspectionId===b.inspectionId&&
  a.correctionId===b.correctionId&&a.correctionVersion===b.correctionVersion;

type CurrentProof = Pick<PermitPrivateEvidenceGuardSnapshot,'actor'|'correction'|'assignment'|'evidence'>;
function ownsCurrentProof(p:ExactEvidence,{actor,correction:c,assignment:a,evidence:e}:CurrentProof):boolean{
  return !!c&&!!a&&!!e&&
    [p.tenantId,p.jobId,p.inspectionId,p.correctionId,p.assignmentId,p.workerId,p.evidenceId].every(id)&&
    [p.correctionVersion,p.assignmentVersion,p.evidenceVersion].every(version)&&
    actor.tenantId===p.tenantId&&actor.userId===p.workerId&&actor.activeMembership===true&&['user','manager'].includes(actor.permitAccess)&&
    sameCorrection(c,p)&&c.status==='submitted'&&c.assigneeId===p.workerId&&c.submittedBy===p.workerId&&c.submittedEvidenceId===p.evidenceId&&
    sameCorrection(a,p)&&a.state==='active'&&a.id===p.assignmentId&&a.version===p.assignmentVersion&&a.workerId===p.workerId&&
    sameJob(e,p)&&e.inspectionId===p.inspectionId&&e.id===p.evidenceId&&e.version===p.evidenceVersion&&
    e.kind==='inspection_evidence'&&e.active===true&&e.createdBy===p.workerId;
}

export function hasExactPermitPrivateEvidencePublicationProof(snapshot:PermitPrivateEvidenceGuardSnapshot):boolean{
  const {expected:{proof:p,receiptId,receiptVersion},actor,correction:c,assignment:a,evidence:e,receipt:r,scan:s}=snapshot;
  if(!r||!s||![receiptId,r.artifactId].every(id)||![receiptVersion,r.artifactVersion].every(version)||
    !ownsCurrentProof(p,{actor,correction:c,assignment:a,evidence:e}))return false;
  if(!sameCorrection(r,p)||r.state!=='held'||r.id!==receiptId||r.version!==receiptVersion||
    r.assignmentId!==p.assignmentId||r.assignmentVersion!==p.assignmentVersion||r.workerId!==p.workerId||
    r.evidenceId!==p.evidenceId||r.evidenceVersion!==p.evidenceVersion||
    typeof r.sha256!=='string'||!/^[a-f0-9]{64}$/.test(r.sha256)||
    !['image/png','image/jpeg','sanitized_pdf'].includes(r.validatedAs))return false;
  return sameJob(s,p)&&s.receiptId===r.id&&s.receiptVersion===r.version&&s.artifactId===r.artifactId&&
    s.artifactVersion===r.artifactVersion&&s.sha256===r.sha256&&s.validatedAs===r.validatedAs&&
    s.scannerAttested===true&&s.status==='clean';
}

type StoredReplayReceipt=NonNullable<PermitPrivateEvidenceGuardSnapshot['receipt']>&{operationId:string};
type ReplaySnapshot=Omit<PermitPrivateEvidenceGuardSnapshot,'expected'|'receipt'>&{receipt:StoredReplayReceipt|null};
type ReplayRequest={operationId:string;proof:ExactEvidence;sha256:string};
type ReplayResult={state:'withheld'|'not_recorded'|'conflict'}|{state:'replayed';receiptId:string;receiptVersion:number};

/**
 * An opaque operation ID is looked up by a future server using tenant and owner
 * scope. This only releases the exact receipt after all current guards pass.
 * "not_recorded" does not authorize a write, and this function never issues one.
 */
export function inspectPermitPrivateEvidenceReplay(request:ReplayRequest,snapshot:ReplaySnapshot):ReplayResult{
  const {proof:p,operationId,sha256}=request;
  const {actor,correction:c,assignment:a,evidence:e,receipt:r,scan:s}=snapshot;
  // Denial is independent of whether a hidden receipt exists.
  if(!id(operationId)||typeof sha256!=='string'||!/^[a-f0-9]{64}$/.test(sha256)||
    !ownsCurrentProof(p,{actor,correction:c,assignment:a,evidence:e}))return {state:'withheld'};
  if(!r)return {state:'not_recorded'};
  // A lookup crossing exact proof/actor/edition scope is never an existence oracle.
  if(r.operationId!==operationId||!sameCorrection(r,p)||r.assignmentId!==p.assignmentId||r.assignmentVersion!==p.assignmentVersion||
    r.workerId!==p.workerId||r.evidenceId!==p.evidenceId||r.evidenceVersion!==p.evidenceVersion)return {state:'withheld'};
  if(!hasExactPermitPrivateEvidencePublicationProof({
    actor,correction:c,assignment:a,evidence:e,receipt:r,scan:s,expected:{proof:p,receiptId:r.id,receiptVersion:r.version},
  }))return {state:'withheld'};
  if(r.sha256!==sha256)return {state:'conflict'};
  return {state:'replayed',receiptId:r.id,receiptVersion:r.version};
}
