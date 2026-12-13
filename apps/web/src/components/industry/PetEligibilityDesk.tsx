'use client';

import {useEffect,useRef,useState,type FormEvent,type CSSProperties} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import type {useIndustryRecords} from './useIndustryRecords';

type Store=ReturnType<typeof useIndustryRecords>;
const labels={
  intake_pending:'Current intake acknowledgement missing',
  not_tracked:'No explicit eligibility review recorded',
  not_effective:'Review is not yet effective on the visit date',
  on_hold:'On hold for this visit',
  expired_on_visit:'Review expires before the visit',
  expiring_after_visit:'Review expires on the visit date or within seven days after it',
};
type Entry={visitId:string;visitVersion:number;pet:string;date:string;localTime:string;code:keyof typeof labels;
  validThrough:string|null;proof:string;reviewed:{disposition:string;recordedAt:string}|null};
type Queue={start:string;through:string;complete:boolean;items:Entry[]};
const layout={
  panel:{...cardStyle,padding:'clamp(12px, 3vw, 20px)',display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'},
  row:{display:'flex',gap:8,flexWrap:'wrap',alignItems:'end'},
  field:{display:'grid',gap:4,fontSize:14},
  input:{minHeight:40,border:'1px solid '+semantic.border,borderRadius:7,color:semantic.text,background:semantic.bg,padding:'5px 8px'},
  quiet:{color:semantic.textMuted,margin:0},
} satisfies Record<string,CSSProperties>;

export function PetEligibilityDesk({store,tenantId,defaultDay,canWrite,ready}:{
  store:Store;tenantId:string;defaultDay:string;canWrite:boolean;ready:boolean;
}){
  const [day,setDay]=useState(defaultDay),[days,setDays]=useState('7');
  const [result,setResult]=useState<Queue|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const pending=useRef<AbortController|null>(null);
  useEffect(()=>{
    setResult(null);
    return ()=>pending.current?.abort();
  },[tenantId,store.canManage]);
  if(!store.canManage)return null;
  function reset(){pending.current?.abort();setResult(null);setError('');setBusy(false);}
  async function load(){
    if(getActiveTenantId()!==tenantId){reset();return;}
    pending.current?.abort();
    const controller=new AbortController();
    pending.current=controller;
    setResult(null);setError('');setBusy(true);
    try {
      const query=new URLSearchParams({start:day,days});
      const res=await fetch('/api/modules/pet-service-manager/industry-operations/eligibility-desk?'+query,
        {headers:{'X-Tenant-Id':tenantId},credentials:'same-origin',cache:'no-store',signal:controller.signal});
      if(!res.ok)throw new Error('Could not load the private eligibility queue. Check access and reload.');
      const data=await res.json() as Queue;
      if(!controller.signal.aborted&&getActiveTenantId()===tenantId)setResult(data);
    } catch(err) {
      if(!controller.signal.aborted)setError(err instanceof Error?err.message:'Could not load the review queue.');
    } finally {if(!controller.signal.aborted)setBusy(false);}
  }
  async function record(event:FormEvent<HTMLFormElement>,row:Entry){
    event.preventDefault();
    const disposition=String(new FormData(event.currentTarget).get('disposition')??'');
    if(!disposition||getActiveTenantId()!==tenantId)return;
    try{
      await store.create({kind:'eligibility_desk_receipt',title:'Eligibility queue review',status:'recorded',
        data:{visitId:row.visitId,visitVersion:row.visitVersion,proof:row.proof,disposition}});
      await load();
    }catch {/* The shared workspace shows the exact server error; require a new scan. */ setResult(null);}
  }
  return <section aria-label="Private service eligibility queue" style={layout.panel}>
    <h2 style={{margin:0}}>Service eligibility queue</h2>
    <p style={layout.quiet}>Review booked visits against recorded eligibility and intake. Recording a decision does not clear a pet, move a booking, or send a message.</p>
    <form style={layout.row} onSubmit={event=>{event.preventDefault();void load();}}>
      <label style={layout.field}>Review from<input aria-label="Review from" type="date" required value={day} style={layout.input} onChange={e=>{reset();setDay(e.target.value);}}/></label>
      <label style={layout.field}>Review window<select style={layout.input} value={days} onChange={e=>{reset();setDays(e.target.value);}}>
        <option value="1">One day</option><option value="7">Seven days</option><option value="30">Thirty days</option>
      </select></label>
      <button type="submit" disabled={busy} style={buttonStyles.secondary}>Scan booked visits</button>
    </form>
    {error&&<p role="alert">{error}</p>}
    {result&&!result.complete&&<p role="status">More than 80 visits in this window. Select a shorter window; no partial results are shown.</p>}
    {result?.complete&&!result.items.length&&<p role="status">No eligibility issues flagged in this date range.</p>}
    {result?.complete&&result.items.map(row=><article key={row.visitId} style={layout.panel} aria-label={row.pet+' eligibility'}>
      <strong>{row.pet} · {row.date} {row.localTime}</strong>
      <p style={layout.quiet}>{labels[row.code]}{row.validThrough?' · valid through '+row.validThrough:''}</p>
      {row.reviewed?<p role="status">Review recorded · {row.reviewed.disposition==='monitor_expiry'?'Monitor expiry':'Follow-up required'}. The evidence above is unchanged.</p>:
        canWrite&&<form aria-label={'Review '+row.pet+' eligibility'} style={layout.row} onSubmit={event=>void record(event,row)}>
          <label style={layout.field}>Manager disposition<select name="disposition" required defaultValue="" style={layout.input}>
            <option value="" disabled>Choose a decision</option><option value="follow_up_required">Follow-up required</option>
            {row.code==='expiring_after_visit'&&<option value="monitor_expiry">Monitor expiry</option>}
          </select></label>
          <button type="submit" style={buttonStyles.primary} disabled={!ready||busy}>Record review</button>
        </form>}
    </article>)}
  </section>;
}
