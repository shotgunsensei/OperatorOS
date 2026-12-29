import {parsePayoutApprovalRequest,parsePayoutApprovalDecision} from './consignment-payout-approval.js';
import {parsePosRefundAssociation,parsePosReconciliationReceipt} from './consignment-pos-reconciliation.js';
import {parseLocationCount,parseLocationReview} from './consignment-location-count.js';
import {parseOwnedMovement} from './consignment-owned-movement.js';
import {parseConsignmentOwnedIntake} from './consignment-owned-intake.js';
import {consignmentCheckoutPricing} from "@operatoros/sdk/consignment-checkout-pricing";
import { parseConsignmentMarkdownApply, parseConsignmentMarkdownBatchApply, parseConsignmentMarkdownBatch, parseConsignmentMarkdownPlan, parseConsignmentMarkdownWithdrawal } from './consignment-markdowns.js';
import { normalizeConsignmentBin, parseConsignmentBinTransfer } from './consignment-bin-transfer.js';
import { parseConsignmentCustodyTerms,readFrozenCustodyTerms,validateFrozenConsignmentCustody } from './consignment-custody-terms.js';
import {parseConsignmentIntakeFloorResolution} from './consignment-intake-resolution.js';
import {parseConsignmentIntakeReview} from './consignment-intake-review.js';
import {parseConsignmentSplitException,parseConsignmentSplitCohort} from './consignment-split-exception.js';
import {parseReturnMediumReview} from './consignment-return-medium-review.js';
import { BATCH_CONDITIONS,parseConsignmentBatchIntake } from './consignment-batch-intake.js';
import { parseConsignmentPosUnknownResolution } from './consignment-pos-unknown-resolution.js';
import { parseConsignmentPosAssociation } from './consignment-pos-association.js';
import { parseConsignmentPickupReview } from './consignment-pickup-queue.js';
import { parseConsignmentDiscrepancyReview } from './consignment-discrepancy-review.js';
import { parseConsignmentCycleCount } from './consignment-cycle-count.js';
import { CONSIGNMENT_MAPPED_POS_FIELDS, CONSIGNMENT_MAPPED_POS_MAPPING, CONSIGNMENT_POS_CHUNKS, decodeConsignmentPosEvidence } from '@operatoros/sdk/consignment-pos-evidence';

type Data = Record<string, string | number | boolean | null>;
type Stage = {status:string; data:Data};

function strict(raw: unknown, keys: readonly string[]): Data {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('CONSIGNMENT_FIELDS_INVALID');
  const row = raw as Data;
  if (Object.keys(row).length !== keys.length || keys.some(key => !Object.hasOwn(row, key))) throw new Error('CONSIGNMENT_FIELDS_INVALID');
  return row;
}
function textField(value: Data[string], max: number) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) throw new Error('CONSIGNMENT_FIELDS_INVALID');
  return value.trim();
}
function integer(value: Data[string], min: number, max: number) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw new Error('CONSIGNMENT_FIELDS_INVALID');
  return value;
}
function date(value: Data[string]) {
  const day = textField(value, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('CONSIGNMENT_DATE_INVALID');
  const parsed = new Date(day + 'T00:00:00Z');
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day) throw new Error('CONSIGNMENT_DATE_INVALID');
  return day;
}
const dollarsLimit = 99_999_999;

