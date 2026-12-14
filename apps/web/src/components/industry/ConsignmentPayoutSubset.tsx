'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord} from './useIndustryRecords';
type Ref={id:string;version:number};
type Line=Ref&{title:string;sku:string;shareCents:number};
type Preview={statementId:string;version:number;periodThrough:string;selectedIds:string[];lines:Line[];
  totals:{closingCents:number;openCents:number;selectedCents:number;leftCents:number;
    recordedAfterCents:number;reversedAfterCents:number;unreconciledCents:number;unresolvedCount:number}};
const pane={...cardStyle,display:'grid',padding:space.sm,gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}),money=(v:number)=>usd.format(v/100);
export default function ConsignmentPayoutSubset({tenantId,statements}:{tenantId:string;statements:IndustryRecord[]}){
  const [id,setId]=useState(''),[preview,setPreview]=useState<Preview|null>(null),[chosen,setChosen]=useState<Ref[]>([]);
  const [error,setError]=useState(''),[busy,setBusy]=useState(false),[search,setSearch]=useState('');
  const controller=useRef<AbortController|null>(null);
  useEffect(()=>()=>controller.current?.abort(),[]);
  const statement=statements.find(s=>s.id===id);
  const matches=preview?.lines.filter(line=>!search.trim()||[line.sku,line.title].some(text=>text.toLowerCase().includes(search.trim().toLowerCase())))??[];
  const matchesSelection=!!preview&&preview.selectedIds.length===chosen.length&&chosen.every(ref=>preview.selectedIds.includes(ref.id));
  function change(id:string){controller.current?.abort();setBusy(false);setId(id);setPreview(null);setChosen([]);setError('');setSearch('');}
  async function check(selection:Ref[]){
    if(!statement)return;
    controller.current?.abort();
    const ctl=new AbortController();controller.current=ctl;setBusy(true);setError('');
    try{
      if(getActiveTenantId()!==tenantId)throw new Error('Reselect this shop before reviewing its payout.');
      const res=await fetch('/api/modules/consignment/industry-operations/payout-subset-preview',{
        method:'POST',credentials:'same-origin',cache:'no-store',signal:ctl.signal,
        headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId},
        body:JSON.stringify({statementId:statement.id,version:statement.version,selection}),
      });
      const value=await res.json();
      if(ctl.signal.aborted)return;
      if(getActiveTenantId()!==tenantId)throw new Error('The shop changed. Reopen this review.');
      if(!res.ok)throw new Error(typeof value?.error==='string'?value.error:'Could not verify the payout subset.');
      if(value.statementId!==statement.id||value.version!==statement.version)throw new Error('The response did not match this exact closed statement.');
      setPreview(value);
    }catch(e){if(!ctl.signal.aborted){
      setPreview(null);setChosen([]);setError(e instanceof Error?e.message:'Could not verify the payout subset.');
    }}finally{if(!ctl.signal.aborted)setBusy(false);}
  }
  function load(e:FormEvent<HTMLFormElement>){e.preventDefault();setChosen([]);void check([]);}
  return <details style={pane}>
    <summary>Review a subset of unpaid items</summary>
    <p>Compare selected original unpaid lines with a closed statement. This preview does not mark items paid, move money, or change the archive.</p>
    <form aria-label="Load payout subset" style={pane} onSubmit={load}>
      <label>Statement for subset review <select required value={id} onChange={e=>change(e.target.value)} style={{maxWidth:'100%'}}>
        <option value="">Choose the most recent closed statement</option>
        {statements.map(s=><option key={s.id} value={s.id}>{String(s.data.month)} · {String(s.data.consignorTitle??'Consignor')}</option>)}
      </select></label>
      <button type="submit" style={buttonStyles.primary} disabled={!statement||busy}>Load current unpaid lines</button>
    </form>
    {error&&<p role="alert">{error}</p>}
    {busy&&<p role="status">Checking exact stock and statement records.</p>}
    {preview&&<section aria-label="Payout subset review" style={pane}>
      {!!preview.lines.length&&<label>Find unpaid item <input value={search} onChange={e=>setSearch(e.target.value)}/></label>}
      {!preview.lines.length&&<p>No reviewed items are still unpaid for this statement.</p>}
      {matches.slice(0,80).map(item=><label key={item.id}>
        <input type="checkbox" disabled={busy||(chosen.length>=24&&!chosen.some(p=>p.id===item.id))}
          checked={chosen.some(p=>p.id===item.id)} onChange={e=>setChosen(e.target.checked?
            [...chosen,{id:item.id,version:item.version}]:chosen.filter(p=>p.id!==item.id))}/>
        {' '}{item.sku} · {item.title} · {money(item.shareCents)}
      </label>)}
      {matches.length>80&&<p>Showing first 80 matches; find another item by title or SKU.</p>}
      <button type="button" style={buttonStyles.secondary} disabled={busy||!chosen.length&&matchesSelection} onClick={()=>void check(chosen)}>Verify selected unpaid shares ({chosen.length}/24)</button>
      {!matchesSelection?<p>Verify the current selection before relying on selected and remaining totals.</p>:
       <ul>
        <li>Archived closing payable: {money(preview.totals.closingCents)}</li>
        <li>Currently identified unpaid: {money(preview.totals.openCents)}</li>
        <li>Selected unpaid: {money(preview.totals.selectedCents)}</li>
        <li>Identified unpaid left after selection: {money(preview.totals.leftCents)}</li>
        <li>Settlement recorded after period: {money(preview.totals.recordedAfterCents)}</li>
        <li>Reversals recorded after period: {money(preview.totals.reversedAfterCents)}</li>
        <li>Unreconciled difference: {money(preview.totals.unreconciledCents)}</li>
        <li>Unresolved source records: {preview.totals.unresolvedCount}</li>
       </ul>}
      {(preview.totals.unresolvedCount!==0||preview.totals.unreconciledCents!==0)&&
        <p>Some recorded facts or corrections do not reconcile to the archive. Review them with finance; do not use this as payout authorization.</p>}
    </section>}
  </details>;
}
