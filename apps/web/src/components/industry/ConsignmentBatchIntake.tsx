'use client';
import {useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import ConsignmentIntakeReceiptDownload from './ConsignmentIntakeReceiptDownload';
import ConsignmentIntakeIssueAgenda from './ConsignmentIntakeIssueAgenda';
import ConsignmentIntakeReview from './ConsignmentIntakeReview';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';

const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const conditions={new:'New',excellent:'Excellent',good:'Good',fair:'Fair',needs_review:'Needs review'};
type Draft={title:string;sku:string;price:string;category:string;condition:string};
const blank=():Draft=>({title:'',sku:'',price:'',category:'',condition:'good'});
type Proof={id:string;sku:string;title:string;askingCents:number;condition:keyof typeof conditions;category:string};
function proof(raw:unknown):Proof[]{
  if(typeof raw!=='string')return [];
  try{const rows=JSON.parse(raw);return Array.isArray(rows)&&rows.length<=8?rows:[];}catch{return [];}
}
function decimal(raw:string,maximum:number,min:number){
  if(!/^\d{1,6}(?:\.\d{1,2})?$/.test(raw.trim()))throw new Error('Use decimal amounts with at most two cents places.');
  const [whole,fraction='']=raw.trim().split('.'),n=Number(whole)*100+Number(fraction.padEnd(2,'0'));
  if(n<min||n>maximum)throw new Error('A price or split is outside the supported range.');
  return n;
}
export default function ConsignmentBatchIntake({tenantId,ops,canEdit,notice,onNotice,onOpenMatched}:{
  tenantId:string;ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean;notice:string;onNotice:(text:string)=>void;
  onOpenMatched?:(batch:IndustryRecord,review:IndustryRecord,exact:IndustryRecord)=>void;
}){
  const [rows,setRows]=useState<Draft[]>([blank()]),[consignor,setConsignor]=useState(''),[error,setError]=useState('');
  const parties=ops.records.filter(item=>item.kind==='consignor');
  const today=new Date().toISOString().slice(0,10);
  const active=ops.records.filter(item=>item.kind==='consignor_agreement'&&item.data.consignorId===consignor&&String(item.data.effectiveOn)<=today)
    .sort((a,b)=>String(b.data.effectiveOn).localeCompare(String(a.data.effectiveOn)))[0];
  const receipts=ops.records.filter(item=>item.kind==='batch_intake');
  function update(index:number,key:keyof Draft,value:string){
    setRows(current=>current.map((row,i)=>i===index?{...row,[key]:value}:row));
  }
  async function receive(event:FormEvent<HTMLFormElement>){
    event.preventDefault();onNotice('');setError('');
    const form=event.currentTarget,data=new FormData(form);
    try{
      const skus=rows.map(row=>row.sku.trim().toUpperCase());
      if(new Set(skus).size!==skus.length)throw new Error('Every item in this batch needs a distinct SKU.');
      const packed=rows.map((row,i)=>({title:row.title.trim(),sku:skus[i],askingCents:decimal(row.price,99_999_999,1),
        condition:row.condition,category:row.category.trim()}));
      await ops.create({kind:'batch_intake',title:'Reviewed batch intake',data:{
        consignorId:consignor,reference:String(data.get('reference')??''),
        consignorShareBps:active?Number(active.data.consignorShareBps):decimal(String(data.get('share')??''),10_000,0),
        rowsA:JSON.stringify(packed.slice(0,4)),rowsB:JSON.stringify(packed.slice(4)),verified:data.get('verified')==='on',
      }});
      form.reset();setRows([blank()]);setConsignor('');
      onNotice('All batch items received. One intake receipt was sealed; no sales or balances changed.');
      ops.reload();
    }catch(err){setError(err instanceof Error?err.message:'Could not confirm this batch. Refresh before retrying.');}
  }
  return <section aria-label="Reviewed batch intake" style={panel}>
    <h2>Reviewed batch intake</h2>
    <p>Receive up to eight tagged items for one consignor. Every SKU must be distinct across the shop. If one line conflicts, nothing is received.</p>
    {notice&&<p role="status">{notice}</p>}
    {error&&<p role="alert">{error}</p>}
    <form aria-label="Receive a reviewed batch" onSubmit={receive} style={panel}>
      <label>Batch consignor <select value={consignor} onChange={event=>setConsignor(event.target.value)} required>
        <option value="">Choose consignor</option>{parties.map(party=><option key={party.id} value={party.id}>{party.title}</option>)}
      </select></label>
      <label>Intake receipt reference <input name="reference" required minLength={3} maxLength={80}/></label>
      {active?<p>Current written split: {(Number(active.data.consignorShareBps)/100).toFixed(2)}% · Frozen on receipt.</p>:
        <label>Reviewed consignor share (%) <input name="share" inputMode="decimal" maxLength={6} required/></label>}
      {rows.map((row,index)=><fieldset key={index} style={panel}>
        <legend>Intake item {index+1}</legend>
        <label>Item title <input value={row.title} onChange={e=>update(index,'title',e.target.value)} minLength={2} maxLength={96} required/></label>
        <label>Exact item SKU <input value={row.sku} onChange={e=>update(index,'sku',e.target.value)} maxLength={48} required/></label>
        <label>Asking price (USD) <input value={row.price} onChange={e=>update(index,'price',e.target.value)} inputMode="decimal" maxLength={9} required/></label>
        <label>Condition <select value={row.condition} onChange={e=>update(index,'condition',e.target.value)} required>
          {Object.entries(conditions).map(([key,label])=><option key={key} value={key}>{label}</option>)}
        </select></label>
        <label>Category <input value={row.category} onChange={e=>update(index,'category',e.target.value)} minLength={2} maxLength={32} required/></label>
        {rows.length>1&&<button type="button" style={buttonStyles.secondary} onClick={()=>setRows(current=>current.filter((_,i)=>i!==index))}>Remove item {index+1}</button>}
      </fieldset>)}
      <button type="button" style={buttonStyles.secondary} disabled={rows.length>=8||!canEdit} onClick={()=>setRows(current=>[...current,blank()])}>Add another intake item</button>
      <label><input name="verified" type="checkbox" required/> I reviewed the physical items, tags, condition, prices, and consignor. This records intake only.</label>
      <button style={buttonStyles.primary} disabled={!canEdit||!parties.length}>Seal reviewed batch intake</button>
    </form>
    <ConsignmentIntakeIssueAgenda key={tenantId} tenantId={tenantId} ops={ops} canEdit={canEdit}/>
    <section aria-label="Batch intake receipts" style={panel}>
      <h3>Batch intake receipts</h3>
      {!receipts.length&&<p>No reviewed batches are recorded.</p>}
      {receipts.map(receipt=><details key={receipt.id}>
        <summary>{String(receipt.data.reference)} · {String(receipt.data.itemCount)} received · {String(receipt.data.receivedOn)} UTC</summary>
        <p>Intake receipt {receipt.id}</p>
        <ul>{proof(receipt.data.receiptRows).map(row=><li key={row.id}>
          {row.sku} · {row.title} · {usd.format(row.askingCents/100)} · {conditions[row.condition]} · {row.category}
        </li>)}</ul>
        <ConsignmentIntakeReceiptDownload key={receipt.tenantId+':'+receipt.id+':'+receipt.version} receipt={receipt}/>
        {canEdit&&<ConsignmentIntakeReview ops={ops} batch={receipt} canEdit={canEdit} onOpenMatched={onOpenMatched}/>}
      </details>)}
    </section>
  </section>;
}
