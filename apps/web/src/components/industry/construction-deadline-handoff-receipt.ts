type Expected={requestId:string;reviewId:string;expectedSha256:string;due:string;projectId:string;
  correctionId:string;expectedCorrectionVersion:number;instruction:string};
type SavedTask={id?:unknown;version?:unknown;current?:unknown;status?:unknown;due?:unknown;projectId?:unknown;
  correctionId?:unknown;correctionVersion?:unknown;instruction?:unknown};

export function matchesDeadlineHandoffReceipt(receipt:unknown,expected:Expected){
  const r=receipt as {task?:SavedTask;requestId?:unknown;reviewId?:unknown;sourceSha256?:unknown;replayed?:unknown}|null;
  const t=r?.task;
  return !!r&&!!t&&typeof t.id==='string'&&t.id.length>0&&typeof t.version==='number'&&Number.isSafeInteger(t.version)&&t.version>0&&
    t.current===true&&t.due===expected.due&&t.projectId===expected.projectId&&t.correctionId===expected.correctionId&&
    t.correctionVersion===expected.expectedCorrectionVersion&&t.instruction===expected.instruction&&
    r.requestId===expected.requestId&&r.reviewId===expected.reviewId&&r.sourceSha256===expected.expectedSha256&&
    (r.replayed===false?t.version===1&&t.status==='assigned':r.replayed===true&&['assigned','acknowledged','returned','resolved'].includes(String(t.status)));
}
