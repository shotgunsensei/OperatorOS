// Client validation for fresh exact evidence. Construct the same allowlisted
// aggregate packet from the previously reopened immutable revision; compare
// every field and checksum before displaying or saving server evidence.
type Allocation={fundCode:string;cashCents:number;checkCents:number};
type EvidenceRevision={eventId:string;version:number;at:string;draft:{date:string;source:'manual'|'aggregate-csv';allocations:Allocation[]};
 correctionReason?:string;review?:{eventId:string;at:string;matches:boolean;counted:Allocation[]};
 reconciliation?:{eventId:string;at:string;depositDate:string;depositCents:number;varianceCents:number}};
type EvidenceBatch={batchId:string;revisions:EvidenceRevision[]};
const uuid=(v:string)=>/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
const cent=(v:number)=>Number.isSafeInteger(v)&&v>=0&&v<=999_999_999;
const validDate=(v:string)=>/^20\d{2}-\d\d-\d\d$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const stamp=(v:string)=>typeof v==='string'&&Number.isFinite(Date.parse(v));
const total=(a:Allocation[])=>a.reduce((sum,r)=>({cashCents:sum.cashCents+r.cashCents,checkCents:sum.checkCents+r.checkCents,
 totalCents:sum.totalCents+r.cashCents+r.checkCents}),{cashCents:0,checkCents:0,totalCents:0});
function safeAllocations(rows:Allocation[]){
 if(!Array.isArray(rows)||!rows.length||rows.length>100||rows.some(r=>!r||!/^[A-Z][A-Z0-9_-]{1,31}$/.test(r.fundCode)||!cent(r.cashCents)||!cent(r.checkCents))||
  new Set(rows.map(r=>r.fundCode)).size!==rows.length||!cent(total(rows).totalCents))throw Error('Exact aggregate source could not be verified.');
 return rows.map(r=>({fundCode:r.fundCode,cashCents:r.cashCents,checkCents:r.checkCents})).sort((a,b)=>a.fundCode<b.fundCode?-1:a.fundCode>b.fundCode?1:0);
}
export function expectedGivingComparisonEvidence(tenantId:string,batch:EvidenceBatch,selected:number){
 const latest=batch.revisions.at(-1),r=batch.revisions.find(v=>v.version===selected);
 if(!uuid(tenantId)||!uuid(batch.batchId)||!latest||!r||!Number.isSafeInteger(r.version)||r.version<1||r.version>100||
 !Number.isSafeInteger(latest.version)||latest.version<r.version||latest.version>100||!r.review?.matches||!r.reconciliation||
 !uuid(r.eventId)||!uuid(r.review.eventId)||!uuid(r.reconciliation.eventId)||!stamp(r.at)||!stamp(r.review.at)||!stamp(r.reconciliation.at)||
 !validDate(r.draft.date)||!['manual','aggregate-csv'].includes(r.draft.source)||!validDate(r.reconciliation.depositDate)||r.reconciliation.depositDate<r.draft.date||
 !cent(r.reconciliation.depositCents))throw Error('Open an exact independently matched count and recorded deposit comparison.');
 const allocations=safeAllocations(r.draft.allocations),counted=safeAllocations(r.review.counted),totals=total(allocations);
 if(JSON.stringify(allocations)!==JSON.stringify(counted)||r.reconciliation.depositCents-totals.totalCents!==r.reconciliation.varianceCents)
  throw Error('Exact recorded comparison amounts could not be verified.');
 const before=batch.revisions.find(v=>v.version===r.version-1);
 if(r.version>1&&(!before||!uuid(before.eventId)||!['count-error','allocation-error','date-error','source-revision'].includes(r.correctionReason??'')))throw Error('Exact correction source could not be verified.');
 let correction:null|{reason:string;priorVersion:number;priorSourceEventId:string;priorTotalCents:number;totalDeltaCents:number;fundDeltas:{fundCode:string;cashDeltaCents:number;checkDeltaCents:number}[]}=null;
 if(before){
  const prior=safeAllocations(before.draft.allocations),priorTotalCents=total(prior).totalCents;
  correction={reason:r.correctionReason!,priorVersion:before.version,priorSourceEventId:before.eventId,priorTotalCents,totalDeltaCents:totals.totalCents-priorTotalCents,
   fundDeltas:[...new Set([...prior,...allocations].map(a=>a.fundCode))].sort().map(fundCode=>{
    const old=prior.find(a=>a.fundCode===fundCode),next=allocations.find(a=>a.fundCode===fundCode);
    return {fundCode,cashDeltaCents:(next?.cashCents??0)-(old?.cashCents??0),checkDeltaCents:(next?.checkCents??0)-(old?.checkCents??0)};
   })};
 }
 return {tenantId,schema:'church-giving-comparison-evidence-v1' as const,batchId:batch.batchId,revisionVersion:r.version,latestVersion:latest.version,
  standing:latest.version===r.version?'current-recorded' as const:'superseded' as const,
  source:{eventId:r.eventId,recordedAt:r.at,date:r.draft.date,format:r.draft.source,allocations,totals},
  independentCount:{eventId:r.review.eventId,recordedAt:r.review.at,matches:true as const,independentOfPreparer:true as const,allocations:counted,totals:total(counted)},
  depositComparison:{eventId:r.reconciliation.eventId,recordedAt:r.reconciliation.at,independentOfPreparer:true as const,date:r.reconciliation.depositDate,
   depositCents:r.reconciliation.depositCents,varianceCents:r.reconciliation.varianceCents},
  correction,limitations:'Recorded aggregate comparison only. Not bank confirmation, a formal close, a tax statement, a posting or a payment.'};
}
export type GivingComparisonPacket=ReturnType<typeof expectedGivingComparisonEvidence>;
export type VerifiedGivingComparison={packet:GivingComparisonPacket;sha256:string};
export function givingEvidencePath(expected:GivingComparisonPacket){
 const q=new URLSearchParams({version:String(expected.revisionVersion),latestVersion:String(expected.latestVersion),
  sourceEventId:expected.source.eventId,reviewEventId:expected.independentCount.eventId,reconciliationEventId:expected.depositComparison.eventId});
 return '/batches/'+encodeURIComponent(expected.batchId)+'/review-evidence?'+q;
}
export async function verifyGivingComparisonEvidence(value:unknown,expected:GivingComparisonPacket):Promise<VerifiedGivingComparison>{
 if(!value||typeof value!=='object')throw Error('The saved evidence could not be verified.');
 const data=value as {packet?:unknown;sha256?:unknown};
 if(typeof data.sha256!=='string'||!/^[a-f0-9]{64}$/.test(data.sha256))throw Error('The saved evidence checksum could not be verified.');
 const text=JSON.stringify(expected);
 if(JSON.stringify(data.packet)!==text)throw Error('The exact saved comparison changed. Reopen the batch before reviewing.');
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
 const sha256=Array.from(new Uint8Array(digest)).map(b=>b.toString(16).padStart(2,'0')).join('');
 if(sha256!==data.sha256)throw Error('The saved evidence checksum could not be verified.');
 return {packet:expected,sha256};
}
