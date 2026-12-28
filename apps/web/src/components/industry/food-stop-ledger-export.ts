import type {FoodStopLedgerReport} from '@/lib/auth';

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const hex=/^[a-f0-9]{64}$/;
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const identity=(v:unknown):v is string=>typeof v==='string'&&uuid.test(v);
const whole=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
const signedWhole=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v);
const utc=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const headers=[
  'stop_id','basis_sha256','manager_review_id','manager_reviewed_utc','closed_drawers','paid_cash_receipts','recipe_covered_receipts',
  'original_applied_cash_cents','original_item_sales_cents','original_tax_cents','original_tip_cents',
  'cash_refund_total_cents','refunded_items_cents','refunded_tax_cents','refunded_tips_cents','classified_cash_refunds',
  'cash_after_refunds_cents','net_item_sales_before_tax_and_tips_cents','net_recorded_tax_cents','net_recorded_tips_cents',
  'recorded_direct_food_cost_cents','recorded_direct_labor_cost_cents','recorded_direct_fee_cost_cents',
  'reviewed_register_cash_contribution_cents','scope_note',
] as const;
const scopeNote='Reviewed register cash only. Not profit, whole-stop revenue, provider fee evidence, card settlement, deposit, or tax remittance. Direct costs are recorded manager actuals; no item-level refund attribution.';
type Verified={cells:string[];links:string};

// Only export complete, exact manager-reviewed cash and recorded cost evidence.
// The backend reconstructs its basis on each GET; this boundary rejects a
// malformed, mismatched, unknown, or stale response before creating any file.
function verified(stop:string,report:unknown):Verified|null{
  if(!identity(stop)||!object(report))return null;
  const r=report as unknown as FoodStopLedgerReport;
  if(r.state!=='reviewed'||typeof r.basisDigest!=='string'||!hex.test(r.basisDigest)||!object(r.review)||
    !identity(r.review.id)||!utc(r.review.reviewedAt)||!object(r.cash)||!object(r.costs)||!Array.isArray(r.links)||
    r.links.length<1||r.links.length>32||!signedWhole(r.contributionCents))return null;
  const ids=new Set<string>(),links:Array<[string,number,string]>=[];
  for(const l of r.links){
    if(!object(l)||!identity(l.id)||ids.has(l.id)||!whole(l.revision)||!utc(l.closedAt))return null;
    ids.add(l.id);links.push([l.id,l.revision,l.closedAt]);
  }
  const c=r.cash,k=r.costs;
  const {grossCents:gross,refundCents:refund,netAfterRefundsCents:net,beforeTaxAndTipsCents:items,taxCents:tax,tipCents:tip,
    receipts,recipeCoveredReceipts:covered,varianceDrawers}=c;
  const {foodCents:food,laborCents:labor,feesCents:fees}=k;
  if(!whole(gross)||!whole(refund)||!whole(net)||!whole(items)||!whole(tax)||!whole(tip)||!whole(receipts)||receipts<1||
    !whole(covered)||covered>receipts||varianceDrawers!==0||!whole(food)||!whole(labor)||!whole(fees))return null;
  let returnItems=0,returnTax=0,returnTip=0,returnCount=0;
  if(refund>0){
    const f=r.refundCategories;
    if(!object(f)||!whole(f.itemsCents)||!whole(f.taxCents)||!whole(f.tipCents)||!whole(f.refundCount)||f.refundCount<1)return null;
    returnItems=f.itemsCents;returnTax=f.taxCents;returnTip=f.tipCents;returnCount=f.refundCount;
  }else if(Object.hasOwn(r,'refundCategories'))return null;
  const b=BigInt;
  if(b(returnItems)+b(returnTax)+b(returnTip)!==b(refund)||
    b(gross)-b(refund)!==b(net)||b(items)+b(tax)+b(tip)!==b(net)||
    b(items)-b(food)-b(labor)-b(fees)!==b(r.contributionCents))return null;
  const cells=[stop,r.basisDigest,r.review.id,r.review.reviewedAt,r.links.length,receipts,covered,
    gross,b(items)+b(returnItems),b(tax)+b(returnTax),b(tip)+b(returnTip),
    refund,returnItems,returnTax,returnTip,returnCount,net,items,tax,tip,food,labor,fees,r.contributionCents,scopeNote].map(String);
  return {cells,links:JSON.stringify(links)};
}
export function canExportReviewedStop(stop:string,report:unknown):boolean{return verified(stop,report)!==null;}
export function reviewedStopCsv(tenant:string,stop:string,selected:unknown,current:unknown):string|null{
  if(!identity(tenant)||!object(current)||current.tenantId!==tenant||current.stopId!==stop)return null;
  const expected=verified(stop,selected),fresh=verified(stop,current.report);
  if(!expected||!fresh||expected.links!==fresh.links||JSON.stringify(expected.cells)!==JSON.stringify(fresh.cells))return null;
  // No arbitrary human-entered text/labels or customer fields are emitted.
  // The only negative values are integer cents, not spreadsheet formulas.
  const line=(cells:readonly string[])=>cells.map(cell=>cell.includes(',')||cell.includes('"')?'"'+cell.replaceAll('"','""')+'"':cell).join(',');
  return line(headers)+'\r\n'+line(fresh.cells)+'\r\n';
}
