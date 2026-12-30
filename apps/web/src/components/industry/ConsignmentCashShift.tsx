'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import ConsignmentNativeCashDrops from './ConsignmentNativeCashDrops';
import CashDenominationCounter from './CashDenominationCounter';
import ConsignmentOwnDrawerHistory from './ConsignmentOwnDrawerHistory';
import ConsignmentEmptyDrawerVoid from './ConsignmentEmptyDrawerVoid';
import {getActiveTenantId} from '@/lib/auth';

const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0};
const path='/api/modules/consignment/industry-operations/cash-shift';
type Open={id:string;shiftOn:string;openingCents:number};
type Close={id:string;shiftId:string;shiftOn:string;closedOn:string;openingCents:number;receiptCount:number;recordedCashCents:number;expectedCents:number;countedCents:number;varianceCents:number;note:string;receiptDigest:string;cashDropCount?:number;cashDropCents?:number;cashReceiptDigest?:string;dropDigest?:string};
type CloseAttempt={tenantId:string;shift:Open;countedCents:number;note:string;countBasis?:string};
type CountBasis={shiftId:string;shiftOn:string;countBasis:string};
type Ledger={active:Open|null;lastClose:Close|null};
const matchesOpen=(row:Open|null|undefined,attempt:Open):row is Open=>!!row&&
  row.id===attempt.id&&row.shiftOn===attempt.shiftOn&&row.openingCents===attempt.openingCents;

