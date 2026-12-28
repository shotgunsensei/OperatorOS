'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';
const endpoint='/api/modules/pet-service-manager/industry-operations/booked-handoff/day';
const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
type Entry={visitId:string;version:number;state:'acknowledged'|'not_acknowledged';canAcknowledge:boolean;acknowledgedAt:string|null};
type Line={visitId:string;expectedVersion:number};
export function PetDailyHandoff({tenantId,date,visits,ready}:{tenantId:string;date:string;visits:IndustryRecord[];ready:boolean}){
 const [selected,setSelected]=useState<string[]>([]),[reviewed,setReviewed]=useState<string[]>([]),[checked,setChecked]=useState<Entry[]|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState('');
 const pending=useRef<AbortController|null>(null);useEffect(()=>()=>pending.current?.abort(),[]);
 if(visits.length<2)return null;
 const current=visits.filter(v=>selected.includes(v.id)),selection=current.map(v=>({visitId:v.id,expectedVersion:v.version}));
 const exact=(entries:Entry[],lines:Line[])=>entries.length===lines.length&&lines.every(line=>entries.filter(e=>e.visitId===line.visitId&&e.version===line.expectedVersion&&typeof e.canAcknowledge==='boolean'&&(e.state==='acknowledged'?typeof e.acknowledgedAt==='string'&&Number.isFinite(Date.parse(e.acknowledgedAt))&&!e.canAcknowledge:e.state==='not_acknowledged'&&e.acknowledgedAt===null&&e.canAcknowledge)).length===1);
 const allReviewed=checked&&checked.every(e=>e.state==='acknowledged'||reviewed.includes(e.visitId));
 async function check(write:boolean){
  if(!ready||pending.current||getActiveTenantId()!==tenantId||selection.length<2||selection.length>12||write&&(!checked||!allReviewed))return;
  const ctl=new AbortController();pending.current=ctl;setBusy(true);setError('');setMessage('');
  const stillCurrent=()=>!ctl.signal.aborted&&getActiveTenantId()===tenantId;
  async function call(reviewed:boolean){const r=await fetch(endpoint,{method:'POST',credentials:'same-origin',cache:'no-store',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify({date,selection,reviewed})});const data=await r.json();if(!r.ok||data.date!==date||!Array.isArray(data.entries)||!exact(data.entries,selection))throw Error('Exact current assigned handoffs could not be verified.');return data.entries as Entry[];}
  try{const result=await call(write);if(!stillCurrent())return;if(write&&result.some(e=>e.state!=='acknowledged'))throw Error('Acknowledgements not confirmed.');setChecked(result);setReviewed([]);if(write)setMessage('Confirmed all selected appointment handoffs. No appointment changed.');}
  catch{if(!stillCurrent())return;if(write){try{const result=await call(false);if(!stillCurrent())return;setChecked(result);setReviewed([]);if(result.every(e=>e.state==='acknowledged')){setMessage('Recovered the original acknowledgements. No second write was made.');return;}}catch{/* A failed read cannot confirm this exact group. */}}
   if(stillCurrent()){setChecked(null);setReviewed([]);setError('Could not confirm every current assigned handoff. Refresh the exact appointments before recording again.');}}
  finally{if(pending.current===ctl)pending.current=null;if(stillCurrent())setBusy(false);}
 }
 return <details style={panel}><summary>Review my day&apos;s appointment handoffs</summary><p>Prepare for your scheduled visits together. Choose up to twelve exact appointments on this day. Read each service handoff before recording; this is not check-in or care completion.</p>
 <fieldset style={{...panel,border:0,margin:0}} disabled={busy||!ready}><legend>Assigned handoffs on {date}</legend>{visits.map(v=><label key={v.id}><input type="checkbox" checked={selected.includes(v.id)} disabled={!selected.includes(v.id)&&selected.length>=12} onChange={e=>{setChecked(null);setReviewed([]);setMessage('');setError('');setSelected(ids=>e.target.checked?[...ids,v.id]:ids.filter(id=>id!==v.id));}}/> {String(v.data.startTime)} · {v.title}</label>)}</fieldset>
 <button style={buttonStyles.secondary} type="button" disabled={busy||!ready||selection.length<2} onClick={()=>void check(false)}>Check selected assigned handoffs</button>
 {checked&&<section style={panel} aria-label="Exact daily handoff review">{current.map(v=>{const entry=checked.find(e=>e.visitId===v.id);return <section key={v.id} style={panel}><strong>{String(v.data.startTime)} · {v.title}</strong><p>{String(v.data.instruction)}</p>{entry?.state==='acknowledged'?<p>Already acknowledged</p>:<label><input type="checkbox" checked={reviewed.includes(v.id)} disabled={busy} onChange={e=>setReviewed(ids=>e.target.checked?[...ids,v.id]:ids.filter(id=>id!==v.id))}/> I read this exact appointment handoff.</label>}</section>;})}
 <button type="button" style={buttonStyles.primary} disabled={busy||!ready||!allReviewed||checked.every(e=>e.state==='acknowledged')} onClick={()=>void check(true)}>Record selected daily handoffs</button></section>}
 {error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}</details>;
}
