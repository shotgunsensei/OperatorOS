'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';
type Released={receiptId:string;workId:string;unitId:string;unitVersion:number;workVersion:number;title:string;scheduledDate:string;releaseReason:string;recordedAt:string};
const uuid=(v:unknown)=>typeof v==='string'&&/^[a-f0-9-]{36}$/i.test(v);
const valid=(r:Released)=>r&&uuid(r.receiptId)&&uuid(r.workId)&&uuid(r.unitId)&&Number.isInteger(r.unitVersion)&&Number.isInteger(r.workVersion)&&typeof r.title==='string'&&typeof r.scheduledDate==='string'&&typeof r.releaseReason==='string'&&Number.isFinite(Date.parse(r.recordedAt));
const same=(a:Released,b:Released)=>a.receiptId===b.receiptId&&a.workId===b.workId&&a.unitId===b.unitId&&a.unitVersion===b.unitVersion&&a.workVersion===b.workVersion&&a.releaseReason===b.releaseReason;
export default function PropertyReleasedStaffWork({tenantId,records,disabled,onOpen}:{tenantId:string;records:IndustryRecord[];disabled:boolean;onOpen:(id:string)=>void}){
 const [data,setData]=useState<{released:Released[];more:boolean}|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');const active=useRef<AbortController|null>(null),currentRecords=useRef(records);currentRecords.current=records;
 useEffect(()=>()=>active.current?.abort(),[]);
 async function load(selected?:Released){
  if(disabled||active.current||getActiveTenantId()!==tenantId)return;const ctl=new AbortController();active.current=ctl;setBusy(true);setMessage('');
  try{
   const res=await fetch('/api/modules/hoa-property-management/industry-operations/internal-maintenance/released-staff-work',{cache:'no-store',credentials:'same-origin',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId}});
   if(!res.ok||!res.headers.get('cache-control')?.includes('no-store'))throw Error();
   const next=await res.json();if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
   if(!Array.isArray(next.released)||next.released.length>50||!next.released.every(valid)||typeof next.more!=='boolean')throw Error();setData(next);
   if(selected){const exact=next.released.find((r:Released)=>same(r,selected));if(!exact||!currentRecords.current.some(r=>r.id===exact.workId&&r.tenantId===tenantId&&r.kind==='maintenance'&&r.version===exact.workVersion&&r.status==='scheduled'&&r.data.unitId===exact.unitId)||!currentRecords.current.some(r=>r.id===exact.unitId&&r.tenantId===tenantId&&r.kind==='unit'&&r.version===exact.unitVersion&&r.status==='active')){setMessage('The exact released work changed or the local register is stale. Refresh before assigning.');return;}onOpen(exact.workId);}
  }catch{if(!ctl.signal.aborted){setData(null);setMessage('Current released staff work could not be confirmed.');}}
  finally{if(active.current===ctl){active.current=null;if(!ctl.signal.aborted)setBusy(false);}}
 }
 return <section style={{...cardStyle,display:'grid',gap:space.sm,minWidth:0,padding:space.md,overflowWrap:'anywhere'}}><h3>Staff-returned work needing reassignment</h3>
 <p>Exact current scheduled orders that a verified assigned employee returned before submitting completion. The original date remains; a manager must review and bind a replacement. No automatic dispatch or acceptance.</p>
 <button type="button" style={buttonStyles.secondary} disabled={disabled||busy} onClick={()=>void load()}>Load staff-returned work</button>
 {message&&<p role="status">{message}</p>}{data&&<>{!data.released.length&&<p>No current returned staff assignments.</p>}{data.more&&<p>More returned work exists; showing the first 50.</p>}
 {data.released.map(r=><article key={r.receiptId} style={{...cardStyle,display:'grid',gap:space.xs}}><strong>{r.title}</strong><small>Original scheduled date {r.scheduledDate}</small><p>{r.releaseReason}</p><button type="button" disabled={disabled||busy} style={buttonStyles.primary} onClick={()=>void load(r)}>Open exact order for staff reassignment</button></article>)}</>}
 </section>;
}
