'use client';
import {useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';
import ConsignmentReturnQuarantine from './ConsignmentReturnQuarantine';
import ConsignmentReturnMediumReview from './ConsignmentReturnMediumReview';

const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
type Line={id:string;title:string;sku:string;proceedsCents:number};
function lines(value:unknown):Line[]{
  if(typeof value!=='string'||value.length>6000)return [];
  try{const list=JSON.parse(value);return Array.isArray(list)&&list.length<=8?list:[];}catch{return [];}
}
const cents=(value:string)=>{
  if(!/^\d{1,6}(?:\.\d{1,2})?$/.test(value.trim()))throw new Error('Enter an exact USD amount with at most two decimal places.');
  const [major,small='']=value.trim().split('.');
  return Number(major)*100+Number(small.padEnd(2,'0'));
};
export default function ConsignmentCheckoutLineReturn({receipt,ops,canEdit,today,onReturned}:{
  receipt:IndustryRecord;ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean;today:string;onReturned:()=>void;
}){
  const [selected,setSelected]=useState(''),[error,setError]=useState('');
  const history=ops.records.filter(record=>record.kind==='checkout_line_return'&&record.data.checkoutId===receipt.id);
  const eligible=lines(receipt.data.receiptLines).filter(line=>ops.records.some(stock=>stock.id===line.id&&stock.kind==='stock_item'&&
    stock.status==='sold'&&stock.data.checkoutReceiptId===receipt.id));
  const selectedLine=eligible.find(line=>line.id===selected);
  async function record(event:FormEvent<HTMLFormElement>){
    event.preventDefault();setError('');
    const form=new FormData(event.currentTarget);
    const stock=ops.records.find(row=>row.id===selected&&row.kind==='stock_item'&&row.status==='sold');
    if(!selectedLine||!stock)return;
    try{
      const refundedItemCents=cents(String(form.get('amount')??''));
      if(refundedItemCents!==selectedLine.proceedsCents)throw new Error('Use exactly the original selected item proceeds.');
      await ops.create({kind:'checkout_line_return',title:'Recorded original checkout line return',data:{
        checkoutId:receipt.id,stockId:stock.id,expectedVersion:stock.version,originalReference:String(form.get('original')??''),
        refundReference:String(form.get('refund')??''),returnDate:String(form.get('date')??''),refundedItemCents,
        disposition:String(form.get('disposition')??''),reason:String(form.get('reason')??''),reviewed:form.get('reviewed')==='on',
      }});
      onReturned();
    }catch(err){setError(err instanceof Error?err.message:'Could not confirm the return. Refresh the receipt before retrying.');}
  }
  return <section aria-label="Original checkout line returns" style={panel}>
    <h3>Original checkout line returns</h3>
    <p>Record an already-completed outside refund for one original item only. This leaves other lines and the original receipt unchanged and does not send money.</p>
    {receipt.data.externalTaxCents!==0?<p>Taxed checkout: refer to finance; this desk does not allocate basket tax.</p>:
    typeof receipt.data.drawerShiftId==='string'?<p>Cash-shift-linked checkout: reconcile externally before recording a return through finance.</p>:
    !eligible.length?<p>No unsettled, unreturned native checkout items are eligible.</p>:
      <details style={panel}>
        <summary>Record one original receipt item return</summary>
        <form aria-label="Record one original receipt item return" onSubmit={record} style={panel}>
          <label>Original receipt item <select value={selected} onChange={e=>setSelected(e.target.value)} required>
            <option value="">Choose one original item</option>
            {eligible.map(line=><option key={line.id} value={line.id}>{line.sku} · {line.title} · {usd.format(line.proceedsCents/100)}</option>)}
          </select></label>
          <label>Original external checkout reference <input name="original" maxLength={90} defaultValue={String(receipt.data.tenderReference)} required/></label>
          <label>Completed external refund reference <input name="refund" maxLength={90} required/></label>
          <label>Actual external refund date (UTC) <input name="date" type="date" min={String(receipt.data.recordedOn)} max={today} required/></label>
          <label>Exact externally refunded item amount (USD) <input key={selected} name="amount" inputMode="decimal"
            defaultValue={selectedLine?(selectedLine.proceedsCents/100).toFixed(2):''} required/></label>
          <label>Observed stock disposition <select name="disposition" defaultValue="" required><option value="">Choose disposition</option>
            <option value="quarantine">Held out of stock for inspection</option><option value="returned_to_consignor">Already handed back to consignor</option>
          </select></label>
          <label>Refund evidence note <textarea name="reason" minLength={8} maxLength={180} required/></label>
          <label><input type="checkbox" name="reviewed" required/> I verified this line’s full outside refund and its actual stock disposition.</label>
          {error&&<p role="alert">{error}</p>}
          <button type="submit" disabled={!canEdit||!selected}>Record original item return</button>
        </form>
      </details>}
    {history.map(item=><details key={item.id} style={panel}>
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
