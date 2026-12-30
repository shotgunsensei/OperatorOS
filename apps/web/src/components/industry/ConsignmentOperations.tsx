'use client';
import {ArrowDownLeft,PackageCheck,ScanLine} from 'lucide-react';

import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import {consignmentCheckoutPricing} from '@operatoros/sdk/consignment-checkout-pricing';
import { getActiveTenantId } from '@/lib/auth';
import ConsignmentCashChangePreview from './ConsignmentCashChangePreview';
import {ConsignorPayoutRelease} from './ConsignorPayoutPortal';
import {ConsignorArchiveRelease} from './ConsignorArchivePortal';
import ConsignorArchiveBatchRevocation from './ConsignorArchiveBatchRevocation';
import {ConsignorRelease} from './ConsignorPortal';
import {cashReviewExpiry} from './consignment-cash-change-preview';
import {changeTenderDraft,emptyTenderDraft,reviewedTenderTotal,type CheckoutTenderDraft} from './consignment-quick-tender-total';
import {makeUnpaidBasket,readUnpaidBasket,matchUnpaidBasket,unpaidBasketKey,type UnpaidBasketMarker} from './consignment-unpaid-basket';
import { buttonStyles, cardStyle, semantic, space } from '@/lib/design-tokens';
import PosReviewDesk from './PosReviewDesk';
import ConsignmentLocationCount from './ConsignmentLocationCount';
import ConsignmentMixedShelfCount from './ConsignmentMixedShelfCount';
import ConsignmentCycleCount from './ConsignmentCycleCount';
import ConsignmentMarkdowns from './ConsignmentMarkdowns';
import ConsignmentStockBins from './ConsignmentStockBins';
import ConsignmentPeriodJournal from './ConsignmentPeriodJournal';
import ConsignmentPeriodCloseReview from './ConsignmentPeriodCloseReview';
import ConsignmentStockReport,{type AgedMarkdownPin} from './ConsignmentStockReport';
import ConsignmentPayableProof from './ConsignmentPayableProof';
import ConsignmentPickupDesk from './ConsignmentPickupDesk';
import type {RetrievalPartyPin} from './ConsignmentPickupRetrieval';
import {nextMatchedIntakeStock} from './consignment-handoff-tag';
import ConsignmentOwnedIntake from './ConsignmentOwnedIntake';
import ConsignmentBatchIntake from './ConsignmentBatchIntake';
import ConsignmentOverrideReview from './ConsignmentOverrideReview';
import ConsignmentNativeCashDrops from './ConsignmentNativeCashDrops';
import ConsignmentCashDropPlanning from './ConsignmentCashDropPlanning';
import ConsignmentCreditTenderReadiness from './ConsignmentCreditTenderReadiness';
import ConsignmentRoleMatrix from './ConsignmentRoleMatrix';
import {ConsignmentReturnFinanceQueue} from './ConsignmentReturnFinanceCase';
import ConsignmentSplitException from './ConsignmentSplitException';
import ConsignmentCheckoutRecovery,{type CheckoutRecoveryAttempt} from './ConsignmentCheckoutRecovery';
import {checkoutMarkerKey,makeCheckoutMarker,readCheckoutMarker,type CheckoutRecoveryMarker} from './consignment-checkout-reload-marker';
import ConsignmentCheckoutLineReturn from './ConsignmentCheckoutLineReturn';
import ConsignmentReturnCounter,{type ReturnBatchStart} from './ConsignmentReturnCounter';
import ConsignmentReceiptCopy from './ConsignmentReceiptCopy';
import ConsignmentExactReceiptLookup from './ConsignmentExactReceiptLookup';
import ConsignmentConsignorCounter from './ConsignmentConsignorCounter';
import ConsignmentNewConsignor,{type NewConsignorReceipt} from './ConsignmentNewConsignor';
import ConsignmentFutureTermsCohort from './ConsignmentFutureTermsCohort';
import ConsignmentAgreementDocument from './ConsignmentAgreementDocument';
import ConsignmentAgreementBatch from './ConsignmentAgreementBatch';
import ConsignmentQuarantineHandoffBatch from './ConsignmentQuarantineHandoffBatch';
import ConsignmentQuarantinePlacementBatch from './ConsignmentQuarantinePlacementBatch';
import ConsignmentCustodyTerms,{FrozenCustodyTerms} from './ConsignmentCustodyTerms';
import ConsignmentCashShift from './ConsignmentCashShift';
import ConsignmentDayDesk from './ConsignmentDayDesk';
import ConsignmentExpiredHoldDesk from './ConsignmentExpiredHoldDesk';
import ConsignmentUnpaidHoldBatch from './ConsignmentUnpaidHoldBatch';
import ConsignmentResumeHolds from './ConsignmentResumeHolds';
import ConsignmentUnpaidHoldRelease from './ConsignmentUnpaidHoldRelease';
import ConsignmentCheckoutTagScanner from './ConsignmentCheckoutTagScanner';
import ConsignmentStoreCredit from './ConsignmentStoreCredit';
import ConsignmentDrawerReview from './ConsignmentDrawerReview';
import { useIndustryRecords,type IndustryRecord } from './useIndustryRecords';
import {intakePricePreview} from './consignment-intake-price-preview';
import {latestPayoutStatement,exactPayoutWorksheet,exactPayoutReceipt,type PayoutEvidence} from './consignment-payout-exact-receipt';
import ConsignmentPayoutApproval,{payoutApprovalAllowsRecording} from './ConsignmentPayoutApproval';
import ConsignmentIndependentPayoutDesk from './ConsignmentIndependentPayoutDesk';
import ConsignmentPayoutReadback from './ConsignmentPayoutReadback';
import ConsignmentCameraScan from './ConsignmentCameraScan';
import ConsignmentFloorTagBatch from './ConsignmentFloorTagBatch';
import ConsignmentScannerCalibration from './ConsignmentScannerCalibration';
import ConsignmentPrivateIntakePhoto from './ConsignmentPrivateIntakePhoto';
import ConsignmentManualFloorRelease,{canReviewManualFloor} from './ConsignmentManualFloorRelease';
import ConsignmentManualFloorPlacement,{canPlaceManualFloor} from './ConsignmentManualFloorPlacement';
import ConsignmentManualFloorPlacementBatch from './ConsignmentManualFloorPlacementBatch';
import ConsignmentManualFloorBatch from './ConsignmentManualFloorBatch';
import ConsignmentReceivingLocation,{canReceiveIntoBin} from './ConsignmentReceivingLocation';
import {ConsignmentManualReceivingLabels} from './ConsignmentIntakeCustodyLabels';
import ConsignmentReceivedCatalogCorrection,{canCorrectReceivedCatalog,ConsignmentReceivedCatalogBatch} from './ConsignmentReceivedCatalogCorrection';
import ConsignmentMixedTagDesk from './ConsignmentMixedTagDesk';
import { canPrintThermalStockTag, consignmentLabelDocument, matchConsignmentTag, stockTagCode128, consignmentWideCode128LabelDocument } from './consignment-label';

const usd = new Intl.NumberFormat('en-US', {style:'currency',currency:'USD'});
const panel:CSSProperties = {...cardStyle, padding:space.md, display:'grid',gap:space.sm,alignContent:'start',minWidth:0};
const grid:CSSProperties = {display:'grid',gap:space.md,gridTemplateColumns:'repeat(2,minmax(0,1fr))',alignItems:'start'};
const row:CSSProperties = {display:'flex',alignItems:'center',gap:space.sm,flexWrap:'wrap'};
const field:CSSProperties = {display:'grid',gap:4};
const money = (value: number) => usd.format(value/100);
const stage: Record<string,string> = {received:'Received',on_floor:'On floor',held:'Held',sold:'Sale logged',settled:'Settlement recorded',sale_returned:'Sale reversed',returned:'Returned to consignor',withdrawn:'Awaiting pickup',picked_up:'Pickup completed',donated:'Authorized donation recorded'};
const tabs = ['Inventory','Checkout','Consignors','Settlements','POS review','Cycle count','Markdowns','Stock bins','Stock report','Payable proof','Pickup queue','Batch intake','Drawer reviews','Period journal','Store credit','Override reviews','Day desk'] as const;
type Tab = typeof tabs[number];
type PricingDraft={quote:string;enabled:boolean;rate:string;reason:string;discounts:Record<string,string>};
function amount(value: string, maximum: number, minimum: number) {
  if (!/^\d{1,6}(?:\.\d{1,2})?$/.test(value)) throw new Error('Enter an amount with up to two decimal places.');
  const [whole,fraction=''] = value.split('.');
  const cents = Number(whole)*100 + Number(fraction.padEnd(2,'0'));
  if (cents < minimum || cents > maximum) throw new Error('Enter an amount within the stated limits.');
  return cents;
}
function text(form: FormData, key: string) { return String(form.get(key) ?? '').trim(); }
function checkoutMoney(value:string,maximum:number,minimum:number) {
  if(!/^\d{1,8}(?:\.\d{1,2})?$/.test(value))throw new Error('Enter an amount in USD with at most two decimal places.');
  const [whole,decimal='']=value.split('.');
  const cents=Number(whole)*100+Number(decimal.padEnd(2,'0'));
  if(cents<minimum||cents>maximum)throw new Error('The amount is outside the supported range.');
  return cents;
}
function receiptLines(value:unknown):Array<{id:string;title:string;sku:string;proceedsCents:number;askingCents?:number;discountCents?:number;consignorShareBps?:number}>{
  if(typeof value!=='string'||value.length>5000)return [];
  try{
    const rows=JSON.parse(value);
    if(!Array.isArray(rows)||rows.length>8)return [];
    if(rows.some(row=>!row||typeof row.id!=='string'||typeof row.title!=='string'||typeof row.sku!=='string'||
      !Number.isSafeInteger(row.proceedsCents)||row.proceedsCents<=0))return [];
    return rows;
  }catch{return [];}
}

function matchesCheckoutReceipt(saved:IndustryRecord,attempt:CheckoutRecoveryAttempt,basket:IndustryRecord[]){
  const {data}=saved, original=attempt.data;
  if(saved.tenantId!==attempt.tenantId||saved.kind!=='recorded_cart'||saved.status!=='recorded'||saved.version!==1||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(saved.id)||
    data.tenderReference!==original.tenderReference||data.tenderMethod!==original.tenderMethod||data.recordedOn!==original.recordedOn||
    data.externalTaxCents!==original.externalTaxCents||data.recordedTenderCents!==original.recordedTenderCents||
    (data.drawerShiftId??null)!==(original.drawerShiftId??null)||(data.pricingReview??null)!==(original.pricingReview??null)||data.itemCount!==basket.length||
    typeof data.itemRefs!=='string'||data.itemRefs.length>2000)return false;
  const lines=receiptLines(data.receiptLines);
  const expected=new Map(basket.map(item=>[item.id,item]));
  if(expected.size!==basket.length||lines.length!==basket.length||new Set(lines.map(line=>line.id)).size!==basket.length)return false;
  const proceeds=lines.reduce((sum,line)=>sum+line.proceedsCents,0);
  if(data.proceedsCents!==proceeds||proceeds+original.externalTaxCents!==original.recordedTenderCents)return false;
  let priced:ReturnType<typeof consignmentCheckoutPricing>;
  try{priced=consignmentCheckoutPricing(basket.map(r=>({id:r.id,askingCents:Number(r.data.askingPriceCents)})),original.pricingReview);}
  catch{return false;}
  if(priced.proceedsCents!==proceeds||(priced.taxCents!==undefined&&priced.taxCents!==original.externalTaxCents))return false;
  const allLinesMatch=lines.every(line=>{
    const item=expected.get(line.id),net=priced.netLines.find(row=>row.id===line.id);
    return item&&net&&item.data.sku===line.sku&&item.title===line.title&&net.proceedsCents===line.proceedsCents&&
      (!priced.review||(line.askingCents===net.askingCents&&line.discountCents===net.discountCents&&line.consignorShareBps===item.data.consignorShareBps));
  });
  if(!allLinesMatch)return false;
  try{
    // The server sorts the stored reference array, so compare exact lines independent of order.
    const refs=JSON.parse(data.itemRefs);
    return Array.isArray(refs)&&refs.length===basket.length&&new Set(refs.map(ref=>ref?.id)).size===basket.length&&refs.every(ref=>{
      const item=ref&&typeof ref.id==='string'?expected.get(ref.id):null;
      return item&&item.version===ref.version&&item.data.askingPriceCents===ref.askingCents;
    });
  }catch{return false;}
}

