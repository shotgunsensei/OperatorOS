'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';

type Profile={company:string;trades:string;contact:string;phone:string;email:string;privateNote:string;sourceConfirmed:true};
type Card={vendorId:string;version:number;profile:Profile|null;counts:{open:number;awaiting:number;accepted:number}};
type Choice={id:string;name:string};
const root='/api/modules/hoa-property-management/vendor-work/directory/';
const blank:Profile={company:'',trades:'',contact:'',phone:'',email:'',privateNote:'',sourceConfirmed:true};
const fields=[['company','Company / business name',120],['trades','Trades / services',200],['contact','Business contact',160],['phone','Business phone',60],['email','Business email',160],['privateNote','Private routing notes',500]] as const;
const field={display:'grid',gap:4,minWidth:0} as const;
const same=(a:Profile|null,b:Profile)=>!!a&&Object.keys(b).every(key=>a[key as keyof Profile]===b[key as keyof Profile]);
async function read<T>(tenant:string,vendor:string,signal:AbortSignal,body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenant)throw new Error('Select the correct organization.');
  const res=await fetch(root+encodeURIComponent(vendor),{signal,cache:'no-store',credentials:'same-origin',redirect:'error',
    method:body?'PUT':'GET',headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  if(getActiveTenantId()!==tenant)throw new Error('Organization changed.');
  if(!res.ok)throw new Error(res.status===409?'The contact card changed. Reopen it before editing.':'Could not verify this vendor contact card.');
  return await res.json() as T;
}
function sane(card:Card,vendor:string){
  return card?.vendorId===vendor&&Number.isInteger(card.version)&&card.version>=0&&
    ['open','awaiting','accepted'].every(key=>Number.isInteger(card.counts?.[key as keyof Card['counts']]));
}
export default function PropertyVendorDirectory({tenantId,vendors,onChoose}:{tenantId:string;vendors:Choice[];onChoose:(id:string)=>void}){
  const [selected,setSelected]=useState('');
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
    setSelected(id);setCard(null);setDraft(blank);setConfirmed(false);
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
  return <details style={{...cardStyle,minWidth:0,padding:space.md}}><summary>Vendor directory and workload</summary>
    <p>Private business contact cards help select an already-authorized vendor. They do not grant access, send notices, or book visits.</p>
    <label style={field}>Directory vendor<select value={visible?selected:''} disabled={busy} onChange={e=>open(e.currentTarget.value)}>
      <option value="">Select an authorized vendor</option>{vendors.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
    {busy&&<p role="status">Checking vendor directory.</p>}{notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}
    {visible&&!card&&!busy&&<button type="button" style={buttonStyles.secondary} onClick={()=>open(selected)}>Reopen contact card</button>}
    {visible&&card&&<form style={{display:'grid',gap:space.sm,minWidth:0}} onSubmit={save}>
      <p style={{overflowWrap:'anywhere'}}>Open assignments: {card.counts.open} · Awaiting proof review: {card.counts.awaiting} · Accepted: {card.counts.accepted} (current active locations, nonrevoked only)</p>
      {fields.map(([key,label,max])=><label key={key} style={field}>{label}
        {key==='privateNote'?<textarea rows={3} maxLength={max} value={draft[key]} disabled={busy} onChange={e=>{setDraft({...draft,[key]:e.currentTarget.value});setConfirmed(false);}}/>:
          <input maxLength={max} required={key==='company'||key==='trades'} type={key==='email'?'email':'text'} value={draft[key]} disabled={busy} onChange={e=>{setDraft({...draft,[key]:e.currentTarget.value});setConfirmed(false);}}/>}
      </label>)}
      <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.currentTarget.checked)} disabled={busy}/> I verified these business contact details.</label>
      <button disabled={busy||!confirmed} style={buttonStyles.primary}>Save vendor contact card</button>
      <button type="button" disabled={busy} style={buttonStyles.secondary} onClick={()=>onChoose(selected)}>Choose this vendor for an assignment</button>
    </form>}
  </details>;
}
