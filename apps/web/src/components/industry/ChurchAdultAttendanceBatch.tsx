'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord} from './useIndustryRecords';
type Row={coverageId:string;coverageVersion:number;volunteerId:string};
type Command={requestId:string;serviceDate:string;serviceVersion:number;observedEachAdult:true;rows:Row[]};
type Receipt={id:string;tenantId:string;serviceId:string;requestId:string;serviceDate:string;serviceVersion:number;recordedAt:string;rows:(Row&{id:string;title:string;status:'checked_in';version:1})[]};
const validId=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
const touch={minHeight:44,maxWidth:'100%',whiteSpace:'normal' as const};
export default function ChurchAdultAttendanceBatch({service,records,disabled,onSaved}:{service:IndustryRecord;records:IndustryRecord[];disabled:boolean;onSaved:()=>void}){
 const {user,captureIdentity}=useAuth(),tenant=service.tenantId,scope=JSON.stringify([tenant,service.id,service.version,user?.id]),latest=useRef(scope);latest.current=scope;
 const active=useRef<AbortController|null>(null),[selected,setSelected]=useState<Row[]>([]),[attested,setAttested]=useState(false),[search,setSearch]=useState(''),[pending,setPending]=useState<Command|null>(null),[key,setKey]=useState(''),[receipt,setReceipt]=useState<Receipt|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 useEffect(()=>{setSelected([]);setAttested(false);setSearch('');setPending(null);setKey('');setReceipt(null);setMessage('');setBusy(false);return()=>{active.current?.abort();active.current=null;};},[scope]);
 const people=records.filter(r=>r.tenantId===tenant&&r.kind==='volunteer'&&r.status==='active');
 const exact=records.filter(r=>r.tenantId===tenant&&r.kind==='coverage'&&r.status==='confirmed'&&r.data.serviceId===service.id&&people.some(p=>p.id===r.data.volunteerId)&&!records.some(a=>a.tenantId===tenant&&a.kind==='volunteer_attendance'&&a.data.coverageId===r.id&&a.data.volunteerId===r.data.volunteerId));
 const describe=(r:IndustryRecord)=>({name:people.find(p=>p.id===r.data.volunteerId)?.title??r.title,role:String(r.data.assignment??r.title),row:{coverageId:r.id,coverageVersion:r.version,volunteerId:String(r.data.volunteerId)}});
 const words=search.trim().toLowerCase().split(/\s+/).filter(Boolean),available=exact.map(describe).filter(r=>words.every(w=>(r.name+' '+r.role).toLowerCase().includes(w)));
 const same=(a:Row,b:Row)=>a.coverageId===b.coverageId&&a.coverageVersion===b.coverageVersion&&a.volunteerId===b.volunteerId;
 const reviewed=selected.map(s=>exact.map(describe).find(r=>same(r.row,s)));const stale=reviewed.some(r=>!r);
 function toggle(row:Row){setAttested(false);setReceipt(null);setMessage('');setSelected(old=>old.some(r=>same(r,row))?old.filter(r=>!same(r,row)):old.length<12?[...old,row]:old);}
 async function execute(c:Command|null,lookup:string){
  if(!user||disabled||active.current||!navigator.onLine||getActiveTenantId()!==tenant)return;
  if(!validId(lookup)){setMessage('Enter the original request ID.');return;}
  const controller=new AbortController(),identity=captureIdentity(user),current=()=>identity()&&latest.current===scope&&!controller.signal.aborted&&getActiveTenantId()===tenant;
  active.current=controller;setBusy(true);setMessage('');
  try{
   const path='/api/modules/church-ops/industry-operations/adult-attendance-batch/'+encodeURIComponent(service.id)+(c?'':'/receipts/'+encodeURIComponent(lookup));
   const response=await fetch(path,{method:c?'POST':'GET',credentials:'same-origin',redirect:'error',cache:'no-store',signal:controller.signal,headers:{'X-Tenant-Id':tenant,...(c?{'Content-Type':'application/json'}:{})},...(c?{body:JSON.stringify(c)}:{})});
   if(!current())return;
   if(!response.ok||!response.headers.get('cache-control')?.includes('no-store'))throw Error('No verified batch receipt. Check the original request or retry that exact request; do not record another group.');
   const v=await response.json() as Receipt;if(!current())return;
   const original=c??pending;
   if(!validId(v?.id)||v.tenantId!==tenant||v.serviceId!==service.id||v.requestId!==lookup||!/^\d{4}-\d{2}-\d{2}$/.test(v.serviceDate)||!Number.isInteger(v.serviceVersion)||!Number.isFinite(Date.parse(v.recordedAt))||!Array.isArray(v.rows)||v.rows.length<2||v.rows.length>12||new Set(v.rows.map(r=>r.id)).size!==v.rows.length||new Set(v.rows.map(r=>r.coverageId)).size!==v.rows.length||!v.rows.every(r=>validId(r.id)&&validId(r.coverageId)&&validId(r.volunteerId)&&Number.isInteger(r.coverageVersion)&&r.version===1&&r.status==='checked_in'&&typeof r.title==='string')||(original&&(v.serviceVersion!==original.serviceVersion||v.serviceDate!==original.serviceDate||v.rows.length!==original.rows.length||!v.rows.every((r,i)=>same(r,original.rows[i])))))throw Error('The returned receipt does not match the exact adult attendance group.');
   setReceipt(v);setPending(null);setSelected([]);setAttested(false);setSearch('');setKey(v.requestId);setMessage('Recorded '+v.rows.length+' exact staffed volunteer role arrivals.');if(original)onSaved();
  }catch(e){if(current())setMessage(e instanceof Error?e.message:'The result is unconfirmed.');}
  finally{if(active.current===controller){active.current=null;setBusy(false);}}
 }
 function save(){if(disabled||busy||pending||stale||selected.length<2||!attested||service.status!=='planned'||getActiveTenantId()!==tenant)return;const c:Command={requestId:crypto.randomUUID(),serviceDate:String(service.data.date),serviceVersion:service.version,rows:selected,observedEachAdult:true};setPending(c);setKey(c.requestId);void execute(c,c.requestId);}
 return <details><summary>Record several verified adult volunteer arrivals</summary><section aria-label="Staffed volunteer arrival group" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <p>Choose 2–12 exact confirmed adult roles after you personally verify each person is present. All selected arrivals are recorded together or none are. This is not family or child check-in.</p>
  {service.status==='planned'&&!pending&&<><label>Find adult volunteer or role <input type="search" value={search} maxLength={120} disabled={disabled||busy} onChange={e=>setSearch(e.target.value)}/></label>
  {!available.length&&<p>No matching confirmed adult roles waiting for check-in.</p>}<div style={{display:'grid',gap:4,maxHeight:360,overflowY:'auto'}}>{available.map(r=><label key={r.row.coverageId} style={{display:'flex',alignItems:'center',gap:8,minHeight:44}}><input type="checkbox" checked={selected.some(s=>same(s,r.row))} disabled={disabled||busy||selected.length>=12&&!selected.some(s=>same(s,r.row))} onChange={()=>toggle(r.row)}/>{r.name} · {r.role} · {r.row.coverageId.slice(0,8)}</label>)}</div>
  {!!selected.length&&<section aria-label="Selected verified adult roles"><strong>{selected.length} selected</strong><ul>{reviewed.map((r,i)=><li key={selected[i].coverageId}>{r?r.name+' · '+r.role:'Role changed — refresh'} <button type="button" style={touch} disabled={disabled||busy} onClick={()=>toggle(selected[i])}>Remove selection</button></li>)}</ul></section>}
  <label><input type="checkbox" checked={attested} disabled={disabled||busy||stale||selected.length<2} onChange={e=>setAttested(e.target.checked)}/> I personally verified each selected adult in front of me for these exact roles.</label>
  <button type="button" style={touch} disabled={disabled||busy||stale||selected.length<2||!attested} onClick={save}>Record {selected.length} verified arrivals together</button></>}
  <label>Original batch request ID <input value={key} disabled={disabled||busy||!!pending} onChange={e=>setKey(e.target.value)} maxLength={36}/></label>
  <button type="button" style={touch} disabled={disabled||busy||!validId(key)} onClick={()=>void execute(null,key)}>Check original attendance receipt</button>
  {pending&&<button type="button" style={touch} disabled={disabled||busy} onClick={()=>void execute(pending,pending.requestId)}>Retry exact original request</button>}
  {message&&<p role="status">{message}</p>}{receipt&&<section aria-label="Verified adult attendance batch receipt"><strong>{receipt.serviceDate} · {receipt.rows.length} recorded adult roles</strong><ul>{receipt.rows.map(r=><li key={r.id}>{r.title} · {r.id}</li>)}</ul></section>}
 </section></details>;
}
