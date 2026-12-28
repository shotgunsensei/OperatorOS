'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
import {matchesConsignmentDocumentScope} from './consignment-document-scope';
import type {IndustryRecord} from './useIndustryRecords';
const pane={...cardStyle,display:'grid',gap:space.sm,padding:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}),money=(v:number)=>usd.format(v/100);
type Page={scope:{statementId:string;version:number;offset:number};statement:{name:string;month:string;periodStart:string;periodThrough:string;openingCents:number;
  salePayableCents:number;recordedPaidCents:number;recordedReturnCents:number;adjustmentCents:number;closingCents:number};
  archiveProof:{verified:true;sourceDigest:string;totalSources:number};
  inventory:{asOf:string;knownActive:number;omitted:number;lines:Array<{label:string;sku:string|null;stage:string;askingCents:number}>;
    nextOffset:number|null;snapshot:string}};
export default function ConsignmentDocumentPreview({tenantId,statements}:{tenantId:string;statements:IndustryRecord[]}){
  const [selected,setSelected]=useState(''),[view,setView]=useState<Page|null>(null),[offset,setOffset]=useState(0);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const current=useRef<AbortController|null>(null);
  useEffect(()=>()=>current.current?.abort(),[]);
  const original=statements.find(row=>row.id===selected);
  const visible=view&&original&&getActiveTenantId()===tenantId&&matchesConsignmentDocumentScope(view,{statementId:original.id,version:original.version,
    month:String(original.data.month??''),offset,archive:original.data})?view:null;
  async function verifyPage(next:number,source:IndustryRecord,ctl:AbortController,snapshot?:string):Promise<Page>{
    if(getActiveTenantId()!==tenantId)throw new Error('Reselect the shop before opening this preview.');
    const query=new URLSearchParams({version:String(source.version),offset:String(next),...(snapshot?{snapshot}:{})});
    const res=await fetch('/api/modules/consignment/industry-operations/consignor-document-preview/'+encodeURIComponent(source.id)+'?'+query,{
      headers:{'X-Tenant-Id':tenantId},credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,
    });
    const data=await res.json();
    if(ctl.signal.aborted||getActiveTenantId()!==tenantId)throw new Error('Shop changed. Reopen the preview.');
    if(!res.ok)throw new Error(typeof data.error==='string'?data.error:'Could not verify this document preview.');
    if(!matchesConsignmentDocumentScope(data,{statementId:source.id,version:source.version,month:String(source.data.month??''),offset:next,snapshot,archive:source.data}))
      throw new Error('This response did not match the selected statement and stock page. Reopen the preview.');
    return data as Page;
  }
  async function review(next:number,snapshot?:string){
    if(!original)return;
    current.current?.abort();
    const ctl=new AbortController();current.current=ctl;setBusy(true);setError('');setView(null);
    try{
      const data=await verifyPage(next,original,ctl,snapshot);
      if(ctl.signal.aborted)return;
      setView(data);setOffset(next);
    }catch(e){if(!ctl.signal.aborted)setError(e instanceof Error?e.message:'Could not verify this document preview.');}
    finally{if(!ctl.signal.aborted)setBusy(false);}
  }
  async function download(){
    if(!visible||!original||busy)return;
    const reviewed=visible;current.current?.abort();const ctl=new AbortController();current.current=ctl;
    setBusy(true);setError('');setView(null);
    try{
      const fresh=await verifyPage(reviewed.scope.offset,original,ctl,reviewed.inventory.snapshot);
      if(ctl.signal.aborted)return;
      if(JSON.stringify(fresh)!==JSON.stringify(reviewed))throw new Error('The selected archived statement or inventory changed.');
      const d=fresh.statement,lines=['Internal review copy — archived consignor statement','Historical close, not current amount due. No payout or external delivery is authorized.',
        'Consignor: '+d.name,'Period: '+d.periodStart+' through '+d.periodThrough+' UTC','Statement: '+fresh.scope.statementId+' · version '+fresh.scope.version,
        'Verified source SHA256: '+fresh.archiveProof.sourceDigest,'Retained source events: '+fresh.archiveProof.totalSources,
        ...([['Opening balance',d.openingCents],['Recorded sale share',d.salePayableCents],['Recorded payouts',d.recordedPaidCents],['Recorded reversals',d.recordedReturnCents],['Recorded adjustments',d.adjustmentCents],['Balance at period close',d.closingCents]] as const).map(([label,cents])=>label+': '+money(cents)+' ('+cents+' cents)'),
        'Current inventory, private contact details, tender references and internal notes are not included.'];
      const url=URL.createObjectURL(new Blob([lines.join('\n')+'\n'],{type:'text/plain;charset=utf-8'}));
      const a=document.createElement('a');a.href=url;a.download='consignor-statement-'+d.month+'-'+fresh.scope.statementId+'.txt';a.click();window.setTimeout(()=>URL.revokeObjectURL(url),1000);
      setView(fresh);
    }catch(e){if(!ctl.signal.aborted)setError('No file downloaded. '+(e instanceof Error?e.message:'Reopen the exact archived statement.'));}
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
    {visible&&<article aria-label="Consignor statement document preview" style={pane}>
      <h3>{visible.statement.name}</h3>
      <p>Closed statement: {visible.statement.periodStart} through {visible.statement.periodThrough} UTC</p>
      <ul>
        <li>Opening balance: {money(visible.statement.openingCents)}</li>
        <li>Consignor share from recorded sales: {money(visible.statement.salePayableCents)}</li>
        <li>Recorded payouts: {money(visible.statement.recordedPaidCents)}</li>
        <li>Recorded reversals: {money(visible.statement.recordedReturnCents)}</li>
        <li>Recorded adjustments: {money(visible.statement.adjustmentCents)}</li>
        <li>Balance at period close: {money(visible.statement.closingCents)}</li>
      </ul>
      <p>The closed balance is historical, not a current payment amount. Retained source events verified: {visible.archiveProof.totalSources}.</p>
      <button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void download()}>Download verified archived statement</button>
      <p>Private historical review copy only. This does not send, publish or release the statement, or include current inventory.</p>
      <h4>Active stock as of {visible.inventory.asOf} UTC</h4>
      <p>{visible.inventory.knownActive} active items for this consignor.</p>
      {!!visible.inventory.omitted&&<p>{visible.inventory.omitted} item records lack valid display or pricing evidence and are not listed below.</p>}
      <ul>{visible.inventory.lines.map((line,i)=><li key={offset+i}>{line.label} · {line.sku??'Reference unavailable'} · {line.stage} · {money(line.askingCents)} asking</li>)}</ul>
      {offset>0&&<button type="button" style={buttonStyles.secondary} onClick={()=>void review(offset-25,visible.inventory.snapshot)}>Previous stock items</button>}
      {visible.inventory.nextOffset!==null&&<button type="button" style={buttonStyles.secondary}
        onClick={()=>void review(visible.inventory.nextOffset!,visible.inventory.snapshot)}>Next stock items</button>}
    </article>}
  </details>;
}
