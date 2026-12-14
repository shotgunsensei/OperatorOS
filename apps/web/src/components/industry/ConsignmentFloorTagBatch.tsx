'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord} from './useIndustryRecords';
import {canPrintThermalStockTag,consignmentLabelBatchDocument,matchConsignmentTag} from './consignment-label';

type Pending={id:string;version:number;sku:string;title:string};
type Verified=Pending&{askingCents:number};
const pane={...cardStyle,display:'grid',minWidth:0,gap:space.sm,padding:space.sm,overflowWrap:'anywhere' as const};
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
export default function ConsignmentFloorTagBatch({tenantId,stock,canEdit}:{tenantId:string;stock:IndustryRecord[];canEdit:boolean}){
  const [scan,setScan]=useState(''),[queue,setQueue]=useState<Pending[]>([]),[reviewed,setReviewed]=useState(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[status,setStatus]=useState('');
  const controller=useRef<AbortController|null>(null);
  const input=useRef<HTMLInputElement|null>(null);
  useEffect(()=>()=>controller.current?.abort(),[]);
  function add(event:FormEvent<HTMLFormElement>){
    event.preventDefault();setError('');setStatus('');
    if(!canEdit||busy||queue.length>=8)return;
    const [item,...duplicates]=matchConsignmentTag(stock,scan);
    if(!item||duplicates.length||item.status!=='on_floor'||item.tenantId!==tenantId||typeof item.data.sku!=='string'||
      !canPrintThermalStockTag(item.data.sku)){
      setError('Scan a unique current floor tag that fits 4 × 2-inch stock.');return;
    }
    if(queue.some(line=>line.id===item.id)){
      setError('This exact tag is already in the print batch.');return;
    }
    setQueue(current=>[...current,{id:item.id,version:item.version,sku:String(item.data.sku),title:item.title}]);
    setReviewed(false);setScan('');input.current?.focus();
  }
  async function download(){
    if(!canEdit||busy||!reviewed||queue.length<2||getActiveTenantId()!==tenantId)return;
    setBusy(true);setError('');setStatus('');
    const ctl=new AbortController();controller.current=ctl;
    const timeout=setTimeout(()=>ctl.abort(),8000);
    try{
      const res=await fetch('/api/modules/consignment/industry-operations/tag-print-batch',{
        method:'POST',cache:'no-store',credentials:'same-origin',signal:ctl.signal,
        headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId},
        body:JSON.stringify({selection:queue.map(({id,version,sku})=>({id,version,sku})),reviewed:true}),
      });
      const result=await res.json();
      if(ctl.signal.aborted)throw new Error('Verification timed out. Nothing was downloaded.');
      if(getActiveTenantId()!==tenantId)throw new Error('Shop changed. Reopen inventory before printing.');
      if(!res.ok)throw new Error(typeof result?.error==='string'?result.error:'Nothing was downloaded. Verify the floor tags.');
      if(!Array.isArray(result.lines)||result.lines.length!==queue.length||result.lines.some((v:Verified,i:number)=>
        v.id!==queue[i].id||v.version!==queue[i].version||v.sku!==queue[i].sku||typeof v.title!=='string'||
        !Number.isSafeInteger(v.askingCents)||v.askingCents<1||v.askingCents>99_999_999))
        throw new Error('The server snapshot did not match the entire reviewed batch.');
      const labels=consignmentLabelBatchDocument(result.lines.map((line:Verified)=>({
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
    }finally{clearTimeout(timeout);setBusy(false);}
  }
  return <details style={pane}>
    <summary>Print a reviewed floor tag batch</summary>
    <p>Scan up to eight original floor tags in print order. Results stay in this shop and do not change inventory.</p>
    <form aria-label="Queue floor tags" style={pane} onSubmit={add}>
      <label>Scan next original floor tag <input ref={input} required maxLength={48} value={scan}
        onChange={e=>setScan(e.target.value)} disabled={busy||!canEdit}/></label>
      <button disabled={busy||!canEdit||queue.length>=8} style={buttonStyles.secondary}>Add tag to print batch</button>
    </form>
    <ol aria-label="Floor tag print order">{queue.map(item=><li key={item.id}>
      {item.sku} · {item.title} <button type="button" disabled={busy} style={buttonStyles.secondary}
        onClick={()=>{setQueue(current=>current.filter(line=>line.id!==item.id));setReviewed(false);setStatus('');setError('');}}>Remove {item.sku}</button>
    </li>)}</ol>
    <label><input type="checkbox" checked={reviewed} disabled={busy||queue.length<2} onChange={e=>setReviewed(e.target.checked)}/>
      I checked these original floor tags and their print order.</label>
    <button type="button" disabled={!canEdit||busy||!reviewed||queue.length<2} onClick={()=>void download()}
      style={buttonStyles.primary}>Verify and download 4 × 2-inch batch</button>
    {error&&<p role="alert">{error}</p>}{status&&<p role="status">{status}</p>}
  </details>;
}
