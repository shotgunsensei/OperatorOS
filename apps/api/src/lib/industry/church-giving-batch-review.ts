// CH-17 domain foundation only: no route, storage, financial provider, or write.
// A future caller must obtain scope and actors from the authenticated database
// transaction, not from a submitted form. Never pass donor names or check data.
type GivingAllocation={fundId:string;cashCents:number;checkCents:number};
type GivingBatch={
  tenantId:string;batchId:string;version:number;preparedBy:string;
  allocations:readonly GivingAllocation[];
};
type IndependentCount={
  tenantId:string;batchId:string;version:number;reviewedBy:string;
  cashCents:number;checkCents:number;
};
const maxCents=999_999_999;
const opaqueId=(value:unknown):value is string=>typeof value==='string'&&/^[a-zA-Z0-9_-]{1,80}$/.test(value);
const validCents=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<=maxCents;
export function reviewChurchGivingBatch(batch:GivingBatch,count:IndependentCount){
  if(!opaqueId(batch.tenantId)||!opaqueId(batch.batchId)||!Number.isSafeInteger(batch.version)||batch.version<1||
    batch.tenantId!==count.tenantId||batch.batchId!==count.batchId||batch.version!==count.version)
    return {state:'scope-mismatch'} as const;
  if(!opaqueId(batch.preparedBy)||!opaqueId(count.reviewedBy)||batch.preparedBy===count.reviewedBy)
    return {state:'independent-review-required'} as const;
  if(!Array.isArray(batch.allocations)||!batch.allocations.length||batch.allocations.length>100||
    !validCents(count.cashCents)||!validCents(count.checkCents)||count.cashCents+count.checkCents>maxCents)
    return {state:'invalid-evidence'} as const;
  const seen=new Set<string>();
  let expectedCash=0,expectedChecks=0;
  for(const line of batch.allocations){
    if(!line||!opaqueId(line.fundId)||seen.has(line.fundId)||!validCents(line.cashCents)||!validCents(line.checkCents))
      return {state:'invalid-evidence'} as const;
    seen.add(line.fundId);
    expectedCash+=line.cashCents;expectedChecks+=line.checkCents;
    if(expectedCash+expectedChecks>maxCents)return {state:'invalid-evidence'} as const;
  }
  const cashVarianceCents=count.cashCents-expectedCash,checkVarianceCents=count.checkCents-expectedChecks;
  return {
    state:cashVarianceCents===0&&checkVarianceCents===0?'count-matches':'tender-mismatch',
    batchVersion:batch.version,fundCount:seen.size,expectedCashCents:expectedCash,expectedCheckCents:expectedChecks,
    countedCashCents:count.cashCents,countedCheckCents:count.checkCents,cashVarianceCents,checkVarianceCents,
  } as const;
}
