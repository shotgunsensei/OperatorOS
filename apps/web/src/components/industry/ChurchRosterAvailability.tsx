'use client';
import {useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord} from './useIndustryRecords';
const path='/api/modules/church-ops/industry-operations/roster-availability';
type Plan={volunteerId:string;volunteerVersion:number;dates:string[]};
type Review=Plan&{digest:string;conflicts:{id:string;title:string;date:string;service:string;status:string}[]};
type Command=Plan&{digest:string;requestId:string;confirmed:true};
export default function ChurchRosterAvailability({tenantId,person,disabled,onChanged}:{tenantId:string;person:IndustryRecord;disabled:boolean;onChanged:()=>void}){
 const [dates,setDates]=useState(['','']),[view,setView]=useState<Review|null>(null),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<Command|null>(null),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 const active=useRef(false);
 const edit=(next:string[])=>{setDates(next);setView(null);setConfirmed(false);setNote('');};
 async function act(command?:Command){
   if(active.current||disabled||getActiveTenantId()!==tenantId||person.status!=='active')return;
   active.current=true;setBusy(true);setNote('');
   try{
     const plan={volunteerId:person.id,volunteerVersion:person.version,dates:[...dates].sort()};
     const r=await fetch(path+(command?'/confirm':'/review'),{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify(command??plan)});
     const value=await r.json();
     if(getActiveTenantId()!==tenantId)return;
     if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')){if([400,403,404,409].includes(r.status)){setView(null);setPending(null);setConfirmed(false);}throw Error(value.error??'Exact roster dates unavailable.');}
     if(value.volunteerId!==person.id||value.volunteerVersion!==person.version)throw Error('Roster date response did not match this volunteer.');
     if(command){if(value.requestId!==command.requestId||!Array.isArray(value.entries)||value.entries.length!==command.dates.length||!command.dates.every(d=>value.entries.some((e:{date:string;id:string;version:number})=>e.date===d&&typeof e.id==='string'&&e.version===1)))throw Error('Exact coordinator dates unconfirmed. Retry the original request.');
       setPending(null);setView(null);setConfirmed(false);setDates(['','']);setNote('Saved '+value.entries.length+' unavailable dates. No existing duty was cancelled.');onChanged();
     }else{
       if(JSON.stringify(value.dates)!==JSON.stringify(plan.dates)||!Array.isArray(value.conflicts)||! /^[a-f0-9]{64}$/.test(value.digest))throw Error('Exact roster date review unavailable.');
       setView(value);setConfirmed(false);
     }
   }catch(e){setNote(e instanceof Error?e.message:'Exact date request unconfirmed.');}finally{active.current=false;setBusy(false);}
 }
 const locked=disabled||busy||!!pending;
 return <details><summary>Record several reported unavailable dates</summary><section aria-label="Coordinator recurring volunteer dates" style={{display:'grid',gap:8,minWidth:0}}>
   <p>Record only future unavailable dates reported for this existing roster entry. Current assigned duties stay unchanged. Review conflicts with the volunteer separately.</p>
   {dates.map((d,i)=><label key={i}>Unavailable date {i+1}<input type="date" value={d} disabled={locked} onChange={e=>edit(dates.map((v,j)=>i===j?e.target.value:v))}/></label>)}
   <button type="button" disabled={locked||dates.length>=12} onClick={()=>edit([...dates,''])}>Add another date</button>
   <button type="button" disabled={locked||dates.length<=2} onClick={()=>edit(dates.slice(0,-1))}>Remove last date</button>
   <button type="button" disabled={locked||dates.some(d=>!d)||new Set(dates).size!==dates.length} onClick={()=>void act()}>Review dates and existing assignments</button>
   {view&&!pending&&<><ul>{view.dates.map(d=><li key={d}>{d}</li>)}</ul>{view.conflicts.length?<ul>{view.conflicts.map(c=><li key={c.id}>{c.date} - {c.service}: {c.title} ({c.status})</li>)}</ul>:<p>No current planned duty conflicts found.</p>}
     <label><input type="checkbox" checked={confirmed} disabled={locked} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed these reported dates and any existing duties. Do not cancel duties.</label>
     <button type="button" disabled={locked||!confirmed} onClick={()=>{const command={volunteerId:person.id,volunteerVersion:person.version,dates:view.dates,digest:view.digest,requestId:crypto.randomUUID(),confirmed:true as const};setPending(command);void act(command);}}>Save reviewed coordinator dates</button></>}
   {pending&&<button type="button" disabled={disabled||busy} onClick={()=>void act(pending)}>Retry exact coordinator date request</button>}
   {note&&<p role="status">{note}</p>}
 </section></details>;
}
