'use client';
import {useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {useIndustryRecords} from './useIndustryRecords';
type Ops=ReturnType<typeof useIndustryRecords>;
type Row={sku:string;itemTitle:string;askingCents:number;exceptionShareBps:number};
type Intent={consignorId:string;agreementId:string;agreementVersion:number;baseShareBps:number;reference:string;reason:string;rows:string};
const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const percent=(n:number)=>(n/100).toFixed(2)+'%';
const money=(n:number)=>'$'+(n/100).toFixed(2);
function cents(s:string,min:number,max:number){
 if(!/^\d{1,6}(?:\.\d{1,2})?$/.test(s))throw new Error('Use numeric amounts with up to two decimal places.');
 const [w,f='']=s.split('.'),n=Number(w)*100+Number(f.padEnd(2,'0'));
 if(n<min||n>max)throw new Error('Price or share is outside the allowed range.');return n;
}
function receiptRows(raw:unknown,lines:Row[]){
 try{const r=JSON.parse(String(raw)) as Array<Row&{receiptId:string;stockId:string}>;
 return Array.isArray(r)&&r.length===lines.length&&r.every((x,i)=>id(x.receiptId)&&id(x.stockId)&&Object.entries(lines[i]).every(([k,v])=>x[k as keyof Row]===v))&&
  new Set(r.map(x=>x.receiptId)).size===r.length&&new Set(r.map(x=>x.stockId)).size===r.length?r:null;}catch{return null;}
}
export default function ConsignmentSplitCohort({ops,canEdit}:{ops:Ops;canEdit:boolean}){
 const [party,setParty]=useState(''),[count,setCount]=useState(2),[draft,setDraft]=useState<{intent:Intent;lines:Row[];tenantId:string;effectiveOn:unknown}|null>(null);
 const [error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
 const today=new Date().toISOString().slice(0,10),parties=ops.records.filter(r=>r.kind==='consignor'&&r.status==='active');
 const predecessors=ops.records.filter(r=>r.kind==='consignor_agreement'&&r.status==='recorded'&&r.data.consignorId===party&&String(r.data.effectiveOn)<=today).sort((a,b)=>String(b.data.effectiveOn).localeCompare(String(a.data.effectiveOn)));
 const active=predecessors[0]?.data.effectiveOn!==predecessors[1]?.data.effectiveOn?predecessors[0]:undefined;
 const receipts=ops.records.filter(r=>r.kind==='intake_split_cohort');
 const locked=!canEdit||busy||ops.loading||ops.refreshRequired||!ops.consignmentSplitCohort;
 function preview(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(locked||!active)return;setError('');setNotice('');
  const f=new FormData(e.currentTarget),get=(k:string)=>String(f.get(k)??'').trim(),base=Number(active.data.consignorShareBps);
  try{
   const lines=Array.from({length:count},(_,i)=>{
    const sku=get('sku'+i).toUpperCase(),itemTitle=get('title'+i),askingCents=cents(get('price'+i),1,99_999_999),exceptionShareBps=cents(get('share'+i),0,10_000);
    if(!/^[A-Z0-9][A-Z0-9_. /-]{0,47}$/.test(sku)||itemTitle.length<2||itemTitle.length>96||exceptionShareBps===base)throw new Error('Each exact tag needs a title, valid price and share different from the active agreement.');
    return {sku,itemTitle,askingCents,exceptionShareBps};
   });
   if(new Set(lines.map(l=>l.sku)).size!==lines.length)throw new Error('Each selected tag must be unique.');
   const reference=get('reference').toUpperCase(),reason=get('reason');
   if(!/^[A-Z0-9][A-Z0-9_.:/-]{2,69}$/.test(reference)||reason.length<10||reason.length>160)throw new Error('Enter a specific reviewed reason and evidence reference.');
   setDraft({intent:{consignorId:party,agreementId:active.id,agreementVersion:active.version,baseShareBps:base,reference,reason,rows:JSON.stringify(lines)},lines,tenantId:active.tenantId,effectiveOn:active.data.effectiveOn});
  }catch(cause){setError(cause instanceof Error?cause.message:'Could not review this cohort.');}
 }
 async function seal(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(locked||!draft||!active||active.id!==draft.intent.agreementId||active.version!==draft.intent.agreementVersion||new FormData(e.currentTarget).get('verified')!=='on')return;
  setBusy(true);setError('');
  try{
   await ops.create({kind:'intake_split_cohort',title:'Reviewed item split cohort intake',data:{...draft.intent,verified:true}},saved=>
     saved.kind==='intake_split_cohort'&&id(saved.id)&&saved.tenantId===draft.tenantId&&saved.status==='recorded'&&saved.version===1&&saved.data.agreementEffectiveOn===draft.effectiveOn&&
     saved.data.itemCount===draft.lines.length&&Object.entries(draft.intent).every(([k,v])=>saved.data[k]===v)&&!!receiptRows(saved.data.receiptRows,draft.lines));
   setNotice('Exact cohort and all item receipts confirmed. Previous agreements and stock are unchanged.');setDraft(null);setParty('');setCount(2);ops.reload();
  }catch(cause){setError((cause instanceof Error?cause.message:'Could not confirm intake.')+' Refresh exact original receipts before trying again.');}
  finally{setBusy(false);}
 }
 if(!ops.consignmentSplitCohort&&!receipts.length)return null;
 return <details style={panel}><summary>Receive a reviewed multi-item split cohort</summary>
  <p>Receive 2 to 6 actual tagged items under one exact active consignor agreement, with an explicit exception share for each item. All items save together or none. This does not change any previous agreement or settlement, and is not a signature or external approval.</p>
  {!ops.consignmentSplitCohort&&<p>New reviewed cohorts are not enabled. Original receipt history remains available.</p>}
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
  {ops.consignmentSplitCohort&&(!draft?<form style={panel} onSubmit={preview}>
    <label>Cohort consignor <select value={party} onChange={e=>setParty(e.target.value)} required disabled={locked}><option value="">Choose consignor</option>{parties.map(p=><option key={p.id} value={p.id}>{p.title}</option>)}</select></label>
    {party&&<p>{active?'Current predecessor '+percent(Number(active.data.consignorShareBps))+'; '+String(active.data.effectiveOn)+' UTC.':'No single current predecessor can be verified.'}</p>}
    {Array.from({length:count},(_,i)=><fieldset key={i} style={panel}><legend>Actual item {i+1}</legend>
      <label>Cohort title {i+1} <input name={'title'+i} required maxLength={96} minLength={2}/></label>
      <label>Cohort tag {i+1} <input name={'sku'+i} required maxLength={48} autoComplete="off"/></label>
      <label>Cohort asking price {i+1} (USD) <input name={'price'+i} inputMode="decimal" required/></label>
      <label>Cohort consignor share {i+1} (%) <input name={'share'+i} inputMode="decimal" required/></label>
    </fieldset>)}
    <button type="button" style={buttonStyles.secondary} disabled={locked||count>=6} onClick={()=>setCount(n=>n+1)}>Add cohort item</button>
    {count>2&&<button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>setCount(n=>n-1)}>Remove last cohort item</button>}
    <label>Cohort evidence reference <input name="reference" required minLength={3} maxLength={70}/></label><label>Cohort exception reason <textarea name="reason" required minLength={10} maxLength={160}/></label>
    <button style={buttonStyles.secondary} disabled={locked||!active}>Review exact cohort</button>
  </form>:<section aria-label="Exact cohort review" style={panel}>
    <p>Original share {percent(draft.intent.baseShareBps)}, agreement revision {draft.intent.agreementVersion}, effective {String(draft.effectiveOn)} UTC; evidence {draft.intent.reference}.</p>
    <p>{draft.intent.reason}</p><ul>{draft.lines.map(l=><li key={l.sku}>{l.sku}: {l.itemTitle}, {money(l.askingCents)}, consignor {percent(l.exceptionShareBps)}</li>)}</ul>
    <form style={panel} onSubmit={seal}><label><input name="verified" type="checkbox" required/> I reviewed every item, exact share and original agreement, and confirmed the physical intake.</label><button style={buttonStyles.primary} disabled={locked||!active||active.id!==draft.intent.agreementId||active.version!==draft.intent.agreementVersion}>Receive all reviewed cohort items</button></form>
    <button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>setDraft(null)}>Discard reviewed cohort</button>
    {ops.refreshRequired&&<button type="button" style={buttonStyles.secondary} onClick={ops.reload}>Reload agreement and cohort receipts</button>}
  </section>)}
  <section aria-label="Original split cohort receipts" style={panel}>{receipts.map(r=>{
    let lines:Row[];try{lines=JSON.parse(String(r.data.rows));}catch{return <p key={r.id}>Original cohort cannot be verified.</p>;}
    const links=Array.isArray(lines)?receiptRows(r.data.receiptRows,lines):null;
    return <details key={r.id}><summary>{String(r.data.reference)}; {String(r.data.receivedOn)} UTC</summary>{links?<><p>Original share {percent(Number(r.data.baseShareBps))}; agreement effective {String(r.data.agreementEffectiveOn)} UTC.</p><ul>{links.map(l=><li key={l.stockId}>{l.sku}: {money(l.askingCents)}, {percent(l.exceptionShareBps)}; original receipt {l.receiptId}</li>)}</ul></>:<p>Original cohort receipt incomplete; review individual evidence.</p>}</details>;
  })}</section>
 </details>;
}
