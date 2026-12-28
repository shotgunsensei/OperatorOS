'use client';
import {useEffect,useRef,useState,useSyncExternalStore,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';

const endpoint='/api/modules/pet-service-manager/industry-operations/visit-contacts';
const labels={emergency:'Emergency contact',pickup:'Authorized pickup contact'};
const purposes=['emergency','pickup'] as const;
type Purpose=typeof purposes[number];
type Contact={purpose:Purpose;state:string;contactId?:string;version?:number;expiresAt?:string;replacesContactId?:string;replacedAt?:string};
type View={enabled:boolean;contacts:Contact[]};
const panel={...cardStyle,padding:12,minWidth:0,overflowWrap:'anywhere' as const};
const quiet={color:semantic.textMuted};
function request(tenantId:string,controller:AbortController,input?:Record<string,unknown>,suffix=''){
  return fetch(endpoint+suffix,{credentials:'same-origin',cache:'no-store',signal:controller.signal,
    method:input?'POST':'GET',headers:{'X-Tenant-Id':tenantId,...(input?{'Content-Type':'application/json'}:{})},
    ...(input?{body:JSON.stringify(input)}:{})});
}
export function PetContactManager({tenantId,households,pets,ready}:{
  tenantId:string;households:IndustryRecord[];pets:IndustryRecord[];ready:boolean;
}){
  const [household,setHousehold]=useState(''),[pet,setPet]=useState(''),[view,setView]=useState<View|null>(null),
    [busy,setBusy]=useState(false),[error,setError]=useState('');
  const pending=useRef<AbortController|null>(null);
  useEffect(()=>()=>pending.current?.abort(),[]);
  async function run(input?:Record<string,unknown>){
    if(!ready||!household||!pet||pending.current||getActiveTenantId()!==tenantId)return;
    const controller=new AbortController();pending.current=controller;setBusy(true);setError('');
    const pair={householdId:household,petId:pet};
    const signal=controller.signal;
    try{
      if(input&&!(await request(tenantId,controller,{...pair,...input})).ok)throw new Error('The authorization result could not be verified. Check current authorizations before any retry.');
      const response=await request(tenantId,controller,undefined,'?'+new URLSearchParams(pair));
      if(!response.ok)throw new Error('Private authorizations could not be checked.');
      const next=await response.json() as View;
      if(!signal.aborted&&getActiveTenantId()===tenantId)setView(next);
    }catch(error){if(!signal.aborted){setView(null);setError(input?'The authorization result could not be verified. Check current authorizations before any retry.':error instanceof Error?error.message:'Private authorizations could not be checked.');}}
    finally{if(!signal.aborted){pending.current=null;setBusy(false);}}
  }
  function issue(event:FormEvent<HTMLFormElement>,item:Contact){
    event.preventDefault();
    const form=new FormData(event.currentTarget);
    if(!form.has('verified'))return;
    const phone=String(form.get('phone')??''),end=String(form.get('end')??'');
    const expires=Date.parse(end+'T23:59:59.999Z');
    if(!Number.isFinite(expires))return;
    event.currentTarget.reset(); // Never keep the number in component state.
    const replacing=item.state==='active';
    if(replacing&&(!item.contactId||!item.version))return;
    void run({action:replacing?'replace':'issue',purpose:item.purpose,phone,expiresAt:new Date(expires).toISOString(),consentVerified:true,
      ...(replacing?{contactId:item.contactId,expectedVersion:item.version}:{})});
  }
  return <details aria-label="Private visit contact authorizations" style={panel}>
    <summary>Private visit contact authorizations</summary>
    <p style={quiet}>Emergency and pickup are authorized separately for one household and pet. Saved numbers aren’t listed. Only the assigned worker may reveal one purpose during checked-in care.</p>
    <label>Contact household <select value={household} disabled={busy} onChange={event=>{setHousehold(event.target.value);setPet('');setView(null);setError('');}}>
      <option value="">Select household</option>
      {households.filter(row=>row.status==='active').map(row=><option key={row.id} value={row.id}>{row.title}</option>)}
    </select></label>{' '}
    <label>Contact pet <select value={pet} disabled={busy} onChange={event=>{setPet(event.target.value);setView(null);setError('');}}>
      <option value="">Select pet</option>
      {pets.filter(row=>row.status==='active'&&row.data.householdId===household).map(row=><option key={row.id} value={row.id}>{row.title}</option>)}
    </select></label>{' '}
    <button type="button" style={buttonStyles.secondary} disabled={!ready||busy||!pet} onClick={()=>void run()}>Check contact authorizations</button>
    {error&&<p role="alert">{error}</p>}
    {view&&!view.enabled&&<p>New contact authorizations and disclosure are disabled until private storage is configured.</p>}
    {view?.contacts.map(item=><section key={item.purpose} aria-label={labels[item.purpose]} style={panel}>
      <strong>{labels[item.purpose]}</strong>
      <p role="status">{item.state==='active'?'Authorized through '+item.expiresAt:item.state==='expired'?'Expired':item.state==='unverified'?
        'Could not verify authorization':'No active authorization'}</p>
      {item.state==='active'&&item.contactId&&<button type="button" style={buttonStyles.secondary} disabled={!ready||busy}
        onClick={()=>{if(window.confirm('Revoke this one purpose now?'))void run({action:'revoke',purpose:item.purpose,
          contactId:item.contactId,expectedVersion:item.version});}}>Revoke this purpose</button>}
      {item.replacesContactId&&<p role="status">Replacement recorded {item.replacedAt}. Previous authorization reference: {item.replacesContactId}.</p>}
      {view.enabled&&['not_configured','expired','active'].includes(item.state)&&<form key={item.contactId??item.purpose}
        aria-label={(item.state==='active'?'Replace ':'Authorize ')+labels[item.purpose]}
        onSubmit={event=>issue(event,item)}>
        {item.state==='active'&&<p>Replace this exact purpose with freshly verified consent. The prior number will be revoked only if the new authorization is saved.</p>}
        <label>Contact phone in international format <input name="phone" type="tel" autoComplete="off" required
          pattern="[+][1-9][0-9]{7,14}" maxLength={16} disabled={busy}/></label>{' '}
        <label>Valid through (UTC) <input name="end" type="date" required disabled={busy}/></label>{' '}
        <label><input name="verified" type="checkbox" required disabled={busy}/> I verified permission to use this number for this purpose.</label>{' '}
        <button type="submit" style={buttonStyles.primary} disabled={!ready||busy}>{item.state==='active'?'Replace this purpose':'Authorize this purpose'}</button>
      </form>}
    </section>)}
  </details>;
}
type VisitContactScope={tenantId:string;visitId:string;version:number;ready:boolean};
function subscribeToContactScope(notify:()=>void){
  window.addEventListener('storage',notify);
  window.addEventListener('focus',notify);
  document.addEventListener('visibilitychange',notify);
  return ()=>{
    window.removeEventListener('storage',notify);
    window.removeEventListener('focus',notify);
    document.removeEventListener('visibilitychange',notify);
  };
}
function contactTenant(){
  try{return getActiveTenantId();}catch{return null;}
}
const serverContactTenant=()=>null;
const contactTabHidden=()=>document.visibilityState==='hidden';
export function PetVisitContactReveal(props:VisitContactScope){
  const selected=useSyncExternalStore(subscribeToContactScope,contactTenant,serverContactTenant);
  if(!props.ready||selected!==props.tenantId)return <section aria-label="As-needed visit contacts" style={panel}>
    <strong>As-needed visit contacts</strong>
    <p style={quiet}>Verify the current visit before revealing a contact.</p>
    {purposes.map(purpose=><button key={purpose} type="button" style={buttonStyles.secondary} disabled>{labels[purpose]}</button>)}
  </section>;
  return <ScopedVisitContactReveal key={JSON.stringify([props.tenantId,props.visitId,props.version])} {...props}/>;
}
function ScopedVisitContactReveal({tenantId,visitId,version,ready}:VisitContactScope){
  const [chosen,setChosen]=useState<Purpose|null>(null),[visible,setVisible]=useState<{purpose:Purpose;phone:string}|null>(null),
    [busy,setBusy]=useState(false),[error,setError]=useState('');
  const pending=useRef<AbortController|null>(null),timer=useRef<number|null>(null);
  useEffect(()=>{
    function hidden(){
      if(document.visibilityState!=='hidden')return;
      pending.current?.abort();pending.current=null;
      if(timer.current!==null)window.clearTimeout(timer.current);
      setVisible(null);setChosen(null);setBusy(false);
    }
    document.addEventListener('visibilitychange',hidden);
    return ()=>{
      pending.current?.abort();
      if(timer.current!==null)window.clearTimeout(timer.current);
      document.removeEventListener('visibilitychange',hidden);
    };
  },[]);
  function hide(){
    if(timer.current!==null)window.clearTimeout(timer.current);
    setVisible(null);
  }
  async function reveal(){
    if(!ready||!chosen||pending.current||contactTabHidden()||contactTenant()!==tenantId)return;
    const controller=new AbortController();pending.current=controller;
    setBusy(true);setError('');hide();
    try{
      const res=await request(tenantId,controller,{action:'reveal',visitId,expectedVersion:version,purpose:chosen,neededNow:true});
      if(!res.ok)throw new Error('This purpose cannot be shown for the current signed visit.');
      const next=await res.json() as {purpose:Purpose;phone:string;visibleMs:number};
      if(next.purpose!==chosen||!/^\+[1-9][0-9]{7,14}$/.test(next.phone)||
        !Number.isSafeInteger(next.visibleMs)||next.visibleMs<1||next.visibleMs>30000)throw new Error('Contact could not be verified.');
      if(!controller.signal.aborted&&!contactTabHidden()&&contactTenant()===tenantId){
        setVisible({purpose:chosen,phone:next.phone});setChosen(null);
        timer.current=window.setTimeout(()=>setVisible(null),next.visibleMs);
      }
    }catch(error){if(!controller.signal.aborted)setError(error instanceof Error?error.message:'Contact could not be verified.');}
    finally{if(!controller.signal.aborted){pending.current=null;setBusy(false);}}
  }
  return <section aria-label="As-needed visit contacts" style={panel}>
    <strong>As-needed visit contacts</strong>
    <p style={quiet}>Reveal one authorized purpose only when needed now. The number is shown briefly and isn’t copied into the report.</p>
    {purposes.map(purpose=><button key={purpose} type="button" style={buttonStyles.secondary} disabled={!ready||busy} onClick={()=>{
      hide();setError('');setChosen(purpose);
    }}>{labels[purpose]}</button>)}
    {chosen&&<div><p>Reveal the {labels[chosen].toLowerCase()} for this visit now?</p>
      <button type="button" style={buttonStyles.primary} disabled={!ready||busy} onClick={()=>void reveal()}>Reveal for this purpose now</button>{' '}
      <button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>setChosen(null)}>Close without revealing</button>
    </div>}
    {visible&&<div><p>{labels[visible.purpose]}: <span>{visible.phone}</span></p>
      <button type="button" style={buttonStyles.secondary} onClick={hide}>Hide number</button></div>}
    {error&&<p role="alert">{error}</p>}
  </section>;
}
