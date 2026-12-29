'use client';

import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
const field={width:'100%',boxSizing:'border-box' as const,color:'#e8f4f5',background:'#061117',border:'1px solid rgba(94,234,212,.27)',borderRadius:8,padding:'10px 11px',colorScheme:'dark'};
const quiet={minHeight:44,borderRadius:8,padding:'10px 14px',background:'#102630',border:'1px solid rgba(94,234,212,.22)',color:'#fff',fontWeight:750,cursor:'pointer',whiteSpace:'normal' as const};

const targetDays=['mon','tue','wed','thu','fri','sat','sun'];
type TargetSchedule={always:boolean;timezone:string;weekly:Record<string,{open:string;close:string}[]>};
type TargetHoursView={targetId:string;label:string;affectedLines:{id:string;name:string;version:number}[];eligible:boolean;reasons:string[];schedule:TargetSchedule|null;digest:string;legacyTimezoneRelative:boolean};
export default function TransferTargetAvailability({target,disabled,onRefresh}:{target:{id:string;label:string};disabled:boolean;onRefresh:()=>Promise<unknown>}){
 const tenant=getActiveTenantId()??'',ref=useRef<AbortController|null>(null),[view,setView]=useState<TargetHoursView|null>(null),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 const [editing,setEditing]=useState(false),[always,setAlways]=useState(true),[timezone,setTimezone]=useState(''),[weekly,setWeekly]=useState<TargetSchedule['weekly']>(()=>Object.fromEntries(targetDays.map(day=>[day,[]]))),[confirmed,setConfirmed]=useState(false);
 useEffect(()=>()=>ref.current?.abort(),[]);
 const emptyWeek=()=>Object.fromEntries(targetDays.map(day=>[day,[]]));
 function edit(v:TargetHoursView){setEditing(true);setAlways(v.schedule?.always??false);setTimezone(v.schedule?.timezone??'');setWeekly(Object.fromEntries(targetDays.map(day=>[day,(v.schedule?.weekly[day]??[]).map(r=>({...r}))])));setConfirmed(false);}
 function setIntervals(day:string,intervals:{open:string;close:string}[]){setWeekly(old=>({...old,[day]:intervals}));setConfirmed(false);}
 const proposed:TargetSchedule={always,timezone:timezone.trim(),weekly:always?emptyWeek():Object.fromEntries(targetDays.map(day=>[day,[...weekly[day]].sort((a,b)=>a.open.localeCompare(b.open))]))};
 const timeValid=(v:string)=>/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(v);
 const validSchedule=!!timezone.trim()&&(always||targetDays.some(day=>weekly[day].length>0)&&targetDays.every(day=>proposed.weekly[day].length<=4&&proposed.weekly[day].every((r,i,all)=>timeValid(r.open)&&timeValid(r.close)&&r.open<r.close&&(!i||all[i-1].close<=r.open))));
 async function act(save=false){if(ref.current||disabled||!tenant||getActiveTenantId()!==tenant||save&&(!view?.eligible||!confirmed||!validSchedule))return;
  const c=new AbortController();ref.current=c;setBusy(true);setNote('');
  try{const response=await fetch('/api/modules/callcommand-ai/product/ticket-routing/transfer-targets/'+encodeURIComponent(String(target.id))+'/availability',{method:save?'PATCH':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenant,...(save?{'Content-Type':'application/json'}:{})},...(save?{body:JSON.stringify({digest:view!.digest,schedule:proposed,confirmed:true})}:{})});
   const v=await response.json();if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   if(!response.ok||!response.headers.get('cache-control')?.includes('no-store'))throw Error(v.error??'Exact availability unavailable.');
   if(v.targetId!==target.id||typeof v.eligible!=='boolean'||!Array.isArray(v.reasons)||!Array.isArray(v.affectedLines)||!/^[0-9a-f]{64}$/.test(v.digest)||save&&JSON.stringify(v.schedule)!==JSON.stringify(proposed))throw Error('Exact saved availability unconfirmed.');
   setView(v);setConfirmed(false);setEditing(false);if(save){setNote('Saved human destination availability for future general AI transfers. No call or provider action.');await onRefresh();}
  }catch(e){if(!c.signal.aborted){setView(null);setEditing(false);setConfirmed(false);setNote(e instanceof Error?e.message:'Schedule unconfirmed.');}}finally{if(ref.current===c)ref.current=null;if(!c.signal.aborted)setBusy(false);}
 }
 return <details style={{flexBasis:'100%',minWidth:0}}><summary>Schedule available hours for AI transfers</summary><p>Only controls future general AI transfers to this verified destination. It is not proof someone will answer. Direct forwarding and specialized routing require their separate controls.</p>
 <button type="button" style={quiet} disabled={disabled||busy} onClick={()=>void act()}>Load availability of {String(target.label)}</button>
 {view&&<section aria-label="Exact human destination availability" style={{display:'grid',gap:8}}>
 <strong>{view.label}</strong><p>Potentially shared by {view.affectedLines.length} saved lines.</p><ul>{view.affectedLines.map(l=><li key={l.id}>{l.name}</li>)}</ul>
 {view.schedule?.always?<p>Current schedule: Always available.</p>:view.schedule?<ul>{targetDays.map(d=><li key={d}>{d}: {view.schedule!.weekly[d]?.map(r=>r.open+' - '+r.close).join(', ')||'Closed'} ({view.schedule!.timezone})</li>)}</ul>:<p>Existing schedule requires explicit replacement; no timezone is assumed.</p>}
 {view.reasons.map(r=><p key={r}>{r}</p>)}
 {view.eligible&&!editing&&<button type="button" style={quiet} disabled={disabled||busy} onClick={()=>edit(view)}>Review replacement transfer hours</button>}
 {editing&&<><label>Schedule timezone <input style={field} value={timezone} placeholder="America/New_York" disabled={busy||disabled} onChange={e=>{setTimezone(e.target.value);setConfirmed(false);}}/></label>
 <label><input type="checkbox" checked={always} disabled={busy||disabled} onChange={e=>{setAlways(e.target.checked);setConfirmed(false);}}/> Always available</label>
 {!always&&<><p>Retain existing shifts, adjust one day, or explicitly apply weekday hours. Up to four non-overlapping intervals per day, in the destination's timezone. Empty days are closed.</p>
 <div style={{display:'flex',flexWrap:'wrap',gap:6}}><button type="button" style={quiet} disabled={busy||disabled} onClick={()=>{setWeekly(Object.fromEntries(targetDays.map((day,i)=>[day,i<5?[{open:'09:00',close:'17:00'}]:[]])));setConfirmed(false);}}>Replace with weekday 9 am-5 pm</button><button type="button" style={quiet} disabled={busy||disabled} onClick={()=>{setWeekly(Object.fromEntries(targetDays.map(day=>[day,[{open:'09:00',close:'17:00'}]])));setConfirmed(false);}}>Replace with daily 9 am-5 pm</button></div>
 {targetDays.map(day=><fieldset key={day} style={{display:'grid',gap:6,minWidth:0}}><legend style={{textTransform:'capitalize'}}>{day}</legend>
 {!weekly[day].length&&<span>Closed</span>}
 {weekly[day].map((interval,i)=><div key={i} style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(125px,1fr))',gap:6}}>
 <label>Start {day} shift {i+1}<input type="time" style={{...field,minWidth:0}} value={interval.open} disabled={busy||disabled} onChange={e=>setIntervals(day,weekly[day].map((r,j)=>j===i?{...r,open:e.target.value}:r))}/></label>
 <label>End {day} shift {i+1}<input type="time" style={{...field,minWidth:0}} value={interval.close} disabled={busy||disabled} onChange={e=>setIntervals(day,weekly[day].map((r,j)=>j===i?{...r,close:e.target.value}:r))}/></label>
 <button type="button" style={quiet} disabled={busy||disabled} onClick={()=>setIntervals(day,weekly[day].filter((_,j)=>j!==i))}>Remove {day} shift {i+1}</button></div>)}
 <button type="button" style={quiet} disabled={busy||disabled||weekly[day].length>=4} onClick={()=>setIntervals(day,[...weekly[day],{open:'',close:''}])}>Add {day} shift</button></fieldset>)}
 {!validSchedule&&<p role="status">Enter a timezone and complete, non-overlapping shifts before saving.</p>}</>}

 <label><input type="checkbox" checked={confirmed} disabled={busy||disabled} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed all affected lines and the replacement availability schedule.</label>
 <button type="button" style={quiet} disabled={busy||disabled||!confirmed||!validSchedule||JSON.stringify(proposed)===JSON.stringify(view.schedule)} onClick={()=>void act(true)}>Save reviewed transfer hours</button>
 <button type="button" style={quiet} disabled={busy} onClick={()=>setEditing(false)}>Cancel replacement</button></>}
 </section>}{note&&<p role="status">{note}</p>}</details>;
}
