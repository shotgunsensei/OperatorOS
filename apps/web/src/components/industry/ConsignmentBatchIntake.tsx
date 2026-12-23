'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId,industryOperationsApi} from '@/lib/auth';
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
type Intent={consignorId:string;reference:string;share:number;lines:Omit<Proof,'id'>[]};
function exactReceipt(row:IndustryRecord,tenantId:string,intent:Intent){
  if(!row.id||row.tenantId!==tenantId||row.kind!=='batch_intake'||row.status!=='recorded'||row.version!==1||
    row.data.consignorId!==intent.consignorId||row.data.reference!==intent.reference||row.data.consignorShareBps!==intent.share||
    row.data.itemCount!==intent.lines.length||typeof row.data.receivedOn!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(row.data.receivedOn))return false;
  const lines=proof(row.data.receiptRows);
  return lines.length===intent.lines.length&&new Set(lines.map(line=>line?.id)).size===lines.length&&lines.every((line,index)=>
    line&&typeof line.id==='string'&&line.id.length>0&&(['sku','title','askingCents','condition','category'] as const).every(key=>line[key]===intent.lines[index][key]));
}
function definitive(error:unknown){
  const cause=error instanceof Error?error.cause:undefined;
  return !!cause&&typeof cause==='object'&&'status' in cause&&typeof cause.status==='number'&&[400,401,403,404,409,422,429].includes(cause.status);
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
  const [uncertain,setUncertain]=useState<Intent|null>(null),[checking,setChecking]=useState(false);
  const skuInputs=useRef<Record<number,HTMLInputElement|null>>({}),titleInputs=useRef<Record<number,HTMLInputElement|null>>({});
  const focusNextSku=useRef<number|null>(null);
  const skus=rows.map(row=>row.sku.trim().toUpperCase());
  const duplicateAt=(index:number)=>!!skus[index]&&skus.some((sku,i)=>i!==index&&sku===skus[index]);
  useEffect(()=>{if(focusNextSku.current!==null){skuInputs.current[focusNextSku.current]?.focus();focusNextSku.current=null;}},[rows.length]);
  const formRef=useRef<HTMLFormElement>(null),locked=useRef(false),reader=useRef<AbortController|null>(null),mounted=useRef(false);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;reader.current?.abort();};},[]);
  const parties=ops.records.filter(item=>item.kind==='consignor');
  const today=new Date().toISOString().slice(0,10);
  const active=ops.records.filter(item=>item.kind==='consignor_agreement'&&item.data.consignorId===consignor&&String(item.data.effectiveOn)<=today)
    .sort((a,b)=>String(b.data.effectiveOn).localeCompare(String(a.data.effectiveOn)))[0];
  const receipts=ops.records.filter(item=>item.kind==='batch_intake');
  function update(index:number,key:keyof Draft,value:string){
    setRows(current=>current.map((row,i)=>i===index?{...row,[key]:value}:row));
  }
  function reset(){
    formRef.current?.reset();setRows([blank()]);setConsignor('');setUncertain(null);
  }
  async function checkReceipt(){
    if(!uncertain||locked.current||!ops.canManage||getActiveTenantId()!==tenantId)return;
    const controller=new AbortController(),intent=uncertain;
    reader.current=controller;locked.current=true;setChecking(true);setError('');
    try{
      const seen=new Set<string>(),matches:IndustryRecord[]=[];
      let next:string|undefined;
      for(let page=0;page<20;page++){
        const result=await industryOperationsApi.list('consignment',tenantId,next,controller.signal);
        if(controller.signal.aborted||getActiveTenantId()!==tenantId||result.capabilities?.manager!==true||
          result.records.some(row=>row.tenantId!==tenantId))throw new Error();
        matches.push(...result.records.filter(row=>row.kind==='batch_intake'&&row.data.reference===intent.reference));
        if(!result.nextCursor){
          if(matches.length!==1||!exactReceipt(matches[0],tenantId,intent))throw new Error();
          reset();onNotice('Original batch receipt verified. No new intake was submitted.');ops.reload();return;
        }
        if(seen.has(result.nextCursor))throw new Error();
        seen.add(result.nextCursor);next=result.nextCursor;
      }
      throw new Error();
    }catch{if(!controller.signal.aborted&&mounted.current)setError('The original receipt could not be verified. Do not receive these tags again until the batch has been checked.');}
    finally{reader.current=null;locked.current=false;if(mounted.current)setChecking(false);}
  }
  async function receive(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!canEdit||uncertain||locked.current||!ops.canManage||getActiveTenantId()!==tenantId)return;
    onNotice('');setError('');
    const data=new FormData(event.currentTarget);
    let intent:Intent|undefined;
    locked.current=true;
    try{
      const skus=rows.map(row=>row.sku.trim().toUpperCase());
      if(new Set(skus).size!==skus.length)throw new Error('Every item in this batch needs a distinct SKU.');
      const packed=rows.map((row,i)=>({title:row.title.trim(),sku:skus[i],askingCents:decimal(row.price,99_999_999,1),
        condition:row.condition as keyof typeof conditions,category:row.category.trim()}));
      const reference=String(data.get('reference')??'').trim().toUpperCase();
      const share=active?Number(active.data.consignorShareBps):decimal(String(data.get('share')??''),10_000,0);
      const reviewed={consignorId:consignor,reference,share,lines:packed};
      intent=reviewed;
      await ops.create({kind:'batch_intake',title:'Reviewed batch intake',data:{
        consignorId:consignor,reference,consignorShareBps:share,
        rowsA:JSON.stringify(packed.slice(0,4)),rowsB:JSON.stringify(packed.slice(4)),verified:data.get('verified')==='on',
      }},saved=>exactReceipt(saved,tenantId,reviewed));
      if(!mounted.current||getActiveTenantId()!==tenantId)return;
      reset();onNotice('All batch items received. One intake receipt was sealed; no sales or balances changed.');ops.reload();
    }catch(err){
      if(!mounted.current||getActiveTenantId()!==tenantId)return;
      if(intent&&!definitive(err)){setUncertain(intent);setError('The intake response could not be verified. Check the original receipt before handling these tags again.');}
      else setError(err instanceof Error?err.message:'Could not confirm this batch. Refresh before retrying.');
    }finally{locked.current=false;}
  }
  return <section aria-label="Reviewed batch intake" style={panel}>
    <h2>Reviewed batch intake</h2>
    <p>Receive up to eight tagged items for one consignor. Every SKU must be distinct across the shop. If one line conflicts, nothing is received.</p>
    {notice&&<p role="status">{notice}</p>}
    {error&&<p role="alert">{error}</p>}
    {uncertain&&<button type="button" style={buttonStyles.secondary} disabled={checking} onClick={()=>void checkReceipt()}>
      Check original batch receipt</button>}
    <form ref={formRef} aria-label="Receive a reviewed batch" onSubmit={receive}>
      <fieldset style={panel} aria-label="Reviewed intake fields" disabled={!canEdit||!!uncertain}>
      <label>Batch consignor <select value={consignor} onChange={event=>setConsignor(event.target.value)} required>
        <option value="">Choose consignor</option>{parties.map(party=><option key={party.id} value={party.id}>{party.title}</option>)}
      </select></label>
      <label>Intake receipt reference <input name="reference" required minLength={3} maxLength={80}/></label>
      {active?<p>Current written split: {(Number(active.data.consignorShareBps)/100).toFixed(2)}% · Frozen on receipt.</p>:
        <label>Reviewed consignor share (%) <input name="share" inputMode="decimal" maxLength={6} required/></label>}
      {rows.map((row,index)=><fieldset key={index} style={panel}>
        <legend>Intake item {index+1}</legend>
        <label>Exact item SKU <input ref={node=>{skuInputs.current[index]=node;}} value={row.sku} onChange={e=>update(index,'sku',e.target.value)}
          onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();if(row.sku.trim()&&!duplicateAt(index))titleInputs.current[index]?.focus();}}}
          aria-invalid={duplicateAt(index)||undefined} maxLength={48} required/></label>
        {duplicateAt(index)&&<small role="status">Duplicate staged tag. Each item needs its own SKU.</small>}
        <label>Item title <input ref={node=>{titleInputs.current[index]=node;}} value={row.title} onChange={e=>update(index,'title',e.target.value)} minLength={2} maxLength={96} required/></label>
        <label>Asking price (USD) <input value={row.price} onChange={e=>update(index,'price',e.target.value)} inputMode="decimal" maxLength={9} required/></label>
        <label>Condition <select value={row.condition} onChange={e=>update(index,'condition',e.target.value)} required>
          {Object.entries(conditions).map(([key,label])=><option key={key} value={key}>{label}</option>)}
        </select></label>
        <label>Category <input value={row.category} onChange={e=>update(index,'category',e.target.value)} minLength={2} maxLength={32} required/></label>
        {rows.length>1&&<button type="button" style={buttonStyles.secondary} onClick={()=>setRows(current=>current.filter((_,i)=>i!==index))}>Remove item {index+1}</button>}
      </fieldset>)}
      <button type="button" style={buttonStyles.secondary} disabled={rows.length>=8||!canEdit} onClick={()=>{focusNextSku.current=rows.length;setRows(current=>[...current,blank()]);}}>Add another intake item</button>
      <label><input name="verified" type="checkbox" required/> I reviewed the physical items, tags, condition, prices, and consignor. This records intake only.</label>
      <button style={buttonStyles.primary} disabled={!canEdit||!parties.length||!!uncertain}>Seal reviewed batch intake</button>
      </fieldset>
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
