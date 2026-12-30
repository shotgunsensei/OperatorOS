'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import PropertyVendorDirectoryIntake from './PropertyVendorDirectoryIntake';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';

type Profile={company:string;trades:string;contact:string;phone:string;email:string;privateNote:string;sourceConfirmed:true};
type Availability={vendorId:string;version:number;paused:boolean;reason:string|null;requestId:string|null};
type Hold={expectedVersion:number;paused:boolean;reason:string;requestId:string;confirmed:true};
type Card={vendorId:string;version:number;profile:Profile|null;availability?:Availability;counts:{open:number;awaiting:number;accepted:number}};
type Choice={id:string;name:string};
const root='/api/modules/hoa-property-management/vendor-work/directory/';
const blank:Profile={company:'',trades:'',contact:'',phone:'',email:'',privateNote:'',sourceConfirmed:true};
const fields=[['company','Company / business name',120],['trades','Trades / services',200],['contact','Business contact',160],['phone','Business phone',60],['email','Business email',160],['privateNote','Private routing notes',500]] as const;
const field={display:'grid',gap:4,minWidth:0} as const;
const same=(a:Profile|null,b:Profile)=>!!a&&Object.keys(b).every(key=>a[key as keyof Profile]===b[key as keyof Profile]);
async function read<T>(tenant:string,vendor:string,signal:AbortSignal,body?:unknown,suffix=''):Promise<T>{
  if(getActiveTenantId()!==tenant)throw new Error('Select the correct organization.');
  const res=await fetch(root+encodeURIComponent(vendor)+suffix,{signal,cache:'no-store',credentials:'same-origin',redirect:'error',
    method:body?'PUT':'GET',headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  if(getActiveTenantId()!==tenant)throw new Error('Organization changed.');
  if(!res.ok)throw new Error(res.status===409?'The contact card changed. Reopen it before editing.':'Could not verify this vendor contact card.');
  return await res.json() as T;
}
function sane(card:Card,vendor:string){
  return card?.vendorId===vendor&&Number.isInteger(card.version)&&card.version>=0&&
    ['open','awaiting','accepted'].every(key=>Number.isInteger(card.counts?.[key as keyof Card['counts']]));
}
export default function PropertyVendorDirectory({tenantId,vendors,onChoose,onAvailabilityChanged}:{tenantId:string;vendors:Choice[];onChoose:(id:string)=>void;onAvailabilityChanged?:()=>void}){
  const [selected,setSelected]=useState('');
  const [pendingHold,setPendingHold]=useState<{vendorId:string;body:Hold}|null>(null);
  const [card,setCard]=useState<Card|null>(null);
  const [draft,setDraft]=useState<Profile>(blank);
  const [confirmed,setConfirmed]=useState(false);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const [error,setError]=useState('');
  const active=useRef<AbortController|null>(null);
  useEffect(()=>()=>active.current?.abort(),[]);
  const visible=vendors.some(row=>row.id===selected);
  function run(fn:(signal:AbortSignal)=>Promise<void>){
    active.current?.abort();const controller=new AbortController();active.current=controller;
    setBusy(true);setNotice('');setError('');
    void fn(controller.signal).catch(cause=>{if(!controller.signal.aborted){setCard(null);setError(cause instanceof Error?cause.message:'Contact card not verified.');}})
      .finally(()=>{if(active.current===controller){active.current=null;setBusy(false);}});
  }
  function open(id:string){
    if(pendingHold)return;setSelected(id);setCard(null);setDraft(blank);setConfirmed(false);
    if(!id){active.current?.abort();setBusy(false);return;}
    run(async signal=>{
      const result=await read<Card>(tenantId,id,signal);
      if(signal.aborted)return;
      if(!sane(result,id))throw new Error('The response does not match this vendor.');
      setCard(result);setDraft(result.profile??blank);
    });
  }
  function save(e:FormEvent){
    e.preventDefault();if(!card||!visible||!confirmed||busy)return;
    const id=selected,version=card.version;
    const profile={...draft};for(const [key] of fields)profile[key]=profile[key].trim();
    run(async signal=>{
      // A lost/mismatched save relies on the exact fresh read, never an automatic repeat.
      try{
        const result=await read<{vendorId:string;version:number;profile:Profile}>(tenantId,id,signal,{expectedVersion:version,profile});
        if(result.vendorId!==id||!same(result.profile,profile)||![version,version+1].includes(result.version))throw new Error('Save not confirmed.');
      }catch{/* Recover only the exact current card by read below. */}
      const result=await read<Card>(tenantId,id,signal);
      if(signal.aborted)return;
      if(!sane(result,id)||!same(result.profile,profile)||![version,version+1].includes(result.version))
        throw new Error('Could not confirm the exact contact card. Reopen and review before editing again.');
      setCard(result);setDraft(result.profile!);setConfirmed(false);setNotice('Vendor contact card saved.');
    });
  }
  function saveHold(command:{vendorId:string;body:Hold}){
    if(busy||!visible||command.vendorId!==selected)return;
    setPendingHold(command);
    run(async signal=>{
      const {vendorId,body}=command;
      const exact=(a:Availability|undefined)=>a?.vendorId===vendorId&&a.version===body.expectedVersion+1&&a.paused===body.paused&&a.reason===body.reason&&a.requestId===body.requestId;
      try{const saved=await read<Availability>(tenantId,vendorId,signal,body,'/routing-hold');if(!exact(saved))throw Error('Hold not confirmed.');}catch{/* Check exact current hold without a repeated write. */}
      const result=await read<Card>(tenantId,vendorId,signal);if(signal.aborted)return;
      if(!sane(result,vendorId)||!exact(result.availability))throw Error('Could not confirm exact routing hold. Check the original request before another change.');
      setPendingHold(null);setCard(result);setDraft(result.profile??blank);setNotice(body.paused?'New vendor routing paused. Existing assignments remain active.':'New work routing resumed. Existing vendor access unchanged.');onAvailabilityChanged?.();
    });
  }
  return <details style={{...cardStyle,minWidth:0,padding:space.md}}><summary>Vendor directory and workload</summary>
    <p>Private business contact cards help select an already-authorized vendor. They do not grant access, send notices, or book visits.</p>
    <PropertyVendorDirectoryIntake tenantId={tenantId} vendors={vendors}/>
    <label style={field}>Directory vendor<select value={visible?selected:''} disabled={busy||!!pendingHold} onChange={e=>open(e.currentTarget.value)}>
      <option value="">Select an authorized vendor</option>{vendors.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
    {busy&&<p role="status">Checking vendor directory.</p>}{notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}
    {visible&&!card&&!busy&&!pendingHold&&<button type="button" style={buttonStyles.secondary} onClick={()=>open(selected)}>Reopen contact card</button>}
    {pendingHold&&<><button type="button" disabled={busy} style={buttonStyles.secondary} onClick={()=>saveHold(pendingHold)}>Retry same routing availability change</button><button type="button" disabled={busy} style={buttonStyles.secondary} onClick={()=>{setPendingHold(null);setCard(null);setError('');}}>Discard local recovery and reopen current vendor card</button></>}
    {visible&&card?.availability&&!pendingHold&&<form style={{display:'grid',gap:space.sm,minWidth:0}} aria-label="Vendor new work routing availability" key={selected+':'+card.availability.version} onSubmit={event=>{
      event.preventDefault();const fields=new FormData(event.currentTarget),reason=String(fields.get('reason')??'').trim();
      if(!card.availability||fields.get('confirmed')!=='on'||reason.length<8||busy)return;
      saveHold({vendorId:selected,body:{expectedVersion:card.availability.version,paused:!card.availability.paused,reason,requestId:crypto.randomUUID(),confirmed:true}});
    }}>
      <h4>New work routing: {card.availability.paused?'Paused':'Available'}</h4>
      {card.availability.reason&&<p style={{overflowWrap:'anywhere'}}>Current private routing reason: {card.availability.reason}</p>}
      <p>Pause or resume new assignments only. Existing scoped work, proof, and vendor access are not changed. This sends no notice.</p>
      <label style={field}>Routing availability reason<textarea name="reason" minLength={8} maxLength={500} rows={2} required disabled={busy}/></label>
      <label><input type="checkbox" name="confirmed" required disabled={busy}/> I verified current operational availability and confirm this routing-only change.</label>
      <button type="submit" disabled={busy} style={buttonStyles.primary}>{card.availability.paused?'Resume new assignments':'Pause new assignments'}</button>
    </form>}
    {visible&&card&&!pendingHold&&<form style={{display:'grid',gap:space.sm,minWidth:0}} onSubmit={save}>
      <p style={{overflowWrap:'anywhere'}}>Open assignments: {card.counts.open} · Awaiting proof review: {card.counts.awaiting} · Accepted: {card.counts.accepted} (current active locations, nonrevoked only)</p>
      {fields.map(([key,label,max])=><label key={key} style={field}>{label}
        {key==='privateNote'?<textarea rows={3} maxLength={max} value={draft[key]} disabled={busy} onChange={e=>{setDraft({...draft,[key]:e.currentTarget.value});setConfirmed(false);}}/>:
          <input maxLength={max} required={key==='company'||key==='trades'} type={key==='email'?'email':'text'} value={draft[key]} disabled={busy} onChange={e=>{setDraft({...draft,[key]:e.currentTarget.value});setConfirmed(false);}}/>}
      </label>)}
      <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.currentTarget.checked)} disabled={busy}/> I verified these business contact details.</label>
      <button disabled={busy||!confirmed} style={buttonStyles.primary}>Save vendor contact card</button>
      <button type="button" disabled={busy||card.availability?.paused} style={buttonStyles.secondary} onClick={()=>onChoose(selected)}>Choose this vendor for an assignment</button>
    </form>}
  </details>;
}
