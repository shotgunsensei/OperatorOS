'use client';

import { useEffect,useRef,useState } from 'react';
import { getActiveTenantId } from '@/lib/auth';

type Totals={grossCents:number;feeCents:number;netCents:number;allocatedCents:number};
type Fund={code:string;originalCents:number;reversalCents:number;netCents:number};
type Review={
  format:string;source:{id:string;reference:string;version:number;totals:Totals};
  correction:{id:string;reference:string;version:number;reason:string;totals:Totals};
  funds:Fund[];digest:string;
};
type Snapshot={status:'pending'|'accepted';witnessed:boolean;review:Review|null};
const base='/api/modules/church-ops/industry-operations/manual-contributions';
const reasonLabels:Record<string,string>={'duplicate-evidence':'Duplicate evidence','source-reconciliation':'Source reconciliation','allocation-error':'Allocation error'};
const money=(cents:number)=>{
  const positive=Math.abs(cents);
  return (cents<0?'-':'')+'$'+Math.trunc(positive/100)+'.'+String(positive%100).padStart(2,'0');
};
async function api<T>(tenantId:string,path:string,body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw new Error('Select the exact organization again.');
  const result=await fetch(base+'/'+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
    headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  if(getActiveTenantId()!==tenantId)throw new Error('Organization changed. Discard the current review.');
  const data=await result.json();
  if(!result.ok)throw new Error(typeof data.error==='string'?data.error:'The finance review could not be verified.');
  return data as T;
}

/** Synthetic dormant-pilot UI only. Not registered, linked or mounted in any application surface. */
export default function ChurchContributionReversalReview({tenantId,correctionId}:{
  tenantId:string;correctionId:string;
}){
  const [snapshot,setSnapshot]=useState<Snapshot|null>(null),[confirmed,setConfirmed]=useState(false);
  const [message,setMessage]=useState(''),[error,setError]=useState(''),[working,setWorking]=useState(false);
  const busy=useRef(false);
  useEffect(()=>{
    const reset=()=>{setSnapshot(null);setConfirmed(false);setMessage('');setError('');};
    reset();
    const changed=(event:StorageEvent)=>{if(event.key==='activeTenantId')reset();};
    window.addEventListener('storage',changed);
    return ()=>window.removeEventListener('storage',changed);
  },[tenantId,correctionId]);
  async function run(work:()=>Promise<void>){
    if(busy.current)return;
    busy.current=true;setWorking(true);setError('');
    try{await work();}
    catch(e){setError(e instanceof Error?e.message:'Could not verify the reversal review.');}
    finally{busy.current=false;setWorking(false);}
  }
  async function load(){
    setSnapshot(null);setConfirmed(false);
    setSnapshot(await api<Snapshot>(tenantId,correctionId+'/reversal-review'));
  }
  async function accept(){
    const review=snapshot?.review;
    if(!confirmed||!review||snapshot?.status!=='pending')return;
    try{
      const result=await api<{record:{witnessed:boolean;status:string}}>(tenantId,correctionId+'/review',{
        expectedVersion:review.correction.version,decision:'accept',
        witness:{confirmed:true,originalVersion:review.source.version,digest:review.digest},
      });
      if(result.record.status!=='accepted'||!result.record.witnessed)throw new Error('The witnessed correction was not confirmed.');
      setMessage('Witnessed historical reversal accepted. The original evidence is unchanged.');
      await load();
    }catch(e){setSnapshot(null);setConfirmed(false);throw e;}
  }
  const review=snapshot?.review;
  return <section aria-label="Private historical reversal review" style={{maxWidth:'40rem',margin:'auto',padding:'1rem'}}>
    <h1>Historical contribution reversal review</h1>
    <p>Internal historical bookkeeping only. No funds move. This is not a donation receipt, statement, bank reconciliation or tax record.</p>
    <button type="button" disabled={working} onClick={()=>void run(load)}>Load exact fund review</button>
    {error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
    {snapshot?.status==='accepted'&&!snapshot.witnessed&&<p>This historical acceptance did not record a fund witness.</p>}
    {review&&<section aria-label="Exact original and correction funds">
      <p>Original {review.source.reference} · version {review.source.version}</p>
      <p>Correction {review.correction.reference} · version {review.correction.version}</p>
      <p>Reason: {reasonLabels[review.correction.reason]??review.correction.reason}</p>
      <p>Fees: {money(review.source.totals.feeCents)} original / {money(review.correction.totals.feeCents)} reversal.
        Net after fees: {money(review.source.totals.netCents)} original / {money(review.correction.totals.netCents)} reversal.</p>
      <ul aria-label="Original and reversal by fund">{review.funds.map(row=><li key={row.code}>
        <strong>{row.code}</strong> · Original {money(row.originalCents)} · Reversal {money(row.reversalCents)} · Difference {money(row.netCents)}
      </li>)}</ul>
      {snapshot?.status==='accepted'?<p>Independent fund witness recorded. Original evidence remains locked.</p>:<>
        <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>
          I reviewed the exact original version, reason, and each positive and negative fund amount.</label>
        <button type="button" disabled={working||!confirmed} onClick={()=>void run(accept)}>Accept witnessed reversal</button>
      </>}
    </section>}
  </section>;
}
