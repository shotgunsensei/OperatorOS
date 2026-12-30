'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId,industryOperationsApi,type IndustryData} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';
import type {ReturnBatchStart} from './ConsignmentReturnCounter';
import ConsignmentCheckoutReturnBatch from './ConsignmentCheckoutReturnBatch';
import ConsignmentReturnQuarantine from './ConsignmentReturnQuarantine';
import ConsignmentReturnMediumReview from './ConsignmentReturnMediumReview';
import {eligibleReturnLines,returnEvidenceScope,exactSavedLineReturn} from './consignment-exact-return-evidence';

const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const cents=(value:string)=>{
  if(!/^\d{1,6}(?:\.\d{1,2})?$/.test(value.trim()))throw new Error('Enter an exact USD amount with at most two decimal places.');
  const [major,small='']=value.trim().split('.');
  return Number(major)*100+Number(small.padEnd(2,'0'));
};
export default function ConsignmentCheckoutLineReturn({receipt,ops,canEdit,today,onReturned,initialStockId,initialReturnPin,initialBatchStart}:{
  receipt:IndustryRecord;ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean;today:string;onReturned:()=>void;initialStockId?:string;initialBatchStart?:ReturnBatchStart;initialReturnPin?:{id:string;version:number;stockId:string;stockVersion:number};
}){
  const [selected,setSelected]=useState(initialStockId??''),[error,setError]=useState(''),[batchBusy,setBatchBusy]=useState(false);
  const [pending,setPending]=useState<{tenantId:string;data:IndustryData}|null>(null);
  const [checking,setChecking]=useState(false),[verified,setVerified]=useState('');
  const checkRequest=useRef<AbortController|null>(null);
  const submitting=useRef(false);
  const readable=useRef(false);
  readable.current=ops.canManage&&!ops.loading&&!ops.error;
  useEffect(()=>()=>checkRequest.current?.abort(),[receipt.tenantId,receipt.id]);
  async function checkSavedReturn(){
    if(!pending||checking||checkRequest.current||!readable.current||
      pending.tenantId!==receipt.tenantId||pending.data.checkoutId!==receipt.id||getActiveTenantId()!==pending.tenantId)return;
    const controller=new AbortController();
    checkRequest.current=controller;setChecking(true);setError('');
    const current=()=>!controller.signal.aborted&&readable.current&&getActiveTenantId()===pending.tenantId;
    try {
      const matches:IndustryRecord[]=[];
      let cursor:string|undefined;
      const seen=new Set<string>();
      for(let pageNumber=0;pageNumber<20;pageNumber++){
        const page=await industryOperationsApi.list('consignment',pending.tenantId,cursor,controller.signal);
        if(!current()||page.capabilities?.manager!==true||page.records.some(row=>row.tenantId!==pending.tenantId))break;
        matches.push(...page.records.filter(row=>exactSavedLineReturn(pending.tenantId,pending.data,row)));
        if(!page.nextCursor){
          if(current()&&matches.length===1){setVerified(matches[0].id);setPending(null);return;}
          break;
        }
        if(seen.has(page.nextCursor))break;
        seen.add(page.nextCursor);cursor=page.nextCursor;
      }
    } catch {
      // A failed network check is not proof the original write did not commit.
    } finally {
      if(checkRequest.current===controller)checkRequest.current=null;
      if(!controller.signal.aborted)setChecking(false);
    }
    if(current())setError('Could not confirm this exact return. Do not record the refund again based on this check.');
  }
  const history=ops.records.filter(record=>record.tenantId===receipt.tenantId&&record.kind==='checkout_line_return'&&record.data.checkoutId===receipt.id);
  const targetHistory=useRef<HTMLDetailsElement>(null),lastFocused=useRef('');
  const focusId=initialReturnPin&&history.filter(item=>item.id===initialReturnPin.id&&item.version===initialReturnPin.version&&item.status==='recorded'&&item.data.disposition==='quarantine'&&item.data.stockId===initialReturnPin.stockId).length===1&&ops.records.filter(r=>r.tenantId===receipt.tenantId&&r.kind==='stock_item'&&r.id===initialReturnPin.stockId&&r.version===initialReturnPin.stockVersion&&r.status==='sale_returned'&&r.data.checkoutReceiptId===receipt.id&&r.data.returnReceiptId===initialReturnPin.id).length===1?initialReturnPin.id:'';
  useEffect(()=>{if(!focusId){lastFocused.current='';return;}if(lastFocused.current===focusId||!targetHistory.current)return;lastFocused.current=focusId;targetHistory.current.open=true;targetHistory.current.scrollIntoView({block:'nearest'});targetHistory.current.querySelector('summary')?.focus();},[focusId]);

  const eligible=eligibleReturnLines(receipt,ops.records);
  const selectedLine=eligible.find(line=>line.id===selected);
  const stock=selectedLine&&ops.records.find(row=>row.id===selectedLine.id&&row.tenantId===receipt.tenantId&&row.kind==='stock_item'&&
    row.status==='sold'&&row.data.checkoutReceiptId===receipt.id);
  const evidenceKey=returnEvidenceScope(receipt,selectedLine,stock);
  const singleBusy=!!pending||!!verified||checking||ops.working,locked=singleBusy||batchBusy;
  const lastCounterLine=useRef(initialStockId);
  const counterEligible=eligible.some(line=>line.id===initialStockId);
  useEffect(()=>{if(lastCounterLine.current===initialStockId)return;lastCounterLine.current=initialStockId;if(initialStockId&&!locked&&counterEligible){setSelected(initialStockId);setError('');}},[initialStockId,locked,counterEligible]);
  async function record(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!canEdit||batchBusy||pending||verified||submitting.current||getActiveTenantId()!==receipt.tenantId)return;
    setError('');
    const form=new FormData(event.currentTarget);
    if(!selectedLine||!stock)return;
    let attempt:IndustryData|undefined;
    try{
      if(form.get('reviewed')!=='on')throw new Error('Confirm the selected original line and completed outside refund.');
      const refundedItemCents=cents(String(form.get('amount')??''));
      if(refundedItemCents!==selectedLine.proceedsCents)throw new Error('Use exactly the original selected item proceeds.');
      attempt={
        checkoutId:receipt.id,stockId:stock.id,expectedVersion:stock.version,originalReference:String(form.get('original')??'').trim(),
        refundReference:String(form.get('refund')??'').trim(),returnDate:String(form.get('date')??''),refundedItemCents,
        disposition:String(form.get('disposition')??''),reason:String(form.get('reason')??'').trim(),
      };
      submitting.current=true;
      const exact=attempt;
      await ops.create({kind:'checkout_line_return',title:'Recorded original checkout line return',
        data:{...exact,reviewed:true}},saved=>exactSavedLineReturn(receipt.tenantId,exact,saved));
      setSelected('');
      onReturned();
    }catch(err){
      const cause=err instanceof Error?err.cause:undefined;
      const status=typeof cause==='object'&&cause!==null&&'status' in cause?cause.status:undefined;
      // A signed validation refusal cannot have posted this command. Keep
      // the form editable only for that definite no-write outcome.
      if(attempt&&status!==400&&status!==422)setPending({tenantId:receipt.tenantId,data:attempt});
      setError(err instanceof Error?err.message:'Could not confirm the return.');
    } finally {submitting.current=false;}
  }
  return <section aria-label="Original checkout line returns" style={panel}>
    <h3>Original checkout line returns</h3>
    <p>Record an already-completed outside refund for one original item only. This leaves other lines and the original receipt unchanged and does not send money.</p>
    {error&&<p role="alert">{error}</p>}
    {pending&&<div><p>The submission was not confirmed. Check the original record before doing anything else.</p>
      <button type="button" style={buttonStyles.secondary} disabled={checking||!ops.canManage} onClick={checkSavedReturn}>
        {checking?'Checking original return…':'Check original return'}</button></div>}
    {verified&&<p role="status">Saved original return {verified}. Refresh records to open its receipt. No refund was sent by this check.</p>}
    {receipt.data.externalTaxCents!==0?<p>Taxed checkout: refer to finance; this desk does not allocate basket tax.</p>:
    typeof receipt.data.drawerShiftId==='string'?<p>Cash-shift-linked checkout: reconcile externally before recording a return through finance.</p>:
    !eligible.length?<p>No unsettled, unreturned native checkout items are eligible.</p>:
      <details style={panel} open={initialStockId&&selectedLine?.id===initialStockId?true:undefined}>
        <summary>Record one original receipt item return</summary>
        <form aria-label="Record one original receipt item return" onSubmit={record} style={panel}>
          <label>Original receipt item <select value={selectedLine?.id??''} disabled={locked} onChange={e=>{setSelected(e.target.value);setError('');}} required>
            <option value="">Choose one original item</option>
            {eligible.map(line=><option key={line.id} value={line.id}>{line.sku} · {line.title} · {usd.format(line.proceedsCents/100)}</option>)}
          </select></label>
          <fieldset key={evidenceKey} disabled={locked||!selectedLine} style={{display:'grid',gap:space.sm,minWidth:0,border:0,padding:0,margin:0}}>
          <label>Original external checkout reference <input name="original" maxLength={90} defaultValue={String(receipt.data.tenderReference)} required/></label>
          <label>Completed external refund reference <input name="refund" maxLength={90} required/></label>
          <label>Actual external refund date (UTC) <input name="date" type="date" min={String(receipt.data.recordedOn)} max={today} required/></label>
          <label>Exact externally refunded item amount (USD) <input name="amount" inputMode="decimal"
            defaultValue={selectedLine?(selectedLine.proceedsCents/100).toFixed(2):''} required/></label>
          <label>Observed stock disposition <select name="disposition" defaultValue="" required><option value="">Choose disposition</option>
            <option value="quarantine">Held out of stock for inspection</option><option value="returned_to_consignor">Already handed back to consignor</option>
          </select></label>
          <label>Refund evidence note <textarea name="reason" minLength={8} maxLength={180} required/></label>
          <label><input type="checkbox" name="reviewed" required/> I verified this line’s full outside refund and its actual stock disposition.</label>
          </fieldset>
          <button type="submit" disabled={!canEdit||!selectedLine||locked}>Record original item return</button>
        </form>
      </details>}
    <ConsignmentCheckoutReturnBatch initialBatchStart={initialBatchStart} key={receipt.id} receipt={receipt} stock={ops.records} today={today} canEdit={canEdit&&!singleBusy} onRecorded={onReturned} onBusy={setBatchBusy}/>
    {history.map(item=><details key={item.id} ref={focusId===item.id?targetHistory:undefined} style={panel}>
      <summary>{String(item.data.sku)} · {usd.format(Number(item.data.refundedItemCents)/100)} outside refund · {String(item.data.refundReference)}</summary>
      <p>Original checkout {receipt.id} · Return {item.id}</p>
      <p>{String(item.data.returnDate)} UTC · {item.data.disposition==='quarantine'?'Held out of stock':'Returned to consignor'}</p>
      <p>Consignor payable reversed: {usd.format(Number(item.data.consignorShareReversalCents)/100)}</p>
      <p>{String(item.data.reason)}</p>
      <ConsignmentReturnMediumReview item={item} ops={ops} canEdit={canEdit}/>
      {item.data.disposition==='quarantine'&&<ConsignmentReturnQuarantine key={item.tenantId+':'+item.id} tenantId={item.tenantId} returnId={item.id} canEdit={canEdit}/>}
    </details>)}
  </section>;
}
