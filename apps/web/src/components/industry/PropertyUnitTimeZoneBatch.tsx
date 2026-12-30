'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
const root='/api/modules/hoa-property-management/managed-unit-time-zones';
const pane={display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere' as const};
const button={minHeight:44,width:'100%',whiteSpace:'normal' as const};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9-]{36}$/i.test(v);
type Unit={id:string;version:number;propertyName:string;unitCode:string};
type Pending={batchId:string;body:{zone:string;entries:{unitId:string;unitVersion:number;eventId:string}[];eachLocationZoneConfirmed:true}};
const zones=['America/New_York','America/Chicago','America/Denver','America/Phoenix','America/Los_Angeles','America/Anchorage','Pacific/Honolulu','UTC'];
function canonical(value:string){try{if(value==='UTC')return value;if(!/^[A-Za-z_]+(?:\/[A-Za-z0-9_+.-]+)+$/.test(value)||value.startsWith('Etc/'))return null;const c=new Intl.DateTimeFormat('en',{timeZone:value}).resolvedOptions().timeZone;return c.includes('/')&&!c.startsWith('Etc/')?c:null;}catch{return null;}}
export default function PropertyUnitTimeZoneBatch({tenantId,disabled}:{tenantId:string;disabled:boolean}){
 const {user,captureIdentity}=useAuth();const running=useRef<AbortController|null>(null);
 const [enabled,setEnabled]=useState(false),[units,setUnits]=useState<Unit[]>([]),[loaded,setLoaded]=useState(false),[more,setMore]=useState(false),[chosen,setChosen]=useState<string[]>([]),[zone,setZone]=useState(''),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<Pending|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 useEffect(()=>{const clear=()=>{running.current?.abort();running.current=null;setUnits([]);setLoaded(false);setMore(false);setChosen([]);setZone('');setConfirmed(false);setPending(null);setBusy(false);setMessage('');};clear();setEnabled(false);
  const c=new AbortController();if(user&&getActiveTenantId()===tenantId){const identity=captureIdentity(user);void fetch(root+'/access',{signal:c.signal,cache:'no-store',credentials:'same-origin',redirect:'error',headers:{'X-Tenant-Id':tenantId}}).then(async r=>{if(!r.ok||!r.headers.get('cache-control')?.includes('no-store'))return;const body=await r.json();if(!c.signal.aborted&&identity()&&getActiveTenantId()===tenantId&&body.enabled===true)setEnabled(true);}).catch(()=>{});}
  const hide=()=>{if(document.visibilityState!=='visible')clear();};document.addEventListener('visibilitychange',hide);window.addEventListener('offline',clear);window.addEventListener('storage',clear);return()=>{c.abort();running.current?.abort();running.current=null;document.removeEventListener('visibilitychange',hide);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);};},[tenantId,user,captureIdentity]);
 async function run(op:(api:(path:string,body?:object,method?:string)=>Promise<any>,current:()=>boolean)=>Promise<void>){
  if(!user||!enabled||disabled||running.current||!navigator.onLine||getActiveTenantId()!==tenantId)return;
  const c=new AbortController(),identity=captureIdentity(user),current=()=>identity()&&!c.signal.aborted&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';running.current=c;setBusy(true);setMessage('');
  const api=async(path:string,body?:object,method=body?'PUT':'GET')=>{if(!current())throw Error();const r=await fetch(root+path,{method,signal:c.signal,credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!current())throw Object.assign(Error(),{status:r.status});return r.json();};
  try{await op(api,current);}catch{if(current())setMessage('Exact initial zones could not be confirmed. Refresh the current location list or check the original receipt.');}finally{if(running.current===c){running.current=null;setBusy(false);}}
 }
 function load(){if(pending)return;setUnits([]);setChosen([]);setConfirmed(false);setLoaded(false);void run(async(api,current)=>{
  const r=await api('/undeclared-options');if(r.tenantId!==tenantId||typeof r.more!=='boolean'||!Array.isArray(r.units)||r.units.length>200||!r.units.every((u:Unit)=>uuid(u.id)&&Number.isInteger(u.version)&&u.version>0&&typeof u.propertyName==='string'&&typeof u.unitCode==='string')||new Set(r.units.map((u:Unit)=>u.id)).size!==r.units.length)throw Error();
  if(current()){setUnits(r.units);setMore(r.more);setLoaded(true);}
 });}
 const selected=units.filter(u=>chosen.includes(u.id)),expectedZone=canonical(zone.trim());
 const valid=selected.length>=2&&selected.length<=50&&!!expectedZone;
 function save(write:boolean){const cmd:Pending|null=write&&expectedZone?{batchId:crypto.randomUUID(),body:{zone:expectedZone,entries:selected.map(u=>({unitId:u.id,unitVersion:u.version,eventId:crypto.randomUUID()})),eachLocationZoneConfirmed:true}}:pending;
  if(!cmd||write&&(!valid||!confirmed||pending))return;
  void run(async(api,current)=>{const path='/initial-batches/'+cmd.batchId;
   if(write){setPending(cmd);try{await api(path,cmd.body);}catch(e){if([400,403,404,409].includes((e as {status?:number}).status??0)){if(current()){setPending(null);setUnits([]);setChosen([]);setLoaded(false);setConfirmed(false);}throw e;}}}
   const d=await api(path+'/recover',cmd.body,'POST'),b=cmd.body;
   if(d.batchId!==cmd.batchId||d.zone!==b.zone||!Array.isArray(d.declarations)||d.declarations.length!==b.entries.length||!b.entries.every(e=>d.declarations.filter((r:any)=>r.unitId===e.unitId&&r.unitVersion===e.unitVersion&&r.id===e.eventId&&r.zone===b.zone&&r.version===1&&r.priorHash===null&&/^[a-f0-9]{64}$/.test(r.eventHash)&&Number.isFinite(Date.parse(r.recordedAt))).length===1))throw Error();
   if(current()){setPending(null);setUnits([]);setChosen([]);setLoaded(false);setConfirmed(false);setMessage('Recorded '+b.entries.length+' separate initial scheduling time zones. No visit, booking or notice created.');}
  });
 }
 if(!enabled||!user||!uuid(tenantId))return null;
 return <details style={{...pane,border:'1px solid currentColor',padding:12,borderRadius:8}}><summary>Declare initial scheduling zones for several locations</summary><section aria-label="Initial location time zone intake" style={pane}>
 <p>Choose 2–50 verified managed locations with no existing declaration. Confirm one actual shared IANA time zone. Existing zones are never overwritten; no address lookup, scheduling or dispatch.</p>
 <button type="button" style={button} disabled={disabled||busy||!!pending} onClick={load}>Load locations without a declared zone</button>
 {loaded&&!units.length&&<p>No current undeclared locations found.</p>}{more&&<p>First 200 undeclared locations shown.</p>}
 <fieldset disabled={disabled||busy||!!pending} style={pane}>
 <label>Actual shared IANA time zone<input list="hoa-zone-options" value={zone} maxLength={80} onChange={e=>{setZone(e.target.value);setConfirmed(false);}} style={{width:'100%'}}/><datalist id="hoa-zone-options">{zones.map(z=><option key={z} value={z}/>)}</datalist></label>
 {units.map(u=><label key={u.id}><input type="checkbox" checked={chosen.includes(u.id)} disabled={!chosen.includes(u.id)&&chosen.length>=50} onChange={e=>{setChosen(prior=>e.target.checked?[...prior,u.id]:prior.filter(id=>id!==u.id));setConfirmed(false);}}/> {u.propertyName} / {u.unitCode}</label>)}
 <label><input type="checkbox" checked={confirmed} disabled={!valid} onChange={e=>setConfirmed(e.target.checked)}/> I verified that all {selected.length} selected locations use {expectedZone??'the actual selected zone'}.</label></fieldset>
 {!pending&&<button type="button" style={button} disabled={disabled||busy||!valid||!confirmed} onClick={()=>save(true)}>Declare all reviewed initial zones</button>}
 {pending&&<button type="button" style={button} disabled={disabled||busy} onClick={()=>save(false)}>Check original zone intake receipt</button>}
 {message&&<p role="status">{message}</p>}
 </section></details>;
}
