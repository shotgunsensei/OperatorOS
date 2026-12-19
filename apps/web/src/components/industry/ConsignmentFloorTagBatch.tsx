'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord} from './useIndustryRecords';
import {canPrintThermalStockTag,consignmentLabelBatchDocument,matchConsignmentTag} from './consignment-label';

type Pending={id:string;version:number;sku:string;title:string;askingCents:number};
const validCents=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=1&&v<=99_999_999;
const pane={...cardStyle,display:'grid',minWidth:0,gap:space.sm,padding:space.sm,overflowWrap:'anywhere' as const};
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
export default function ConsignmentFloorTagBatch({tenantId,stock,canEdit}:{tenantId:string;stock:IndustryRecord[];canEdit:boolean}){
  const [scan,setScan]=useState(''),[queue,setQueue]=useState<Pending[]>([]),[reviewed,setReviewed]=useState(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[status,setStatus]=useState('');
  const controller=useRef<AbortController|null>(null);
  const input=useRef<HTMLInputElement|null>(null);
  useEffect(()=>()=>controller.current?.abort(),[]);
  const currentStock=useRef(stock);
  currentStock.current=stock;
  function changedLine(line:Pending,rows:IndustryRecord[]){
    const matches=matchConsignmentTag(rows.filter(row=>row.tenantId===tenantId),line.sku);
    const [row]=matches;
    return matches.length!==1||row.id!==line.id||row.version!==line.version||row.status!=='on_floor'||
      row.data.sku!==line.sku||row.data.askingPriceCents!==line.askingCents;
  }
  const changed=new Set(queue.filter(line=>changedLine(line,stock)).map(line=>line.id));
  const blocked=changed.size>0;
  useEffect(()=>{if(blocked)setReviewed(false);},[blocked]);
  function add(event:FormEvent<HTMLFormElement>){
    event.preventDefault();setError('');setStatus('');
    if(!canEdit||busy||queue.length>=8)return;
    const [item,...duplicates]=matchConsignmentTag(stock.filter(row=>row.tenantId===tenantId),scan);
    if(!item||duplicates.length||item.status!=='on_floor'||item.tenantId!==tenantId||typeof item.data.sku!=='string'||
      !canPrintThermalStockTag(item.data.sku)||!validCents(item.data.askingPriceCents)){
      setError('Scan a unique current floor tag that fits 4 × 2-inch stock.');return;
    }
    if(queue.some(line=>line.id===item.id)){
      setError('This exact tag is already in the print batch.');return;
    }
    const askingCents=item.data.askingPriceCents;
    setQueue(current=>[...current,{id:item.id,version:item.version,sku:String(item.data.sku),title:item.title,askingCents}]);
    setReviewed(false);setScan('');input.current?.focus();
  }
  function move(id:string,step:-1|1){
    if(!canEdit||busy||controller.current)return;
    const index=queue.findIndex(item=>item.id===id),target=index+step;
    if(index<0||target<0||target>=queue.length)return;
    const next=[...queue];
    [next[index],next[target]]=[next[target],next[index]];
    setQueue(next);setReviewed(false);setError('');
    setStatus(next[target].sku+' moved to '+(target+1)+' of '+next.length+'. Review the new print order.');
  }
  async function download(){
    if(!canEdit||busy||controller.current||!reviewed||blocked||queue.length<2||getActiveTenantId()!==tenantId)return;
    setBusy(true);setError('');setStatus('');
    const ctl=new AbortController();controller.current=ctl;
    const timeout=setTimeout(()=>ctl.abort(),8000);
    try{
      const res=await fetch('/api/modules/consignment/industry-operations/tag-print-batch',{
        method:'POST',cache:'no-store',credentials:'same-origin',signal:ctl.signal,
        headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId},
        body:JSON.stringify({selection:queue.map(({id,version,sku,askingCents})=>({id,version,sku,askingCents})),reviewed:true}),
      });
      const result=await res.json();
      if(ctl.signal.aborted)throw new Error('Verification timed out. Nothing was downloaded.');
      if(getActiveTenantId()!==tenantId)throw new Error('Shop changed. Reopen inventory before printing.');
      if(!res.ok)throw new Error(typeof result?.error==='string'?result.error:'Nothing was downloaded. Verify the floor tags.');
      if(!Array.isArray(result.lines)||result.lines.length!==queue.length||result.lines.some((v:Pending,i:number)=>
        !v||v.id!==queue[i].id||v.version!==queue[i].version||v.sku!==queue[i].sku||typeof v.title!=='string'||
        v.askingCents!==queue[i].askingCents||!validCents(v.askingCents)))
        throw new Error('The server snapshot did not match all reviewed tags and prices. Nothing was downloaded.');
      if(queue.some(line=>changedLine(line,currentStock.current)))
        throw new Error('A displayed floor tag changed during verification. Nothing was downloaded.');
      const labels=consignmentLabelBatchDocument(result.lines.map((line:Pending)=>({
        title:line.title,sku:line.sku,price:usd.format(line.askingCents/100),
      })));
      if(!labels)throw new Error('At least one tag will not fit this label format. Nothing was downloaded.');
      const url=URL.createObjectURL(new Blob([labels],{type:'text/html;charset=utf-8'}));
      const link=document.createElement('a');link.href=url;link.download='consignment-floor-tags-4x2.html';
      document.body.append(link);
      try{link.click();}finally{link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
      setStatus('Checked '+queue.length+' current floor tags. Open the downloaded document to print at actual size.');
    }catch(err){
      setError(ctl.signal.aborted?'Verification timed out. Nothing was downloaded.':
        err instanceof Error?err.message:'Nothing was downloaded. Verify the floor tags.');
    }finally{clearTimeout(timeout);if(controller.current===ctl)controller.current=null;setBusy(false);}
  }
  return <details style={pane}>
    <summary>Print a reviewed floor tag batch</summary>
    <p>Scan up to eight original floor tags in print order. Results stay in this shop and do not change inventory.</p>
    <form aria-label="Queue floor tags" style={pane} onSubmit={add}>
      <label>Scan next original floor tag <input ref={input} required maxLength={48} value={scan}
        onChange={e=>setScan(e.target.value)} disabled={busy||!canEdit}/></label>
      <button disabled={busy||!canEdit||queue.length>=8} style={buttonStyles.secondary}>Add tag to print batch</button>
    </form>
    <ol aria-label="Floor tag print order">{queue.map((item,index)=><li key={item.id}>
      {item.sku} · {item.title} · {usd.format(item.askingCents/100)} asking
      {changed.has(item.id)&&<strong> · Changed: remove and rescan this tag</strong>}
      <div style={{display:'flex',flexWrap:'wrap',gap:space.xs}}>
        <button type="button" disabled={busy||!canEdit} aria-disabled={index===0||busy||!canEdit}
          aria-label={'Move '+item.sku+' earlier'} style={{...buttonStyles.secondary,minHeight:44}} onClick={()=>move(item.id,-1)}>Earlier</button>
        <button type="button" disabled={busy||!canEdit} aria-disabled={index===queue.length-1||busy||!canEdit}
          aria-label={'Move '+item.sku+' later'} style={{...buttonStyles.secondary,minHeight:44}} onClick={()=>move(item.id,1)}>Later</button>
        <button type="button" disabled={busy} style={{...buttonStyles.secondary,minHeight:44}}
          onClick={()=>{setQueue(current=>current.filter(line=>line.id!==item.id));setReviewed(false);setStatus('');setError('');}}>Remove {item.sku}</button>
      </div>
    </li>)}</ol>
    <label><input type="checkbox" checked={reviewed&&!blocked} disabled={busy||blocked||queue.length<2} onChange={e=>setReviewed(e.target.checked)}/>
      I checked these original floor tags and their print order, including every displayed asking price.</label>
    <button type="button" disabled={!canEdit||busy||!reviewed||blocked||queue.length<2} onClick={()=>void download()}
      style={buttonStyles.primary}>Verify and download 4 × 2-inch batch</button>
    {error&&<p role="alert">{error}</p>}{status&&<p role="status">{status}</p>}
  </details>;
}
