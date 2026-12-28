'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId,type IndustryRecord} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
const endpoint='/api/modules/pet-service-manager/industry-operations/prospect-intake';
const panel={...cardStyle,padding:10,minWidth:0,display:'grid',gap:8,overflowWrap:'anywhere'} as const;
const field={width:'100%',minHeight:44,boxSizing:'border-box'} as const,button={...buttonStyles.secondary,minHeight:44};
type Pet={name:string;species:string};type Pin={waiverId:string;waiverVersion:number;householdName:string;existingHousehold?:{id:string;version:number};pets:Pet[];service:string;contactName:string;contactPhone:string;privateNote:string};
type View=Omit<Pin,'contactName'|'contactPhone'|'privateNote'>&{tenantId:string;waiverRevision:number;waiverTerms:string;state:'pending';reviewDigest:string};
type Receipt={receiptId:string;commandId:string;reviewDigest:string;waiverId:string;waiverVersion:number;householdId:string;householdName:string;intakeId:string;currentIntakeStatus:string;currentIntakeVersion:number;service:string;pets:{petId:string;currentName:string;currentSpecies:string;currentVersion:number}[]};
const uuid=(x:unknown)=>typeof x==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x);
const get=(f:FormData,k:string)=>String(f.get(k)??'').trim();
export function PetProspectIntake({waiver,households=[],ready,reload,onOpen}:{waiver:IndustryRecord;households?:IndustryRecord[];ready:boolean;reload:()=>void;onOpen:(id:string)=>void}){
 const tenantId=waiver.tenantId,{user,captureIdentity}=useAuth(),scope=JSON.stringify([tenantId,user?.id,waiver.id,waiver.version]),latest=useRef(scope);latest.current=scope;
 const [existing,setExisting]=useState(''),[count,setCount]=useState(2),[saved,setSaved]=useState<{v:View;p:Pin;live:()=>boolean;expires:number}|null>(null),[receipt,setReceipt]=useState<{v:Receipt;live:()=>boolean;expires:number}|null>(null),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const form=useRef<HTMLFormElement|null>(null),active=useRef<AbortController|null>(null),intent=useRef<{p:Pin;commandId:string;reviewDigest:string}|null>(null);
 const visible=!!user&&getActiveTenantId()===tenantId&&waiver.status==='published',current=visible&&saved?.live()&&saved.expires>Date.now()?saved:null,result=visible&&receipt?.live()&&receipt.expires>Date.now()?receipt.v:null;
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;intent.current=null;setSaved(null);setReceipt(null);setBusy(false);setMessage('');setConfirmed(false);setExisting('');form.current?.reset();};
  clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);
  const t=window.setInterval(()=>{setSaved(old=>old&&old.expires>Date.now()?old:null);setReceipt(old=>old&&old.expires>Date.now()?old:null);},1000);
  return()=>{active.current?.abort();window.clearInterval(t);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 async function run(fn:(call:(path:string,body?:object)=>Promise<unknown>,live:()=>boolean)=>Promise<void>){
  if(!visible||!user||!ready||active.current||!navigator.onLine)return;
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&latest.current===scope&&identity()&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  active.current=ctl;setBusy(true);setSaved(null);setReceipt(null);setConfirmed(false);setMessage('');
  const call=async(path:string,body?:object)=>{if(!live())throw Error('Account changed.');const r=await fetch(endpoint+path,{method:body?'POST':'GET',credentials:'same-origin',redirect:'error',cache:'no-store',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});const v=await r.json() as {error?:unknown};
   if(!r.ok||!live()||!r.headers.get('cache-control')?.includes('no-store'))throw Error(typeof v.error==='string'&&v.error.length<=300?v.error:'Prospect intake unavailable.');return v;};
  try{await fn(call,live);}catch(e){if(live())setMessage(e instanceof Error?e.message:'Prospect intake unavailable.');}finally{if(active.current===ctl){active.current=null;setBusy(false);}}
 }
 function preview(e:FormEvent<HTMLFormElement>){e.preventDefault();if(intent.current)return;const f=new FormData(e.currentTarget),h=households.find(x=>x.id+':'+x.version===existing&&x.status==='active'&&x.tenantId===tenantId);if(existing&&!h)return;const p:Pin={waiverId:waiver.id,waiverVersion:waiver.version,householdName:h?.title??get(f,'household'),...(h?{existingHousehold:{id:h.id,version:h.version}}:{}),pets:Array.from({length:count},(_,i)=>({name:get(f,'pet'+i),species:get(f,'species'+i)})),service:get(f,'service'),contactName:get(f,'contactName'),contactPhone:get(f,'contactPhone'),privateNote:get(f,'privateNote')};
  void run(async(call,live)=>{const v=await call('/preview',p) as View;
   if(!v||v.tenantId!==tenantId||v.waiverId!==p.waiverId||v.waiverVersion!==p.waiverVersion||v.waiverRevision!==waiver.data.revision||v.waiverTerms!==waiver.data.terms||v.householdName!==p.householdName||JSON.stringify(v.existingHousehold)!==JSON.stringify(p.existingHousehold)||v.service!==p.service||v.state!=='pending'||JSON.stringify(v.pets)!==JSON.stringify(p.pets)||!(/^[a-f0-9]{64}$/.test(v.reviewDigest)))throw Error('The reviewed household or published terms changed.');
   if(live())setSaved({v,p,live,expires:Date.now()+120000});});
 }
 function submit(){if(!current||!confirmed||intent.current)return;intent.current={p:current.p,reviewDigest:current.v.reviewDigest,commandId:crypto.randomUUID()};void recover(true);}
 async function recover(write=false){const p=intent.current;if(!p)return;
  await run(async(call,live)=>{if(write){try{await call('',{...p.p,reviewDigest:p.reviewDigest,commandId:p.commandId,confirmed:true});}catch{/* Recover only original exact command. */}}
   const v=await call('/receipt?commandId='+p.commandId) as {tenantId:string;receipt:Receipt|null},r=v.receipt;
   if(v.tenantId===tenantId&&r===null){if(live()){intent.current=null;setMessage('No exact intake receipt found. Review the current records before another attempt.');}return;}
   if(v.tenantId!==tenantId||!r||!uuid(r.receiptId)||r.commandId!==p.commandId||r.reviewDigest!==p.reviewDigest||r.waiverId!==p.p.waiverId||r.waiverVersion!==p.p.waiverVersion||r.service!==p.p.service||!uuid(r.householdId)||p.p.existingHousehold&&r.householdId!==p.p.existingHousehold.id||!uuid(r.intakeId)||!['pending','acknowledged','voided'].includes(r.currentIntakeStatus)||!Array.isArray(r.pets)||r.pets.length!==p.p.pets.length||
    new Set(r.pets.map(x=>x.petId)).size!==r.pets.length||r.pets.some((x,i)=>!uuid(x.petId)||!Number.isInteger(x.currentVersion)||x.currentVersion<1||x.currentVersion===1&&(x.currentName!==p.p.pets[i].name||x.currentSpecies!==p.p.pets[i].species)))throw Error('Exact intake not confirmed. Recover the original receipt.');
   if(live()){setReceipt({v:r,live,expires:Date.now()+120000});intent.current=null;form.current?.reset();setMessage((p.p.existingHousehold?'Existing household: ':'New household and ')+r.pets.length+' pets saved with pending intake. No acknowledgement, booking, clearance or account grant created.');reload();}
  });
 }
 function reset(){setSaved(null);setConfirmed(false);}
 if(!visible)return null;
 return <details aria-label="New client multi-pet intake" style={panel}><summary>New client multi-pet intake</summary><p>Create a new household or add new pets to an existing active household with pending intake under current waiver edition {waiver.data.revision}. If the household or contact already exists, use its existing intake. No account or cleared service is created.</p>
  <form ref={form} style={panel} onSubmit={preview} onChange={reset}><fieldset disabled={busy||!!intent.current} style={{display:'grid',gap:8,padding:0,border:0,minWidth:0}}>
   {households.some(h=>h.tenantId===tenantId&&h.status==='active')&&<label>Household for new pets<select style={field} value={existing} onChange={e=>{setExisting(e.target.value);reset();}}><option value="">Create new household</option>{households.filter(h=>h.tenantId===tenantId&&h.status==='active').map(h=><option key={h.id} value={h.id+':'+h.version}>{h.title}</option>)}</select></label>}
   {!existing&&<label>New household name<input name="household" maxLength={100} required style={field}/></label>}
   <label>Number of pets<select value={count} style={field} onChange={e=>{setCount(Number(e.target.value));reset();}}>{Array.from({length:6},(_,i)=><option key={i} value={i+1}>{i+1}</option>)}</select></label>
   {Array.from({length:count},(_,i)=><div key={i} style={panel}><label>Pet {i+1} name<input name={'pet'+i} required maxLength={100} style={field}/></label><label>Pet {i+1} species<select name={'species'+i} style={field}><option>Dog</option><option>Cat</option><option>Other</option></select></label></div>)}
   <label>New client intake service<select name="service" style={field}><option value="training">Private training</option><option value="classes">Group classes</option><option value="in_home">In-home visits</option></select></label>
   <label>New client emergency contact name<input name="contactName" required maxLength={100} style={field}/></label><label>New client emergency contact phone<input name="contactPhone" type="tel" required maxLength={32} style={field}/></label><label>New client private intake note<textarea name="privateNote" maxLength={500} style={field}/></label>
   <button type="submit" disabled={!ready} style={button}>Review new household intake</button>
  </fieldset></form>
  {current&&<section aria-label="Reviewed new household intake" style={panel}><p>{current.v.existingHousehold?'Add only these new pets; existing household, pets and waiver records remain unchanged.':'Create a new household.'}</p><strong>{current.v.householdName} · {current.v.service}</strong>{current.v.pets.map((x,i)=><p key={i}>{x.name} · {x.species}</p>)}
   <details><summary>Exact current waiver edition {current.v.waiverRevision}</summary><p style={{whiteSpace:'pre-wrap'}}>{current.v.waiverTerms}</p></details><p>Contact details will be kept only in the private native intake. Pet clearance remains pending.</p>
   <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> Confirm creating these exact native records with pending intake.</label><button type="button" style={button} disabled={!ready||busy||!confirmed} onClick={submit}>{current.p.existingHousehold?'Add pets and pending intake':'Create household and pending intake'}</button></section>}
  {result&&<section aria-label="Recorded new household intake" style={panel}><p>Receipt {result.receiptId}; {result.pets.length} pets. Intake current state: {result.currentIntakeStatus}.</p><button type="button" style={button} onClick={()=>onOpen(result.householdId)}>Open household intake</button></section>}
  {intent.current&&!busy&&<button type="button" style={button} disabled={!ready} onClick={()=>void recover()}>Recover original prospect intake receipt</button>}{message&&<p role="status">{message}</p>}
 </details>;
}
