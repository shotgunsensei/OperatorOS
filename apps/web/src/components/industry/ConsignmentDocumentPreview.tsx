'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord} from './useIndustryRecords';
const pane={...cardStyle,display:'grid',gap:space.sm,padding:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}),money=(v:number)=>usd.format(v/100);
type Page={statement:{name:string;month:string;periodStart:string;periodThrough:string;openingCents:number;
  salePayableCents:number;recordedPaidCents:number;recordedReturnCents:number;adjustmentCents:number;closingCents:number};
  inventory:{asOf:string;knownActive:number;omitted:number;lines:Array<{label:string;sku:string|null;stage:string;askingCents:number}>;
    nextOffset:number|null;snapshot:string}};
export default function ConsignmentDocumentPreview({tenantId,statements}:{tenantId:string;statements:IndustryRecord[]}){
  const [selected,setSelected]=useState(''),[view,setView]=useState<Page|null>(null),[offset,setOffset]=useState(0);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const current=useRef<AbortController|null>(null);
  useEffect(()=>()=>current.current?.abort(),[]);
  const original=statements.find(row=>row.id===selected);
  async function review(next:number,snapshot?:string){
    if(!original)return;
    current.current?.abort();
    const ctl=new AbortController();current.current=ctl;setBusy(true);setError('');setView(null);
    try{
      if(getActiveTenantId()!==tenantId)throw new Error('Reselect the shop before opening this preview.');
      const query=new URLSearchParams({version:String(original.version),offset:String(next),...(snapshot?{snapshot}:{})});
      const res=await fetch('/api/modules/consignment/industry-operations/consignor-document-preview/'+encodeURIComponent(original.id)+'?'+query,{
        headers:{'X-Tenant-Id':tenantId},credentials:'same-origin',cache:'no-store',signal:ctl.signal,
      });
      const data=await res.json();
      if(ctl.signal.aborted)return;
      if(getActiveTenantId()!==tenantId)throw new Error('Shop changed. Reopen the preview.');
      if(!res.ok)throw new Error(typeof data.error==='string'?data.error:'Could not verify this document preview.');
      setView(data);setOffset(next);
    }catch(e){if(!ctl.signal.aborted)setError(e instanceof Error?e.message:'Could not verify this document preview.');}
    finally{if(!ctl.signal.aborted)setBusy(false);}
  }
  function submit(e:FormEvent<HTMLFormElement>){e.preventDefault();void review(0);}
  return <details style={pane}>
    <summary>Preview a consignor-facing statement</summary>
    <p>Internal preview only. Choose one original closed statement. Nothing here publishes, shares, emails, or grants access to the consignor.</p>
    <form aria-label="Choose consignor document" style={pane} onSubmit={submit}>
      <label>Closed statement for document <select value={selected} required disabled={busy} style={{maxWidth:'100%'}}
        onChange={e=>{setSelected(e.target.value);setView(null);setError('');}}>
        <option value="">Choose a consignor and month</option>
        {statements.map(s=><option key={s.id} value={s.id}>{String(s.data.month)} · {String(s.data.consignorTitle??'Consignor')}</option>)}
      </select></label>
      <button style={buttonStyles.primary} disabled={!original||busy}>Preview statement and stock</button>
    </form>
    {busy&&<p role="status">Preparing one exact statement and current stock snapshot.</p>}
    {error&&<p role="alert">{error}</p>}
    {view&&<article aria-label="Consignor statement document preview" style={pane}>
      <h3>{view.statement.name}</h3>
      <p>Closed statement: {view.statement.periodStart} through {view.statement.periodThrough} UTC</p>
      <ul>
        <li>Opening balance: {money(view.statement.openingCents)}</li>
        <li>Consignor share from recorded sales: {money(view.statement.salePayableCents)}</li>
        <li>Recorded payouts: {money(view.statement.recordedPaidCents)}</li>
        <li>Recorded reversals: {money(view.statement.recordedReturnCents)}</li>
        <li>Recorded adjustments: {money(view.statement.adjustmentCents)}</li>
        <li>Balance at period close: {money(view.statement.closingCents)}</li>
      </ul>
      <p>The closed balance is historical, not a current payment amount.</p>
      <h4>Active stock as of {view.inventory.asOf} UTC</h4>
      <p>{view.inventory.knownActive} active items for this consignor.</p>
      {!!view.inventory.omitted&&<p>{view.inventory.omitted} item records lack valid display or pricing evidence and are not listed below.</p>}
      <ul>{view.inventory.lines.map((line,i)=><li key={offset+i}>{line.label} · {line.sku??'Reference unavailable'} · {line.stage} · {money(line.askingCents)} asking</li>)}</ul>
      {offset>0&&<button type="button" style={buttonStyles.secondary} onClick={()=>void review(offset-25,view.inventory.snapshot)}>Previous stock items</button>}
      {view.inventory.nextOffset!==null&&<button type="button" style={buttonStyles.secondary}
        onClick={()=>void review(view.inventory.nextOffset!,view.inventory.snapshot)}>Next stock items</button>}
    </article>}
  </details>;
}