function parseStock(raw:unknown):Data {
  const keys=['consignorId','sku','askingPriceCents','consignorShareBps','saleCents','saleDate','settledDate','settlementReference'];
  const hasAgreement=typeof raw==='object'&&raw!==null&&Object.hasOwn(raw,'agreementId');
  const hasException=typeof raw==='object'&&raw!==null&&Object.hasOwn(raw,'intakeSplitExceptionId');
  const hasHold=typeof raw==='object'&&raw!==null&&Object.hasOwn(raw,'holdBy');
  const hasReturn=typeof raw==='object'&&raw!==null&&Object.hasOwn(raw,'returnDate');
  const linkedReturn=typeof raw==='object'&&raw!==null&&Object.hasOwn(raw,'returnReceiptId');
  const hasReturnTotals=typeof raw==='object'&&raw!==null&&Object.hasOwn(raw,'returnConsignorCents');
  const linkedCheckout=typeof raw==='object'&&raw!==null&&Object.hasOwn(raw,'checkoutReceiptId');
  const hasBatch=typeof raw==='object'&&raw!==null&&Object.hasOwn(raw,'batchIntakeId');
  const hasTerms=typeof raw==='object'&&raw!==null&&Object.hasOwn(raw,'custodyTermsId');
  const hasBin=typeof raw==='object'&&raw!==null&&Object.hasOwn(raw,'binCode');
  const linkedPayout=typeof raw==='object'&&raw!==null&&Object.hasOwn(raw,'payoutReceiptId');
  const hasCustody=typeof raw==='object'&&raw!==null&&Object.hasOwn(raw,'custodyCause');
  const hasHandoff=typeof raw==='object'&&raw!==null&&Object.hasOwn(raw,'handoffOn');
  const hasAuthorization=typeof raw==='object'&&raw!==null&&Object.hasOwn(raw,'donationAuthorization');
  const row=strict(raw,[...keys,...(hasAgreement?['agreementId','agreementEffectiveOn']:[]),...(hasException?['intakeSplitExceptionId']:[]),...(hasHold?['holdBy','holdUntil']:[]),
    ...(hasReturn?['returnDate','saleReceiptReference','refundReceiptReference','returnDisposition','refundedItemCents']:[]),
    ...(hasReturnTotals?['returnConsignorCents','returnShopCents']:[]),...(linkedReturn?['returnReceiptId']:[]),
    ...(hasCustody?['custodyCause','noticeSentOn','noticeReference','pickupDueOn']:[]),
    ...(hasHandoff?['handoffOn','handoffReference','handoffRecipient']:[]),
    ...(hasAuthorization?['donationAuthorization']:[]),...(linkedCheckout?['checkoutReceiptId','checkoutTenderRef']:[]),...(linkedPayout?['payoutReceiptId']:[]),...(hasBin?['binCode','binTransferId']:[]),...(hasTerms?['custodyTermsId','custodyTermsSnapshot']:[]),...(hasBatch?['batchIntakeId','batchCondition','batchCategory']:[])]);
  if(hasBatch&&!BATCH_CONDITIONS.some(condition=>condition===row.batchCondition))throw new Error('CONSIGNMENT_FIELDS_INVALID');
  if(hasCustody&&!['expiry_reviewed','recall','consignor_request'].includes(String(row.custodyCause)))
    throw new Error('CONSIGNMENT_FIELDS_INVALID');
  if(hasReturn&&row.returnDisposition!=='quarantine'&&row.returnDisposition!=='returned_to_consignor')
    throw new Error('CONSIGNMENT_FIELDS_INVALID');
  const holdUntil=hasHold?textField(row.holdUntil,24):null;
  if(holdUntil&&(!Number.isFinite(Date.parse(holdUntil))||new Date(holdUntil).toISOString()!==holdUntil))
    throw new Error('CONSIGNMENT_DATE_INVALID');
  return {
    consignorId: textField(row.consignorId, 36),
    sku: textField(row.sku, 48),
    askingPriceCents: integer(row.askingPriceCents, 1, dollarsLimit),
    consignorShareBps: integer(row.consignorShareBps, 0, 10_000),
    saleCents: row.saleCents === null ? null : integer(row.saleCents, 1, dollarsLimit),
    saleDate: row.saleDate === null ? null : date(row.saleDate),
    settledDate: row.settledDate === null ? null : date(row.settledDate),
    settlementReference: row.settlementReference === null ? null : textField(row.settlementReference, 90),
    ...(hasAgreement?{agreementId:textField(row.agreementId,36),agreementEffectiveOn:date(row.agreementEffectiveOn)}:{}),
    ...(hasException?{intakeSplitExceptionId:textField(row.intakeSplitExceptionId,36)}:{}),
    ...(hasHold?{holdBy:textField(row.holdBy,36),holdUntil}:{}),
    ...(hasReturn?{returnDate:date(row.returnDate),saleReceiptReference:textField(row.saleReceiptReference,90),
      refundReceiptReference:textField(row.refundReceiptReference,90),returnDisposition:row.returnDisposition,
      refundedItemCents:integer(row.refundedItemCents,1,dollarsLimit)}:{}),
    ...(linkedReturn?{returnReceiptId:textField(row.returnReceiptId,36)}:{}),
    ...(hasReturnTotals?{returnConsignorCents:integer(row.returnConsignorCents,0,dollarsLimit),
      returnShopCents:integer(row.returnShopCents,0,dollarsLimit)}:{}),
    ...(hasCustody?{custodyCause:row.custodyCause,noticeSentOn:date(row.noticeSentOn),
      noticeReference:textField(row.noticeReference,90),pickupDueOn:date(row.pickupDueOn)}:{}),
    ...(hasHandoff?{handoffOn:date(row.handoffOn),handoffReference:textField(row.handoffReference,90),
      handoffRecipient:textField(row.handoffRecipient,80)}:{}),
    ...(hasAuthorization?{donationAuthorization:textField(row.donationAuthorization,90)}:{}),
    ...(linkedCheckout?{checkoutReceiptId:textField(row.checkoutReceiptId,36),checkoutTenderRef:textField(row.checkoutTenderRef,90)}:{}),
    ...(linkedPayout?{payoutReceiptId:textField(row.payoutReceiptId,36)}:{}),
    ...(hasBin?{binCode:normalizeConsignmentBin(row.binCode),binTransferId:textField(row.binTransferId,36)}:{}),
    ...(hasTerms?{custodyTermsId:textField(row.custodyTermsId,36),custodyTermsSnapshot:JSON.stringify(readFrozenCustodyTerms(row.custodyTermsId,row.custodyTermsSnapshot))}:{}),
    ...(hasBatch?{batchIntakeId:textField(row.batchIntakeId,36),batchCondition:row.batchCondition,batchCategory:textField(row.batchCategory,32)}:{}),
  };
}

