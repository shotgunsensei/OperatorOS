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
const belongsTo=(value:Preview,statement:IndustryRecord)=>value.statementId===statement.id&&value.version===statement.version&&
  (typeof statement.data.periodThrough!=='string'||value.periodThrough===statement.data.periodThrough)&&
  (typeof statement.data.closingCents!=='number'||value.totals.closingCents===statement.data.closingCents);
function verifies(value:Preview|null,statement:IndustryRecord,selection:Ref[],prior:Preview|null):value is Preview{
  if(!value||!value.totals||!belongsTo(value,statement)||!/^\d{4}-\d{2}-\d{2}$/.test(value.periodThrough)||
    !Array.isArray(value.selectedIds)||value.selectedIds.length!==selection.length||
    new Set(value.selectedIds).size!==selection.length||
    !Array.isArray(value.lines)||value.lines.length>2000)return false;
  const lines=new Map<string,Line>();
  let open=0,selected=0;
  for(const line of value.lines){
    if(!line||typeof line.id!=='string'||!line.id||lines.has(line.id)||
      !Number.isSafeInteger(line.version)||line.version<1||typeof line.title!=='string'||
      typeof line.sku!=='string'||!line.sku.trim()||!Number.isSafeInteger(line.shareCents)||line.shareCents<1)return false;
    lines.set(line.id,line);open+=line.shareCents;
  }
  for(const ref of selection){
    const line=lines.get(ref.id),reviewed=prior?.lines.find(item=>item.id===ref.id&&item.version===ref.version);
    if(!line||line.version!==ref.version||!reviewed||line.shareCents!==reviewed.shareCents||
      line.sku!==reviewed.sku||line.title!==reviewed.title||!value.selectedIds.includes(ref.id))return false;
    selected+=line.shareCents;
  }
  const t=value.totals;
  return [open,selected,t.closingCents,t.recordedAfterCents,t.reversedAfterCents,t.unreconciledCents,t.unresolvedCount]
    .every(Number.isSafeInteger)&&t.openCents===open&&t.selectedCents===selected&&t.leftCents===open-selected&&
    t.recordedAfterCents>=0&&t.reversedAfterCents>=0&&t.unresolvedCount>=0&&
    t.unreconciledCents===t.closingCents-open-t.recordedAfterCents-t.reversedAfterCents;
}

// Historical archives remain in Payable roll-forward proof. The payout preview
// can only use the newest visible close for each exact consignor.
function latestArchives(statements:IndustryRecord[],tenantId:string){
  const groups=new Map<string,{row:IndustryRecord;through:string;tied:boolean}>();
  for(const row of statements){
    const {consignorId,periodThrough}=row.data;
    if(row.tenantId!==tenantId||row.kind!=='period_statement'||row.status!=='closed'||
      typeof consignorId!=='string'||!consignorId||typeof periodThrough!=='string'||
      !/^\d{4}-\d{2}-\d{2}$/.test(periodThrough))continue;
    const prev=groups.get(consignorId);
    if(!prev||periodThrough>prev.through)groups.set(consignorId,{row,through:periodThrough,tied:false});
    else if(periodThrough===prev.through&&(row.id!==prev.row.id||row.version!==prev.row.version))prev.tied=true;
  }
  return Array.from(groups.values()).filter(item=>!item.tied)
    .sort((a,b)=>b.through.localeCompare(a.through)||a.row.id.localeCompare(b.row.id)).map(item=>item.row);
}