class CloseRejected extends Error {
  constructor(readonly kind:'validation'|'access'|'basis',message:string){super(message);}
}
const closeAccessCodes=new Set([
  'SESSION_TENANT_MISMATCH','SESSION_MODULE_MISMATCH','TENANT_SUSPENDED','TENANT_WRITE_ACCESS_REQUIRED',
  'TENANT_ROLE_INSUFFICIENT','TENANT_MODULE_WRITE_ACCESS_REQUIRED','TENANT_MODULE_ACCESS_DENIED',
]);
function matchesClose(row:Close|null,attempt:Pick<CloseAttempt,'shift'|'countedCents'|'note'|'countBasis'>){
  const safe=(n:number)=>Number.isSafeInteger(n)&&n>=0;
  return !!row&&row.shiftId===attempt.shift.id&&row.shiftOn===attempt.shift.shiftOn&&
    row.openingCents===attempt.shift.openingCents&&row.countedCents===attempt.countedCents&&row.note===attempt.note&&
    typeof row.id==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(row.id)&&
    typeof row.receiptDigest==='string'&&/^[a-f0-9]{64}$/.test(row.receiptDigest)&&(!attempt.countBasis||row.receiptDigest===attempt.countBasis)&&
    [row.receiptCount,row.recordedCashCents,row.expectedCents].every(safe)&&
    (row.cashDropCount===undefined&&row.cashDropCents===undefined||safe(row.cashDropCount??-1)&&row.cashDropCount!>0&&safe(row.cashDropCents??-1)&&row.cashDropCents!>0&&/^[a-f0-9]{64}$/.test(row.cashReceiptDigest??'')&&/^[a-f0-9]{64}$/.test(row.dropDigest??''))&&row.expectedCents===row.openingCents+row.recordedCashCents-(row.cashDropCents??0)&&row.varianceCents===row.countedCents-row.expectedCents;
}
function handoffFacts(row:Close){
  const utcDate=(value:string)=>{
    if(typeof value!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(value))return false;
    const ms=Date.parse(value+'T00:00:00Z');
    return Number.isFinite(ms)&&new Date(ms).toISOString().slice(0,10)===value;
  };
  if(typeof row.shiftId!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(row.shiftId)||
    !utcDate(row.shiftOn)||!utcDate(row.closedOn)||row.shiftOn>row.closedOn||!Number.isSafeInteger(row.openingCents)||
    row.openingCents<0||!Number.isSafeInteger(row.countedCents)||row.countedCents<0||
    !matchesClose(row,{shift:{id:row.shiftId,shiftOn:row.shiftOn,openingCents:row.openingCents},
      countedCents:row.countedCents,note:row.note}))return null;
  return {closeId:row.id,shiftId:row.shiftId,shiftDateUtc:row.shiftOn,closeDateUtc:row.closedOn,
    openingFloatCents:row.openingCents,linkedCashCents:row.recordedCashCents,linkedCashReceiptCount:row.receiptCount,
    expectedCents:row.expectedCents,countedCents:row.countedCents,varianceCents:row.varianceCents,
    exactCashReceiptDigest:row.receiptDigest,...(row.cashDropCount?{cashDropCount:row.cashDropCount,cashDropCents:row.cashDropCents,cashReceiptDigest:row.cashReceiptDigest,dropDigest:row.dropDigest}:{})};
}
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
  if(!response.ok){
    const detail=typeof result?.error==='string'?result.error:'The cash action could not be confirmed.';
    if(data&&suffix.endsWith('/close')){
      if(response.status===409&&result?.code==='CONSIGNMENT_COUNT_BASIS_CHANGED')throw new CloseRejected('basis',detail);
      if(response.status===400&&detail==='Record the independently counted drawer and add a count note.')
        throw new CloseRejected('validation',detail);
      if(response.status===403&&typeof result?.error==='string'&&closeAccessCodes.has(result.code))
        throw new CloseRejected('access',detail);
    }
    throw new Error(detail);
  }
  return result as T;
}
export default function ConsignmentCashShift({tenantId,canEdit,setActive}:{
  tenantId:string;canEdit:boolean;setActive:(active:{tenantId:string;id:string}|null)=>void;
}){
  const [shift,setShift]=useState<Open|null>(null),[recent,setRecent]=useState<Close|null>(null);
  const [voidPending,setVoidPending]=useState(false);
  const [pending,setPending]=useState(false),[loaded,setLoaded]=useState(false),[error,setError]=useState('');
  const [refresh,setRefresh]=useState(0);
  const [blindCount,setBlindCount]=useState(''),[openingFloat,setOpeningFloat]=useState(''),[openingVerified,setOpeningVerified]=useState(false);
  function setOpeningAmount(value:string){setOpeningVerified(false);setOpeningFloat(value);}
  const [guardedCount,setGuardedCount]=useState(false),[countBasis,setCountBasis]=useState<CountBasis|null>(null),[countEpoch,setCountEpoch]=useState(0);
  const [uncertain,setUncertain]=useState<CloseAttempt|null>(null),[checkStatus,setCheckStatus]=useState('');
  const check=useRef<AbortController|null>(null),closing=useRef(false);
  useEffect(()=>()=>check.current?.abort(),[tenantId]);
  async function verifyClose(){
    if(!uncertain||uncertain.tenantId!==tenantId||check.current||getActiveTenantId()!==tenantId)return;
    const ctl=new AbortController();check.current=ctl;setPending(true);setError('');setCheckStatus('');
    try{
      const {active,lastClose}=await api<Ledger>(tenantId,'',undefined,ctl.signal);
      const row=lastClose?.shiftId===uncertain.shift.id?lastClose:await api<Close>(tenantId,'/'+encodeURIComponent(uncertain.shift.id)+'/sealed-close',undefined,ctl.signal);
      if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
      if(!row||active?.id===uncertain.shift.id||!matchesClose(row,uncertain)){
        setError('Could not confirm this exact blind count. Do not repeat the count submission based on this check.');return;
      }
      setRecent(row);setShift(active);setActive(active?.shiftOn===utcDay()?{tenantId,id:active.id}:null);
      setBlindCount('');setGuardedCount(false);setCountBasis(null);setUncertain(null);setLoaded(true);
      setCheckStatus('Verified the original sealed cash count. No new count was submitted.');
    }catch{
      if(!ctl.signal.aborted)setError('Could not confirm this exact blind count. Do not repeat the count submission based on this check.');
    }finally{
      if(check.current===ctl)check.current=null;
      if(!ctl.signal.aborted)setPending(false);
    }
  }
  async function downloadHandoff(){
    if(!loaded||!recent||pending||uncertain||check.current||getActiveTenantId()!==tenantId)return;
    const shown=handoffFacts(recent);
    const ctl=new AbortController();check.current=ctl;setPending(true);setError('');setCheckStatus('');
    try {
      const {active,lastClose}=await api<Ledger>(tenantId,'',undefined,ctl.signal);
      if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
      const current=lastClose?handoffFacts(lastClose):null;
      if(!shown||!current||active?.id===shown.shiftId||JSON.stringify(current)!==JSON.stringify(shown))
        throw new Error('This exact sealed close no longer matches. Reload your shift before exporting.');
      const url=URL.createObjectURL(new Blob([JSON.stringify({
        document:'OperatorOS Consignment internal cash drawer handoff',scope:'Recorded internal cash count only. Not proof of a deposit, adjustment, payout or manager review.',
        ...current,
      },null,2)+'\n'],{type:'application/json'}));
      const link=document.createElement('a');link.href=url;link.download='consignment-drawer-'+current.closeId+'.json';
      document.body.append(link);
      try{link.click();}finally{link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
      setCheckStatus('Prepared the sealed close handoff file. Nothing was sent or changed.');
    }catch(err){
      if(!ctl.signal.aborted)setError(err instanceof Error?err.message:'Could not verify this exact sealed close.');
    }finally{
      if(check.current===ctl)check.current=null;
      if(!ctl.signal.aborted)setPending(false);
    }
  }
  useEffect(()=>{
    const ctl=new AbortController();
    setLoaded(false);setVoidPending(false);setError('');setActive(null);setBlindCount('');setOpeningFloat('');setOpeningVerified(false);setCountBasis(null);
    void api<Ledger>(tenantId,'',undefined,ctl.signal).then(result=>{
      if(ctl.signal.aborted)return;
      setShift(result.active);setRecent(result.lastClose);
      setActive(result.active?.shiftOn===utcDay()?{tenantId,id:result.active.id}:null);
      setLoaded(true);
    }).catch(err=>{if(!ctl.signal.aborted)setError(err instanceof Error?err.message:'Could not load your cash shift.');});
    return ()=>ctl.abort();
  },[tenantId,setActive,refresh]);
  async function open(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!canEdit||!loaded||shift||pending||check.current||getActiveTenantId()!==tenantId)return;
    const form=new FormData(event.currentTarget);
    setError('');setCheckStatus('');
    let openingCents:number;
    try{
      openingCents=parseCents(String(form.get('float')??''));
      if(openingCents>99_999_999||form.get('verified')!=='on')throw new Error('Count and confirm a supported opening float.');
    }catch(err){setError(err instanceof Error?err.message:'Check the opening float.');return;}
    const attempt:Open={id:crypto.randomUUID(),shiftOn:utcDay(),openingCents};
    const ctl=new AbortController();check.current=ctl;setPending(true);setActive(null);
    try{
      let confirmed:Open|undefined;
      try{
        const result=await api<Open>(tenantId,'/open',{shiftId:attempt.id,openingCents,verified:true},ctl.signal);
        if(matchesOpen(result,attempt))confirmed=result;
      }catch{
        // The drawer might have opened before its reply was lost. Never POST again automatically.
      }
      if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
      if(!confirmed){
        const ledger=await api<Ledger>(tenantId,'',undefined,ctl.signal);
        if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
        if(!matchesOpen(ledger?.active,attempt)||ledger.lastClose?.shiftId===attempt.id)throw new Error('This exact drawer did not match.');
        confirmed=ledger.active;
        setRecent(ledger.lastClose);
        setCheckStatus('Verified the original opening float. No second open was submitted.');
      }
      setShift(confirmed);
      setActive(confirmed.shiftOn===utcDay()?{tenantId,id:confirmed.id}:null);
    }catch{
      if(!ctl.signal.aborted){
        setLoaded(false);setActive(null);setShift(null);setRecent(null);
        setError('Could not verify this exact opening float. Reload your shift before trying again.');
      }
    }finally{
      if(check.current===ctl)check.current=null;
      if(!ctl.signal.aborted)setPending(false);
    }
  }
  async function prepareCount(){
    if(!shift||!loaded||!canEdit||pending||voidPending||uncertain||check.current||getActiveTenantId()!==tenantId)return;
    const ctl=new AbortController();check.current=ctl;setPending(true);setGuardedCount(true);setCountBasis(null);setBlindCount('');setCountEpoch(n=>n+1);setError('');setCheckStatus('');
    try{const result=await api<CountBasis>(tenantId,'/'+encodeURIComponent(shift.id)+'/count-basis',undefined,ctl.signal);
      if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
      if(result.shiftId!==shift.id||result.shiftOn!==shift.shiftOn||!/^[a-f0-9]{64}$/.test(result.countBasis))throw Error('Exact count basis unavailable.');
      setCountBasis(result);setCheckStatus('Prepared an exact receipt and confirmed custody-drop set pin without revealing expected cash. Count the physical drawer now.');
    }catch{if(!ctl.signal.aborted)setError('Could not prepare the original drawer. Reload and prepare an exact count before sealing.');}
    finally{if(check.current===ctl)check.current=null;if(!ctl.signal.aborted)setPending(false);}
  }
  async function close(event:FormEvent<HTMLFormElement>){
    event.preventDefault();setError('');
    if(!shift||!canEdit||!loaded||pending||voidPending||uncertain||closing.current||getActiveTenantId()!==tenantId||(guardedCount&&(!countBasis||countBasis.shiftId!==shift.id||countBasis.shiftOn!==shift.shiftOn)))return;
    const form=new FormData(event.currentTarget);
    setPending(true);
    let attempt:CloseAttempt|undefined;
    try{
      const countedCents=parseCents(String(form.get('counted')??''));
      const note=String(form.get('note')??'').trim();
      if(form.get('verified')!=='on'||note.length<5||note.length>180||countedCents>4_500_099_954_999)
        throw new Error('Confirm the independent count and enter a supported amount and count note.');
      attempt={tenantId,shift,countedCents,note,...(countBasis?{countBasis:countBasis.countBasis}:{})};closing.current=true;setCheckStatus('');
      const result=await api<Close>(tenantId,'/'+encodeURIComponent(shift.id)+'/close',{countedCents,note,verified:true,...(countBasis?{countBasis:countBasis.countBasis}:{})});
      if(!matchesClose(result,attempt))throw new Error('The sealed result did not match this blind count.');
      setRecent(result);setShift(null);setActive(null);setBlindCount('');setOpeningFloat('');setOpeningVerified(false);setCountBasis(null);setGuardedCount(false);
    }catch(err){
      if(getActiveTenantId()!==tenantId){
        setLoaded(false);setActive(null);setRecent(null);
        setError('The shop changed. Reopen checkout in the correct shop.');
      }else if(err instanceof CloseRejected){
        if(err.kind==='access'){
          setLoaded(false);setActive(null);setRecent(null);
          setError(err.message+' Access must be restored before reopening this drawer.');
        }else if(err.kind==='basis'){setCountBasis(null);setBlindCount('');setCountEpoch(n=>n+1);setGuardedCount(true);setError(err.message);}else setError(err.message);
      }else if(attempt){
        setUncertain(attempt);setLoaded(false);setActive(null);setRecent(null);
        setError('Could not confirm the submission. Check the original sealed count before continuing.');
      }else setError(err instanceof Error?err.message:'Check count details.');
    }finally{closing.current=false;setPending(false);}
  }
  return <details style={panel}>
    <summary>My cash drawer shift</summary>
    <p>Record-only: use one physical drawer with no cash drops, refunds, or other movements in this scope. Only cash checkout receipts you explicitly link to this shift count.</p>
    <button type="button" style={buttonStyles.secondary} disabled={pending||voidPending||!!uncertain} onClick={()=>setRefresh(n=>n+1)}>Reload my cash shift</button>
    {uncertain&&<button type="button" style={buttonStyles.secondary} disabled={pending} onClick={verifyClose}>Check original sealed count</button>}
    {error&&<p role="alert">{error}</p>}
    {checkStatus&&<p role="status">{checkStatus}</p>}
    {!error&&!loaded&&!uncertain&&<p role="status">Reading your cash shift.</p>}
    {loaded&&!shift&&<form onSubmit={open} aria-label="Open cash shift" style={panel}>
      <CashDenominationCounter key={'opening:'+tenantId+':'+refresh} disabled={pending||voidPending||!canEdit} touchCount maximumCents={99_999_999} onUse={setOpeningAmount} purpose="opening" useDescription="Physical total copied to opening float. No drawer has been opened."/>
      <label>Opening float counted (USD) <input name="float" inputMode="decimal" required maxLength={14} value={openingFloat} disabled={pending||!canEdit} onChange={e=>setOpeningAmount(e.target.value)}/></label>
      <label><input type="checkbox" name="verified" checked={openingVerified} disabled={pending||!canEdit} onChange={e=>setOpeningVerified(e.target.checked)} required/> I counted this drawer opening float.</label>
      <button style={buttonStyles.primary} disabled={pending||voidPending||!canEdit}>Open counted cash shift</button>
    </form>}
    {loaded&&shift&&<ConsignmentEmptyDrawerVoid key={tenantId+':'+shift.id} tenantId={tenantId} shift={shift} canEdit={canEdit&&!pending&&!uncertain&&!voidPending} onUncertain={()=>{setVoidPending(true);setActive(null);setCountBasis(null);setBlindCount('');}} onResolved={()=>{setVoidPending(false);setRefresh(n=>n+1);}}/>}
    {loaded&&shift&&<ConsignmentNativeCashDrops key={tenantId+':'+shift.id+':drops'} tenantId={tenantId} shift={shift} canEdit={canEdit&&!pending&&!uncertain&&!voidPending} onChange={()=>{setCountBasis(null);setBlindCount('');setGuardedCount(true);setCountEpoch(n=>n+1);}}/>}
    {loaded&&shift&&<form key={countEpoch} onSubmit={close} aria-label="Blind close cash shift" style={panel}>
      <p>Open shift · {shift.shiftOn} UTC · Opening float {money(shift.openingCents)}</p>
      {shift.shiftOn!==utcDay()&&<p>Earlier UTC shift. Close it before recording cash for today.</p>}
      <button type="button" style={buttonStyles.secondary} disabled={pending||voidPending||!canEdit} onClick={()=>void prepareCount()}>{countBasis?'Prepare a new exact blind count':'Prepare exact blind count'}</button>
      <small>Recommended: pin the linked receipt set before physically counting. If it changes, this prepared count cannot seal.</small>
      <CashDenominationCounter key={tenantId+':'+shift.id+':'+refresh} disabled={pending||voidPending||!canEdit} touchCount onUse={setBlindCount}/>
      <label>Independently counted drawer (USD) <input name="counted" inputMode="decimal" required maxLength={14}
        value={blindCount} onChange={event=>setBlindCount(event.target.value)}/></label>
      <label>Count note <textarea name="note" minLength={5} maxLength={180} required/></label>
      <label><input type="checkbox" name="verified" required/> I counted the remaining drawer independently. Only separately confirmed sealed custody drops reduce expected cash; refunds and other movements are not represented as linked sales.</label>
      <button style={buttonStyles.primary} disabled={pending||voidPending||!canEdit||(guardedCount&&!countBasis)}>Seal blind cash count</button>
    </form>}
    {loaded&&<ConsignmentOwnDrawerHistory key={'historical:'+tenantId} tenantId={tenantId} disabled={pending||!!uncertain||voidPending||!canEdit}/>}
    {loaded&&recent&&<section aria-label="Last sealed cash close" style={panel}>
      <strong>Sealed cash close · {recent.shiftOn} UTC</strong>
      <span>Opening float: {money(recent.openingCents)}</span>
      <span>Linked cash: {money(recent.recordedCashCents)} · {recent.receiptCount} receipt(s)</span>
      {recent.cashDropCount!==undefined&&<span>Confirmed custody drops {money(recent.cashDropCents??0)} · {recent.cashDropCount} bag(s)</span>}<span>Expected: {money(recent.expectedCents)}</span><span>Counted: {money(recent.countedCents)}</span>
      <span>Variance: {money(recent.varianceCents)}</span><span>{recent.note}</span><small>Close {recent.id}</small>
      <button type="button" style={buttonStyles.secondary} disabled={pending||!handoffFacts(recent)}
        onClick={downloadHandoff}>Download sealed close for internal handoff</button>
    </section>}
  </details>;
}
