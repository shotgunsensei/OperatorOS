'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';
type Option={roomId:string;roomVersion:number;room:string;zone:string;campus:string;available:boolean;reason:string|null;window:{date:string;setupStart:string;resetDate:string;resetEnd:string}|null};
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
export default function ChurchRoomOptions({tenantId,service,rooms,setupMinutes,resetMinutes,disabled,onChoose}:{tenantId:string;service:IndustryRecord;rooms:IndustryRecord[];setupMinutes:number;resetMinutes:number;disabled:boolean;onChoose:(r:IndustryRecord)=>void}){
 const {user,captureIdentity}=useAuth(),[ids,setIds]=useState<string[]>([]),[options,setOptions]=useState<Option[]>([]),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
 const selected=rooms.filter(r=>ids.includes(r.id));
 const snapshot=JSON.stringify([tenantId,user?.id,service.id,service.version,setupMinutes,resetMinutes,selected.map(r=>[r.id,r.version])]);
 const currentScope=useRef(snapshot);currentScope.current=snapshot;
 const active=useRef<AbortController|null>(null),[checked,setChecked]=useState('');
 const currentOptions=checked===snapshot?options:[];
 const clear=()=>{active.current?.abort();active.current=null;setChecked('');setOptions([]);setBusy(false);setNotice('');};
 useEffect(()=>{const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);return()=>{active.current?.abort();window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};},[]);
 async function compare(){
  if(disabled||!user||active.current||!navigator.onLine||getActiveTenantId()!==tenantId||document.visibilityState!=='visible'||selected.length!==ids.length||!selected.length||selected.length>8||![setupMinutes,resetMinutes].every(v=>Number.isInteger(v)&&v>=0&&v<=120))return;
  clear();const c=new AbortController(),identity=captureIdentity(user);active.current=c;setBusy(true);
  const current=()=>identity()&&!c.signal.aborted&&currentScope.current===snapshot&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  const body={serviceId:service.id,serviceVersion:service.version,setupMinutes,resetMinutes,rooms:selected.map(r=>({roomId:r.id,roomVersion:r.version}))};
  try{const res=await fetch('/api/modules/church-ops/industry-operations/room-reconciliation/options',{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId},body:JSON.stringify(body)});
   const v=await res.json();if(!current())return;
   if(!res.ok)throw Error(typeof v?.error==='string'?v.error:'Room availability could not be checked.');
   if(!res.headers.get('cache-control')?.includes('no-store')||v.tenantId!==tenantId||v.serviceId!==service.id||v.serviceVersion!==service.version||v.setupMinutes!==setupMinutes||v.resetMinutes!==resetMinutes||!Array.isArray(v.options)||v.options.length!==selected.length||new Set(v.options.map((o:Option)=>o.roomId)).size!==selected.length||!v.options.every((o:Option)=>selected.some(r=>r.id===o.roomId&&r.version===o.roomVersion&&r.title===o.room)&&typeof o.available==='boolean'&&(!o.available||o.reason===null&&o.window)))throw Error('The compared options did not match the current selected rooms.');
   setOptions(v.options);setChecked(snapshot);setNotice('These are reviewed options, not reservations. Choose a candidate, then review the actual room request.');
  }catch(e){if(current())setNotice(e instanceof Error?e.message:'Could not verify the current room options.');}
  finally{if(active.current===c){active.current=null;setBusy(false);}}
 }
 return <details style={{...cardStyle,padding:10}}><summary>Compare room availability for this service</summary><section aria-label="Compare exact rooms" style={{display:'grid',gap:8}}>
  <p>Compare up to eight current rooms against the selected service and setup/reset buffers. No room is held.</p>
  {rooms.length<=8&&rooms.length>0&&<button type="button" style={button} disabled={disabled||busy} onClick={()=>{clear();setIds(rooms.map(r=>r.id));}}>Select all {rooms.length} rooms</button>}
  {rooms.map(r=><label key={r.id} style={{minHeight:44}}><input type="checkbox" checked={ids.includes(r.id)} disabled={disabled||busy||ids.length>=8&&!ids.includes(r.id)} onChange={e=>{clear();setIds(p=>e.target.checked?[...p,r.id]:p.filter(id=>id!==r.id));}}/>{r.title} · {String(r.data.code)}</label>)}
  <button type="button" style={button} disabled={disabled||busy||!selected.length||selected.length!==ids.length} onClick={()=>void compare()}>Check selected room options</button>
  {currentOptions.map(o=><article key={o.roomId} style={{...cardStyle,padding:8}}><strong>{o.room}</strong><p>{o.available&&o.window?o.window.date+' '+o.window.setupStart+' to '+o.window.resetDate+' '+o.window.resetEnd+' · '+o.zone:o.reason??'Current window not verified.'}</p><button type="button" style={button} disabled={disabled||busy||!o.available} onClick={()=>{const r=selected.find(r=>r.id===o.roomId&&r.version===o.roomVersion);if(r&&checked===snapshot&&getActiveTenantId()===tenantId){onChoose(r);clear();}}}>Choose {o.room} for request review</button></article>)}
  {notice&&<p role="status">{notice}</p>}
 </section></details>;
}
