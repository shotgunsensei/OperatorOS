'use client';
import {useEffect,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import ConsignmentDrawerDenominations from './ConsignmentDrawerDenominations';
import {getActiveTenantId} from '@/lib/auth';

const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0};
const path='/api/modules/consignment/industry-operations/cash-shift';
type Open={id:string;shiftOn:string;openingCents:number};
type Close={id:string;shiftId:string;shiftOn:string;openingCents:number;receiptCount:number;recordedCashCents:number;expectedCents:number;countedCents:number;varianceCents:number;note:string};
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}),money=(n:number)=>usd.format(n/100);
const utcDay=()=>new Date().toISOString().slice(0,10);
function parseCents(raw:string){
  const value=raw.trim();
  if(!/^\d{1,11}(?:\.\d{1,2})?$/.test(value))throw new Error('Enter a USD amount with up to two decimal places.');
  const [major,minor='']=value.split('.');
  return Number(major)*100+Number(minor.padEnd(2,'0'));
}
async function api<T>(tenantId:string,suffix:string,data?:object,signal?:AbortSignal):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw new Error('The shop changed. Reopen checkout.');
  const response=await fetch(path+suffix,{method:data?'POST':'GET',credentials:'same-origin',cache:'no-store',signal,
    headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId},body:data?JSON.stringify(data):undefined});
  const result=await response.json();
  if(getActiveTenantId()!==tenantId)throw new Error('The shop changed. Reopen checkout.');
  if(!response.ok)throw new Error(typeof result?.error==='string'?result.error:'The cash action could not be confirmed.');
  return result as T;
}
export default function ConsignmentCashShift({tenantId,canEdit,setActive}:{
  tenantId:string;canEdit:boolean;setActive:(active:{tenantId:string;id:string}|null)=>void;
}){
  const [shift,setShift]=useState<Open|null>(null),[recent,setRecent]=useState<Close|null>(null);
  const [pending,setPending]=useState(false),[loaded,setLoaded]=useState(false),[error,setError]=useState('');
  const [refresh,setRefresh]=useState(0);
  const [blindCount,setBlindCount]=useState('');
  useEffect(()=>{
    const ctl=new AbortController();
    setLoaded(false);setError('');setActive(null);setBlindCount('');
    void api<{active:Open|null;lastClose:Close|null}>(tenantId,'',undefined,ctl.signal).then(result=>{
      if(ctl.signal.aborted)return;
      setShift(result.active);setRecent(result.lastClose);
      setActive(result.active?.shiftOn===utcDay()?{tenantId,id:result.active.id}:null);
      setLoaded(true);
    }).catch(err=>{if(!ctl.signal.aborted)setError(err instanceof Error?err.message:'Could not load your cash shift.');});
    return ()=>ctl.abort();
  },[tenantId,setActive,refresh]);
  function recover(err:unknown){
    setLoaded(false);setActive(null);
    setError((err instanceof Error?err.message:'The cash action could not be confirmed.')+' Reload the shift before retrying.');
  }
  async function open(event:FormEvent<HTMLFormElement>){
    event.preventDefault();setError('');
    const form=new FormData(event.currentTarget);
    setPending(true);
    try{
      const openingCents=parseCents(String(form.get('float')??''));
      if(openingCents>99_999_999)throw new Error('The opening float is outside the supported range.');
      const result=await api<Open>(tenantId,'/open',{shiftId:crypto.randomUUID(),openingCents,verified:form.get('verified')==='on'});
      setShift(result);setActive(result.shiftOn===utcDay()?{tenantId,id:result.id}:null);
    }catch(err){recover(err);}finally{setPending(false);}
  }
  async function close(event:FormEvent<HTMLFormElement>){
    event.preventDefault();setError('');
    if(!shift)return;
    const form=new FormData(event.currentTarget);
    setPending(true);
    try{
      const countedCents=parseCents(String(form.get('counted')??''));
      const result=await api<Close>(tenantId,'/'+encodeURIComponent(shift.id)+'/close',{
        countedCents,note:String(form.get('note')??''),verified:form.get('verified')==='on',
      });
      setRecent(result);setShift(null);setActive(null);setBlindCount('');
    }catch(err){recover(err);}finally{setPending(false);}
  }
  return <details style={panel}>
    <summary>My cash drawer shift</summary>
    <p>Record-only: use one physical drawer with no cash drops, refunds, or other movements in this scope. Only cash checkout receipts you explicitly link to this shift count.</p>
    <button type="button" style={buttonStyles.secondary} disabled={pending} onClick={()=>setRefresh(n=>n+1)}>Reload my cash shift</button>
    {error&&<p role="alert">{error}</p>}
    {!error&&!loaded&&<p role="status">Reading your cash shift.</p>}
    {loaded&&!shift&&<form onSubmit={open} aria-label="Open cash shift" style={panel}>
      <label>Opening float counted (USD) <input name="float" inputMode="decimal" required maxLength={14}/></label>
      <label><input type="checkbox" name="verified" required/> I counted this drawer opening float.</label>
      <button style={buttonStyles.primary} disabled={pending||!canEdit}>Open counted cash shift</button>
    </form>}
    {loaded&&shift&&<form onSubmit={close} aria-label="Blind close cash shift" style={panel}>
      <p>Open shift · {shift.shiftOn} UTC · Opening float {money(shift.openingCents)}</p>
      {shift.shiftOn!==utcDay()&&<p>Earlier UTC shift. Close it before recording cash for today.</p>}
      <ConsignmentDrawerDenominations key={tenantId+':'+shift.id+':'+refresh} disabled={pending||!canEdit} onUse={setBlindCount}/>
      <label>Independently counted drawer (USD) <input name="counted" inputMode="decimal" required maxLength={14}
        value={blindCount} onChange={event=>setBlindCount(event.target.value)}/></label>
      <label>Count note <textarea name="note" minLength={5} maxLength={180} required/></label>
      <label><input type="checkbox" name="verified" required/> I counted the drawer independently. No refunds, drops or other cash movements are represented as linked sales.</label>
      <button style={buttonStyles.primary} disabled={pending||!canEdit}>Seal blind cash count</button>
    </form>}
    {loaded&&recent&&<section aria-label="Last sealed cash close" style={panel}>
      <strong>Sealed cash close · {recent.shiftOn} UTC</strong>
      <span>Opening float: {money(recent.openingCents)}</span>
      <span>Linked cash: {money(recent.recordedCashCents)} · {recent.receiptCount} receipt(s)</span>
      <span>Expected: {money(recent.expectedCents)}</span><span>Counted: {money(recent.countedCents)}</span>
      <span>Variance: {money(recent.varianceCents)}</span><span>{recent.note}</span><small>Close {recent.id}</small>
    </section>}
  </details>;
}
