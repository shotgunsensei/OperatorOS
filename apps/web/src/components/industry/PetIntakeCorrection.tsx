'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';
const endpoint='/api/modules/pet-service-manager/industry-operations/intake-correction';
const box={...cardStyle,padding:10,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'} as const;
const field={width:'100%',minWidth:0,minHeight:44,boxSizing:'border-box',color:semantic.text,background:semantic.bg,border:'1px solid '+semantic.border,borderRadius:6,padding:8} as const;
const button={...buttonStyles.secondary,minHeight:44};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
type PetPin={id:string;version:number};
type Receipt={intakeId:string;intakeVersion:number;waiverId:string;waiverVersion:number;commandId:string;newIntakeId:string;receiptId:string;recordedAt:string;petCount:number;currentReplacementStatus:string;currentReplacementVersion:number;selectedPets?:PetPin[];previousPetCount?:number};
export function PetIntakeCorrection({intake,waiver,pets=[],current,ready,reload}:{intake:IndustryRecord;waiver:IndustryRecord;pets?:IndustryRecord[];current:boolean;ready:boolean;reload:()=>void}){
 const tenantId=intake.tenantId,{user,loading,captureIdentity}=useAuth();
 const [busy,setBusy]=useState(false),[receipt,setReceipt]=useState<Receipt|null>(null),[message,setMessage]=useState(''),[changePets,setChangePets]=useState(false),[selected,setSelected]=useState<string[]>([]),[unconfirmed,setUnconfirmed]=useState(false);
 const running=useRef<AbortController|null>(null),form=useRef<HTMLFormElement>(null);
 const eligible=pets.filter(p=>p.tenantId===tenantId&&p.status==='active'&&p.data.householdId===intake.data.householdId);
 const original=(()=>{try{const parsed=JSON.parse(String(intake.data.petIds));return Array.isArray(parsed)&&parsed.every(uuid)?parsed as string[]:[];}catch{return [];}})();
 const canChange=original.length>0&&original.length<12&&intake.data.supersedesIntakeId===undefined&&original.every(id=>eligible.some(p=>p.id===id))&&eligible.length>original.length;
 const scope=JSON.stringify([tenantId,user?.id,intake.id,intake.version,waiver.id,waiver.version,eligible.map(p=>p.id+':'+p.version).sort()]),latest=useRef(scope);latest.current=scope;
 const visible=!!user&&!loading&&getActiveTenantId()===tenantId;
 useEffect(()=>{
  function clear(){running.current?.abort();running.current=null;form.current?.reset();setBusy(false);setReceipt(null);setMessage('');setChangePets(false);setSelected([]);setUnconfirmed(false);}
  clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);
  return()=>{running.current?.abort();running.current=null;window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};
 },[scope]);
 async function run(work:(call:(path:string,body?:object)=>Promise<unknown>,live:()=>boolean)=>Promise<void>){
  if(!visible||!user||running.current||!navigator.onLine)return;
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&identity()&&latest.current===scope&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  running.current=ctl;setBusy(true);setMessage('');
  const call=async(path:string,body?:object)=>{
   if(!live())throw Error('Organization changed.');
   const res=await fetch(endpoint+path,{credentials:'same-origin',redirect:'error',cache:'no-store',method:body?'POST':'GET',signal:ctl.signal,
    headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
   const value=await res.json() as {error?:unknown};if(!live()||!res.ok||!res.headers.get('cache-control')?.includes('no-store'))throw Error(typeof value.error==='string'?value.error:'Exact intake correction unavailable.');return value;
  };
  try{await work(call,live);}catch(e){if(live())setMessage(e instanceof Error?e.message:'Intake correction unavailable.');}
  finally{if(running.current===ctl){running.current=null;setBusy(false);}}
 }
 function check(raw:unknown,expected?:string,exact?:PetPin[]){
  const p=raw as {tenantId:string;receipt:Receipt|null},r=p?.receipt;
  if(p?.tenantId!==tenantId||!r||r.intakeId!==intake.id||r.waiverId!==waiver.id||r.waiverVersion!==waiver.version||!uuid(r.commandId)||!uuid(r.newIntakeId)||!uuid(r.receiptId)||
    !Number.isSafeInteger(r.petCount)||r.petCount<1||r.petCount>12||!['pending','acknowledged','voided'].includes(r.currentReplacementStatus)||
    !Number.isFinite(Date.parse(r.recordedAt))||(r.selectedPets!==undefined&&(!Array.isArray(r.selectedPets)||r.selectedPets.length!==r.petCount||new Set(r.selectedPets.map(x=>x.id)).size!==r.petCount||r.selectedPets.some(x=>!uuid(x.id)||!Number.isSafeInteger(x.version)||x.version<1)||!Number.isSafeInteger(r.previousPetCount)))||exact&&(!r.selectedPets||r.selectedPets.length!==exact.length||exact.some(x=>!r.selectedPets!.some(y=>x.id===y.id&&x.version===y.version)))||expected&&(r.commandId!==expected||r.intakeVersion!==intake.version))
   throw Error('Exact correction receipt could not be verified.');
  return r;
 }
 function correct(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(!ready||!current||intake.status!=='pending'||busy||unconfirmed)return;
  const f=new FormData(event.currentTarget);if(!f.get('confirmed'))return;
  const pins=changePets?eligible.filter(p=>selected.includes(p.id)).map(p=>({id:p.id,version:p.version})):undefined;
  if(changePets&&(!canChange||!pins?.length||pins.length>12||pins.length!==selected.length||pins.length===original.length&&pins.every(x=>original.includes(x.id))))return;
  const commandId=crypto.randomUUID(),body={intakeId:intake.id,intakeVersion:intake.version,waiverId:waiver.id,waiverVersion:waiver.version,commandId,
   contactName:String(f.get('contactName')??'').trim(),contactPhone:String(f.get('contactPhone')??'').trim(),privateNote:String(f.get('privateNote')??'').trim(),...(pins?{pets:pins}:{}),confirmed:true};
  event.currentTarget.reset();setReceipt(null);setUnconfirmed(true);
  void run(async(call,live)=>{let r:Receipt;
   try{r=check(await call('',body),commandId,pins);}catch{if(!live())return;r=check(await call('/receipt?intakeId='+intake.id),commandId,pins);}
   if(live()){setReceipt(r);setUnconfirmed(false);setMessage('Exact corrected intake recorded. Fresh acknowledgement is still required.');}
  });
 }
 if(!visible||!(current&&intake.status==='pending'||intake.status==='voided'))return null;
 return <details aria-label="Correct exact pending intake" style={box}><summary>Correct pending intake contact details or add omitted pets</summary>
  <p>Keep the same household, service and current waiver. Enter fresh contact details; optionally add omitted existing pets without removing the original clearance requirement. The original record is kept and the corrected intake remains pending; no acknowledgement or authorization is carried forward.</p>
  {current&&intake.status==='pending'&&!receipt&&!unconfirmed&&<form ref={form} aria-label="New contact details" style={{display:'grid',gap:8,minWidth:0}} onSubmit={correct}>
   {canChange&&<><label><input type="checkbox" checked={changePets} disabled={busy} onChange={e=>{setChangePets(e.target.checked);setSelected(eligible.filter(p=>original.includes(p.id)).map(p=>p.id));}}/> Add omitted existing pets to this pending intake</label>
   {changePets&&<fieldset><legend>Expanded exact active pet cohort</legend>{eligible.map(p=><label key={p.id} style={{display:'block'}}><input type="checkbox" checked={selected.includes(p.id)} disabled={busy||original.includes(p.id)||!selected.includes(p.id)&&selected.length>=12} onChange={e=>setSelected(old=>e.target.checked?[...old,p.id]:old.filter(x=>x!==p.id))}/>{p.title} · {p.id.slice(-8)}</label>)}</fieldset>}</>}
   <label>Corrected contact name<input name="contactName" required maxLength={100} autoComplete="off" disabled={busy} style={field}/></label>
   <label>Corrected contact phone<input name="contactPhone" type="tel" required minLength={7} maxLength={32} autoComplete="off" disabled={busy} style={field}/></label>
   <label>Fresh private intake note (optional)<textarea name="privateNote" maxLength={500} disabled={busy} style={field}/></label>
   <label><input type="checkbox" name="confirmed" required disabled={busy}/> Replace only this pending intake with these fresh details and selected exact cohort. Require a new acknowledgement.</label>
   <button type="submit" style={buttonStyles.primary} disabled={!ready||busy||changePets&&(!selected.length||selected.length===original.length&&selected.every(x=>original.includes(x)))}>Save corrected pending intake</button>
  </form>}
  <button type="button" style={button} disabled={busy} onClick={()=>{setReceipt(null);void run(async(call,live)=>{
    const p=await call('/receipt?intakeId='+intake.id) as {receipt:Receipt|null};if(!p.receipt){if(live())setMessage('No correction receipt recorded for this intake. Refresh native records before another submission.');return;}
    const r=check(p);if(live()){setReceipt(r);setUnconfirmed(false);setMessage('Exact historical correction receipt reopened.');}
  });}}>Reopen intake correction receipt</button>
  {unconfirmed&&<button type="button" style={button} disabled={busy} onClick={reload}>Refresh current intake records before another submission</button>}
  {message&&<p role="status">{message}</p>}
  {receipt&&<section aria-label="Recorded intake correction" style={box}><strong>Corrected intake recorded</strong><p>{receipt.previousPetCount!==undefined?receipt.previousPetCount+' → '+receipt.petCount+' pets on new pending intake':receipt.petCount+' pets retained'} | Current {receipt.currentReplacementStatus}</p>
   <p>Receipt: <code>{receipt.receiptId}</code></p><p>Replacement intake: <code>{receipt.newIntakeId}</code></p>
   <button type="button" style={button} disabled={busy} onClick={reload}>Refresh native intake records</button>
  </section>}
 </details>;
}