// Invoked only inside the tenant's already serialized, version-checked
// stock update. The server supplies the actor and time. No payment is taken.
export function applyConsignmentStockHold(next:Stage,current:Stage,actorId:string,now:number) {
  if(current.status==='held') {
    if(typeof current.data.holdUntil!=='string'||typeof current.data.holdBy!=='string')
      throw new Error('This hold is incomplete. Ask a manager to review it.');
    const expired=Date.parse(current.data.holdUntil)<=now;
    if(next.status==='held')throw new Error('Release the hold before editing this item.');
    if(!expired&&current.data.holdBy!==actorId)throw new Error('Another register holds this item.');
    if(expired&&next.status!=='on_floor')throw new Error('This hold expired. Release it before recording a sale.');
    if(['sku','askingPriceCents'].some(key=>next.data[key]!==current.data[key]))
      throw new Error('SKU and price cannot change while completing a hold.');
    delete next.data.holdBy;
    delete next.data.holdUntil;
  } else if(next.status==='held') {
    if(current.status!=='on_floor')throw new Error('Only available stock can be held.');
    if(['sku','askingPriceCents'].some(key=>next.data[key]!==current.data[key]))
      throw new Error('Keep the existing SKU and price when starting a hold.');
    next.data.holdBy=actorId;
    next.data.holdUntil=new Date(now+15*60_000).toISOString();
  }
}

export const consignmentAllocation=(total:number,basisPoints:number)=>{
  const consignorCents=Math.floor((total*basisPoints+5000)/10_000);
  return {consignorCents,shopCents:total-consignorCents};
};

// Prepare the accounting reversal only for an external full refund
// against the original unsettled one-of-one sale. Never processes a payment.
export function applyConsignmentSaleReturn(next:Stage,current:Stage,utcToday:string) {
  if(next.status!=='sale_returned')return;
  if(current.status!=='sold')throw new Error('Only an unsettled sale can be reversed here.');
  const {returnDate,refundedItemCents,saleReceiptReference,refundReceiptReference}=next.data;
  if(typeof returnDate!=='string'||typeof current.data.saleDate!=='string'||returnDate<current.data.saleDate||returnDate>utcToday)
    throw new Error('Use a refund date from the original sale date through today (UTC).');
  if(typeof refundedItemCents!=='number'||refundedItemCents!==current.data.saleCents)
    throw new Error('Only a full refund of the original item proceeds can be recorded here.');
  if(typeof saleReceiptReference!=='string'||typeof refundReceiptReference!=='string'||
    saleReceiptReference.toLowerCase()===refundReceiptReference.toLowerCase())
    throw new Error('Enter distinct references for the original sale and its refund.');
  if(typeof current.data.checkoutTenderRef==='string'&&current.data.checkoutTenderRef.toLowerCase()!==saleReceiptReference.toLowerCase())
    throw new Error('Use the original external tender reference saved at checkout.');
  const split=consignmentAllocation(refundedItemCents,Number(current.data.consignorShareBps));
  next.data.returnConsignorCents=split.consignorCents;
  next.data.returnShopCents=split.shopCents;
}

export function isConsignmentCustodyStage(status:string){
  return ['withdrawn','picked_up','donated'].includes(status);
}
export function validateConsignmentCustodyDates(next:Stage,utcToday:string){
  if(!isConsignmentCustodyStage(next.status))return;
  if(String(next.data.noticeSentOn)>utcToday)throw new Error('Record only a notice already sent.');
  if(next.status!=='withdrawn'&&String(next.data.handoffOn)>utcToday)
    throw new Error('Record only a handoff already completed.');
}
function validateCustody(next:Stage,current?:Stage){
  const {data,status}=next;
  const hasCase=Object.hasOwn(data,'custodyCause'),hasHandoff=Object.hasOwn(data,'handoffOn');
  if(current&&['picked_up','donated'].includes(current.status))
    throw new Error('A completed custody handoff cannot be rewritten.');
  if(isConsignmentCustodyStage(status)!==hasCase)
    throw new Error('Withdrawal requires a reason, recorded notice and pickup deadline.');
  if(!hasCase){
    if(hasHandoff||data.donationAuthorization)throw new Error('Only withdrawn stock can have a custody handoff.');
    return;
  }
  if(String(data.pickupDueOn)<String(data.noticeSentOn))
    throw new Error('Pickup cannot be due before the recorded notice.');
  if(current&&current.status==='withdrawn'&&['custodyCause','noticeSentOn','noticeReference','pickupDueOn','sku','askingPriceCents']
    .some(key=>data[key]!==current.data[key]))throw new Error('Keep the original withdrawal and stock facts.');
  if(status==='withdrawn'){
    if(hasHandoff||data.donationAuthorization)throw new Error('A withdrawal does not authorize any handoff.');
    return;
  }
  if(!hasHandoff||String(data.handoffOn)<String(data.noticeSentOn))
    throw new Error('Record a completed handoff on or after the original notice.');
  if(status==='donated'){
    if(data.custodyCause==='recall')throw new Error('Recalled stock cannot be donated through this workflow.');
    if(String(data.handoffOn)<String(data.pickupDueOn)||!data.donationAuthorization)
      throw new Error('Donation requires a completed handoff after the deadline and explicit authorization.');
    if(String(data.donationAuthorization).toLowerCase()===String(data.handoffReference).toLowerCase()||
      String(data.donationAuthorization).toLowerCase()===String(data.noticeReference).toLowerCase())
      throw new Error('Authorization must be distinct from the notice and handoff evidence.');
  } else if(data.donationAuthorization)throw new Error('Pickup does not need a donation authorization.');
}

