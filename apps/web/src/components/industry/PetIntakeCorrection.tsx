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
type Receipt={intakeId:string;intakeVersion:number;waiverId:string;waiverVersion:number;commandId:string;newIntakeId:string;receiptId:string;recordedAt:string;petCount:number;currentReplacementStatus:string;currentReplacementVersion:number};
export function PetIntakeCorrection({intake,waiver,current,ready,reload}:{intake:IndustryRecord;waiver:IndustryRecord;current:boolean;ready:boolean;reload:()=>void}){
 const tenantId=intake.tenantId,{user,loading,captureIdentity}=useAuth();
 const [busy,setBusy]=useState(false),[receipt,setReceipt]=useState<Receipt|null>(null),[message,setMessage]=useState('');
 const running=useRef<AbortController|null>(null),form=useRef<HTMLFormElement>(null);
 const scope=JSON.stringify([tenantId,user?.id,intake.id,intake.version,waiver.id,waiver.version]),latest=useRef(scope);latest.current=scope;
 const visible=!!user&&!loading&&getActiveTenantId()===tenantId;
 useEffect(()=>{
  function clear(){running.current?.abort();running.current=null;form.current?.reset();setBusy(false);setReceipt(null);setMessage('');}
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
 function check(raw:unknown,expected?:string){
  const p=raw as {tenantId:string;receipt:Receipt|null},r=p?.receipt;
  if(p?.tenantId!==tenantId||!r||r.intakeId!==intake.id||r.waiverId!==waiver.id||r.waiverVersion!==waiver.version||!uuid(r.commandId)||!uuid(r.newIntakeId)||!uuid(r.receiptId)||
    !Number.isSafeInteger(r.petCount)||r.petCount<1||r.petCount>12||!['pending','acknowledged','voided'].includes(r.currentReplacementStatus)||
    !Number.isFinite(Date.parse(r.recordedAt))||expected&&(r.commandId!==expected||r.intakeVersion!==intake.version))
   throw Error('Exact correction receipt could not be verified.');
  return r;
 }
 function correct(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(!ready||!current||intake.status!=='pending'||busy)return;
  const f=new FormData(event.currentTarget);if(!f.get('confirmed'))return;
  const commandId=crypto.randomUUID(),body={intakeId:intake.id,intakeVersion:intake.version,waiverId:waiver.id,waiverVersion:waiver.version,commandId,
   contactName:String(f.get('contactName')??'').trim(),contactPhone:String(f.get('contactPhone')??'').trim(),privateNote:String(f.get('privateNote')??'').trim(),confirmed:true};
  event.currentTarget.reset();setReceipt(null);
  void run(async(call,live)=>{let r:Receipt;
   try{r=check(await call('',body),commandId);}catch{if(!live())return;r=check(await call('/receipt?intakeId='+intake.id),commandId);}
   if(live()){setReceipt(r);setMessage('Exact corrected intake recorded. Fresh acknowledgement is still required.');}
  });
 }
 if(!visible||!(current&&intake.status==='pending'||intake.status==='voided'))return null;
 return <details aria-label="Correct exact pending intake" style={box}><summary>Correct pending intake contact details</summary>
  <p>Keep the same household, pet cohort, service and current waiver. Enter fresh contact details. The original record is kept and the corrected intake remains pending; no acknowledgement or authorization is carried forward.</p>
  {current&&intake.status==='pending'&&!receipt&&<form ref={form} aria-label="New contact details" style={{display:'grid',gap:8,minWidth:0}} onSubmit={correct}>
   <label>Corrected contact name<input name="contactName" required maxLength={100} autoComplete="off" disabled={busy} style={field}/></label>
   <label>Corrected contact phone<input name="contactPhone" type="tel" required minLength={7} maxLength={32} autoComplete="off" disabled={busy} style={field}/></label>
   <label>Fresh private intake note (optional)<textarea name="privateNote" maxLength={500} disabled={busy} style={field}/></label>
   <label><input type="checkbox" name="confirmed" required disabled={busy}/> Replace only this pending intake with these fresh details. Require a new acknowledgement.</label>
   <button type="submit" style={buttonStyles.primary} disabled={!ready||busy}>Save corrected pending intake</button>
  </form>}
  <button type="button" style={button} disabled={busy} onClick={()=>{setReceipt(null);void run(async(call,live)=>{
    const p=await call('/receipt?intakeId='+intake.id) as {receipt:Receipt|null};if(!p.receipt){if(live())setMessage('No contact correction receipt recorded for this intake.');return;}
    const r=check(p);if(live()){setReceipt(r);setMessage('Exact historical correction receipt reopened.');}
  });}}>Reopen intake correction receipt</button>
  {message&&<p role="status">{message}</p>}
  {receipt&&<section aria-label="Recorded intake correction" style={box}><strong>Corrected intake recorded</strong><p>{receipt.petCount} pets retained | Current {receipt.currentReplacementStatus}</p>
   <p>Receipt: <code>{receipt.receiptId}</code></p><p>Replacement intake: <code>{receipt.newIntakeId}</code></p>
   <button type="button" style={button} disabled={busy} onClick={reload}>Refresh native intake records</button>
  </section>}
 </details>;
}
