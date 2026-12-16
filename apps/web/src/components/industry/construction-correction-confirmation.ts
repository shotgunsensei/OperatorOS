type CorrectionSnapshot = {id:string;status:string;version:number;data:Record<string,unknown>;canSubmit?:boolean};

/** Confirm only the exact immediate saved transition visible in the guarded job read. */
export function findConfirmedCorrectionSubmission<T extends CorrectionSnapshot>(
  records:readonly T[], pending:{id:string;version:unknown;evidenceId:unknown;assigneeId:unknown}, projectId:string,
):T|undefined {
  if(typeof pending.version!=='number'||!Number.isSafeInteger(pending.version)||pending.version<1||
    pending.version>=Number.MAX_SAFE_INTEGER||typeof pending.evidenceId!=='string'||!pending.evidenceId||
    typeof pending.assigneeId!=='string'||!pending.assigneeId)return;
  const matching=records.filter(row=>row.id===pending.id);
  if(matching.length!==1)return;
  const row=matching[0];
  if(row.data.projectId!==projectId||row.version!==pending.version+1||row.status!=='submitted'||
    row.data.evidenceId!==pending.evidenceId||row.data.assigneeId!==pending.assigneeId||
    row.data.submittedBy!==pending.assigneeId||typeof row.data.submittedAt!=='string'||
    !Number.isFinite(Date.parse(row.data.submittedAt)))return;
  return row;
}

export type PendingCorrectionSubmission={id:string;version:number;evidenceId:string;assigneeId:string;failureId:string;knownSaved:boolean};

/** An unchanged authorized read only makes another explicit versioned attempt possible. */
export function classifyCorrectionReadback<T extends CorrectionSnapshot>(
  records:readonly T[],pending:PendingCorrectionSubmission,projectId:string,selectedEvidenceStillEligible:boolean,
):{status:'confirmed';record:T}|{status:'same'|'changed'}{
  const confirmed=findConfirmedCorrectionSubmission(records,pending,projectId);
  if(confirmed&&confirmed.data.failureId===pending.failureId)return {status:'confirmed',record:confirmed};
  const recordsForId=records.filter(row=>row.id===pending.id);
  const row=recordsForId[0];
  return {status:recordsForId.length===1&&row.status==='assigned'&&row.version===pending.version&&
    row.canSubmit===true&&row.data.projectId===projectId&&row.data.failureId===pending.failureId&&
    row.data.assigneeId===pending.assigneeId&&selectedEvidenceStillEligible?'same':'changed'};
}