function validateStock(next: Stage, current?:Stage) {
  validateCustody(next,current);
  validateFrozenConsignmentCustody(next.status,next.data);
  const data = next.data;
  if((next.status==='held')!==Boolean(data.holdBy&&data.holdUntil))
    throw new Error('A hold requires a register and an expiration time.');
  const reversed=next.status==='sale_returned';
  if(data.returnReceiptId&&(!reversed||!data.checkoutReceiptId))throw new Error('A native return receipt must link the original reversed checkout line.');
  if(current?.status==='sale_returned')throw new Error('Recorded sale returns cannot be rewritten.');
  if(reversed) {
    if(typeof data.returnDate!=='string'||typeof data.refundedItemCents!=='number'||
      typeof data.returnConsignorCents!=='number'||typeof data.returnShopCents!=='number'||
      data.refundedItemCents!==data.saleCents||data.returnConsignorCents+data.returnShopCents!==data.refundedItemCents)
      throw new Error('A sale return requires an exact-cent accounting reversal.');
  } else if(['returnDate','returnConsignorCents','returnShopCents'].some(key=>Object.hasOwn(data,key))) {
    throw new Error('Return details can only be recorded against a sale return.');
  }
  const sold = next.status === 'sold' || next.status === 'settled' || reversed;
  if(!sold&&(data.checkoutReceiptId||data.checkoutTenderRef))throw new Error('Checkout linkage belongs to a recorded sale.');
  if(current?.data.checkoutReceiptId&&['checkoutReceiptId','checkoutTenderRef'].some(key=>current.data[key]!==data[key]))
    throw new Error('The original checkout receipt cannot change.');
  if (sold ? data.saleCents === null || !data.saleDate : data.saleCents !== null || data.saleDate !== null) throw new Error('Enter the sale date and positive item proceeds when recording a sale.');
  if(data.payoutReceiptId&&next.status!=='settled')throw new Error('Payout receipt linkage belongs to a recorded settlement.');
  if (next.status === 'settled') {
    if (typeof data.settledDate !== 'string' || typeof data.saleDate !== 'string' || data.settledDate < data.saleDate || !data.settlementReference) throw new Error('Use a settlement date on or after the sale and include an external receipt reference.');
  } else if (data.settledDate !== null || data.settlementReference !== null) throw new Error('Settlement fields are only available when recording a settlement.');
  if (!current) return;
  if(current.data.intakeSplitExceptionId!==data.intakeSplitExceptionId||current.data.intakeSplitExceptionId&&current.data.sku!==data.sku)
    throw new Error('The reviewed split-exception receipt and its original SKU cannot be rewritten.');
  if (['consignorShareBps','agreementId','agreementEffectiveOn'].some(key=>current.data[key]!==data[key]))
    throw new Error('The consignor split and its agreement are frozen at intake.');
  if(['batchIntakeId','batchCondition','batchCategory'].some(key=>current.data[key]!==data[key])||current.data.batchIntakeId&&current.data.sku!==data.sku)
    throw new Error('Reviewed intake facts and the batch SKU cannot be rewritten.');
  if(['custodyTermsId','custodyTermsSnapshot'].some(key=>current.data[key]!==data[key]))
    throw new Error('Custody terms are frozen at intake.');
  const immutable = current.status === 'settled' ? Object.keys(data)
    : current.status === 'sold' ? ['consignorId','sku','askingPriceCents','consignorShareBps','saleCents','saleDate'] : ['consignorId'];
  if (immutable.some(key => current.data[key] !== data[key])) throw new Error('Recorded sale facts and the original consignor cannot be changed.');
}