export default function ConsignmentPayoutSubset({tenantId,statements}:{tenantId:string;statements:IndustryRecord[]}){
  const [id,setId]=useState(''),[checkedPreview,setPreview]=useState<Preview|null>(null),[chosen,setChosen]=useState<Ref[]>([]);
  const [error,setError]=useState(''),[busy,setBusy]=useState(false),[search,setSearch]=useState('');
  const controller=useRef<AbortController|null>(null);
  useEffect(()=>()=>controller.current?.abort(),[]);
  const latest=latestArchives(statements,tenantId);
  const statement=latest.find(s=>s.id===id);
  const preview=checkedPreview&&statement&&belongsTo(checkedPreview,statement)?checkedPreview:null;
  const matches=preview?.lines.filter(line=>!search.trim()||[line.sku,line.title].some(text=>text.toLowerCase().includes(search.trim().toLowerCase())))??[];
  const matchesSelection=!busy&&!!preview&&preview.selectedIds.length===chosen.length&&chosen.every(ref=>preview.selectedIds.includes(ref.id));
  function change(id:string){controller.current?.abort();setBusy(false);setId(id);setPreview(null);setChosen([]);setError('');setSearch('');}
  useEffect(()=>{
    controller.current?.abort();setBusy(false);setPreview(null);setChosen([]);setError('');setSearch('');
  },[tenantId,statement?.id,statement?.version]);
  async function check(selection:Ref[],download=false){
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
      if(!verifies(value,statement,selection,preview))throw new Error('Payout evidence no longer matches this exact statement or selection. Load the current unpaid lines again.');
      if(download){
        if(!preview||!selection.length||value.totals.unresolvedCount!==0||value.totals.unreconciledCents!==0||
          Object.entries(preview.totals).some(([key,total])=>value.totals[key as keyof Preview['totals']]!==total))
          throw new Error('The totals changed or need finance review.');
        const clean=(field:string)=>field.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ').trim();
        const records=value.lines.filter(line=>value.selectedIds.includes(line.id));
        const content=[
          'Consignment payout working copy',
          'Not payout authorization. No payment was recorded or sent.',
          'Closed period through: '+value.periodThrough,
          'Selected unpaid shares: '+money(value.totals.selectedCents),
          'Identified unpaid after selection: '+money(value.totals.leftCents),
          '',
          ...records.map(line=>clean(line.sku)+' · '+clean(line.title)+' · '+money(line.shareCents)),
          '',
          'Recheck unpaid status before acting.',
        ].join('\n');
        const href=URL.createObjectURL(new Blob([content],{type:'text/plain;charset=utf-8'}));
        const link=document.createElement('a');link.href=href;link.download='consignment-payout-working-copy.txt';
        link.click();window.setTimeout(()=>URL.revokeObjectURL(href),1000);
      }
      setPreview(value);
    }catch(e){if(!ctl.signal.aborted){
      setPreview(null);setChosen([]);const detail=e instanceof Error?e.message:'Could not verify the payout subset.';
      setError(download?'No file downloaded. '+detail:detail);
    }}finally{if(!ctl.signal.aborted)setBusy(false);}
  }
  function load(e:FormEvent<HTMLFormElement>){e.preventDefault();setChosen([]);void check([]);}
  return <details style={pane}>
    <summary>Review a subset of unpaid items</summary>
    <p>Compare selected original unpaid lines with a closed statement. This preview does not mark items paid, move money, or change the archive.</p>
    <form aria-label="Load payout subset" style={pane} onSubmit={load}>
      <label>Statement for subset review <select required value={statement?.id??''} onChange={e=>change(e.target.value)} style={{maxWidth:'100%'}}>
        <option value="">Choose the most recent closed statement</option>
        {latest.map(s=><option key={s.id} value={s.id}>{String(s.data.month)} · {String(s.data.consignorTitle??'Consignor')}</option>)}
      </select></label>
      <button type="submit" style={buttonStyles.primary} disabled={!statement||busy}>Load current unpaid lines</button>
    </form>
    {!latest.length&&<p>No unambiguous latest closed statements are available for a payout preview.</p>}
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
      {matchesSelection&&chosen.length>0&&preview.totals.unresolvedCount===0&&preview.totals.unreconciledCents===0&&
        <button type="button" style={buttonStyles.secondary} onClick={()=>void check(chosen,true)}>Download verified payout working copy</button>}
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
