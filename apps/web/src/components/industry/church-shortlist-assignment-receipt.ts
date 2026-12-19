type Assignment = {
  serviceId:string;serviceVersion:number;coverageId:string;coverageVersion:number;
  candidateId:string;candidateVersion:number;digest:string;
};

export function shortlistAssignmentReceiptId(raw:unknown,expected:Assignment):string|undefined {
  if(!raw||typeof raw!=='object')return;
  const r=raw as Record<string,unknown>;
  if(r.state==='recorded-awaiting-volunteer-confirmation'&&typeof r.receiptId==='string'&&r.receiptId.trim()&&
    r.serviceId===expected.serviceId&&r.serviceVersion===expected.serviceVersion&&r.coverageId===expected.coverageId&&
    r.assignedCoverageVersion===expected.coverageVersion+1&&r.candidateId===expected.candidateId&&
    r.candidateVersion===expected.candidateVersion&&r.reviewDigest===expected.digest)return r.receiptId;
}
