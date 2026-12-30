'use client';
import {useEffect,useRef,useState} from 'react';
import {foodRegisterApi as api,getActiveTenantId} from '@/lib/auth';
import {pickupCodePattern} from './food-pickup-handoff';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
type Entry={receiptId:string;orderId:string;paidAt:string;ready:boolean};
type Marker={tenant:string;station:string;receiptId:string};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
export default function FoodTruckPickupAdmissionRecovery({tenant,station,disabled,onAdmitted}:{tenant:string;station:string;disabled:boolean;onAdmitted:()=>void}){
 const [rows,setRows]=useState<Entry[]|null>(null),[truncated,setTruncated]=useState(false),[selected,setSelected]=useState<Entry|null>(null),[pending,setPending]=useState<Marker|null>(null),[code,setCode]=useState(''),[busy,setBusy]=useState(false),[blocked,setBlocked]=useState(false),[notice,setNotice]=useState('');
 const storage='food-paid-pickup-admission-v1:'+tenant+':'+station,work=useRef<AbortController|null>(null),details=useRef<HTMLDetailsElement>(null);
 const current=()=>!disabled&&getActiveTenantId()===tenant&&navigator.onLine&&!document.hidden;
 function read():Marker|null{
  const raw=sessionStorage.getItem(storage);if(raw===null)return null;const m=JSON.parse(raw) as Marker;
  if(!m||m.tenant!==tenant||m.station!==station||!uuid(m.receiptId))throw Error('Wrong pickup marker');return m;
 }
 useEffect(()=>{try{const m=read();if(m){setPending(m);if(details.current)details.current.open=true;}}catch{setBlocked(true);}return()=>{work.current?.abort();};},[storage]);
 useEffect(()=>{if(!code)return;const t=setTimeout(()=>setCode(''),20000);return()=>clearTimeout(t);},[code]);
 useEffect(()=>{const stop=()=>{if(document.hidden||!navigator.onLine){work.current?.abort();work.current=null;setBusy(false);setRows(null);setSelected(null);setCode('');setNotice('Refresh the exact receipt when online.');}};window.addEventListener('offline',stop);document.addEventListener('visibilitychange',stop);return()=>{window.removeEventListener('offline',stop);document.removeEventListener('visibilitychange',stop);};},[]);
 async function run(fn:(signal:AbortSignal)=>Promise<void>){
  if(work.current||blocked||!current())return;const controller=new AbortController();work.current=controller;setBusy(true);setNotice('');
  try{await fn(controller.signal);}catch(e){if(!controller.signal.aborted)setNotice(e instanceof Error?e.message:'Could not verify the current pickup.');}
  finally{if(work.current===controller){work.current=null;setBusy(false);}}
 }
 async function load(signal:AbortSignal){
  setRows(null);setSelected(null);
  const r=await api.unadmittedPaidPickups(tenant,station,signal);
  if(signal.aborted||!current())return;
  if(r.stationId!==station||typeof r.truncated!=='boolean'||!Array.isArray(r.entries)||r.entries.length>30||new Set(r.entries.map(x=>x.receiptId)).size!==r.entries.length||
    !r.entries.every(x=>uuid(x.receiptId)&&uuid(x.orderId)&&Number.isFinite(Date.parse(x.paidAt))&&typeof x.ready==='boolean'))throw Error('Unverified paid pickup list');
  setRows(r.entries);setTruncated(r.truncated);
 }
 async function admit(signal:AbortSignal,m:Marker){
  if(JSON.stringify(read())!==JSON.stringify(m))throw Error('The original admission reference changed.');
  const r=await api.admitCurrentPickup(tenant,station,m.receiptId,signal);
  if(signal.aborted||!current())return;
  if(!pickupCodePattern.test(r.code)||JSON.stringify(read())!==JSON.stringify(m))throw Error('Could not confirm original pickup code.');
  setCode(r.code);setNotice('Original current pickup code verified. Do not take cash again.');onAdmitted();
 }
 function start(){
  if(!selected||pending||busy||blocked||!current())return;
  const m={tenant,station,receiptId:selected.receiptId};
  try{if(read())throw Error();sessionStorage.setItem(storage,JSON.stringify(m));if(JSON.stringify(read())!==JSON.stringify(m))throw Error();setPending(m);setRows(null);setSelected(null);setCode('');}
  catch{setBlocked(true);return;}void run(signal=>admit(signal,m));
 }
 function done(){
  if(!pending||!code||busy||!current())return;
  try{if(JSON.stringify(read())!==JSON.stringify(pending))throw Error();sessionStorage.removeItem(storage);setCode('');setPending(null);setNotice('Original admission reference closed in this tab. No customer handoff recorded.');}
  catch{setBlocked(true);}
 }
 return <details ref={details}><summary>Find paid pickups missing a code</summary><section aria-label="Find paid pickups missing a code" style={{...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <p>Find eligible original paid pickup receipts at this register that never received an anonymous code. Verify the receipt before allocating a code. This does not charge, change kitchen readiness or collect an order.</p>
  {blocked&&<p role="alert">Original admission storage unavailable. Do not repeat an uncertain admission; ask a manager to check the original receipt.</p>}
  {notice&&<p role="status">{notice}</p>}
  {pending?<><p>Original receipt {pending.receiptId}</p>
   {code?<><strong>Customer pickup code {code}</strong><p>Give the customer the verified code. This does not record collection.</p><button type="button" style={button} disabled={disabled||busy||blocked} onClick={done}>Done with original code</button></>:<p>Original admission not confirmed. Retry only this exact paid receipt; do not take cash again.</p>}
   <button type="button" style={button} disabled={disabled||busy||blocked} onClick={()=>void run(signal=>admit(signal,pending))}>Check original paid pickup code</button>
  </>:<><button type="button" style={button} disabled={disabled||busy||blocked} onClick={()=>void run(load)}>Find eligible paid pickups</button>
   {rows&&<>{truncated&&<p>First 30 eligible receipts shown. Refresh after resolving these.</p>}{!rows.length&&<p>No eligible paid pickups without codes at this station.</p>}
    {rows.map(r=><article key={r.receiptId} style={{...cardStyle,padding:8}}><strong>Order {r.orderId.slice(-6).toUpperCase()} · {r.ready?'Prep ready when checked':'Preparing when checked'}</strong><p>Paid {new Date(r.paidAt).toLocaleString()} · original receipt {r.receiptId}</p><button type="button" style={button} disabled={disabled||busy||blocked} onClick={()=>setSelected(r)}>Review pickup {r.orderId.slice(-6).toUpperCase()}</button></article>)}</>}
   {selected&&<section aria-label="Review missing pickup code"><p>Original paid receipt {selected.receiptId}. Verify this receipt before requesting its anonymous code.</p><button type="button" style={button} disabled={disabled||busy||blocked} onClick={start}>Add exact paid pickup</button><button type="button" style={button} onClick={()=>setSelected(null)}>Cancel pickup review</button></section>}
  </>}
 </section></details>;
}
