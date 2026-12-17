export type CorrectionEvidence={id:string;kind:string;data:Record<string,unknown>;creator:string};
export function assertWorkerProof(failure:CorrectionEvidence,evidence:CorrectionEvidence,workerId:string) {
  if(evidence.kind!=='inspection_evidence'||evidence.creator!==workerId||evidence.data.inspectionId!==failure.data.inspectionId||
    !['photo_reference','report_reference','correction'].includes(String(evidence.data.category))||
    typeof evidence.data.reference!=='string'||!evidence.data.reference.trim()||
    typeof evidence.data.observed!=='string'||String(evidence.data.observed)<String(failure.data.occurred)) {
    throw new Error('Use a dated correction, photo or report reference you recorded for this inspection.');
  }
}
export function assertReinspection(failure:CorrectionEvidence,evidence:CorrectionEvidence,pass:CorrectionEvidence,workerId:string,reviewerId:string) {
  if(workerId===reviewerId)throw new Error('A different manager must verify the repair.');
  assertWorkerProof(failure,evidence,workerId);
  if(pass.kind!=='inspection_attempt'||pass.id===failure.id||pass.data.inspectionId!==failure.data.inspectionId||
    pass.data.outcome!=='passed'||typeof pass.data.occurred!=='string'||String(pass.data.occurred)<String(evidence.data.observed)||
    String(pass.data.occurred)<String(failure.data.occurred)||typeof pass.data.reference!=='string'||!pass.data.reference.trim()) {
    throw new Error('Choose a later passing reinspection with an authority reference.');
  }
}