export default function ConsignmentOperations({tenantId,canWrite}:{tenantId:string;canWrite:boolean}) {
  const ops=useIndustryRecords('consignment',tenantId,canWrite);
  const [tab,setTab]=useState<Tab>('Inventory');
  const [batchNotice,setBatchNotice]=useState('');
  const [cashShift,setCashShift]=useState<{tenantId:string;id:string}|null>(null);
  const [markdownNotice,setMarkdownNotice]=useState('');
  const [agedBatch,setAgedBatch]=useState<{tenantId:string;pins:AgedMarkdownPin[]}|null>(null);
  const [agedMarkdown,setAgedMarkdown]=useState<(AgedMarkdownPin&{tenantId:string})|null>(null);
  const [binNotice,setBinNotice]=useState('');
  const [tagPrintBusy,setTagPrintBusy]=useState(false),[tagPrintError,setTagPrintError]=useState('');
  const [stageFilter,setStageFilter]=useState('all');
  const [search,setSearch]=useState('');
  const [scan,setScan]=useState('');
  const scanInput=useRef<HTMLInputElement>(null);
  const receiveInput=useRef<HTMLInputElement>(null);
  const consignorNameInput=useRef<HTMLInputElement>(null);
  const counterHeading=useRef<HTMLHeadingElement>(null);
  const receiptsHeading=useRef<HTMLHeadingElement>(null);
  const phoneTools=useRef<HTMLButtonElement>(null);
  const [counterFocus,setCounterFocus]=useState<'scan'|'receive'|'consignor'|'returns'|null>(null);
  const [,setClock]=useState(0);
  useEffect(()=>{
    if(!ops.records.some(record=>record.kind==='stock_item'&&record.status==='held'))return;
    const interval=setInterval(()=>setClock(value=>value+1),15_000);
    return ()=>clearInterval(interval);
  },[ops.records]);
  const [scannedSku,setScannedSku]=useState('');
  const [settlementConsignor,setSettlementConsignor]=useState('');
  const [focusedWorksheet,setFocusedWorksheet]=useState('');
  const [pendingPayouts,setPendingPayouts]=useState<Record<string,PayoutEvidence>>({});
  const [recoveredPayouts,setRecoveredPayouts]=useState<Record<string,IndustryRecord>>({});
  useEffect(()=>{setPendingPayouts({});setRecoveredPayouts({});},[tenantId]);
  useEffect(()=>{
    if(tab!=='Settlements'||!focusedWorksheet)return;
    const target=document.getElementById('consignment-worksheet-'+focusedWorksheet);
    if(target instanceof HTMLDetailsElement){
      target.open=true;
      target.querySelector('summary')?.focus();
      target.scrollIntoView({block:'nearest'});
      setFocusedWorksheet('');
    }
  },[tab,focusedWorksheet]);

  const [correctionStatement,setCorrectionStatement]=useState(''),[correctionSale,setCorrectionSale]=useState('');
  const [selected,setSelected]=useState<string|null>(null);
  const [intakeConsignor,setIntakeConsignor]=useState('');
  const [pickupConsignor,setPickupConsignor]=useState<{tenantId:string;party:RetrievalPartyPin}|null>(null);
  const [batchConsignor,setBatchConsignor]=useState<{tenantId:string;id:string}|null>(null);
  const [repeatIntake,setRepeatIntake]=useState(false);
  const [newConsignorSetup,setNewConsignorSetup]=useState<{tenantId:string;receipt:NewConsignorReceipt}|null>(null);
  useEffect(()=>setNewConsignorSetup(null),[tenantId]);
  useEffect(()=>{setBatchConsignor(null);setRepeatIntake(false);setIntakeConsignor('');},[tenantId]);
  useEffect(()=>{if(tab!=='Batch intake')setBatchConsignor(null);},[tab]);
  const [intakeSku,setIntakeSku]=useState(''),[intakePrice,setIntakePrice]=useState(''),[intakeManualSplit,setIntakeManualSplit]=useState('');
  const intakePriceRef=useRef<HTMLInputElement>(null);
  const [basketIds,setBasketIds]=useState<string[]>([]);
  const [basketCancelling,setBasketCancelling]=useState(false);
  const [batchHolding,setBatchHolding]=useState(false);
  const [savedUnpaid,setSavedUnpaid]=useState<UnpaidBasketMarker|null>(null);
  const restoreBasket=savedUnpaid?.tenantId===tenantId?savedUnpaid:null;
  const [,setBasketExpiryTick]=useState(0);
  const [checkoutDraft,setCheckoutDraft]=useState<CheckoutTenderDraft|null>(null);
  const [pricingDraft,setPricingDraft]=useState<PricingDraft|null>(null);
  const [savedReceipt,setSavedReceipt]=useState('');
  const [recovery,setRecovery]=useState<CheckoutRecoveryMarker|null>(null);
  const [checkoutReference,setCheckoutReference]=useState('');
  const [recoveryReadyTenant,setRecoveryReadyTenant]=useState('');
  const [recoveryUnreadable,setRecoveryUnreadable]=useState(false);
  const [checkoutInFlight,setCheckoutInFlight]=useState(false);
  const checkoutSubmitting=useRef(false);
  const [recoveredNotice,setRecoveredNotice]=useState('');
  const pendingCheckout=recovery?.tenantId===tenantId?recovery:null;
  const checkoutBlocked=!!pendingCheckout||recoveryReadyTenant!==tenantId||recoveryUnreadable||checkoutInFlight;
  useEffect(()=>{
    setBasketCancelling(false);setBatchHolding(false);setRecovery(null);setCheckoutReference('');setRecoveryUnreadable(false);setBasketIds([]);setSavedUnpaid(null);setPricingDraft(null);setCheckoutDraft(null);
    try{
      const marker=readCheckoutMarker(sessionStorage.getItem(checkoutMarkerKey(tenantId)),tenantId);
      if(marker){setRecovery(marker);setTab('Checkout');}
    }catch{setRecoveryUnreadable(true);setTab('Checkout');}
    try{
      const staged=readUnpaidBasket(sessionStorage.getItem(unpaidBasketKey(tenantId)),tenantId);
      if(staged){setSavedUnpaid(staged);setTab('Checkout');}
    }catch{/* An unpaid draft is optional; accepted-tender recovery is separate. */}
    setRecoveryReadyTenant(tenantId);
  },[tenantId]);
  function clearCheckoutRecovery(){
    if(getActiveTenantId()!==tenantId)throw Error('Shop changed; the original checkout basis is still retained.');
    sessionStorage.removeItem(checkoutMarkerKey(tenantId));
    try{sessionStorage.removeItem(unpaidBasketKey(tenantId));}catch{/* optional draft */}
    setSavedUnpaid(null);setRecovery(null);setCheckoutReference('');
  }
  const [receiptLookup,setReceiptLookup]=useState('');
  const [returnCounterLine,setReturnCounterLine]=useState<{tenantId:string;receiptId:string;stockId:string;batchStart?:ReturnBatchStart;returnPin?:{id:string;version:number;stockId:string;stockVersion:number}}|null>(null);
  useEffect(()=>{setReturnCounterLine(null);},[tenantId]);
  useEffect(()=>{ if(selected) document.getElementById('consignment-stock-review')?.focus(); },[selected]);
  useEffect(()=>{
    if(!counterFocus)return;
    if(counterFocus==='returns'){
      if(tab==='Checkout'&&receiptsHeading.current){receiptsHeading.current.focus();receiptsHeading.current.scrollIntoView({block:'start'});setCounterFocus(null);}
      return;
    }
    if(counterFocus==='consignor'){
      if(tab!=='Consignors'||!canWrite){setCounterFocus(null);return;}
      const input=consignorNameInput.current;
      // The work area is mounted by the tab change. Do not let the browser's
      // default focus scroll race that layout (especially the phone layout).
      if(!input){if(!ops.loading)setCounterFocus(null);return;}
      const reveal=()=>input.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
      let settled=0;
      const frame=window.requestAnimationFrame(()=>{
        if(!input.isConnected||consignorNameInput.current!==input){setCounterFocus(null);return;}
        input.focus({preventScroll:true});
        reveal();
        settled=window.requestAnimationFrame(()=>{
          // Only correct a remaining clipped focused field after the first
          // layout settles; never pull a user back after changing focus.
          if(input.isConnected&&document.activeElement===input){
            const bounds=input.getBoundingClientRect(),viewport=window.visualViewport;
            const top=viewport?.offsetTop??0,left=viewport?.offsetLeft??0;
            if(bounds.top<top||bounds.bottom>top+(viewport?.height??window.innerHeight)||
               bounds.left<left||bounds.right>left+(viewport?.width??window.innerWidth))reveal();
          }
          setCounterFocus(null);
        });
      });
      return()=>{window.cancelAnimationFrame(frame);if(settled)window.cancelAnimationFrame(settled);};
    }
    if(tab!=='Inventory')return;
    const input=counterFocus==='scan'?scanInput.current:receiveInput.current;
    input?.focus();setCounterFocus(null);
  },[tab,counterFocus,canWrite,ops.loading]);
  const [formError,setFormError]=useState('');
  const consignors=ops.records.filter(r=>r.kind==='consignor');
  const agreements=ops.records.filter(record=>record.kind==='consignor_agreement');
  const shopDate=new Date().toISOString().slice(0,10);
  const intakeAgreement=agreements.filter(record=>record.data.consignorId===intakeConsignor&&String(record.data.effectiveOn)<=shopDate)
    .sort((a,b)=>String(b.data.effectiveOn).localeCompare(String(a.data.effectiveOn)))[0];
  const stock=ops.records.filter(r=>r.kind==='stock_item');
  const duplicateIntakeTag=matchConsignmentTag(ops.records.filter(r=>r.kind==='stock_item'||r.kind==='owned_stock_item'),intakeSku).length>0;
  let intakeShare:unknown=intakeAgreement?.data.consignorShareBps;
  if(!intakeAgreement){try{intakeShare=amount(intakeManualSplit.trim(),10_000,0);}catch{intakeShare=null;}}
  const intakeEstimate=intakeConsignor?intakePricePreview(intakePrice,intakeShare):null;
  const unsettled=stock.filter(r=>r.status==='sold');
  const settled=stock.filter(r=>r.status==='settled');
  const returnedSales=stock.filter(r=>r.status==='sale_returned');
  const statementOwner=consignors.find(c=>c.id===settlementConsignor);
  const filterSettlement=(r:typeof stock[number])=>!settlementConsignor||r.data.consignorId===settlementConsignor;
  const visibleOutstanding=unsettled.filter(filterSettlement);
  const visibleHistory=settled.filter(filterSettlement);
  const visibleReturns=returnedSales.filter(filterSettlement);
  const closedPeriods=ops.records.filter(r=>r.kind==='period_statement'&&r.data.consignorId===settlementConsignor)
    .sort((a,b)=>String(b.data.month).localeCompare(String(a.data.month)));
  const adjustments=ops.records.filter(r=>r.kind==='period_adjustment'&&r.data.consignorId===settlementConsignor)
    .sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
  const worksheets=ops.records.filter(r=>r.kind==='payout_worksheet'&&r.data.consignorId===settlementConsignor);
  const payoutReceipts=ops.records.filter(r=>r.kind==='recorded_batch_payout');
  const payoutSource=latestPayoutStatement(closedPeriods,tenantId,settlementConsignor);
  const sourceStatement=closedPeriods.find(r=>r.id===correctionStatement);
  const eligibleCorrections=sourceStatement?stock.filter(r=>
    ['sold','settled','sale_returned'].includes(r.status)&&r.data.consignorId===statementOwner?.id&&
    String(r.data.saleDate)>=String(sourceStatement.data.periodStart)&&String(r.data.saleDate)<=String(sourceStatement.data.periodThrough)&&
    !adjustments.some(a=>a.data.saleId===r.id)): [];
  const lastMonth=new Date(shopDate.slice(0,7)+'-01T00:00:00Z');
  lastMonth.setUTCMonth(lastMonth.getUTCMonth()-1);
  const latestClosedMonth=lastMonth.toISOString().slice(0,7);
  const exactScan=matchConsignmentTag(stock,scannedSku);
  const ambiguousScan=Boolean(scannedSku)&&exactScan.length>1;
  // An edited scan is not a match. Hide old item actions while the next tag is being entered.
  const scanPending=scan.trim()!==scannedSku;
  const now=Date.now();
  const inStockStage=(record:typeof stock[number])=>stageFilter==='all'||(stageFilter==='mine'
    ? record.status==='held'&&record.data.heldByMe===true&&typeof record.data.holdUntil==='string'&&Date.parse(record.data.holdUntil)>now
    : record.status===stageFilter);
  const visibleStock=scanPending ? [] : scannedSku ? exactScan : stock.filter(r=>inStockStage(r) &&
    [r.title,r.data.sku,r.data.binCode,consignors.find(c=>c.id===r.data.consignorId)?.title].some(v=>typeof v==='string'&&v.toLowerCase().includes(search.trim().toLowerCase())));
  const split=(r: typeof stock[number])=>{
    const sale=typeof r.data.saleCents==='number' ? r.data.saleCents : 0;
    const share=typeof r.data.consignorShareBps==='number' ? r.data.consignorShareBps : 0;
    const seller=Math.floor((sale*share+5000)/10_000);
    return {sale,seller,store:sale-seller};
  };
  const selectedItem=scanPending?undefined:stock.find(r=>r.id===selected);
  const receipts=ops.records.filter(r=>r.kind==='recorded_cart'&&(!receiptLookup.trim()||String(r.data.tenderReference).toLowerCase()===receiptLookup.trim().toLowerCase()));
  const outstandingTotal=visibleOutstanding.reduce((sum,r)=>sum+split(r).seller,0);
  async function downloadStockTag(record:typeof stock[number],format:'standard'|'thermal'|'wide128'='standard',markdownApplication?:typeof stock[number]) {
    if(!canWrite||tagPrintBusy||ops.refreshRequired||getActiveTenantId()!==tenantId||record.tenantId!==tenantId||
      !['received','on_floor'].includes(record.status))return;
    if(markdownApplication&&(!ops.canManage||markdownApplication.tenantId!==tenantId||markdownApplication.kind!=='markdown_application'||
      markdownApplication.status!=='applied'||record.status!=='on_floor'||markdownApplication.data.stockId!==record.id||
      markdownApplication.data.newVersion!==record.version||markdownApplication.data.newCents!==record.data.askingPriceCents))return;
    const sku=record.data.sku;
    if(typeof sku!=='string')return;
    setTagPrintBusy(true);setTagPrintError('');
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),8_000);
    try{
      const response=await fetch('/api/modules/consignment/industry-operations/tag-reprint',{
        method:'POST',credentials:'same-origin',cache:'no-store',signal:controller.signal,
        headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId},
        body:JSON.stringify({id:record.id,version:record.version,sku,
          ...(markdownApplication?{markdownApplicationId:markdownApplication.id}:{})}),
      });
      const value=await response.json();
      if(getActiveTenantId()!==tenantId)throw new Error('Shop changed. Open its inventory before printing.');
      if(!response.ok)throw new Error(typeof value?.error==='string'?value.error:'Could not verify the exact tag.');
      if(value.id!==record.id||value.version!==record.version||value.sku!==sku||
        (markdownApplication&&value.askingCents!==markdownApplication.data.newCents)||
        typeof value.title!=='string'||!Number.isSafeInteger(value.askingCents)||value.askingCents<1||value.askingCents>99_999_999)
        throw new Error('The returned tag did not match the selected inventory item.');
      const html=format==='wide128'?consignmentWideCode128LabelDocument(value.title,value.sku,money(value.askingCents)):consignmentLabelDocument(value.title,value.sku,money(value.askingCents),format);
      if(!html)throw new Error('This exact tag does not fit the selected label format.');
      const url=URL.createObjectURL(new Blob([html],{type:'text/html;charset=utf-8'}));
      const link=document.createElement('a'); link.href=url; link.download=format==='thermal'?'consignment-stock-tag-4x2.html':format==='wide128'?'consignment-stock-tag-wide-code128.html':'consignment-stock-tag.html';
      document.body.append(link);
      try {link.click();} finally {link.remove(); setTimeout(()=>URL.revokeObjectURL(url),1000);}
      return true;
    }catch(err){
      setTagPrintError(controller.signal.aborted?'Tag validation timed out. Try again with a connection.':
        err instanceof Error?err.message:'Could not verify the exact tag.');
    }finally{clearTimeout(timeout);setTagPrintBusy(false);}
  }
  function downloadStatement() {
    if (!ops.canManage||ops.refreshRequired||!statementOwner) return;
    const line=(value:unknown)=>String(value??'').replace(/\s+/g,' ').trim()||'Not recorded';
    const item=(r:typeof stock[number])=>[
      line(r.data.sku), line(r.title), 'Sold '+line(r.data.saleDate), 'Sale '+money(split(r).sale),
      'Consignor share '+money(split(r).seller),
      ...(r.status==='settled'?['Recorded '+line(r.data.settledDate),'Reference '+line(r.data.settlementReference)]:[]),
    ].join(' | ');
    const body=[
      'CONSIGNOR SETTLEMENT SUMMARY', line(statementOwner.title), 'Consignor reference: '+line(statementOwner.data.reference),
      'From records visible in this workspace. No payment was sent by OperatorOS.', '',
      'OUTSTANDING: '+money(outstandingTotal),
      ...(visibleOutstanding.length?visibleOutstanding.map(item):['None']), '',
      'RECORDED SETTLEMENTS', ...(visibleHistory.length?visibleHistory.map(item):['None']), '',
      'RECORDED FULL SALE RETURNS (external refunds only)',
      ...(visibleReturns.length?visibleReturns.map(r=>[
        line(r.data.sku),line(r.title),'Refunded item proceeds '+money(Number(r.data.refundedItemCents)),
        'Consignor payable reversed '+money(Number(r.data.returnConsignorCents)),'Date '+line(r.data.returnDate),
        'Sale ref '+line(r.data.saleReceiptReference),'Refund ref '+line(r.data.refundReceiptReference),
      ].join(' | ')):['None']), '',
    ].join('\n');
    const url=URL.createObjectURL(new Blob([body],{type:'text/plain;charset=utf-8'}));
    const link=document.createElement('a'); link.href=url; link.download='consignor-settlement-summary.txt';
    document.body.append(link);
    try { link.click(); } finally { link.remove(); setTimeout(()=>URL.revokeObjectURL(url),1000); }
  }
  const periodLines=(r:typeof stock[number])=>[
    'UTC period '+String(r.data.periodStart)+' to '+String(r.data.periodThrough),
    'Opening payable: '+money(Number(r.data.openingCents)),
    'Sales added: '+money(Number(r.data.salePayableCents))+' ('+String(r.data.saleCount)+')',
    'Recorded payouts: '+money(Number(r.data.recordedPaidCents))+' ('+String(r.data.paidCount)+')',
    'Recorded returns: '+money(Number(r.data.recordedReturnCents))+' ('+String(r.data.refundCount)+')',
    'Next-period corrections posted in this month: '+money(Number(r.data.adjustmentCents??0))+' ('+String(r.data.adjustmentCount??0)+')',
    Number(r.data.closingCents)<0?'Closing credit carried forward: '+money(-Number(r.data.closingCents)):'Closing payable: '+money(Number(r.data.closingCents)),
  ];
  function downloadClosedPeriod(r:typeof stock[number]){
    if(!ops.canManage||ops.refreshRequired||!statementOwner||r.tenantId!==tenantId||r.data.consignorId!==statementOwner.id)return;
    const clean=(value:unknown)=>String(value??'').replace(/\s+/g,' ').trim();
    const body=['CLOSED CONSIGNOR STATEMENT',clean(r.data.consignorTitle),'Reference: '+clean(r.data.consignorReference),...periodLines(r),
      'Statement ID: '+r.id,'Source digest: '+String(r.data.sourceDigest),
      'Based on the external sales, settlements and returns recorded when this period closed. No payment was sent by OperatorOS.',''].join('\n');
    const url=URL.createObjectURL(new Blob([body],{type:'text/plain;charset=utf-8'}));
    const link=document.createElement('a');link.href=url;link.download='consignor-closed-'+String(r.data.month)+'.txt';
    document.body.append(link);
    try {link.click();} finally {link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
  }
  const holdExpired=(record:typeof stock[number])=>typeof record.data.holdUntil==='string'&&Date.parse(record.data.holdUntil)<=Date.now();
  const canLogSale=(record:typeof stock[number])=>record.status==='on_floor'||(record.status==='held'&&record.data.heldByMe===true&&!holdExpired(record));
  const canEditBase=canWrite && !checkoutBlocked && !basketCancelling && !ops.loading && !ops.working && !ops.error && !ops.refreshRequired;
  const canEdit=canEditBase&&!batchHolding;
  const basket=stock.filter(r=>basketIds.includes(r.id));
  const basketExpiry=cashReviewExpiry(basket.map(r=>r.data.holdUntil));
  const basketCurrent=()=>basketExpiry!==null&&basketExpiry>Date.now()&&basket.length===basketIds.length&&
    basket.every(r=>r.tenantId===tenantId&&r.status==='held'&&r.data.heldByMe===true);
  const basketReady=basketCurrent();
  const restorable=restoreBasket&&!ops.loading&&!ops.error&&!ops.refreshRequired
    ?matchUnpaidBasket(restoreBasket,tenantId,stock,checkoutBlocked):null;
  useEffect(()=>{
    if(recoveryReadyTenant!==tenantId||checkoutBlocked||restoreBasket||ops.loading||ops.error||ops.refreshRequired)return;
    try{
      if(!basketIds.length){sessionStorage.removeItem(unpaidBasketKey(tenantId));return;}
      const marker=basket.length===basketIds.length?makeUnpaidBasket(tenantId,basket):null;
      if(marker)sessionStorage.setItem(unpaidBasketKey(tenantId),JSON.stringify(marker));
    }catch{/* Do not confuse optional unpaid draft storage with tender confirmation. */}
  },[tenantId,recoveryReadyTenant,checkoutBlocked,restoreBasket,ops.loading,ops.error,ops.refreshRequired,ops.records,basketIds]);
  function restoreUnpaid(){
    if(!restoreBasket||!canEdit||getActiveTenantId()!==tenantId)return;
    const ids=matchUnpaidBasket(restoreBasket,tenantId,stock,checkoutBlocked);
    if(!ids){setFormError('The original holds changed or expired. Review current stock instead.');return;}
    setBasketIds(ids);setSavedUnpaid(null);setCheckoutDraft(null);setFormError('');
    setRecoveredNotice('Restored the exact original held items. No tender was restored or recorded.');
  }
  function discardUnpaid(){
    if(getActiveTenantId()!==tenantId||checkoutBlocked)return;
    try{sessionStorage.removeItem(unpaidBasketKey(tenantId));}catch{/* optional draft */}
    setSavedUnpaid(null);setCheckoutDraft(null);setFormError('');
  }
  useEffect(()=>{
    if(basketExpiry===null||basketExpiry<=Date.now())return;
    const timer=setTimeout(()=>setBasketExpiryTick(value=>value+1),Math.min(2_147_483_647,Math.max(1,basketExpiry-Date.now()+1)));
    return ()=>clearTimeout(timer);
  },[basketExpiry]);
  const listedProceeds=basket.reduce((sum,r)=>sum+Number(r.data.askingPriceCents),0);
  const checkoutQuote=JSON.stringify([tenantId,cashShift?.tenantId===tenantId?cashShift.id:null,
    basket.map(r=>[r.id,r.version,r.data.askingPriceCents,r.data.holdUntil])]);
  const draft=checkoutDraft?.quote===checkoutQuote?checkoutDraft:emptyTenderDraft(checkoutQuote);
  const cashPreviewReady=basketReady&&canEdit&&basket.every(r=>r.tenantId===tenantId&&
    typeof r.data.askingPriceCents==='number'&&Number.isInteger(r.data.askingPriceCents)&&r.data.askingPriceCents>=1&&r.data.askingPriceCents<=99_999_999);
  const reviewDraft:PricingDraft=pricingDraft?.quote===checkoutQuote?pricingDraft:{quote:checkoutQuote,enabled:false,rate:'',reason:'',discounts:{}};
  let exactPricing:ReturnType<typeof consignmentCheckoutPricing>|null=null;
  if(reviewDraft.enabled&&ops.canManage&&ops.consignmentPricingReview){
    try{
      const taxRateBps=checkoutMoney(reviewDraft.rate,10000,0);
      exactPricing=consignmentCheckoutPricing(basket.map(r=>({id:r.id,askingCents:Number(r.data.askingPriceCents)})),
        JSON.stringify({taxRateBps,reason:reviewDraft.reason,discounts:basket.map(r=>({id:r.id,cents:checkoutMoney(reviewDraft.discounts[r.id]??'0',99_999_999,0)}))}));
    }catch{/* invalid manager inputs must not yield a payable total */}
  }
  const pricedProceeds=exactPricing?.proceedsCents??listedProceeds;
  const pricedTax=reviewDraft.enabled?(exactPricing?.taxCents===undefined?'':(exactPricing.taxCents/100).toFixed(2)):draft.tax;
  const reviewedTotal=cashPreviewReady&&(!reviewDraft.enabled||exactPricing)?reviewedTenderTotal(pricedProceeds,pricedTax,draft.method):null;
  function changePricing(next:PricingDraft){
    setPricingDraft(next);
    setCheckoutDraft({...draft,tender:'',verified:false});
  }
  async function addToCheckout(record:typeof stock[number]){
    if(!canEdit||checkoutBlocked||restoreBasket||draft.tender||draft.verified||basketIds.includes(record.id)||basketIds.length>=8||
      record.tenantId!==tenantId||getActiveTenantId()!==tenantId)return false;
    setFormError('');
    try{
      if(record.status==='on_floor'){
        await ops.update(record,{status:'held'},saved=>{
          if(saved.id!==record.id||saved.tenantId!==tenantId||saved.kind!=='stock_item'||saved.version!==record.version+1||
            saved.status!=='held'||saved.data.heldByMe!==true||typeof saved.data.holdUntil!=='string'||
            !(Date.parse(saved.data.holdUntil)>Date.now())||saved.data.sku!==record.data.sku||
            saved.data.askingPriceCents!==record.data.askingPriceCents||saved.title!==record.title){
            throw new Error('Could not verify the original hold. Check refreshed stock before adding it.');
          }
          return true;
        });
      }
      else if(!makeUnpaidBasket(tenantId,[record]))throw new Error('Only available or active held items can be added.');
      if(getActiveTenantId()!==tenantId)return false;
      setBasketIds(ids=>ids.includes(record.id)?ids:[...ids,record.id]);
      return true;
    }catch(e){setFormError(e instanceof Error?e.message:'The item could not be added. Refresh records before retrying.');return false;}
  }
  async function releaseFromCheckout(record:typeof stock[number]){
    if(!canEdit||checkoutBlocked||restoreBasket||draft.tender||draft.verified||!basketIds.includes(record.id)||record.tenantId!==tenantId||getActiveTenantId()!==tenantId)return false;
    setFormError('');
    try {
      if(record.status==='held'&&record.data.heldByMe===true)await ops.update(record,{status:'on_floor'},saved=>{
        if(saved.id!==record.id||saved.tenantId!==tenantId||saved.kind!=='stock_item'||
          saved.version!==record.version+1||saved.status!=='on_floor'||saved.title!==record.title||
          saved.data.sku!==record.data.sku||saved.data.askingPriceCents!==record.data.askingPriceCents||
          Object.hasOwn(saved.data,'holdUntil')||Object.hasOwn(saved.data,'holdBy')||Object.hasOwn(saved.data,'heldByMe')){
          throw new Error('Could not verify this exact hold release. Refresh records before changing the basket.');
        }
        return true;
      });
      if(getActiveTenantId()!==tenantId)return false;setBasketIds(ids=>ids.filter(id=>id!==record.id));return true;
    }catch(e){setFormError(e instanceof Error?e.message:'Could not release this item. Refresh before continuing.');return false;}
  }
  const run=async (event: FormEvent<HTMLFormElement>,action:(input:FormData)=>Promise<unknown>, options:{reset?:boolean;close?:boolean}={})=>{
    event.preventDefault();
    if (!canEdit) return;
    const form=event.currentTarget;
    setFormError('');
    try { await action(new FormData(form)); if(options.reset!==false) form.reset(); if(options.close) setSelected(null); }
    catch(e){ setFormError(e instanceof Error ? e.message : 'This change was not saved.'); }
  };
  async function move(record:typeof stock[number], status:string) {
    if (!canEdit) return;
    setFormError('');
    try { await ops.update(record,{status}); }
    catch(e) { setFormError(e instanceof Error ? e.message : 'This change was not saved.'); }
  }
  const primaryTabs=['Inventory','Checkout','Day desk'] as const;
  const availableTabs=tabs.filter(name=>ops.canManage||name==='Inventory'||name==='Checkout'||name==='Consignors'||name==='Settlements'||name==='Day desk');
  const stockTools:Tab[]=['Consignors','Batch intake','Pickup queue','Stock bins','Cycle count','Markdowns','Stock report'];
  const officeTools:Tab[]=['Settlements','POS review','Payable proof','Drawer reviews','Period journal','Store credit','Override reviews'];
  const tabDescriptions:Record<Tab,string>={'Inventory':'Scan stock, find the exact item and receive consignments.','Checkout':'Stage held items and record an already accepted tender.','Consignors':'Review parties, agreements and custody terms.','Settlements':'Review retained statement and settlement evidence.','POS review':'Map and reconcile recorded external register exports.','Cycle count':'Verify actual physical inventory and discrepancies.','Markdowns':'Review approved price changes and future schedules.','Stock bins':'Find and record exact physical stock locations.','Stock report':'Review verified stock and aging evidence.','Payable proof':'Review recorded payable sources and statements.','Pickup queue':'Review exact custody and pickup records.','Batch intake':'Receive consigned and shop-owned stock separately.','Drawer reviews':'Review sealed cash drawer evidence.','Period journal':'Review retained period and tender journal evidence.','Store credit':'Review the separate recorded customer credit ledger.','Override reviews':'Review original exceptions and retained approval evidence.','Day desk':'Open current counter and manager follow-up work.'};
  const workTab=(name:Tab,ref?:typeof phoneTools,focusDesk=false)=><button ref={ref} key={name} type="button" aria-pressed={tab===name}
    style={tab===name?buttonStyles.primary:buttonStyles.secondary} disabled={basketCancelling||batchHolding}
    onClick={()=>{setTab(name);setFormError('');setSelected(null);setAgedMarkdown(null);setAgedBatch(null);if(focusDesk)counterHeading.current?.focus();}}>{name}</button>;
  const toolGroup=(label:string,names:Tab[],phone=false)=>{const visible=names.filter(name=>availableTabs.includes(name));return visible.length>0?<section className="cs-tool-group" aria-label={label}><strong>{label}</strong><div className="cs-tool-buttons">{visible.map(name=>workTab(name,phone&&name==='Consignors'?phoneTools:undefined,phone))}</div></section>:null;};
  const refreshRecords=<button type="button" onClick={()=>void ops.reload()} disabled={ops.loading||ops.working||basketCancelling||batchHolding} style={buttonStyles.secondary}>Refresh records</button>;
  function goCounter(target:'scan'|'receive'){
    if(basketCancelling||batchHolding||ops.loading||ops.error||(target==='receive'&&!canWrite))return;
    if(tab==='Inventory'){(target==='scan'?scanInput.current:receiveInput.current)?.focus();return;}
    setFormError('');setSelected(null);setTab('Inventory');setCounterFocus(target);
  }
  function goReturns(){
    if(basketCancelling||batchHolding||ops.loading||ops.error)return;
    if(tab==='Checkout'){receiptsHeading.current?.focus();receiptsHeading.current?.scrollIntoView({block:'start'});return;}
    setFormError('');setSelected(null);setTab('Checkout');setCounterFocus('returns');
  }
  const counterShortcuts=<>
    <button type="button" style={buttonStyles.secondary} disabled={basketCancelling||batchHolding||ops.loading||!!ops.error} onClick={()=>goCounter('scan')}><ScanLine size={16} aria-hidden="true"/> Scan tag</button>
    {canWrite&&<button type="button" style={buttonStyles.secondary} disabled={basketCancelling||batchHolding||ops.loading||!!ops.error} onClick={()=>goCounter('receive')}><PackageCheck size={16} aria-hidden="true"/> Receive item</button>}
    <button type="button" style={buttonStyles.secondary} disabled={basketCancelling||batchHolding||ops.loading||!!ops.error} onClick={goReturns}><ArrowDownLeft size={16} aria-hidden="true"/> Return counter</button>
  </>;
  const currentCounts=!ops.loading&&!ops.error&&!ops.refreshRequired&&getActiveTenantId()===tenantId;
  return <section aria-labelledby="consignment-operations" className="cs-counter-desk" style={{display:'grid',gap:space.md,minWidth:0}}>
    <style>{`
      .cs-counter-desk .cs-phone-control { display:none !important }
      .cs-counter-desk { --cs-accent:#b86b28; }
      .cs-counter-desk .cs-counter-title { border-left:4px solid var(--cs-accent); }
      .cs-counter-desk .cs-brand-line { display:flex;align-items:center;gap:9px;color:${semantic.textMuted};font-size:11px;letter-spacing:.1em;font-weight:800; }
      .cs-counter-desk .cs-brand-line img { border-radius:7px;flex:none;object-fit:contain; }
      .cs-counter-desk .cs-counter-title h1 { font-size:clamp(1.25rem,2.4vw,1.85rem);line-height:1.15; }
      .cs-counter-desk .cs-counter-metrics { display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin-top:4px; }
      .cs-counter-desk .cs-counter-metrics>div { display:grid;gap:4px;min-width:0;border:1px solid ${semantic.border};border-radius:8px;padding:10px;background:${semantic.bg}; }
      .cs-counter-desk .cs-counter-metrics b { font-size:1.3rem;line-height:1;color:${semantic.text};font-variant-numeric:tabular-nums; }
      .cs-counter-desk .cs-counter-metrics span { font-size:11px;color:${semantic.textMuted}; }
      .cs-counter-desk .cs-desk-nav { display:grid;gap:10px;border:1px solid ${semantic.border};padding:12px;border-radius:11px;background:${semantic.bg}; }
      .cs-counter-desk .cs-primary-nav { display:flex;gap:7px;flex-wrap:wrap;align-items:center; }
      .cs-counter-desk .cs-primary-nav button,.cs-counter-desk .cs-tool-buttons button,.cs-counter-desk .cs-counter-nav button { min-height:44px!important;display:inline-flex;align-items:center;justify-content:center;gap:6px; }
      .cs-counter-desk .cs-tool-grid { display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:10px; }
      .cs-counter-desk .cs-tool-group { display:grid;gap:7px;min-width:0;border:1px solid ${semantic.border};border-radius:8px;padding:10px; }
      .cs-counter-desk .cs-tool-group>strong { font-size:11px;color:${semantic.textMuted};text-transform:uppercase;letter-spacing:.08em; }
      .cs-counter-desk .cs-tool-buttons { display:flex;flex-wrap:wrap;gap:6px; }
      .cs-counter-desk .cs-work-area-name { display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;border-left:3px solid var(--cs-accent);padding:5px 9px; }
      .cs-counter-desk .cs-work-area-name strong { font-size:.98rem; }
      .cs-counter-desk .cs-work-area-name small { color:${semantic.textMuted};font-size:12px; }
      .cs-counter-desk .cs-section-heading { display:grid;gap:4px;border-left:3px solid var(--cs-accent);padding:6px 10px;background:${semantic.bg};border-radius:5px; }.cs-counter-desk .cs-section-heading>span{font-size:10px;font-weight:850;color:${semantic.textMuted};text-transform:uppercase;letter-spacing:.12em;}.cs-counter-desk .cs-section-heading>small{font-size:12px;color:${semantic.textMuted};}
      .cs-counter-desk .cs-work-columns { min-width:0;align-items:start; }
      .cs-counter-desk .cs-work-columns>section,.cs-counter-desk .cs-work-columns>form { min-width:0;overflow-wrap:anywhere; }
      .cs-counter-desk .cs-scan-row { background:${semantic.bg};border:1px solid ${semantic.border};border-radius:9px;padding:9px; }
      .cs-counter-desk .cs-scan-row label { flex:1;min-width:130px; }
      .cs-counter-desk .cs-scan-row input { min-height:44px;width:100%;box-sizing:border-box;font-size:16px; }
      .cs-counter-desk .cs-work-columns :is(button,input:not([type="checkbox"]):not([type="radio"]),select,textarea) { min-height:44px!important;max-width:100%;box-sizing:border-box; }
      .cs-counter-desk .cs-work-columns summary { min-height:44px;display:list-item;align-content:center; }
      .cs-counter-desk .cs-recovery-banner { border:1px solid #b86b28;border-left:4px solid #b86b28;border-radius:8px;padding:10px;display:flex;gap:9px;align-items:center;flex-wrap:wrap; }
      .cs-counter-desk .cs-recovery-banner button { min-height:44px; }
      @media(max-width: 640px) {
        .cs-counter-desk { gap:10px !important }
        .cs-counter-desk .cs-desktop-control { display:none !important }
        .cs-counter-desk .cs-phone-control { display:grid !important }
        .cs-counter-desk .cs-counter-title { border:0 !important;padding:0 !important;gap:3px !important }
        .cs-counter-desk .cs-counter-title h1 { font-size:1.1rem;line-height:1.25 }
        .cs-counter-desk .cs-counter-title p { margin:0;font-size:.82rem }
        .cs-counter-desk .cs-counter-nav { gap:6px !important }
        .cs-counter-desk .cs-counter-nav button { min-height:44px!important;min-width:0;padding-inline:7px!important;line-height:1.2;white-space:normal!important;font-size:12px!important }
        .cs-counter-desk .cs-counter-nav button svg { flex:none }
        .cs-counter-desk .cs-phone-top { grid-template-columns:repeat(4,minmax(0,1fr)); }
        .cs-counter-desk .cs-phone-top small { grid-column:1/-1; }
        .cs-counter-desk .cs-tool-grid {grid-template-columns:minmax(0,1fr)}
        .cs-counter-desk .cs-work-columns {grid-template-columns:minmax(0,1fr)!important}
        .cs-counter-desk .cs-scan-row label { flex:1 1 100%;min-width:0 }
        .cs-counter-desk .cs-add-consignor input,.cs-counter-desk .cs-add-consignor button { min-height:44px;box-sizing:border-box }
        .cs-counter-desk .cs-work-area-name { display:none; }
      }
      @media(max-width:350px){.cs-counter-desk .cs-phone-top{grid-template-columns:repeat(3,minmax(0,1fr))}}
    `}</style>
    <header className="cs-counter-title" style={panel}>
      <div className="cs-brand-line cs-desktop-control"><img src="/app-brand/consignment-mark.svg" alt="" width={32} height={32} decoding="async"/> SHOP DESK / CONSIGNMENT</div>
      <h1 ref={counterHeading} tabIndex={-1} id="consignment-operations" style={{margin:0}}>From intake to settlement</h1>
      <p style={{margin:0,color:semantic.textMuted}}>Receive stock, run the counter and review retained records. No payments or money movement.</p>
      {currentCounts && <div className="cs-counter-metrics cs-desktop-control" aria-label="Current recorded shop inventory counts">
        <div><b>{stock.filter(r=>r.status==='received').length}</b><span>Received consigned</span></div>
        <div><b>{stock.filter(r=>r.status==='on_floor').length}</b><span>On the floor</span></div>
        <div><b>{stock.filter(r=>r.status==='held'&&r.data.heldByMe===true&&!holdExpired(r)).length}</b><span>My active holds</span></div>
        <div><b>{unsettled.length}</b><span>Sales awaiting settlement</span></div>
      </div>}
    </header>
    <nav className="cs-desktop-control cs-desk-nav" aria-label="Consignment work areas">
      <div className="cs-primary-nav">{primaryTabs.map(name=>workTab(name))}{counterShortcuts}{refreshRecords}</div>
      <div className="cs-tool-grid">{toolGroup('Intake & physical stock',stockTools)}{toolGroup('Office & reconciliation',officeTools)}</div>
    </nav>
    <nav className="cs-phone-control cs-counter-nav cs-phone-top" aria-label="Consignment counter controls">
      {primaryTabs.map(name=>workTab(name))}{counterShortcuts}
      <button type="button" style={buttonStyles.secondary} onClick={()=>phoneTools.current?.focus()}>More shop tools</button>
      {!primaryTabs.some(name=>name===tab)&&<small>Open: {tab}</small>}
    </nav>
    <div className="cs-work-area-name"><strong>{tab}</strong><small>{tabDescriptions[tab]}</small></div>
    {(pendingCheckout||recoveryUnreadable||checkoutInFlight)&&tab!=='Checkout'&&<section className="cs-recovery-banner" role="status"><strong>Original checkout requires review.</strong><span>Do not take a second tender to resolve it.</span><button type="button" style={buttonStyles.secondary} disabled={basketCancelling||batchHolding} onClick={()=>setTab('Checkout')}>Review original checkout</button></section>}
    {!ops.loading&&!ops.error&&tab==='Day desk'&&<ConsignmentRoleMatrix key={'ConsignmentRoleMatrix:'+tenantId} tenantId={tenantId} manager={ops.canManage}/>}
    {!ops.loading&&!ops.error&&tab==='Day desk'&&<ConsignmentDayDesk key={'ConsignmentDayDesk:'+tenantId} tenantId={tenantId} records={ops.records} manager={ops.canManage} canEdit={canEdit&&getActiveTenantId()===tenantId} checkoutPending={checkoutBlocked||Boolean(restoreBasket)} releaseBlocked={!!draft.tender||draft.verified} basketCount={basketIds.length} onOpen={job=>{
      if(getActiveTenantId()!==tenantId||basketCancelling)return;
      if(job==='receive'){goCounter('receive');return;}
      if(job!=='checkout'&&!ops.canManage)return;
      setSelected(null);setFormError('');setAgedMarkdown(null);setAgedBatch(null);
      setTab(job==='checkout'?'Checkout':job==='batch'?'Batch intake':job==='pickup'?'Pickup queue':job==='markdown'?'Markdowns':'Drawer reviews');
    }} onAction={async(record,action)=>{
      if(!canEdit||getActiveTenantId()!==tenantId||record.tenantId!==tenantId)return false;
      if(action==='tag')return (await downloadStockTag(record))===true;
      if(action==='review'){const tag=String(record.data.sku);setScan(tag);setScannedSku(tag);setSelected(record.id);setFormError('');setTab('Inventory');return true;}
      if(action==='stage'){
        if(restoreBasket){setTab('Checkout');return false;}
        if(basketIds.includes(record.id)){setTab('Checkout');return true;}
        const accepted=await addToCheckout(record);
        if(accepted&&getActiveTenantId()===tenantId)setTab('Checkout');
        return accepted;
      }
      if(!holdExpired(record)||basketIds.includes(record.id)||restoreBasket||draft.tender||draft.verified)return false;
      await ops.update(record,{status:'on_floor'},saved=>{
        if(saved.id!==record.id||saved.tenantId!==tenantId||saved.version!==record.version+1||saved.kind!=='stock_item'||saved.status!=='on_floor'||saved.title!==record.title||saved.data.sku!==record.data.sku||saved.data.askingPriceCents!==record.data.askingPriceCents||Object.hasOwn(saved.data,'holdUntil')||Object.hasOwn(saved.data,'holdBy')||Object.hasOwn(saved.data,'heldByMe'))throw Error('Could not confirm exact expired hold release. Refresh before continuing.');
        return true;
      });
      return getActiveTenantId()===tenantId;
    }}/>}
    {!ops.loading&&!ops.error&&canWrite&&tab==='Day desk'&&<ConsignmentExpiredHoldDesk own key={'ConsignmentOwnHoldReturnDesk:'+tenantId} tenantId={tenantId} records={ops.records} canEdit={canWrite&&!checkoutBlocked&&!batchHolding&&!ops.loading&&!ops.working&&!ops.error&&!ops.refreshRequired&&!restoreBasket&&!draft.tender&&!draft.verified&&basketIds.length===0} blocked={basketCancelling||checkoutBlocked||Boolean(restoreBasket)||batchHolding||basketIds.length>0||!!draft.tender||draft.verified} excluded={basketIds} onBusy={setBasketCancelling} onReload={()=>void ops.reload()}/>}
    {!ops.loading&&!ops.error&&ops.canManage&&tab==='Day desk'&&<ConsignmentExpiredHoldDesk key={'ConsignmentExpiredHoldDesk:'+tenantId} tenantId={tenantId} records={ops.records} canEdit={canWrite&&!checkoutBlocked&&!batchHolding&&!ops.loading&&!ops.working&&!ops.error&&!ops.refreshRequired&&!restoreBasket&&!draft.tender&&!draft.verified} blocked={basketCancelling||checkoutBlocked||Boolean(restoreBasket)||batchHolding||!!draft.tender||draft.verified} excluded={basketIds} onBusy={setBasketCancelling} onReload={()=>void ops.reload()}/>}
    {tagPrintError&&tab==='Day desk'&&<p role="alert">{tagPrintError}</p>}
    {!ops.loading&&!ops.error&&ops.canManage&&tab==='Override reviews'&&<ConsignmentOverrideReview key={'ConsignmentOverrideReview:'+tenantId} tenantId={tenantId} records={ops.records} canEdit={canEdit}/>}
    {!ops.loading&&!ops.error&&ops.canManage&&tab==='Override reviews'&&<ConsignmentReturnFinanceQueue key={'ConsignmentReturnFinanceQueue:'+tenantId} tenantId={tenantId} canEdit={canEdit} onCorrection={source=>{if(getActiveTenantId()!==tenantId||!source.statementId)return;const matches=ops.records.filter(r=>r.tenantId===tenantId&&r.kind==='period_statement'&&r.id===source.statementId&&r.version===source.statementVersion&&r.data.consignorId===source.consignorId);if(matches.length!==1)return;setSettlementConsignor(source.consignorId);setCorrectionStatement(source.statementId);setCorrectionSale(source.stockId);setTab('Settlements');}}/>}
    {!ops.loading&&!ops.error&&ops.canManage&&tab==='Store credit'&&<ConsignmentStoreCredit key={'ConsignmentStoreCredit:'+tenantId} tenantId={tenantId} canEdit={canEdit}/>}
    {!ops.loading&&!ops.error&&ops.canManage&&tab==='Period journal'&&<ConsignmentPeriodJournal key={'ConsignmentPeriodJournal:'+tenantId} tenantId={tenantId}/>}
    {!ops.loading&&!ops.error&&ops.canManage&&tab==='Drawer reviews'&&<ConsignmentNativeCashDrops key={'ConsignmentNativeCashDrops:'+tenantId} tenantId={tenantId} manager canEdit={canEdit}/>}
    {!ops.loading&&!ops.error&&ops.canManage&&tab==='Drawer reviews'&&<ConsignmentCashDropPlanning key={'ConsignmentCashDropPlanning:'+tenantId} tenantId={tenantId} canEdit={canEdit}/>}
    {!ops.loading&&!ops.error&&ops.canManage&&tab==='Drawer reviews'&&<ConsignmentDrawerReview key={'ConsignmentDrawerReview:'+tenantId} tenantId={tenantId} canEdit={canEdit}/>}
    {!ops.loading&&!ops.error&&ops.canManage&&tab==='Batch intake'&&<ConsignmentOwnedIntake key={'ConsignmentOwnedIntake:'+tenantId} tenantId={tenantId} ops={ops} canEdit={canEdit}/>}
    {!ops.loading&&!ops.error&&ops.canManage&&tab==='Batch intake'&&<ConsignmentBatchIntake key={'ConsignmentBatchIntake:'+tenantId} tenantId={tenantId} ops={ops} canEdit={canEdit} initialConsignorId={batchConsignor?.tenantId===tenantId?batchConsignor.id:undefined}
      notice={batchNotice} onNotice={setBatchNotice} onOpenMatched={(batch,review,expected)=>{
        if(!ops.canManage||!canEdit||ops.refreshRequired||getActiveTenantId()!==tenantId)return;
        const exact=nextMatchedIntakeStock(tenantId,batch.id,batch.version,review.id,review.version,ops.records);
        if(!exact||exact.id!==expected.id||exact.version!==expected.version||exact.data.sku!==expected.data.sku){
          setBatchNotice('The original matched item changed. Review the current batch before opening Inventory.');return;
        }
        const tag=String(exact.data.sku).trim();
        setTab('Inventory');setSelected(exact.id);setFormError('');setScan(tag);setScannedSku(tag);
      }}/>}
    {!ops.loading&&!ops.error&&ops.canManage&&tab==='Pickup queue'&&<ConsignmentPickupDesk key={'ConsignmentPickupDesk:'+tenantId} tenantId={tenantId} ops={ops} canEdit={canEdit} initialParty={pickupConsignor?.tenantId===tenantId?pickupConsignor.party:undefined} onInitialConsumed={()=>setPickupConsignor(null)}
      onOpen={id=>{setTab('Inventory');setSelected(id);setFormError('');setScannedSku('');setScan('');}}/>}
    {!ops.loading&&!ops.error&&ops.canManage&&tab==='Payable proof'&&<ConsignmentPayableProof key={'ConsignmentPayableProof:'+tenantId} tenantId={tenantId}
      statements={ops.records.filter(r=>r.kind==='period_statement')} onOpenWorksheet={(partyId,worksheetId)=>{
        const own=ops.records.some(r=>r.kind==='payout_worksheet'&&r.id===worksheetId&&r.data.consignorId===partyId);
        if(!own){setFormError('The original worksheet is not in this workspace. Refresh records before opening it.');return;}
        setFormError('');setSettlementConsignor(partyId);setTab('Settlements');setFocusedWorksheet(worksheetId);
      }}/>}
    {!ops.loading&&!ops.error&&ops.canManage&&tab==='Stock report'&&<ConsignmentStockReport key={'ConsignmentStockReport:'+tenantId} tenantId={tenantId} consignors={consignors} onReviewMarkdown={canEdit?(pin=>{
        if(!ops.canManage||ops.refreshRequired||getActiveTenantId()!==tenantId)return false;
        const matches=stock.filter(row=>row.tenantId===tenantId&&String(row.data.sku??'').trim().toUpperCase()===pin.sku.trim().toUpperCase());
        if(matches.length!==1||matches[0].id!==pin.id||matches[0].version!==pin.version||matches[0].status!=='on_floor'||
          matches[0].title!==pin.title||matches[0].data.sku!==pin.sku)return false;
        setFormError('');setMarkdownNotice('');setAgedBatch(null);setAgedMarkdown({...pin,tenantId});setTab('Markdowns');return true;
      }):undefined} onReviewMarkdownBatch={canEdit?(pins=>{
        if(!ops.canManage||ops.refreshRequired||getActiveTenantId()!==tenantId||pins.length<2||pins.length>8||new Set(pins.map(p=>p.id)).size!==pins.length)return false;
        if(!pins.every(pin=>{const matches=ops.records.filter(row=>row.tenantId===tenantId&&['stock_item','owned_stock_item'].includes(row.kind)&&String(row.data.sku??'').trim().toUpperCase()===pin.sku.trim().toUpperCase());const r=matches[0];return matches.length===1&&r.kind==='stock_item'&&r.id===pin.id&&r.version===pin.version&&r.status==='on_floor'&&r.title===pin.title&&r.data.sku===pin.sku;}))return false;
        setFormError('');setMarkdownNotice('');setAgedMarkdown(null);setAgedBatch({tenantId,pins});setTab('Markdowns');return true;
      }):undefined}/>}
    {!ops.loading&&!ops.error&&ops.canManage&&tab==='Stock bins'&&<ConsignmentStockBins key={'ConsignmentStockBins:'+tenantId} tenantId={tenantId} ops={ops} canEdit={canEdit} notice={binNotice} onNotice={setBinNotice}/>}
    {!ops.loading&&!ops.error&&ops.canManage&&tab==='Markdowns'&&<ConsignmentMarkdowns key={'ConsignmentMarkdowns:'+tenantId} initialFloor={agedMarkdown?.tenantId===tenantId?agedMarkdown:undefined} initialBatch={agedBatch?.tenantId===tenantId?agedBatch.pins:undefined} ops={ops} canEdit={canEdit} canReviewBatch={canWrite} appliedNotice={markdownNotice} onAppliedNotice={setMarkdownNotice}
      shelfTagBusy={tagPrintBusy} shelfTagError={tagPrintError} onShelfTag={(record,application)=>void downloadStockTag(record,'standard',application)}/>}
    {!ops.loading&&!ops.error&&ops.canManage&&tab==='Cycle count'&&<ConsignmentMixedShelfCount key={'mixed-shelf:'+tenantId} tenantId={tenantId} canEdit={canEdit&&!ops.refreshRequired&&ops.consignmentLocationCount&&ops.consignmentOwnedIntake} onSaved={ops.reload}/>}
    {!ops.loading&&!ops.error&&ops.canManage&&tab==='Cycle count'&&<ConsignmentLocationCount key={'ConsignmentLocationCount:'+tenantId} tenantId={tenantId} ops={ops} canEdit={canEdit}/>}
    {!ops.error&&(ops.loading||ops.canManage)&&tab==='Cycle count'&&<ConsignmentCycleCount key={'ConsignmentCycleCount:'+tenantId} ops={ops} canEdit={canEdit}/>}
    {!ops.loading&&!ops.error&&ops.canManage&&tab==='POS review'&&<PosReviewDesk key={'PosReviewDesk:'+tenantId} ops={ops} canEdit={canEdit}/>}
    {ops.error && <section aria-label="Consignment loading problem" style={panel}>
      <p role="alert" style={{margin:0}}>{ops.error}</p>
      <button type="button" onClick={ops.reload} disabled={ops.loading||ops.working}
        style={buttonStyles.secondary}>Retry loading stock</button>
    </section>}
    {formError && <p role="alert">{formError}</p>}
    {ops.refreshRequired && <p role="status">Refresh records before saving another change.</p>}
    {ops.loading && <p role="status">Loading shop records.</p>}
    {!ops.loading && !ops.error && tab==='Inventory' && <div className="cs-work-columns" style={grid}>
      <section style={panel} aria-label="Stock queue">
        <h2 style={{margin:0}}>Stock queue</h2>
        <p style={{margin:0}}>Consigned inventory only. Shop-owned items have a separate inventory workspace.</p>
        {tagPrintError&&<p role="alert">{tagPrintError}</p>}
        <form className="cs-scan-row" style={row} onSubmit={event=>{event.preventDefault();const candidate=scan.trim();if(!candidate)return;
          setSelected(null);setScannedSku(candidate);}}>
          <label style={field}>Scan or enter a tag<input ref={scanInput} value={scan} onChange={event=>{
            const entered=event.target.value;setScan(entered);if(entered.trim()!==scannedSku)setSelected(null);
          }} autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false} enterKeyHint="search" required maxLength={48}/></label>
          <button type="submit" style={buttonStyles.secondary} disabled={!scan.trim()}>Find exact tag</button>
          {(scannedSku||scan)&&<button type="button" style={buttonStyles.secondary} onClick={()=>{
            setScan('');setScannedSku('');setSelected(null);scanInput.current?.focus();
          }}>Clear tag lookup</button>}
        </form>
        <ConsignmentCameraScan key={'ConsignmentCameraScan:'+tenantId} tenantId={tenantId} disabled={ops.refreshRequired||ops.working} onTag={tag=>{setScan(tag);setScannedSku(tag);setSelected(null);}}/>
        {scanPending?<p role="status">{scan.trim()?'Press Enter or choose Find exact tag to look up this tag.':'Enter another tag or clear the lookup.'}</p>:
          scannedSku&&<p role="status">{exactScan.length===0?'No item has this tag.':exactScan.length===1?'One exact tag match.':'Multiple items share this tag. No item action is available from this lookup. Clear it and verify the exact item separately.'}</p>}
        {ops.canManage&&ops.records.some(r=>r.kind==='owned_stock_item'&&r.status==='received')&&<ConsignmentMixedTagDesk key={'ConsignmentMixedTagDesk:'+tenantId} tenantId={tenantId} records={ops.records} canEdit={canEdit}/>}
        {ops.canManage&&<ConsignmentFloorTagBatch key={'ConsignmentFloorTagBatch:'+tenantId} tenantId={tenantId} stock={stock} canEdit={canEdit}/>}
        {ops.canManage&&<ConsignmentScannerCalibration key={'ConsignmentScannerCalibration:'+tenantId} tenantId={tenantId}/>}
        {ops.canManage&&<ConsignmentManualReceivingLabels key={'manual-receiving-labels:'+tenantId} tenantId={tenantId} records={ops.records} canEdit={canEdit}/>}
        {ops.canManage&&<ConsignmentReceivedCatalogBatch key={'catalog-batch:'+tenantId} tenantId={tenantId} records={ops.records} canEdit={canEdit} onSaved={ops.reload}/>}
        {ops.canManage&&<ConsignmentManualFloorPlacementBatch key={'direct-floor-batch:'+tenantId} tenantId={tenantId} records={ops.records} canEdit={canEdit} onSaved={ops.reload}/>}
        {ops.canManage&&<ConsignmentManualFloorBatch key={'manual-floor-batch:'+tenantId} tenantId={tenantId} records={ops.records} canEdit={canEdit} onSaved={ops.reload}/>}
          {ops.canManage&&<button type="button" style={buttonStyles.secondary} onClick={()=>setTab('Batch intake')}>Shop-owned intake and inventory ({ops.records.filter(r=>r.kind==='owned_stock_item').length})</button>}
        <label style={field}>Search inventory<input disabled={scanPending||Boolean(scannedSku)} value={search} onChange={e=>setSearch(e.target.value)} placeholder="Item, SKU, consignor, or bin"/></label>
        <div role="group" aria-label="Stock queue shortcuts" style={row}>
          {[['all','All stock'],['on_floor','On floor'],['mine','My active holds']].map(([value,label])=>
            <button key={value} type="button" aria-pressed={stageFilter===value} disabled={scanPending||Boolean(scannedSku)}
              style={stageFilter===value?buttonStyles.primary:buttonStyles.secondary} onClick={()=>{setSelected(null);setStageFilter(value);}}>{label}</button>)}
        </div>
        <label style={field}>Show stage<select disabled={scanPending||Boolean(scannedSku)} value={stageFilter} onChange={e=>{setSelected(null);setStageFilter(e.target.value);}}>
          <option value="all">All stages</option><option value="mine">My active holds</option>
          {Object.entries(stage).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
        {!scanPending && !scannedSku && !visibleStock.length && <p>{stageFilter==='mine'
          ?'No active holds of yours match this view.':stock.length?'No items match these filters.':'No stock received in this workspace yet.'}</p>}
        <ul style={{display:'grid',gap:space.sm,listStyle:'none',padding:0,margin:0}}>
          {visibleStock.map(record=><li key={record.id} style={panel}>
            <strong>{record.title}</strong>
            <span>{String(record.data.sku)} · {stage[record.status]??record.status} · {money(Number(record.data.askingPriceCents))} asking</span>
            {Boolean(record.data.batchIntakeId)&&<small>Intake: {String(record.data.batchCondition).replaceAll('_',' ')} · {String(record.data.batchCategory)}</small>}
            {Boolean(record.data.binCode)&&<small>{['received','on_floor','held'].includes(record.status)?'Bin: ':'Last stock bin: '}{String(record.data.binCode)}</small>}
            <small>{consignors.find(c=>c.id===record.data.consignorId)?.title??'Consignor not in current view'}</small>
            <small>{(Number(record.data.consignorShareBps)/100).toFixed(2)}% consignor share · {record.data.agreementEffectiveOn?'Agreement effective '+String(record.data.agreementEffectiveOn):'Manual intake split'}</small>
            {['withdrawn','picked_up','donated'].includes(record.status)&&<small>{String(record.data.custodyCause).replaceAll('_',' ')} · {record.status==='withdrawn'?(String(record.data.pickupDueOn)<shopDate?'Pickup overdue: ':'Pickup due: ')+String(record.data.pickupDueOn):'Handoff recorded '+String(record.data.handoffOn)}.</small>}
            {record.status==='sale_returned'&&<small>{record.data.returnDisposition==='quarantine'?'Held out of stock for inspection':'Returned to consignor'}</small>}
            {record.status==='held'&&<small>{record.data.heldByMe===true?'Held by you':'Held by another staff account'} · expires {typeof record.data.holdUntil==='string'?new Date(record.data.holdUntil).toLocaleTimeString():''}. No payment recorded.</small>}
            {!ambiguousScan && canWrite && (['received','on_floor','held','withdrawn'].includes(record.status)||(ops.canManage&&['picked_up','donated'].includes(record.status))) && <div style={row}>
              {record.status==='received' && <button type="button" style={buttonStyles.secondary} disabled={!canEdit} onClick={()=>{if(ops.canManage&&canReviewManualFloor(record)){setSelected(record.id);setFormError('');}else void move(record,'on_floor');}}>{ops.canManage&&canReviewManualFloor(record)?'Review floor release':'Put on floor'}</button>}
              {(record.status==='on_floor'||(record.status==='held'&&record.data.heldByMe===true&&!holdExpired(record)))&&<button type="button"
                style={buttonStyles.secondary} disabled={!canEdit||checkoutBlocked||basketIds.length>=8||basketIds.includes(record.id)}
                onClick={()=>{if(restoreBasket){setTab('Checkout');return;}void addToCheckout(record);}}>{basketIds.includes(record.id)?'In checkout':record.status==='held'?'Add held item to checkout':'Hold and add to checkout'}</button>}
              {record.status==='on_floor'&&<button type="button" style={buttonStyles.secondary} disabled={!canEdit} onClick={()=>void move(record,'held')}>Hold item for 15 minutes</button>}
              {record.status==='held'&&(record.data.heldByMe===true||holdExpired(record))&&<button type="button" style={buttonStyles.secondary} disabled={!canEdit} onClick={()=>void move(record,'on_floor')}>{holdExpired(record)?'Release expired hold':'Release hold'}</button>}
              {canLogSale(record) && !basketIds.includes(record.id)&&<button type="button" style={buttonStyles.primary} disabled={!canEdit} aria-expanded={selected===record.id} onClick={()=>{setSelected(record.id);setFormError('')}}>Log sale</button>}
              <button type="button" style={buttonStyles.secondary} disabled={!canEdit} onClick={()=>{setSelected(record.id);setFormError('')}}>Review item</button>
              {['received','on_floor'].includes(record.status)&&<>
                <button type="button" style={buttonStyles.secondary} disabled={!canEdit||tagPrintBusy} onClick={()=>void downloadStockTag(record)}>Download printable tag</button>
                {typeof record.data.sku==='string'&&!canPrintThermalStockTag(record.data.sku)&&stockTagCode128(record.data.sku)&&<button type="button" style={buttonStyles.secondary} disabled={!canEdit||tagPrintBusy} onClick={()=>void downloadStockTag(record,'wide128')}>Download wide Code 128 barcode tag</button>}
                {typeof record.data.sku==='string'&&canPrintThermalStockTag(record.data.sku)&&<button type="button" style={buttonStyles.secondary}
                  disabled={!canEdit||tagPrintBusy} onClick={()=>void downloadStockTag(record,'thermal')}>Download 4 × 2-inch tag</button>}
              </>}
            </div>}
          </li>)}
        </ul>
      </section>
      <div style={{display:'grid',gap:space.md,alignContent:'start'}}>
        {!ambiguousScan && canWrite && selectedItem && (['on_floor','received','held','withdrawn'].includes(selectedItem.status)||(ops.canManage&&['picked_up','donated'].includes(selectedItem.status))) && <section style={panel} aria-label="Selected stock item" id="consignment-stock-review" tabIndex={-1}>
          <h2 style={{margin:0}}>{selectedItem.title}</h2>
          {ops.canManage&&<ConsignmentPrivateIntakePhoto key={tenantId+':'+selectedItem.id+':'+selectedItem.version} tenantId={tenantId} item={selectedItem} canEdit={canEdit}/>}
          {ops.canManage&&canCorrectReceivedCatalog(selectedItem)&&<ConsignmentReceivedCatalogCorrection key={tenantId+':'+selectedItem.id+':'+selectedItem.version} tenantId={tenantId} item={selectedItem} canEdit={canEdit} onSaved={ops.reload}/>}
          {ops.canManage&&canPlaceManualFloor(selectedItem)&&<ConsignmentManualFloorPlacement key={'direct-floor:'+tenantId+':'+selectedItem.id+':'+selectedItem.version} tenantId={tenantId} item={selectedItem} ops={ops} canEdit={canEdit}/>}
          {ops.canManage&&canReceiveIntoBin(selectedItem)&&<ConsignmentReceivingLocation key={tenantId+":"+selectedItem.id+":"+selectedItem.version} tenantId={tenantId} item={selectedItem} ops={ops} canEdit={canEdit}/>}
          {ops.canManage&&canReviewManualFloor(selectedItem)&&<ConsignmentManualFloorRelease key={tenantId+':'+selectedItem.id+':'+selectedItem.version} tenantId={tenantId} item={selectedItem} ops={ops} canEdit={canEdit}/>}
          {ops.canManage&&<FrozenCustodyTerms item={selectedItem}/>}
          {typeof selectedItem.data.intakeSplitExceptionId==='string'&&<p>One-item reviewed split: {(Number(selectedItem.data.consignorShareBps)/100).toFixed(2)}% frozen at intake.</p>}
          {canLogSale(selectedItem) && !basketIds.includes(selectedItem.id)&&<form style={field} onSubmit={e=>void run(e, async form=>ops.update(selectedItem,{status:'sold',data:{saleCents:amount(text(form,'sale'),99_999_999,1),saleDate:text(form,'date')}}), {close:true})}>
            <h3>Record a sale already completed</h3>
            <label style={field}>Item proceeds (USD)<input name="sale" required inputMode="decimal" pattern="[0-9]{1,6}(\.[0-9]{1,2})?" placeholder="125.00"/></label>
            <small>Enter item proceeds after discounts, excluding sales tax. The saved consignor split is applied to that amount.</small>
            <label style={field}>Sale date<input required type="date" name="date"/></label>
            <button style={buttonStyles.primary} disabled={!canEdit}>Save sale record</button>
          </form>}
          {ops.canManage&&['received','on_floor'].includes(selectedItem.status)&&<details><summary>Withdraw for pickup review</summary>
            <form style={field} onSubmit={e=>void run(e,form=>ops.update(selectedItem,{status:'withdrawn',data:{
              custodyCause:text(form,'cause'),noticeSentOn:text(form,'noticeDate'),noticeReference:text(form,'noticeRef'),pickupDueOn:text(form,'due'),
            }}),{close:true})}>
              <small>Removes the item from sale. It does not send a notice or change ownership.</small>
              <label style={field}>Withdrawal reason<select name="cause" required defaultValue=""><option value="">Select reason</option>
                <option value="expiry_reviewed">Expiration reviewed</option><option value="recall">Recall</option><option value="consignor_request">Consignor request</option>
              </select></label>
              <label style={field}>Date notice was sent (UTC)<input name="noticeDate" type="date" max={shopDate} required/></label>
              <label style={field}>Notice evidence reference<input name="noticeRef" maxLength={90} required/></label>
              <label style={field}>Pickup due date (UTC)<input name="due" type="date" required/></label>
              <button style={buttonStyles.primary} disabled={!canEdit}>Withdraw item</button>
            </form>
          </details>}
          {selectedItem.status==='withdrawn'&&<>
            <p>Pickup due {String(selectedItem.data.pickupDueOn)} (UTC). Passing the deadline never transfers ownership.</p>
            {ops.canManage&&<>
              <small>Recorded notice: {String(selectedItem.data.noticeReference)} · {String(selectedItem.data.noticeSentOn)}</small>
              {(['picked_up','donated'] as const).filter(status=>status!=='donated'||selectedItem.data.custodyCause!=='recall').map(status=><details key={status}>
                <summary>{status==='picked_up'?'Record completed pickup':'Record explicitly authorized donation'}</summary>
                <form style={field} onSubmit={e=>void run(e,form=>ops.update(selectedItem,{status,data:{
                  handoffOn:text(form,'handoffDate'),handoffReference:text(form,'handoffRef'),handoffRecipient:text(form,'recipient'),
                  ...(status==='donated'?{donationAuthorization:text(form,'authorization')}:{}),
                }}),{close:true})}>
                  <label style={field}>Completed handoff date (UTC)<input name="handoffDate" type="date" min={String(status==='donated'?selectedItem.data.pickupDueOn:selectedItem.data.noticeSentOn)} max={shopDate} required/></label>
                  <label style={field}>Handoff evidence reference<input name="handoffRef" maxLength={90} required/></label>
                  <label style={field}>Pickup or recipient reference<input name="recipient" maxLength={80} required/></label>
                  {status==='donated'&&<label style={field}>Separate donation authorization reference<input name="authorization" maxLength={90} required/></label>}
                  <label><input type="checkbox" required/> I verified the handoff{status==='donated'?' and explicit permission to donate':''}.</label>
                  <button style={buttonStyles.primary} disabled={!canEdit}>{status==='picked_up'?'Save pickup':'Save authorized donation'}</button>
                </form>
              </details>)}
            </>}
          </>}
          {ops.canManage&&['picked_up','donated'].includes(selectedItem.status)&&<div style={field} aria-label="Saved custody evidence">
            <strong>{selectedItem.status==='picked_up'?'Pickup completed':'Authorized donation recorded'}</strong>
            <span>Notice {String(selectedItem.data.noticeReference)} on {String(selectedItem.data.noticeSentOn)}</span>
            <span>Handoff {String(selectedItem.data.handoffReference)} on {String(selectedItem.data.handoffOn)} · {String(selectedItem.data.handoffRecipient)}</span>
            {selectedItem.status==='donated'&&<span>Authorization: {String(selectedItem.data.donationAuthorization)}</span>}
          </div>}
          <div style={row}>{['on_floor','received'].includes(selectedItem.status)&&<button type="button" disabled={!canEdit} style={buttonStyles.secondary} onClick={()=>{void move(selectedItem,'returned');setSelected(null)}}>Record return to consignor</button>}<button type="button" style={buttonStyles.secondary} onClick={()=>setSelected(null)}>Close item review</button></div>
        </section>}
        {canWrite && <form style={panel} onSubmit={e=>void run(e,async form=>{
          const sku=text(form,'sku'),consignorId=text(form,'consignor'),title=text(form,'name');
          if(matchConsignmentTag(ops.records.filter(r=>r.kind==='stock_item'||r.kind==='owned_stock_item'),sku).length)throw new Error('This exact tag is already recorded. Use a different tag.');
          if(!consignors.some(c=>c.id===consignorId&&c.tenantId===tenantId&&c.status==='active')||getActiveTenantId()!==tenantId)throw new Error('Select a current consignor.');
          const askingPriceCents=amount(text(form,'price'),99_999_999,1);
          const consignorShareBps=amount(text(form,'split'),10_000,0);
          await ops.create({kind:'stock_item',title,status:'received',data:{consignorId,sku,askingPriceCents,consignorShareBps,
            saleCents:null,saleDate:null,settledDate:null,settlementReference:null}},saved=>
            saved.kind==='stock_item'&&saved.status==='received'&&saved.title===title&&saved.data.consignorId===consignorId&&
            matchConsignmentTag([saved],sku).length===1&&saved.data.askingPriceCents===askingPriceCents&&saved.data.consignorShareBps===consignorShareBps);
          if(!repeatIntake)setIntakeConsignor('');setIntakeSku('');setIntakePrice('');setIntakeManualSplit('');
          if(repeatIntake){receiveInput.current?.focus();}
        })}>
          <h2 style={{margin:0}}>Receive an item</h2>
          <label style={field}>Consignor<select name="consignor" aria-label="Consignor" required value={intakeConsignor} disabled={!canEdit}
            onChange={event=>{setIntakeConsignor(event.target.value);setIntakeManualSplit('');setRepeatIntake(false);}}><option value="">Select consignor</option>{consignors.filter(c=>c.status==='active').map(c=><option key={c.id} value={c.id}>{c.title} ({String(c.data.reference)})</option>)}</select></label>
          {!consignors.length && <button type="button" style={buttonStyles.secondary} onClick={()=>{setFormError('');setTab('Consignors');setCounterFocus('consignor');}}>Add your first consignor</button>}
          <label style={field}>Item name<input ref={receiveInput} name="name" required minLength={2} maxLength={160} disabled={!canEdit}/></label>
          <label style={field}>SKU or tag number<input name="sku" required maxLength={48} value={intakeSku} disabled={!canEdit}
            onChange={e=>setIntakeSku(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();if(intakeSku.trim()&&!duplicateIntakeTag)intakePriceRef.current?.focus();}}}/></label>
          {duplicateIntakeTag&&<p role="status">This exact tag is already recorded. Use a different tag.</p>}
          <label style={field}>Asking price (USD)<input ref={intakePriceRef} name="price" required inputMode="decimal" pattern="[0-9]{1,6}(\.[0-9]{1,2})?"
            value={intakePrice} onChange={e=>setIntakePrice(e.target.value)} disabled={!canEdit}/></label>
          <div style={row} role="group" aria-label="Quick asking price">
            {[5,10,15,20,25,50,75,100].map(price=><button key={price} type="button" style={{...buttonStyles.secondary,minHeight:44}}
              disabled={!canEdit} onClick={()=>setIntakePrice(price.toFixed(2))}>${price.toFixed(2)}</button>)}
          </div>
          {intakeAgreement ? <>
            <label style={field}>Consignor share (%)<input name="split" aria-label="Consignor share (%)" readOnly value={(Number(intakeAgreement.data.consignorShareBps)/100).toFixed(2)}/></label>
            <small>Agreement effective {String(intakeAgreement.data.effectiveOn)} (UTC). This split stays with the item.</small>
          </> : <>
            <label style={field}>Consignor share (%)<input name="split" aria-label="Consignor share (%)" required inputMode="decimal" maxLength={6} placeholder="60.00"
              value={intakeManualSplit} disabled={!canEdit} onChange={e=>setIntakeManualSplit(e.target.value)}/></label>
            <small>No active agreement. The manual split will be frozen at intake.</small>
            <div style={row} role="group" aria-label="Quick manual consignor share">
              {[40,50,60,70,80].map(share=><button key={share} type="button" style={{...buttonStyles.secondary,minHeight:44}}
                disabled={!canEdit||!intakeConsignor} onClick={()=>setIntakeManualSplit(share.toFixed(2))}>{share}%</button>)}
            </div>
          </>}
          {intakeEstimate&&<section aria-label="At asking price estimate" style={{...panel,padding:space.sm}}>
            <strong>At asking price: {money(intakeEstimate.askingCents)}</strong>
            <span>Consignor {money(intakeEstimate.sellerCents)} · Shop {money(intakeEstimate.storeCents)}</span>
            <small>Estimate only if sold at asking price. No sale or payable is recorded.</small>
          </section>}
          <label><input type="checkbox" checked={repeatIntake} disabled={!canEdit||!intakeConsignor} onChange={e=>setRepeatIntake(e.target.checked)}/> Keep only this consignor selected for the next physical item; review each new tag, price and terms separately.</label>
          <button disabled={!canEdit||!consignors.some(c=>c.id===intakeConsignor&&c.status==='active')||duplicateIntakeTag} style={buttonStyles.primary}>Receive stock</button>
        </form>}
        {ops.canManage&&<ConsignmentSplitException key={'ConsignmentSplitException:'+tenantId} ops={ops} canEdit={canEdit}/>}
      </div>
    </div>}
    {!ops.loading&&!ops.error&&tab==='Checkout'&&<div className="cs-work-columns" style={grid}>
      <section style={panel} aria-label="Recorded tender checkout">
        <div className="cs-section-heading"><span>Counter</span><h2 style={{margin:0}}>Scan and stage a basket</h2><small>{basket.length} staged item{basket.length===1?'':'s'}{basket.length>0?' · listed ' + money(listedProceeds):''}</small></div>
        {ops.canManage&&basket.length>0&&<ConsignmentCreditTenderReadiness key={'ConsignmentCreditTenderReadiness:'+tenantId} tenantId={tenantId} basket={basket} disabled={!canEdit||checkoutBlocked||Boolean(restoreBasket)||!!draft.tender||draft.verified||reviewDraft.enabled}/>}
        {canWrite&&<ConsignmentCashShift key={'ConsignmentCashShift:'+tenantId} tenantId={tenantId} canEdit={canEdit&&!checkoutBlocked} setActive={setCashShift}/>}
        <p>Find an exact tag, review the item, and add up to eight items. Each stays held for 15 minutes. This checkout only records an already accepted full external tender. It does not authorize, charge, collect tax, or pay anyone.</p>
        {restoreBasket&&!checkoutBlocked&&<section aria-label="Restore unpaid basket" style={panel}>
          <strong>Original unpaid basket · {restoreBasket.items.length} held item(s)</strong>
          <p>{restorable?'These exact current holds match your saved basket. Review them before continuing.':'The original holds have changed, expired, or are not yet verified.'} No tender or payment approval will be restored.</p>
          {restorable&&<ul>{restorable.map(id=>{const item=stock.find(r=>r.id===id)!;return <li key={id}>{item.title} · {String(item.data.sku)} · {money(Number(item.data.askingPriceCents))}</li>;})}</ul>}
          <div style={row}><button type="button" style={buttonStyles.primary} disabled={!canEdit||!restorable} onClick={restoreUnpaid}>Restore exact held basket</button>
          <button type="button" style={buttonStyles.secondary} disabled={!canEdit} onClick={discardUnpaid}>Discard saved basket</button></div>
          <small>Discarding a draft does not release or sell any held stock.</small>
        </section>}
        {canWrite&&!checkoutBlocked&&!restoreBasket&&basketIds.length===0&&<ConsignmentResumeHolds key={'ConsignmentResumeHolds:'+tenantId} tenantId={tenantId} records={ops.records} canEdit={canEdit} onResume={ids=>{if(getActiveTenantId()!==tenantId||!canEdit||basketIds.length!==0)return;setBasketIds(ids);setCheckoutDraft(null);setPricingDraft(null);setRecoveredNotice('Resumed exact active unpaid holds. No tender restored.');}}/>}
        {canWrite&&!checkoutBlocked&&!restoreBasket&&<ConsignmentUnpaidHoldBatch key={'ConsignmentUnpaidHoldBatch:'+tenantId} tenantId={tenantId} records={ops.records} canEdit={canEditBase&&!draft.tender&&!draft.verified&&basket.length===basketIds.length} empty={basketIds.length===0} basket={basket} onBusy={setBatchHolding} onRefresh={ops.reload} onStaged={(ids,existingIds=[],releasedId)=>{if(getActiveTenantId()!==tenantId)return;setBasketIds(current=>current.length===existingIds.length&&existingIds.every(id=>current.includes(id))&&current.length+ids.length-(releasedId?1:0)<=8&&(!releasedId||current.includes(releasedId))?[...current.filter(id=>id!==releasedId),...ids]:current);setCheckoutDraft(null);setPricingDraft(null);ops.reload();}}/>}
        {canWrite&&!checkoutBlocked&&!restoreBasket&&<ConsignmentCheckoutTagScanner key={'ConsignmentCheckoutTagScanner:'+tenantId} tenantId={tenantId} stock={ops.records.filter(r=>r.tenantId===tenantId&&['stock_item','owned_stock_item'].includes(r.kind))}
          basketIds={basketIds} canEdit={canEdit&&!draft.tender&&!draft.verified} onAdd={addToCheckout} onRemove={releaseFromCheckout}/>}
        <button type="button" style={buttonStyles.secondary} disabled={basketCancelling} onClick={()=>goCounter('scan')}>Open inventory scanner</button>
        {!basket.length&&<p>No items in this basket. Review your active holds above, or scan the next tag.</p>}
        <ul style={{margin:0,padding:0,listStyle:'none',display:'grid',gap:space.sm}}>
          {basket.map(r=><li key={r.id} style={panel}><strong>{r.title}</strong>
            <span>{String(r.data.sku)} · {money(Number(r.data.askingPriceCents))} · {r.status==='held'&&!holdExpired(r)?'held':'not held'}</span>
            <button type="button" style={buttonStyles.secondary} disabled={!canEdit||checkoutBlocked||!!draft.tender||draft.verified} onClick={()=>void releaseFromCheckout(r)}>Remove {r.title} from basket</button>
          </li>)}
        </ul>
        {!checkoutBlocked&&!batchHolding&&!draft.tender&&!draft.verified&&basketIds.some(id=>!basket.some(r=>r.id===id))&&<button type="button" style={buttonStyles.secondary} onClick={()=>setBasketIds(basket.map(r=>r.id))}>Remove missing basket items</button>}
        <ConsignmentUnpaidHoldRelease key={'ConsignmentUnpaidHoldRelease:'+tenantId} tenantId={tenantId} basket={basket} canEdit={canWrite&&!checkoutBlocked&&!batchHolding&&!ops.loading&&!ops.working&&!ops.error&&!ops.refreshRequired&&!restoreBasket&&!draft.tender&&!draft.verified&&basket.length===basketIds.length} onBusy={setBasketCancelling} onReleased={ids=>{setBasketIds(current=>current.filter(id=>!ids.includes(id)));setCheckoutDraft(null);setPricingDraft(null);setRecoveredNotice(`Confirmed ${ids.length} unpaid holds released. No sale or tender recorded.`);ops.reload();}} onReload={()=>ops.reload()}/>
        {(draft.tender||draft.verified)&&<p role="status">Basket editing is paused while accepted tender is entered. Keep the exact basket for the original payment; clear tender only if you verified none was accepted.</p>}
        {basket.length>0&&<p>Listed item proceeds: <strong>{money(listedProceeds)}</strong></p>}
        {basket.length>0&&!basketReady&&<p role="status">Refresh before continuing. Do not collect another tender if one may have been accepted.</p>}
        {cashPreviewReady&&!checkoutBlocked&&(ops.canManage||reviewDraft.enabled)&&<section style={panel} aria-label="Manager checkout pricing">
          <h3 style={{margin:0}}>Manager pricing review</h3>
          {!ops.consignmentPricingReview&&<p role="status">Reviewed pricing is not enabled for this shop. Existing external-tender checkout remains available.</p>}
          <label><input type="checkbox" checked={reviewDraft.enabled} disabled={!canEdit||!ops.canManage||!ops.consignmentPricingReview}
            onChange={e=>changePricing({...reviewDraft,enabled:e.target.checked})}/> Use reviewed item discounts and one shop-specified tax rate</label>
          {reviewDraft.enabled&&<>{(!ops.canManage||!ops.consignmentPricingReview)?<p role="alert">Manager access or pricing readiness changed. Do not record this checkout.</p>:<>
            <p>Enter the rate appropriate for this exact sale, after discounts. Zero must be entered explicitly when appropriate. OperatorOS does not determine the applicable tax rate or exemptions.</p>
            <label style={field}>Reviewed tax rate (%)<input aria-label="Reviewed tax rate (%)" inputMode="decimal" value={reviewDraft.rate}
              disabled={!canEdit} onChange={e=>changePricing({...reviewDraft,rate:e.target.value})} placeholder="Enter rate"/></label>
            <label style={field}>Manager pricing reason<select value={reviewDraft.reason} disabled={!canEdit} onChange={e=>changePricing({...reviewDraft,reason:e.target.value})}>
              <option value="">Select reason</option><option value="approved_promotion">Approved promotion</option><option value="condition_adjustment">Condition adjustment</option>
              <option value="customer_service">Customer service</option><option value="agreed_discount">Agreed discount</option></select></label>
            {basket.map(r=><label key={r.id} style={field}>Discount for {r.title} (USD) – listed {money(Number(r.data.askingPriceCents))}
              <input aria-label={'Discount for '+r.title+' (USD)'} inputMode="decimal" disabled={!canEdit} value={reviewDraft.discounts[r.id]??'0.00'}
                onChange={e=>changePricing({...reviewDraft,discounts:{...reviewDraft.discounts,[r.id]:e.target.value}})}/></label>)}
            {exactPricing?<div role="status" style={field}><strong>Reviewed item proceeds: {money(exactPricing.proceedsCents)}</strong>
              <span>Discount: {money(exactPricing.discountCents)} · Tax: {money(exactPricing.taxCents??0)} · Expected sale: {money(exactPricing.proceedsCents+(exactPricing.taxCents??0))}</span>
              <small>Each item’s existing consignor split applies to its reviewed net proceeds. Original list prices and agreement terms remain unchanged.</small></div>:
              <p role="status">Enter an explicit rate, reason, and valid discounts. Each line must retain at least one cent of proceeds.</p>}
          </>}</>}
        </section>}
        {cashPreviewReady&&!checkoutBlocked&&draft.method==='cash'&&(!reviewDraft.enabled||exactPricing)&&<ConsignmentCashChangePreview key={JSON.stringify([checkoutQuote,pricedTax,exactPricing?.canonicalReview])}
          proceeds={pricedProceeds} tax={pricedTax} expiresAt={basketExpiry}/>}
        {canWrite&&basketReady&&!checkoutBlocked&&!batchHolding&&<form key={checkoutQuote} style={field} onSubmit={e=>void run(e,async form=>{
          // The timer and a React render are not authority when the browser
          // has throttled a checkout tab. Read the current clock on submit.
          if(checkoutSubmitting.current||checkoutBlocked||batchHolding||getActiveTenantId()!==tenantId)return;
          if(!basketCurrent())throw new Error('A basket hold expired or could not be verified. Refresh the basket. Do not collect another tender.');
          if(form.get('verifiedTender')!=='on')throw Error('Confirm the exact outside tender before recording checkout.');
          const attach=form.get('attachDrawer')==='on', tenderMethod=text(form,'tenderMethod');
          if(attach&&(tenderMethod!=='cash'||!cashShift||cashShift.tenantId!==tenantId))
            throw new Error('Only already accepted cash can be attributed to your current cash shift. Refresh before retrying.');
          const externalTaxCents=checkoutMoney(text(form,'tax'),99_999_999,0),recordedTenderCents=checkoutMoney(text(form,'tender'),899_999_991,1);
          if(reviewDraft.enabled&&(!ops.canManage||!ops.consignmentPricingReview||!exactPricing))throw Error('Complete the current manager pricing review before recording.');
          const exactTotal=reviewedTenderTotal(pricedProceeds,text(form,'tax'),tenderMethod);
          if(!cashPreviewReady||exactTotal===null||recordedTenderCents!==exactTotal)throw new Error('Recorded tender must equal the exact held-item total plus external tax. Check the original payment before continuing.');
          const attempt:CheckoutRecoveryAttempt={tenantId,data:{
            tenderReference:text(form,'tenderRef'),tenderMethod,recordedOn:shopDate,
            ...(attach&&cashShift?{drawerShiftId:cashShift.id}:{}),
            externalTaxCents,recordedTenderCents,...(exactPricing?.canonicalReview?{pricingReview:exactPricing.canonicalReview}:{}),
            itemRefs:JSON.stringify(basket.map(r=>({id:r.id,version:r.version,askingCents:Number(r.data.askingPriceCents)}))),
          }};
          setRecoveredNotice('');
          checkoutSubmitting.current=true;setCheckoutInFlight(true);
          try{
            const marker=await makeCheckoutMarker(attempt);
            if(getActiveTenantId()!==tenantId)throw Error('Shop changed before this checkout was recorded.');
            sessionStorage.setItem(checkoutMarkerKey(tenantId),JSON.stringify(marker));
            setRecovery(marker);setCheckoutReference(attempt.data.tenderReference);
            const record=await ops.create({kind:'recorded_cart',status:'recorded',title:'Recorded checkout',data:attempt.data},saved=>{
              if(!matchesCheckoutReceipt(saved,attempt,basket)){
                throw new Error('The returned checkout receipt did not match this basket. Check the original receipt before taking another tender.');
              }
              return true;
            });
            clearCheckoutRecovery();
            setSavedReceipt(record.id);setReceiptLookup(String(record.data.tenderReference));setBasketIds([]);ops.reload();
          }finally{checkoutSubmitting.current=false;setCheckoutInFlight(false);}
        })}>
          <label style={field}>Already accepted tender<select required name="tenderMethod" value={draft.method} onChange={e=>setCheckoutDraft(changeTenderDraft(draft,'method',e.target.value))}><option value="">Select method</option><option value="cash">Cash</option><option value="external_card">Card accepted elsewhere</option></select></label>
          <label style={field}>External receipt or unique cash drawer reference<input name="tenderRef" required maxLength={90} value={draft.reference} onChange={e=>setCheckoutDraft(changeTenderDraft(draft,'reference',e.target.value))}/></label>
          <label style={field}>{reviewDraft.enabled?'Reviewed calculated tax (USD)':'Tax charged externally (USD)'}<input name="tax" required inputMode="decimal" readOnly={reviewDraft.enabled} value={pricedTax} onChange={e=>setCheckoutDraft(changeTenderDraft(draft,'tax',e.target.value))}/></label>
          <label style={field}>Full tender already accepted (USD)<input name="tender" required inputMode="decimal" value={draft.tender} onChange={e=>setCheckoutDraft(changeTenderDraft(draft,'tender',e.target.value))}/></label>
          {reviewedTotal!==null&&<div style={panel}><strong>Reviewed sale total: {money(reviewedTotal)}</strong>
            <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={!canEdit}
              onClick={()=>{if(basketCurrent()&&getActiveTenantId()===tenantId)setCheckoutDraft({...draft,tender:(reviewedTotal/100).toFixed(2),verified:false});}}>
              Use reviewed total</button>
            <small>Copies the expected amount only. Independently confirm the actual outside payment before recording.</small></div>}
          {cashShift?.tenantId===tenantId&&draft.method==='cash'&&<label><input type="checkbox" name="attachDrawer" checked={draft.attach} onChange={e=>setCheckoutDraft(changeTenderDraft(draft,'attach',e.target.checked))}/> Link this already accepted cash to my open drawer shift.</label>}
          <label><input type="checkbox" name="verifiedTender" required checked={draft.verified} onChange={e=>setCheckoutDraft({...draft,verified:e.target.checked})}/> I verified every held item and the full tender already recorded outside OperatorOS.</label>
          <button disabled={!canEdit||(reviewDraft.enabled&&!exactPricing)} style={buttonStyles.primary}>Record checkout and create receipt</button>
        </form>}
        {recoveryUnreadable&&<p role="alert">The saved checkout basis could not be read. Review the original external tender and receipt with a manager before opening another basket or sealing cash.</p>}
        {pendingCheckout&&<ConsignmentCheckoutRecovery key={pendingCheckout.tenantId+':'+pendingCheckout.referenceDigest}
          marker={pendingCheckout} originalReference={checkoutReference} writePending={checkoutInFlight||ops.working}
          onDismiss={()=>{try{clearCheckoutRecovery();}catch(error){setFormError(error instanceof Error?error.message:'Could not clear the original checkout basis.');}}}
          onFound={(id,reference)=>{
            clearCheckoutRecovery();setSavedReceipt(id);setReceiptLookup(reference);setBasketIds([]);setFormError('');
            setRecoveredNotice('Found the original recorded receipt. No checkout or tender was repeated.');
            ops.reload();
          }}/>}
        {recoveredNotice&&<p role="status">{recoveredNotice}</p>}
        <small>If the desk was reloaded during an uncertain checkout, check the original external reference in receipts. Never collect a second tender to resolve an uncertain checkout.</small>
      </section>
      <section style={panel} aria-label="Recorded checkout receipts">
        <div className="cs-section-heading"><span>Service desk</span><h2 ref={receiptsHeading} tabIndex={-1} style={{margin:0,scrollMarginBlock:100}}>Checkout receipts</h2><small>Find original sales, verify returns and retain custody evidence.</small></div>
        {ops.canManage&&<ConsignmentQuarantinePlacementBatch key={'ConsignmentQuarantinePlacementBatch:'+tenantId} tenantId={tenantId} records={ops.records} canEdit={canEdit&&!ops.refreshRequired}/>}
        {ops.canManage&&<ConsignmentQuarantineHandoffBatch key={'ConsignmentQuarantineHandoffBatch:'+tenantId} tenantId={tenantId} records={ops.records} canEdit={canEdit&&!ops.refreshRequired}/> }
        <ConsignmentReturnCounter key={'ConsignmentReturnCounter:'+tenantId} tenantId={tenantId} records={ops.records} ready={!ops.loading&&!ops.error&&!ops.refreshRequired&&!checkoutBlocked&&!basketCancelling&&!batchHolding} manager={ops.canManage} canWrite={canWrite&&canEdit} onOpen={(receiptId,reference,stockId,returnPin,batchStart)=>{setReceiptLookup(reference);setSavedReceipt(receiptId);setReturnCounterLine({tenantId,receiptId,stockId,returnPin,batchStart});}}/>
        {canWrite&&<ConsignmentExactReceiptLookup key={'exact-receipt:'+tenantId} tenantId={tenantId} ready={!ops.loading&&!ops.error&&!ops.refreshRequired&&!checkoutBlocked&&!basketCancelling&&!batchHolding} loadedIds={ops.records.filter(r=>r.kind==='recorded_cart').map(r=>r.id)} onOpen={(id,reference)=>{setReceiptLookup(reference);setSavedReceipt(id);}}/>}
        <label style={field}>Find exact external reference<input value={receiptLookup} onChange={e=>setReceiptLookup(e.target.value)} maxLength={90}/></label>
        {!receipts.length&&<p>{receiptLookup.trim()?'No recorded receipt matches that reference.':'No checkout receipts are recorded.'}</p>}
        {receipts.map(r=><details key={r.id} open={savedReceipt===r.id?true:undefined}>
          <summary>{String(r.data.tenderReference)} · {String(r.data.recordedOn)} · {money(Number(r.data.recordedTenderCents))}</summary>
          <div style={panel}>
            <span>Receipt {r.id} · {String(r.data.itemCount)} item(s)</span>
            {receiptLines(r.data.receiptLines).map(line=><span key={line.id}>{line.sku} · {line.title} · {money(line.proceedsCents)}</span>)}
            {typeof r.data.pricingReview==='string'&&receiptLines(r.data.receiptLines).map(line=><span key={'pricing:'+line.id}>{line.sku}: original {money(line.askingCents??line.proceedsCents)}, discount {money(line.discountCents??0)}, final proceeds {money(line.proceedsCents)}</span>)}
            <span>Item proceeds {money(Number(r.data.proceedsCents))} · Tax recorded {money(Number(r.data.externalTaxCents))}</span>
            <small>Internal record of an external tender, not a payment receipt issued by a provider.</small>
            <ConsignmentReceiptCopy key={tenantId+':'+r.id} receipt={r} tenantId={tenantId} ready={!ops.loading&&!ops.error&&!ops.refreshRequired&&!checkoutBlocked&&!basketCancelling&&!batchHolding}/>
            {ops.canManage&&<ConsignmentCheckoutLineReturn receipt={r} ops={ops} canEdit={canEdit} today={shopDate} initialStockId={returnCounterLine?.tenantId===tenantId&&returnCounterLine.receiptId===r.id?returnCounterLine.stockId:undefined} initialReturnPin={returnCounterLine?.tenantId===tenantId&&returnCounterLine.receiptId===r.id?returnCounterLine.returnPin:undefined} initialBatchStart={returnCounterLine?.tenantId===tenantId&&returnCounterLine.receiptId===r.id?returnCounterLine.batchStart:undefined}
              onReturned={()=>{setSavedReceipt(r.id);ops.reload();}}/>}
          </div>
        </details>)}
      </section>
    </div>}
    {!ops.loading && !ops.error && tab==='Consignors' && <div className="cs-work-columns" style={grid}>
      <section style={panel} aria-label="Consignor directory">
        <h2 style={{margin:0}}>Consignor directory</h2>
        <ConsignmentConsignorCounter key={'ConsignmentConsignorCounter:'+tenantId} tenantId={tenantId} records={ops.records} ready={!ops.loading&&!ops.error&&!ops.refreshRequired&&!checkoutBlocked&&!basketCancelling&&!batchHolding} canEdit={canEdit} manager={ops.canManage} onOpen={(party,action)=>{if(getActiveTenantId()!==tenantId||!consignors.some(c=>c.id===party.id&&c.version===party.version&&c.tenantId===tenantId))return;setFormError('');if(action==='settlements'){setSettlementConsignor(party.id);setCorrectionStatement('');setCorrectionSale('');setTab('Settlements');return;}if(action==='pickup'){if(!ops.canManage||party.status!=='active'||typeof party.data.reference!=='string')return;setPickupConsignor({tenantId,party:{id:party.id,version:party.version,title:party.title,reference:party.data.reference}});setTab('Pickup queue');return;}if(!canEdit||party.status!=='active')return;if(action==='batch'&&ops.canManage){setBatchConsignor({tenantId,id:party.id});setTab('Batch intake');return;}if(action==='receive'){setIntakeConsignor(party.id);setIntakeSku('');setIntakePrice('');setIntakeManualSplit('');setRepeatIntake(false);setTab('Inventory');setCounterFocus('receive');}}}/>
        {!consignors.length && <p>{canWrite?(ops.canManage?'Add a consignor first. Their split agreement and custody terms become available after saving.':'Add a consignor first to begin recording stock.'):'No consignors are recorded.'}</p>}
        {consignors.map(c=><article key={c.id} style={panel}><strong>{c.title}</strong><span>{String(c.data.reference)}</span><small>{stock.filter(r=>r.data.consignorId===c.id).length} items · {unsettled.filter(r=>r.data.consignorId===c.id).length} sales awaiting settlement</small><button type="button" style={buttonStyles.secondary} onClick={()=>{setSettlementConsignor(c.id);setTab('Settlements');setFormError('');}}>Open settlements for {c.title}</button></article>)}
      </section>
      {ops.canManage&&canWrite&&<ConsignmentNewConsignor key={'new-consignor:'+tenantId} tenantId={tenantId} records={ops.records} canEdit={canEdit} ready={!ops.loading&&!ops.error&&!ops.refreshRequired&&!checkoutBlocked&&!basketCancelling&&!batchHolding} initialReceipt={newConsignorSetup?.tenantId===tenantId?newConsignorSetup.receipt:null} onSaved={receipt=>{setNewConsignorSetup({tenantId,receipt});ops.reload();}} onReset={()=>setNewConsignorSetup(null)} onReceive={party=>{if(getActiveTenantId()!==tenantId||!canEdit||!consignors.some(c=>c.id===party.id&&c.version===party.version))return;setNewConsignorSetup(null);setIntakeConsignor(party.id);setIntakeSku('');setIntakePrice('');setIntakeManualSplit('');setRepeatIntake(false);setTab('Inventory');setCounterFocus('receive');}}/>}
      {canWrite && <form className="cs-add-consignor" style={panel} onSubmit={e=>void run(e,form=>ops.create({kind:'consignor',status:'active',title:text(form,'label'),data:{reference:text(form,'reference')}}))}>
        <h2 style={{margin:0}}>Add a consignor</h2>
        <label style={field}>Name or business<input ref={consignorNameInput} style={{scrollMarginBlock:104}} required name="label" minLength={2} maxLength={160}/></label>
        <label style={field}>Shop reference<input required name="reference" maxLength={80}/></label>
        <small>Use a shop reference, not a bank account or tax identifier.</small>
        <button disabled={!canEdit} style={buttonStyles.primary}>Save consignor</button>
      </form>}
      {ops.canManage&&canWrite&&<ConsignmentFutureTermsCohort key={tenantId+':combined'} tenantId={tenantId} consignors={consignors} canEdit={canEdit&&!ops.refreshRequired} onRecorded={()=>ops.reload()}/>}
      {ops.canManage&&canWrite&&<ConsignmentAgreementBatch key={'ConsignmentAgreementBatch:'+tenantId} tenantId={tenantId} consignors={consignors} canEdit={canEdit&&!ops.refreshRequired} onRecorded={()=>ops.reload()}/>}
      {ops.canManage&&canWrite&&consignors.length>0&&<form style={panel} onSubmit={e=>void run(e,form=>ops.create({
        kind:'consignor_agreement',title:'Consignor agreement '+text(form,'start'),status:'recorded',
        data:{consignorId:text(form,'party'),effectiveOn:text(form,'start'),consignorShareBps:amount(text(form,'share'),10_000,0)},
      }))}>
        <h2 style={{margin:0}}>Record a consignor agreement</h2>
        <label style={field}>Agreement consignor<select name="party" required defaultValue=""><option value="">Select consignor</option>{consignors.map(c=><option key={c.id} value={c.id}>{c.title}</option>)}</select></label>
        <label style={field}>Effective date (UTC)<input name="start" type="date" min={shopDate} required/></label>
        <label style={field}>Agreement consignor share (%)<input name="share" required inputMode="decimal" maxLength={6} placeholder="60.00"/></label>
        <small>Starts at midnight UTC. To change an agreement, record a later date. Earlier inventory keeps its original split.</small>
        <button disabled={!canEdit||!consignors.length} style={buttonStyles.primary}>Save agreement</button>
      </form>}
      {ops.canManage&&(consignors.length>0||ops.records.some(row=>row.kind==='custody_terms'))&&<ConsignmentCustodyTerms key={'ConsignmentCustodyTerms:'+tenantId} ops={ops} canEdit={canEdit} consignors={consignors} today={shopDate}/>}
      {ops.canManage&&consignors.length>0&&<ConsignmentAgreementDocument key={"terms-document:"+tenantId} tenantId={tenantId} consignors={consignors} today={shopDate}/>}
      {(consignors.length>0||agreements.length>0)&&<section style={panel} aria-label="Consignment agreement history">
        <h2 style={{margin:0}}>Agreement history</h2>
        {agreements.length===0&&<p>No written split revisions are recorded.</p>}
        {agreements.slice().sort((a,b)=>String(b.data.effectiveOn).localeCompare(String(a.data.effectiveOn))).map(agreement=><div key={agreement.id}>
          <strong>{consignors.find(c=>c.id===agreement.data.consignorId)?.title??'Consignor'}</strong>
          <span> · {(Number(agreement.data.consignorShareBps)/100).toFixed(2)}% · {String(agreement.data.effectiveOn)} UTC</span>
        </div>)}
      </section>}
    </div>}
    {!ops.loading && !ops.error && tab==='Settlements' && <>
      {ops.canManage&&<ConsignmentIndependentPayoutDesk tenantId={tenantId} ops={ops} canEdit={canEdit} onOpen={(partyId,worksheetId)=>{setFormError('');setSettlementConsignor(partyId);setFocusedWorksheet(worksheetId);}}/>}
      <div style={panel}>
        <label style={field}>Show settlements for<select value={settlementConsignor} onChange={e=>{setSettlementConsignor(e.target.value);setCorrectionStatement('');setCorrectionSale('');setFormError('');}}>
          <option value="">All consignors</option>{consignors.map(c=><option key={c.id} value={c.id}>{c.title} ({String(c.data.reference)})</option>)}
        </select></label>
        {ops.canManage&&statementOwner&&<button type="button" style={buttonStyles.secondary} disabled={ops.refreshRequired||ops.working} onClick={downloadStatement}>Download current settlement summary</button>}
      </div>
      {ops.canManage&&statementOwner&&<section style={panel} aria-label="Period close">
        <h2 style={{margin:0}}>Close a consignor month</h2>
        <p style={{margin:0}}>Review the current records before closing. Closing creates an immutable statement, not a payout. Keep any later correction’s original date and refer it to finance.</p>
        {canWrite&&<ConsignmentPeriodCloseReview key={tenantId+':'+statementOwner.id} tenant={tenantId} consignor={statementOwner.id} maxMonth={latestClosedMonth} disabled={!canEdit} onClosed={ops.reload}/>}
        {canWrite&&closedPeriods.length>0&&<details><summary>Record a next-period correction</summary>
          <form style={field} onSubmit={e=>void run(e,form=>ops.create({
            kind:'period_adjustment',status:'recorded',title:'Closed sale adjustment',
            data:{consignorId:statementOwner.id,statementId:text(form,'source'),saleId:text(form,'sale'),
              adjustmentCents:(text(form,'direction')==='decrease'?-1:1)*amount(text(form,'correction'),99_999_999,1),
              externalDate:text(form,'eventDate'),reference:text(form,'evidence'),reason:text(form,'reason')},
          }).then(saved=>{setCorrectionStatement('');setCorrectionSale('');return saved;}))}>
            <small>Enter the original evidence date. The correction posts to the next open month without changing the old statement, sending funds, or changing an item’s settlement.</small>
            <label style={field}>Original closed statement<select name="source" required value={correctionStatement} onChange={e=>{setCorrectionStatement(e.target.value);setCorrectionSale('');}}>
              <option value="">Select closed statement</option>{closedPeriods.map(record=><option key={record.id} value={record.id}>{String(record.data.month)}</option>)}
            </select></label>
            <label style={field}>Original sale<select name="sale" key={correctionStatement} required disabled={!eligibleCorrections.length} value={eligibleCorrections.some(r=>r.id===correctionSale)?correctionSale:''} onChange={e=>setCorrectionSale(e.target.value)}>
              <option value="">Select sale</option>{eligibleCorrections.map(record=><option key={record.id} value={record.id}>{record.title} · {String(record.data.sku)} · {money(split(record).seller)} original share</option>)}
            </select></label>
            {sourceStatement&&!eligibleCorrections.length&&<small>No eligible unadjusted sales in this statement.</small>}
            <label style={field}>Correction direction<select name="direction" required defaultValue="">
              <option value="">Select direction</option><option value="increase">Increase consignor payable</option><option value="decrease">Decrease consignor payable</option>
            </select></label>
            <label style={field}>Correction amount (USD)<input name="correction" inputMode="decimal" required/></label>
            <label style={field}>Original evidence date (UTC)<input name="eventDate" type="date" max={shopDate} required/></label>
            <label style={field}>External evidence reference<input name="evidence" maxLength={90} required/></label>
            <label style={field}>Correction reason<input name="reason" maxLength={180} required/></label>
            <label><input type="checkbox" required/> I confirmed the original sale, evidence and direction.</label>
            <button style={buttonStyles.primary} disabled={!canEdit||!eligibleCorrections.length}>Save correction</button>
          </form>
        </details>}
        {adjustments.length>0&&<section aria-label="Recorded next-period corrections">
          <h3>Recorded corrections</h3>
          {adjustments.map(r=><article key={r.id} style={panel}><strong>{money(Number(r.data.adjustmentCents))} · posted to {String(r.data.effectiveOn).slice(0,7)}</strong>
            <span>{String(r.data.reason)}</span><small>Evidence {String(r.data.reference)} dated {String(r.data.externalDate)}</small>
          </article>)}
        </section>}
        {closedPeriods.length>0&&<section style={panel} aria-label="External payout worksheets">
          <h3 style={{margin:0}}>External payout worksheets</h3>
          <p>These are review records, not payment instructions. Use only the most recent closed statement, when every unpaid item still matches. This does not send funds or change a closed statement.</p>
          {!payoutSource&&<p role="alert">The most recent closed statement is ambiguous or incomplete. Refresh and review the archive before preparing or recording a payout.</p>}
          {canWrite&&payoutSource&&Number(payoutSource.data.closingCents)>0&&<form onSubmit={e=>void run(e,async()=>{
            const saved=await ops.create({
              kind:'payout_worksheet',status:'draft',title:'Draft payout worksheet',
              data:{consignorId:statementOwner.id,statementId:payoutSource.id},
            },record=>!!exactPayoutWorksheet(record,payoutSource,tenantId));
            setFocusedWorksheet(saved.id);
          })}>
            <button type="submit" style={buttonStyles.secondary} disabled={!canEdit}>Prepare exact payout worksheet</button>
          </form>}
          {!worksheets.length&&<p>No worksheets saved for this consignor.</p>}
          {worksheets.map(draft=>{
            const source=closedPeriods.find(r=>r.id===draft.data.statementId);
            const lines=exactPayoutWorksheet(draft,source,tenantId);
            const recovered=recoveredPayouts[draft.id];
            const loaded=payoutReceipts.filter(r=>r.data.worksheetId===draft.id);
            const matching=recovered&&!loaded.some(r=>r.id===recovered.id)?[...loaded,recovered]:loaded;
            const pending=pendingPayouts[draft.id];
            const recorded=matching.length===1&&exactPayoutReceipt(matching[0],draft,source,tenantId,pending)?matching[0]:undefined;
            const invalid=(!lines||matching.length>0&&!recorded);
            const current=payoutSource?.id===source?.id&&!!payoutSource;
            return <details key={draft.id} id={'consignment-worksheet-'+draft.id}><summary>{invalid?'Worksheet evidence needs review':(recorded?'External payout recorded':'Draft · no payout recorded')+' · '+String(draft.data.month)+' · '+money(Number(draft.data.totalCents))}</summary>
              <div style={panel}>
                {invalid?<p role="alert">The saved worksheet or payout receipt could not be matched to its original statement and exact item amounts. Refresh and review with finance; do not pay or record again.</p>:<>
                <p>{String(draft.data.consignorTitle)} · {String(draft.data.consignorReference)} · Statement {String(draft.data.statementId)}</p>
                <ul>{lines?.map(line=><li key={line.id}>{line.sku} · {line.title} · {money(line.consignorCents)}</li>)}</ul>
                {(current&&!recorded||ops.records.some(r=>r.kind==='payout_approval_request'&&r.data.worksheetId===draft.id))&&<ConsignmentPayoutApproval key={draft.id} draft={draft} ops={ops} canEdit={canEdit&&current&&!recorded}/>}
                {!recorded&&source&&<ConsignmentPayoutReadback key={tenantId+':'+draft.id} tenantId={tenantId} draft={draft} statement={source}
                  expected={pending} disabled={ops.working} onFound={receipt=>setRecoveredPayouts(rows=>({...rows,[draft.id]:receipt}))}/>}
                {recorded ? <p role="status" style={{overflowWrap:'anywhere'}}>Receipt {recorded.id}: external reference {String(recorded.data.externalPayoutRef)} dated {String(recorded.data.externalPaidOn)}. No funds moved through OperatorOS.</p> : pending?
                  <p role="alert">The original recording is unconfirmed. Check its saved receipt without repeating the payout.</p>:!current?
                  <p>Historical worksheet only. Review the most recent closed statement before recording an external payout.</p>:
                  canWrite&&lines&&payoutApprovalAllowsRecording(draft,ops)&&<form style={field} onSubmit={e=>void run(e,async form=>{
                    const input={
                      worksheetId:draft.id,externalPayoutRef:text(form,'paidRef'),externalPaidOn:text(form,'paidOn'),externalMethod:text(form,'method'),
                      recordedPayoutCents:checkoutMoney(text(form,'paidAmount'),2_399_999_976,1),
                    };
                    if(input.recordedPayoutCents!==draft.data.totalCents)throw new Error('Enter the actual outside amount. It must match this exact worksheet; do not pay again.');
                    setPendingPayouts(rows=>({...rows,[draft.id]:input}));
                    await ops.create({kind:'recorded_batch_payout',status:'recorded',title:'External payout recorded',data:input},
                      saved=>exactPayoutReceipt(saved,draft,source,tenantId,input));
                    setPendingPayouts(rows=>{const next={...rows};delete next[draft.id];return next;});
                    ops.reload();
                  })}>
                    <p>Expected external evidence amount: <strong>{money(Number(draft.data.totalCents))}</strong>. Enter what was actually paid; do not use the worksheet to send money.</p>
                    <label style={field}>Actual external payout date (UTC)<input name="paidOn" type="date" max={shopDate} required/></label>
                    <label style={field}>External payout method<select name="method" required><option value="">Select outside method</option>
                      <option value="external_check">Check paid externally</option><option value="external_transfer">Transfer paid externally</option><option value="external_cash">Cash paid externally</option>
                    </select></label>
                    <label style={field}>Unique external payout evidence reference<input name="paidRef" maxLength={90} required/></label>
                    <small>Use a receipt reference, not an account or banking number.</small>
                    <label style={field}>External amount already paid (USD)<input name="paidAmount" inputMode="decimal" required/></label>
                    <label><input type="checkbox" required/> I reviewed the exact item amounts and confirmed this full payout already occurred outside OperatorOS.</label>
                    <button disabled={!canEdit} style={buttonStyles.primary}>Record completed payout</button>
                    <small>If the result is uncertain, refresh and look for the saved reference. Never pay again to resolve an uncertain record.</small>
                  </form>}</>}
              </div>
            </details>;
          })}
        </section>}
        {ops.canManage&&!ops.refreshRequired&&!ops.working&&<ConsignorArchiveBatchRevocation key={tenantId+':'+statementOwner.id} tenant={tenantId} consignor={statementOwner} statements={closedPeriods} canEdit={canEdit}/>}
        {!closedPeriods.length&&<p>No closed statements for this consignor.</p>}
        {closedPeriods.map(r=><article style={panel} key={r.id}>
          <strong>Closed {String(r.data.month)}</strong>
          <div>{periodLines(r).map(line=><div key={line}>{line}</div>)}</div>
          <button type="button" style={buttonStyles.secondary} disabled={ops.refreshRequired||ops.working} onClick={()=>downloadClosedPeriod(r)}>Download closed statement</button>
          {ops.canManage&&!ops.refreshRequired&&!ops.working&&<><ConsignorRelease tenant={tenantId} statement={r}/><ConsignorPayoutRelease tenant={tenantId} statement={r}/><ConsignorArchiveRelease tenant={tenantId} statement={r}/></> }
        </article>)}
      </section>}
      <div className="cs-work-columns" style={grid}>
      <section style={panel} aria-label="Unsettled sales">
        <h2 style={{margin:0}}>Outstanding settlements</h2><p style={{margin:0}}>{money(outstandingTotal)} owed across {visibleOutstanding.length} visible sales</p><small>Individual sale amounts exclude separate period corrections. See closed statements for net balances.</small>
        {!visibleOutstanding.length && <p>No unpaid sales are visible.</p>}
        {visibleOutstanding.map(record=>{const amounts=split(record);return <article key={record.id} style={panel}>
          <strong>{record.title}</strong><span>Consignor: {consignors.find(c=>c.id===record.data.consignorId)?.title??'Not in current view'}</span>
          <span>Sale {money(amounts.sale)} · Consignor {money(amounts.seller)} · Shop {money(amounts.store)}</span>
          <small>Sale date: {String(record.data.saleDate)}</small>
          {canWrite && ops.canManage && <details><summary>Record an already completed settlement</summary><form style={field} onSubmit={e=>void run(e,form=>ops.update(record,{status:'settled',data:{settledDate:text(form,'date'),settlementReference:text(form,'reference')}}))}>
            <label style={field}>Settlement date<input type="date" name="date" min={String(record.data.saleDate)} required/></label>
            <label style={field}>External receipt or batch reference<input name="reference" maxLength={90} required/></label>
            <button style={buttonStyles.primary} disabled={!canEdit}>Record settlement</button>
          </form></details>}
          {ops.canManage&&record.data.checkoutReceiptId&&<button type="button" style={buttonStyles.secondary}
            onClick={()=>{setSavedReceipt(String(record.data.checkoutReceiptId));setReceiptLookup(String(record.data.checkoutTenderRef));setTab('Checkout');}}>
            Open original checkout receipt for return
          </button>}
          {ops.canManage&&canWrite&&!record.data.checkoutReceiptId&&<details><summary>Record a full sale return</summary><form style={field} onSubmit={e=>void run(e,form=>ops.update(record,{status:'sale_returned',data:{
            returnDate:text(form,'returnDate'),saleReceiptReference:text(form,'saleReceipt'),refundReceiptReference:text(form,'refundReceipt'),
            refundedItemCents:amount(text(form,'refundedItem'),99_999_999,1),returnDisposition:text(form,'disposition'),
          }}))}>
            <small>Use only after a full external refund. This reverses the unpaid consignor amount. OperatorOS does not send a refund.</small>
            <label style={field}>External original sale receipt or line reference<input name="saleReceipt" maxLength={90} required/></label>
            <label style={field}>External refund receipt or line reference<input name="refundReceipt" maxLength={90} required/></label>
            <label style={field}>Refunded item proceeds, excluding tax (USD)<input name="refundedItem" defaultValue={(amounts.sale/100).toFixed(2)} required inputMode="decimal"/></label>
            <label style={field}>External refund date<input name="returnDate" type="date" min={String(record.data.saleDate)} max={shopDate} required/></label>
            <label style={field}>Stock disposition<select name="disposition" required defaultValue=""><option value="">Choose a disposition</option><option value="quarantine">Hold out of stock for inspection</option><option value="returned_to_consignor">Handed back to consignor</option></select></label>
            <button style={buttonStyles.primary} disabled={!canEdit}>Save sale return</button>
          </form></details>}
        </article>})}
      </section>
      <section style={panel} aria-label="Settlement history">
        <h2 style={{margin:0}}>Recorded history</h2>
        {!visibleHistory.length && <p>No settlements recorded in this view.</p>}
        {visibleHistory.map(record=><article key={record.id} style={panel}><strong>{record.title}</strong><span>{money(split(record).seller)} recorded on {String(record.data.settledDate)}</span><small>Reference: {String(record.data.settlementReference)}</small></article>)}
        <h3>Full sale returns</h3>
        {!visibleReturns.length&&<p>No full sale returns recorded in this view.</p>}
        {visibleReturns.map(record=><article key={record.id} style={panel}>
          <strong>{record.title}</strong><span>{money(Number(record.data.refundedItemCents))} external item refund · {money(Number(record.data.returnConsignorCents))} removed from consignor payable</span>
          <small>{String(record.data.returnDate)} · {record.data.returnDisposition==='quarantine'?'Held out of stock for inspection':'Returned to consignor'}</small>
          {ops.canManage&&<small>Sale {String(record.data.saleReceiptReference)} · Refund {String(record.data.refundReceiptReference)}</small>}
        </article>)}
      </section>
      </div>
    </>}
    <nav className="cs-phone-control cs-counter-nav cs-desk-nav" aria-label="More consignment shop tools">
      <div className="cs-tool-grid">{toolGroup('Intake & physical stock',stockTools,true)}{toolGroup('Office & reconciliation',officeTools,true)}</div>
      {refreshRecords}
    </nav>
  </section>;
}
