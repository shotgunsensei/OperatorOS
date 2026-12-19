type Evidence={projectId:string;estimateId:string;estimateVersion:number;sourceSha256:string};
type ForecastProof=Evidence&{
  asOf:string;previousReviewId:string|null;note:string;budgetCents:number;actualCents:number;uncommittedCents:number;
  lines:Array<{commitmentId:string;expectedVersion:number;remainingCents:number;receiptsReviewed:boolean}>;
};
type CloseProof=Evidence&{worksheetId:string;previousCloseId:string|null;reason:string;budgetCents:number;actualCents:number;varianceCents:number};
const record=(raw:unknown)=>raw&&typeof raw==='object'?raw as Record<string,unknown>:undefined;
const stamp=(raw:unknown)=>typeof raw==='string'&&Number.isFinite(Date.parse(raw));
const bound=(r:Record<string,unknown>,e:Evidence)=>typeof r.id==='string'&&!!r.id&&
  r.projectId===e.projectId&&r.estimateId===e.estimateId&&r.estimateVersion===e.estimateVersion&&r.sourceSha256===e.sourceSha256;
export function matchesConstructionForecast(raw:unknown,expected:ForecastProof):boolean{
  const r=record(raw);
  if(!r||!bound(r,expected)||r.id===expected.previousReviewId||!stamp(r.reviewedAt)||r.asOf!==expected.asOf||
    r.previousReviewId!==expected.previousReviewId||r.note!==expected.note||r.confirmedCompleteness!==true||
    !Array.isArray(r.lines)||r.lines.length!==expected.lines.length)return false;
  const byId=new Map(r.lines.map((v:unknown)=>[record(v)?.id,record(v)]));
  if(byId.size!==expected.lines.length||new Set(expected.lines.map(line=>line.commitmentId)).size!==expected.lines.length||
    !expected.lines.every(line=>{
      const saved=byId.get(line.commitmentId);
      return saved?.version===line.expectedVersion&&saved?.remainingCents===line.remainingCents&&
        saved?.receiptsReviewed===true&&line.receiptsReviewed;
    }))return false;
  const remainingTradeCents=expected.lines.reduce((sum,row)=>sum+row.remainingCents,0);
  const costToCompleteCents=remainingTradeCents+expected.uncommittedCents;
  const projectedFinalCents=expected.actualCents+costToCompleteCents;
  const forecast=record(r.forecast),{actualCents,budgetCents,uncommittedCents}=expected;
  return !!forecast&&Object.entries({actualCents,budgetCents,uncommittedCents,remainingTradeCents,costToCompleteCents,
    projectedFinalCents,varianceCents:budgetCents-projectedFinalCents}).every(([key,cents])=>Number.isSafeInteger(cents)&&forecast[key]===cents);
}
export function matchesConstructionCostClose(raw:unknown,expected:CloseProof):boolean{
  const r=record(raw);
  return !!r&&bound(r,expected)&&r.id!==expected.previousCloseId&&stamp(r.closedAt)&&r.worksheetId===expected.worksheetId&&
    r.previousCloseId===expected.previousCloseId&&r.reason===expected.reason&&
    r.budgetCents===expected.budgetCents&&r.actualCents===expected.actualCents&&r.varianceCents===expected.varianceCents&&
    r.paymentRecorded===false&&r.invoiceVerified===false;
}