export function consignmentPeriod(month:string) {
  if(!/^(?:19|20|21)\d{2}-(?:0[1-9]|1[0-2])$/.test(month))throw new Error('CONSIGNMENT_DATE_INVALID');
  const start=month+'-01';
  const [year,number]=month.split('-').map(Number);
  const nextStart=new Date(Date.UTC(year,number,1)).toISOString().slice(0,10);
  const through=new Date(Date.UTC(year,number,0)).toISOString().slice(0,10);
  return {start,through,nextStart};
}
type LedgerRow={id:string;status:string;data:Data};
type AdjustmentRow={id:string;data:Data};
export function validateClosedSaleAdjustment(command:Data,statement:Data,sale:Data,utcToday:string) {
  if(typeof sale.saleDate!=='string'||sale.consignorId!==statement.consignorId||
    sale.saleDate<String(statement.periodStart)||sale.saleDate>String(statement.periodThrough))
    throw new Error('Choose the closed statement that includes the original sale.');
  if(String(command.externalDate)<sale.saleDate||String(command.externalDate)>utcToday)
    throw new Error('Use an external evidence date from the sale through today (UTC).');
  const share=consignmentAllocation(integer(sale.saleCents,1,dollarsLimit),integer(sale.consignorShareBps,0,10_000))
    .consignorCents;
  const amount=integer(command.adjustmentCents,-dollarsLimit,dollarsLimit);
  if(amount===0||Math.abs(amount)>share)throw new Error('The adjustment must be nonzero and cannot exceed the original consignor share.');
  return share;
}
export function snapshotConsignmentPeriod(month:string,rows:readonly LedgerRow[],adjustments:readonly AdjustmentRow[]=[]) {
  const {start,through}=consignmentPeriod(month);
  const events:Array<{id:string;kind:'sale'|'paid'|'refund'|'adjustment';on:string;cents:number}>=[];
  let opening=0,sales=0,paid=0,refunds=0,saleCount=0,paidCount=0,refundCount=0,adjustmentCents=0,adjustmentCount=0;
  const include=(id:string,kind:'sale'|'paid'|'refund'|'adjustment',on:string,cents:number)=>{
    if(on>through)return;
    events.push({id,kind,on,cents});
    if(on<start){opening+=kind==='sale'||kind==='adjustment'?cents:-cents;return;}
    if(kind==='sale'){sales+=cents;saleCount++;}
    else if(kind==='paid'){paid+=cents;paidCount++;}
    else if(kind==='refund'){refunds+=cents;refundCount++;}
    else {adjustmentCents+=cents;adjustmentCount++;}
  };
  for(const row of [...rows].sort((a,b)=>a.id.localeCompare(b.id))) {
    const soldOn=date(row.data.saleDate);
    const split=consignmentAllocation(integer(row.data.saleCents,1,dollarsLimit),integer(row.data.consignorShareBps,0,10_000));
    if(soldOn>through)continue;
    include(row.id,'sale',soldOn,split.consignorCents);
    if(row.status==='settled'){
      const settledOn=date(row.data.settledDate);
      if(settledOn<soldOn)throw new Error('A settlement predates its sale.');
      include(row.id,'paid',settledOn,split.consignorCents);
    } else if(row.status==='sale_returned'){
      const refundedOn=date(row.data.returnDate);
      if(refundedOn<soldOn||row.data.returnConsignorCents!==split.consignorCents)
        throw new Error('A return does not match its original sale.');
      include(row.id,'refund',refundedOn,split.consignorCents);
    } else if(row.status!=='sold')throw new Error('A stock record is not a completed ledger sale.');
  }
  for(const row of [...adjustments].sort((a,b)=>a.id.localeCompare(b.id))){
    const signed=integer(row.data.adjustmentCents,-dollarsLimit,dollarsLimit);
    if(signed===0)throw new Error('A recorded adjustment has no amount.');
    include(row.id,'adjustment',date(row.data.effectiveOn),signed);
  }
  const closing=opening+sales-paid-refunds+adjustmentCents;
  if([opening,sales,paid,refunds,closing,adjustmentCents].some(amount=>!Number.isSafeInteger(amount))||
    [sales,paid,refunds].some(amount=>amount<0))
    throw new Error('The ledger totals could not be reconciled.');
  return {totals:{periodStart:start,periodThrough:through,openingCents:opening,salePayableCents:sales,
    recordedPaidCents:paid,recordedReturnCents:refunds,closingCents:closing,saleCount,paidCount,refundCount,adjustmentCents,adjustmentCount},events};
}

const receiptItemId=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export type CheckoutLine={id:string;version:number;askingCents:number};
export function readConsignmentCheckoutLines(wire:unknown):CheckoutLine[]{
  if(typeof wire!=='string'||wire.length>2000)throw new Error('CONSIGNMENT_FIELDS_INVALID');
  let input:unknown;
  try {input=JSON.parse(wire);}catch{throw new Error('CONSIGNMENT_FIELDS_INVALID');}
  if(!Array.isArray(input)||input.length<1||input.length>8)throw new Error('CONSIGNMENT_FIELDS_INVALID');
  const lines=input.map(line=>{
    const d=strict(line,['id','version','askingCents']);
    const id=textField(d.id,36);
    if(!receiptItemId.test(id))throw new Error('CONSIGNMENT_FIELDS_INVALID');
    return {id,version:integer(d.version,1,2_147_483_647),askingCents:integer(d.askingCents,1,dollarsLimit)};
  });
  if(new Set(lines.map(line=>line.id)).size!==lines.length)throw new Error('CONSIGNMENT_FIELDS_INVALID');
  return lines.sort((a,b)=>a.id.localeCompare(b.id));
}
export function validateRecordedConsignmentTender(data:Data,proceeds:number) {
  const tax=integer(data.externalTaxCents,0,dollarsLimit);
  const pricing=consignmentCheckoutPricing(readConsignmentCheckoutLines(data.itemRefs),data.pricingReview===null?undefined:data.pricingReview);
  if(pricing.taxCents!==undefined&&tax!==pricing.taxCents)throw new Error('Tax must equal the reviewed basket rate calculation.');
  if(!Number.isSafeInteger(proceeds)||proceeds!==pricing.proceedsCents||proceeds<=0||data.recordedTenderCents!==proceeds+tax)
    throw new Error('The already recorded tender must equal reviewed item proceeds plus recorded tax.');
}

