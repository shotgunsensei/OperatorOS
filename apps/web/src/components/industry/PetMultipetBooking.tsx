'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId,type IndustryRecord} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
const endpoint='/api/modules/pet-service-manager/industry-operations/household-booking';
const panel={...cardStyle,padding:'clamp(10px,3vw,16px)',display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'} as const;
const field={width:'100%',minHeight:44,boxSizing:'border-box'} as const,button={...buttonStyles.secondary,minHeight:44};
type Pin={householdId:string;petIds:string[];qualificationId:string;roomId:string;date:string;startTime:string;duration:number;timeZone:string;serviceType:string};
type Slot={petId:string;petLabel:string;startTime:string;startsAtUtc:string};
type View=Pin&{tenantId:string;reviewDigest:string;workerLabel:string;roomLabel:string;turnaround:number;visits:Slot[]};
type Receipt=Pin&{receiptId:string;commandId:string;reviewDigest:string;visits:{visitId:string;petId:string;startTime:string;startsAtUtc:string;currentStatus:string;currentDate:string;currentTime:string;currentVersion:number}[]};
const uuid=(x:unknown)=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x);
const exact=(a:Pin,b:Pin)=>['householdId','qualificationId','roomId','date','startTime','duration','timeZone','serviceType'].every(k=>a[k as keyof Pin]===b[k as keyof Pin])&&JSON.stringify(a.petIds)===JSON.stringify(b.petIds);
const clock=(t:string)=>/^([01]\d|2[0-3]):[0-5]\d$/.test(t);
export function PetMultipetBooking({tenantId,records,ready,defaultDay,reload}:{tenantId:string;records:IndustryRecord[];ready:boolean;defaultDay:string;reload:()=>void}){
 const {user,loading,captureIdentity}=useAuth(),scope=JSON.stringify([tenantId,user?.id]),latest=useRef(scope);latest.current=scope;
 const [home,setHome]=useState(''),[pets,setPets]=useState<string[]>([]),[worker,setWorker]=useState(''),[room,setRoom]=useState(''),[date,setDate]=useState(defaultDay),[start,setStart]=useState('09:00'),[duration,setDuration]=useState('30'),[zone,setZone]=useState(''),[service,setService]=useState('walking');
 const [saved,setSaved]=useState<{v:View;valid:()=>boolean;expires:number}|null>(null),[receipt,setReceipt]=useState<{v:Receipt;valid:()=>boolean;expires:number}|null>(null),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const active=useRef<AbortController|null>(null),intent=useRef<(Pin&{commandId:string;reviewDigest:string;slots:Slot[]})|null>(null);
 const visible=!!user&&!loading&&getActiveTenantId()===tenantId,current=visible&&saved?.valid()&&saved.expires>Date.now()?saved.v:null,result=visible&&receipt?.valid()&&receipt.expires>Date.now()?receipt.v:null;
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;intent.current=null;setSaved(null);setReceipt(null);setConfirmed(false);setBusy(false);setMessage('');setPets([]);setHome('');setWorker('');setRoom('');};
  clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);
  const t=window.setInterval(()=>{setSaved(old=>old&&old.expires>Date.now()?old:null);setReceipt(old=>old&&old.expires>Date.now()?old:null);},1000);
  return()=>{active.current?.abort();window.clearInterval(t);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 const homes=records.filter(r=>r.kind==='household'&&r.status==='active'&&r.tenantId===tenantId),profiles=records.filter(r=>r.kind==='pet_profile'&&r.status==='active'&&r.tenantId===tenantId&&r.data.householdId===home);
 const workers=records.filter(r=>r.kind==='worker_qualification'&&r.status==='qualified'&&r.tenantId===tenantId),rooms=records.filter(r=>r.kind==='pet_room'&&r.status==='available'&&r.tenantId===tenantId);
 const reset=()=>{setSaved(null);setConfirmed(false);setMessage('');};
 async function run(fn:(call:(path:string,body?:object)=>Promise<unknown>,live:()=>boolean)=>Promise<void>){
  if(!visible||!user||!ready||active.current||!navigator.onLine)return;
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&latest.current===scope&&identity()&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  active.current=ctl;setBusy(true);setSaved(null);setReceipt(null);setConfirmed(false);setMessage('');
  const call=async(path:string,body?:object)=>{if(!live())throw Error('Account changed.');const r=await fetch(endpoint+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});const v=await r.json() as {error?:unknown};
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error(typeof v.error==='string'&&v.error.length<300?v.error:'Household booking unavailable.');return v;};
  try{await fn(call,live);}catch(e){if(live())setMessage(e instanceof Error?e.message:'Household booking unavailable.');}finally{if(active.current===ctl){active.current=null;setBusy(false);}}
 }
 function preview(e:FormEvent){e.preventDefault();if(intent.current||pets.length<2||pets.length>6||!homes.some(r=>r.id===home)||!workers.some(r=>r.id===worker)||!rooms.some(r=>r.id===room)||pets.some(id=>!profiles.some(r=>r.id===id)))return;
  const p:Pin={householdId:home,petIds:pets,qualificationId:worker,roomId:room,date,startTime:start,duration:Number(duration),timeZone:zone.trim(),serviceType:service};
  void run(async(call,live)=>{const v=await call('/preview',p) as View;
   if(!v||v.tenantId!==tenantId||!exact(p,v)||!(/^[a-f0-9]{64}$/.test(v.reviewDigest))||!Array.isArray(v.visits)||v.visits.length!==p.petIds.length||
    !Number.isInteger(v.turnaround)||v.turnaround<0||v.turnaround>60||typeof v.workerLabel!=='string'||typeof v.roomLabel!=='string'||v.visits.some((x,i)=>x.petId!==p.petIds[i]||typeof x.petLabel!=='string'||!clock(x.startTime)||!Number.isFinite(Date.parse(x.startsAtUtc))))throw Error('The reviewed schedule does not match this household.');
   if(live())setSaved({v,valid:live,expires:Date.now()+120000});});
 }
 function submit(){if(!current||!confirmed||intent.current)return;const {tenantId:_,workerLabel,roomLabel,turnaround,visits,...p}=current;void _;void workerLabel;void roomLabel;void turnaround;
  intent.current={...p,commandId:crypto.randomUUID(),slots:visits};void recover(true);}
 async function recover(write=false){const p=intent.current;if(!p)return;const {slots,...command}=p;
  await run(async(call,live)=>{if(write){try{await call('',{...command,confirmed:true});}catch{/* Read exact original command only. */}}
   const v=await call('/receipt?commandId='+p.commandId) as {tenantId:string;receipt:Receipt|null},r=v.receipt;
   if(v.tenantId===tenantId&&r===null){if(live()){intent.current=null;setMessage('No exact booking receipt found. Review the current schedule before another booking.');}return;}
   if(v.tenantId!==tenantId||!r||!exact(p,r)||!uuid(r.receiptId)||r.commandId!==p.commandId||r.reviewDigest!==p.reviewDigest||!Array.isArray(r.visits)||r.visits.length!==slots.length||
    new Set(r.visits.map(x=>x.visitId)).size!==slots.length||r.visits.some((x,i)=>!uuid(x.visitId)||x.petId!==slots[i].petId||x.startTime!==slots[i].startTime||x.startsAtUtc!==slots[i].startsAtUtc||!clock(x.currentTime)||!Number.isInteger(x.currentVersion)||x.currentVersion<1))throw Error('Exact household booking unconfirmed; recover the original receipt.');
   if(live()){setReceipt({v:r,valid:live,expires:Date.now()+120000});intent.current=null;setMessage(r.visits.length+' separate native visits booked. No payments, credits or messages changed.');reload();}
  });
 }
 if(!visible)return null;
 return <details aria-label="Book several pets in one household" style={panel}><summary>Book several pets in one household</summary>
  <p>Select 2–6 pets in the desired order. Separate visits use one qualified worker and managed room consecutively, including room turnaround. No package credits are issued or reserved.</p>
  <form style={panel} onSubmit={preview}><fieldset disabled={busy||!!intent.current} style={{display:'grid',gap:8,minWidth:0,border:0,padding:0}}>
   <label>Household<select aria-label="Household" required value={home} style={field} onChange={e=>{setHome(e.target.value);setPets([]);reset();}}><option value="">Choose household</option>{homes.map(x=><option key={x.id} value={x.id}>{x.title}</option>)}</select></label>
   <div role="group" aria-label="Pets in visit order">{profiles.map(x=><label key={x.id} style={{display:'block',minHeight:44}}><input type="checkbox" checked={pets.includes(x.id)} disabled={pets.length>=6&&!pets.includes(x.id)} onChange={()=>{setPets(old=>old.includes(x.id)?old.filter(v=>v!==x.id):[...old,x.id]);reset();}}/>{x.title}{pets.includes(x.id)?' — visit '+(pets.indexOf(x.id)+1):''}</label>)}</div>
   <label>Qualified worker<select aria-label="Qualified worker" required style={field} value={worker} onChange={e=>{setWorker(e.target.value);reset();}}><option value="">Choose worker</option>{workers.map(x=><option key={x.id} value={x.id}>{x.title}</option>)}</select></label>
   <label>Managed room<select aria-label="Managed room" required style={field} value={room} onChange={e=>{setRoom(e.target.value);reset();}}><option value="">Choose room</option>{rooms.map(x=><option key={x.id} value={x.id}>{x.title}</option>)}</select></label>
   <label>Service<select aria-label="Service" style={field} value={service} onChange={e=>{setService(e.target.value);reset();}}><option value="walking">Dog walk</option><option value="training">Private training</option><option value="in_home">In-home care</option></select></label>
   <label>Visit date<input required type="date" style={field} value={date} onChange={e=>{setDate(e.target.value);reset();}}/></label>
   <label>First local start<input required type="time" style={field} value={start} onChange={e=>{setStart(e.target.value);reset();}}/></label>
   <label>Minutes per pet<input required type="number" min={5} max={180} style={field} value={duration} onChange={e=>{setDuration(e.target.value);reset();}}/></label>
   <label>Appointment calendar time zone<input required style={field} value={zone} placeholder="America/New_York" onChange={e=>{setZone(e.target.value);reset();}}/></label><button type="button" style={button} onClick={()=>{setZone(Intl.DateTimeFormat().resolvedOptions().timeZone);reset();}}>Use this device's time zone</button>
   <button type="submit" style={button} disabled={!ready||pets.length<2}>Review consecutive pet appointments</button>
  </fieldset></form>
  {current&&<section aria-label="Reviewed household sequence" style={panel}><p>{current.date} · {current.workerLabel} · {current.roomLabel} · {current.turnaround} min turnaround</p>{current.visits.map(x=><p key={x.petId}>{x.petLabel}: {x.startTime} local, {current.duration} min</p>)}
   <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>Confirm these exact individual uncredited appointments.</label><button type="button" style={button} disabled={!confirmed||busy||!ready} onClick={submit}>Book all selected pets</button></section>}
  {result&&<section aria-label="Recorded household booking" style={panel}><p>Receipt {result.receiptId}; {result.visits.length} bookings.</p>{result.visits.map(x=><p key={x.visitId}>Visit ending {x.visitId.slice(-8)} · recorded {x.startTime} · current {x.currentDate} {x.currentTime} ({x.currentStatus})</p>)}</section>}
  {intent.current&&!busy&&<button style={button} disabled={!ready} type="button" onClick={()=>void recover()}>Recover original household booking receipt</button>}{message&&<p role="status">{message}</p>}
 </details>;
}