export function prepareConsignmentPayoutLines(rows:readonly LedgerRow[],closedCents:number) {
  if(!Number.isSafeInteger(closedCents)||closedCents<=0||!rows.length||rows.length>24)
    throw new Error('Only a positive, itemized payable of up to 24 stock records can be prepared.');
  let total=0;
  const payouts=rows.map(row=>{
    if(row.status!=='sold')throw new Error('At least one original sale is no longer unpaid.');
    const {consignorCents}=consignmentAllocation(integer(row.data.saleCents,1,dollarsLimit),integer(row.data.consignorShareBps,0,10_000));
    if(consignorCents<=0)return null;
    total+=consignorCents;
    return {id:row.id,consignorCents};
  }).filter((line):line is NonNullable<typeof line>=>line!==null).sort((a,b)=>a.id.localeCompare(b.id));
  if(total!==closedCents)throw new Error('Current unpaid items do not match the exact closed balance. Refer the difference to finance.');
  return {payouts,total};
}
export function validateConsignmentPayoutRecorded(periodThrough:string,externalPaidOn:string,utcToday:string,expectedCents:number,actualCents:number) {
  if(externalPaidOn<=periodThrough||externalPaidOn>utcToday)
    throw new Error('Use the actual external payout date after the statement and no later than today (UTC).');
  if(!Number.isSafeInteger(actualCents)||actualCents<=0||actualCents!==expectedCents)
    throw new Error('The external payout must match the full worksheet amount exactly.');
}
export const consignmentContract = {
  payout_approval_request:{initial:'recorded',managerOnly:true,transitions:{recorded:[]},parse:parsePayoutApprovalRequest},
  payout_approval_decision:{initial:'recorded',managerOnly:true,transitions:{recorded:[]},parse:parsePayoutApprovalDecision},
  pos_refund_association:{initial:'recorded',managerOnly:true,transitions:{recorded:[]},parse:parsePosRefundAssociation},
  pos_reconciliation_receipt:{initial:'recorded',managerOnly:true,transitions:{recorded:[]},parse:parsePosReconciliationReceipt},
  location_cycle_count:{initial:'recorded',managerOnly:true,transitions:{recorded:[]},parse:parseLocationCount},
  location_count_review:{initial:'reviewed',managerOnly:true,transitions:{reviewed:[]},parse:parseLocationReview},
  owned_stock_movement:{initial:'recorded',managerOnly:true,transitions:{recorded:[]},parse:parseOwnedMovement},
  owned_intake:{initial:'recorded',managerOnly:true,transitions:{recorded:[]},parse:parseConsignmentOwnedIntake},
  owned_stock_item:{initial:'received',managerOnly:true,transitions:{received:[]},parse:(_raw:unknown):Data=>{throw new Error('CONSIGNMENT_OWNED_INTAKE_INVALID');}},
  markdown_plan:{initial:'scheduled',managerOnly:true,transitions:{scheduled:[]},parse:parseConsignmentMarkdownPlan},
  markdown_batch_plan:{initial:'scheduled',managerOnly:true,transitions:{scheduled:[]},parse:parseConsignmentMarkdownBatch},
  markdown_batch_application:{initial:'applied',managerOnly:true,transitions:{applied:[]},parse:parseConsignmentMarkdownBatchApply},
  markdown_withdrawal:{initial:'withdrawn',managerOnly:true,transitions:{withdrawn:[]},parse:parseConsignmentMarkdownWithdrawal},
  markdown_application:{initial:'applied',managerOnly:true,transitions:{applied:[]},parse:parseConsignmentMarkdownApply},
  bin_transfer:{initial:'recorded',managerOnly:true,transitions:{recorded:[]},parse:parseConsignmentBinTransfer},
  custody_terms:{initial:'recorded',managerOnly:true,transitions:{recorded:[]},parse:parseConsignmentCustodyTerms,parent:{kind:'consignor',field:'consignorId'}},
  pickup_queue_review:{initial:'recorded',managerOnly:true,transitions:{recorded:[]},parse:parseConsignmentPickupReview},
  cycle_discrepancy_review:{initial:'reviewed',managerOnly:true,transitions:{reviewed:[]},parse:parseConsignmentDiscrepancyReview},
  cycle_count:{
    initial:'recorded',managerOnly:true,transitions:{recorded:[]},
    parse:parseConsignmentCycleCount,
    validateState(_next:Stage,current?:Stage){
      if(current)throw new Error('A sealed cycle count cannot be rewritten.');
    },
  },
  payout_worksheet:{
    initial:'draft',managerOnly:true,transitions:{draft:[]},
    parent:{kind:'consignor',field:'consignorId'},
    parse(raw:unknown):Data{
      const r=strict(raw,['consignorId','statementId']);
      return {consignorId:textField(r.consignorId,36),statementId:textField(r.statementId,36)};
    },
  },
  recorded_batch_payout:{
    initial:'recorded',managerOnly:true,transitions:{recorded:[]},
    parse(raw:unknown):Data{
      const r=strict(raw,['worksheetId','externalPayoutRef','externalPaidOn','recordedPayoutCents','externalMethod']);
      if(r.externalMethod!=='external_check'&&r.externalMethod!=='external_transfer'&&r.externalMethod!=='external_cash')
        throw new Error('CONSIGNMENT_FIELDS_INVALID');
      return {worksheetId:textField(r.worksheetId,36),externalPayoutRef:textField(r.externalPayoutRef,90),
        externalPaidOn:date(r.externalPaidOn),recordedPayoutCents:integer(r.recordedPayoutCents,1,24*dollarsLimit),externalMethod:r.externalMethod};
    },
  },
  return_medium_review:{initial:'recorded',managerOnly:true,transitions:{recorded:[]},parse:(data:unknown)=>parseReturnMediumReview(data)},
  checkout_line_return:{
    initial:'recorded',managerOnly:true,transitions:{recorded:[]},
    parse(raw:unknown):Data{
      const r=strict(raw,['checkoutId','stockId','expectedVersion','originalReference','refundReference','returnDate',
        'refundedItemCents','disposition','reason','reviewed']);
      for(const key of ['checkoutId','stockId'])if(typeof r[key]!=='string'||!receiptItemId.test(String(r[key])))
        throw new Error('CONSIGNMENT_FIELDS_INVALID');
      if(r.reviewed!==true||!['quarantine','returned_to_consignor'].includes(String(r.disposition)))throw new Error('CONSIGNMENT_FIELDS_INVALID');
      const reason=textField(r.reason,180);
      if(reason.length<8)throw new Error('CONSIGNMENT_FIELDS_INVALID');
      return {checkoutId:r.checkoutId,stockId:r.stockId,expectedVersion:integer(r.expectedVersion,1,2147483647),
        originalReference:textField(r.originalReference,90),refundReference:textField(r.refundReference,90),returnDate:date(r.returnDate),
        refundedItemCents:integer(r.refundedItemCents,1,dollarsLimit),disposition:r.disposition,reason};
    },
  },
  recorded_cart:{
    initial:'recorded',transitions:{recorded:[]},
    parse(raw:unknown):Data{
      const linked=typeof raw==='object'&&raw!==null&&Object.hasOwn(raw,'drawerShiftId');
      const priced=typeof raw==='object'&&raw!==null&&Object.hasOwn(raw,'pricingReview');
      const r=strict(raw,['tenderReference','tenderMethod','recordedOn','itemRefs','externalTaxCents','recordedTenderCents',...(linked?['drawerShiftId']:[]),...(priced?['pricingReview']:[])]);
      const refs=readConsignmentCheckoutLines(r.itemRefs);
      const pricing=consignmentCheckoutPricing(refs,priced?r.pricingReview:undefined);
      if(linked&&(r.tenderMethod!=='cash'||typeof r.drawerShiftId!=='string'||!receiptItemId.test(r.drawerShiftId)))
        throw new Error('CONSIGNMENT_FIELDS_INVALID');
      if(r.tenderMethod!=='cash'&&r.tenderMethod!=='external_card')throw new Error('CONSIGNMENT_FIELDS_INVALID');
      return {tenderReference:textField(r.tenderReference,90),tenderMethod:r.tenderMethod,recordedOn:date(r.recordedOn),
        itemRefs:JSON.stringify(refs),...(pricing.canonicalReview?{pricingReview:pricing.canonicalReview}:{}),externalTaxCents:integer(r.externalTaxCents,0,dollarsLimit),
        recordedTenderCents:integer(r.recordedTenderCents,1,9*dollarsLimit),
        ...(linked?{drawerShiftId:r.drawerShiftId}:{})};
    },
    validateState(_next:Stage,current?:Stage){
      if(current)throw new Error('An OperatorOS checkout receipt cannot be rewritten.');
    },
  },
  pos_review: {
    initial:'recorded', managerOnly:true, transitions:{recorded:[]},
    parse(raw:unknown):Data {
      const r=strict(raw,['sourceSha256','totalRows','reviewed','duplicates','conflicts','invalid','unresolved','saleBasisCents','refundBasisCents']);
      if(typeof r.sourceSha256!=='string'||!/^[0-9a-f]{64}$/.test(r.sourceSha256))throw new Error('CONSIGNMENT_FINGERPRINT_INVALID');
      const totalRows=integer(r.totalRows,1,1000);
      const breakdown=['reviewed','duplicates','conflicts','invalid','unresolved'].map(k=>integer(r[k],0,totalRows));
      if(breakdown.reduce((a,b)=>a+b,0)!==totalRows)throw new Error('CONSIGNMENT_REVIEW_COUNTS_INVALID');
      const saleBasisCents=integer(r.saleBasisCents,0,breakdown[0]*100_000_000),refundBasisCents=integer(r.refundBasisCents,0,breakdown[0]*100_000_000);
      if(saleBasisCents+refundBasisCents>breakdown[0]*100_000_000||saleBasisCents+refundBasisCents<breakdown[0])throw new Error('CONSIGNMENT_REVIEW_TOTALS_INVALID');
      return {...r,saleBasisCents,refundBasisCents};
    },
    validateState(_next:Stage,current?:Stage){if(current)throw new Error('A recorded POS review receipt cannot be rewritten.');},
  },
  intake_split_cohort:{initial:'recorded',managerOnly:true,transitions:{recorded:[]},parse:parseConsignmentSplitCohort,parent:{kind:'consignor',field:'consignorId'}},
  intake_split_exception:{initial:'recorded',managerOnly:true,transitions:{recorded:[]},parse:parseConsignmentSplitException,parent:{kind:'consignor',field:'consignorId'}},
  intake_floor_resolution:{initial:'recorded',managerOnly:true,transitions:{recorded:[]},parse:parseConsignmentIntakeFloorResolution},
  intake_review:{initial:'recorded',managerOnly:true,transitions:{recorded:[]},parse:parseConsignmentIntakeReview},
  batch_intake:{initial:'recorded',managerOnly:true,transitions:{recorded:[]},parse:parseConsignmentBatchIntake,parent:{kind:'consignor',field:'consignorId'}},
  pos_unknown_resolution:{initial:'resolved',managerOnly:true,transitions:{resolved:[]},parse:parseConsignmentPosUnknownResolution},
  pos_sale_association:{initial:'recorded',managerOnly:true,transitions:{recorded:[]},parse:parseConsignmentPosAssociation},
  pos_evidence_review: {
    initial:'recorded',managerOnly:true,transitions:{recorded:[]},
    parse(raw:unknown):Data{
      const mappingVersion=raw&&typeof raw==='object'&&!Array.isArray(raw)?(raw as Record<string,unknown>).mappingVersion:null;
      const r=strict(raw,['sourceSha256','mappingVersion',...CONSIGNMENT_POS_CHUNKS,
        ...(mappingVersion===CONSIGNMENT_MAPPED_POS_MAPPING?CONSIGNMENT_MAPPED_POS_FIELDS:[]),
        'totalRows','reviewed','duplicates','conflicts','invalid','unresolved','saleBasisCents','refundBasisCents']);
      if(typeof r.sourceSha256!=='string'||!/^[0-9a-f]{64}$/.test(r.sourceSha256))throw new Error('CONSIGNMENT_FINGERPRINT_INVALID');
      const {summary}=decodeConsignmentPosEvidence(r);
      if(Object.entries(summary).some(([key,value])=>r[key]!==value))throw new Error('CONSIGNMENT_EVIDENCE_INVALID');
      return {...r,...summary};
    },
    validateState(_next:Stage,current?:Stage){
      if(current)throw new Error('A recorded POS evidence snapshot cannot be rewritten.');
    },
  },
  consignor: {
    parse(raw:unknown):Data {
      const row = strict(raw, ['reference']);
      return {reference:textField(row.reference, 80)};
    },
    initial: 'active',
    transitions: {active: []},
  },
  period_adjustment:{
    initial:'recorded',managerOnly:true,transitions:{recorded:[]},
    parent:{kind:'consignor',field:'consignorId'},
    parse(raw:unknown):Data {
      const data=strict(raw,['consignorId','statementId','saleId','adjustmentCents','externalDate','reference','reason']);
      const adjustmentCents=integer(data.adjustmentCents,-dollarsLimit,dollarsLimit);
      if(adjustmentCents===0)throw new Error('CONSIGNMENT_FIELDS_INVALID');
      return {consignorId:textField(data.consignorId,36),statementId:textField(data.statementId,36),saleId:textField(data.saleId,36),
        adjustmentCents,externalDate:date(data.externalDate),reference:textField(data.reference,90),reason:textField(data.reason,180)};
    },
  },
  period_statement:{
    initial:'closed',managerOnly:true,transitions:{closed:[]},
    parent:{kind:'consignor',field:'consignorId'},
    parse(raw:unknown):Data{
      const reviewed=typeof raw==='object'&&raw!==null&&Object.hasOwn(raw,'reviewDigest');
      const data=strict(raw,reviewed?['consignorId','month','reviewDigest']:['consignorId','month']);
      const month=textField(data.month,7);
      consignmentPeriod(month);
      if(reviewed&&(typeof data.reviewDigest!=='string'||! /^[a-f0-9]{64}$/.test(data.reviewDigest)))throw new Error('CONSIGNMENT_FIELDS_INVALID');
      return {consignorId:textField(data.consignorId,36),month,...(reviewed?{reviewDigest:data.reviewDigest}:{})};
    },
    validateState(_next:Stage,current?:Stage){
      if(current)throw new Error('Closed periods cannot be rewritten.');
    },
  },
  consignor_agreement: {
    parse(raw:unknown):Data {
      const row=strict(raw,['consignorId','effectiveOn','consignorShareBps']);
      return {consignorId:textField(row.consignorId,36),effectiveOn:date(row.effectiveOn),consignorShareBps:integer(row.consignorShareBps,0,10_000)};
    },
    initial:'recorded',managerWriteOnly:true,transitions:{recorded:[]},
    parent:{kind:'consignor',field:'consignorId'},
    validateState(_next:Stage,current?:Stage) {
      if(current)throw new Error('Agreements are immutable. Record a later effective date to change a split.');
    },
  },
  stock_item: {
    parse: parseStock,
    initial: 'received',
    transitions: {received:['on_floor','returned','withdrawn'],on_floor:['sold','returned','held','withdrawn'],held:['on_floor','sold'],sold:['settled','sale_returned'],settled:[],sale_returned:[],returned:[],withdrawn:['picked_up','donated'],picked_up:[],donated:[]},
    parent: {kind:'consignor',field:'consignorId'},
    validateState: validateStock,
  },
};
