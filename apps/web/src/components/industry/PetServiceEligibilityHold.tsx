'use client';
import {useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';
const services={walking:'Walking',training:'Training and group classes',in_home:'In-home care'} as const;
const reasons={documents_pending:'Documentation pending',service_requirements:'Service requirements not reviewed',operational_review:'Operational review required'} as const;
const field={display:'grid',gap:4,width:'100%',minWidth:0} as const;
export function PetServiceEligibilityHold({pet,store,ready,canWrite}:{pet:IndustryRecord;store:ReturnType<typeof useIndustryRecords>;ready:boolean;canWrite:boolean}){
 const [service,setService]=useState<keyof typeof services|' '>(' '),[reason,setReason]=useState<keyof typeof reasons|' '>(' '),[from,setFrom]=useState(''),[through,setThrough]=useState(''),[confirmed,setConfirmed]=useState(false),[release,setRelease]=useState(''),[pending,setPending]=useState(false),[uncertain,setUncertain]=useState(false),[notice,setNotice]=useState('');
 if(!store.canManage||pet.status!=='active'||getActiveTenantId()!==pet.tenantId)return null;
 const rows=store.records.filter(r=>r.tenantId===pet.tenantId&&r.kind==='service_eligibility_hold'&&r.data.petId===pet.id);
 const locked=!ready||!canWrite||store.working||pending||uncertain||getActiveTenantId()!==pet.tenantId,valid=Object.hasOwn(services,service)&&Object.hasOwn(reasons,reason)&&!!from&&!!through&&through>=from;
 function onChange(){setConfirmed(false);setNotice('');}
 async function create(){
  if(locked||!valid||!confirmed)return;setPending(true);setConfirmed(false);setNotice('');const data={petId:pet.id,serviceType:service,from,through,reason};
  try{await store.create({kind:'service_eligibility_hold',title:'Service eligibility hold',status:'active',data},r=>r.tenantId===pet.tenantId&&r.kind==='service_eligibility_hold'&&r.status==='active'&&r.version===1&&Object.entries(data).every(([k,v])=>r.data[k]===v));setNotice('Exact service hold recorded. Existing bookings remain unchanged.');setService(' ');setReason(' ');setFrom('');setThrough('');}
  catch{setUncertain(true);setNotice('Hold not confirmed. Refresh records and review the exact current hold before making another change.');}finally{setPending(false);}
 }
 async function lift(row:IndustryRecord){
  if(locked||release!==row.id||row.status!=='active'||row.data.petId!==pet.id||row.tenantId!==pet.tenantId)return;setPending(true);setNotice('');
  try{await store.update(row,{status:'released'},r=>r.id===row.id&&r.tenantId===pet.tenantId&&r.kind===row.kind&&r.status==='released'&&r.version===row.version+1&&Object.entries(row.data).every(([k,v])=>r.data[k]===v));setRelease('');setNotice('Exact service hold released. Other holds, intake and general clearance still apply.');}catch{setUncertain(true);setNotice('Release not confirmed. Refresh and verify the exact hold before another edit.');}finally{setPending(false);}
 }
 return <details aria-label="Service-specific eligibility holds" style={{...cardStyle,padding:12,minWidth:0,overflowWrap:'anywhere'}}><summary>Service-specific eligibility holds</summary><p>Pause one service for this pet on an inclusive date range while requirements are reviewed. It blocks new booking, reschedule, arrival and related class admission for that service, not other explicitly categorized services. Existing bookings stay visible; no clinical clearance is implied.</p>
 {rows.length===0&&<p>No recorded service-specific holds.</p>}{rows.map(r=><article key={r.id} style={{marginBlock:10,padding:10,border:'1px solid currentColor',borderRadius:8}}><strong>{services[r.data.serviceType as keyof typeof services]??'Unverified service'}: {r.status}</strong><p>{String(r.data.from)} through {String(r.data.through)}</p><p>{reasons[r.data.reason as keyof typeof reasons]??'Review recorded reason'}</p>{canWrite&&r.status==='active'&&(release===r.id?<><p>Remove only this recorded service hold? No general clearance or booking is changed.</p><button type="button" style={buttonStyles.primary} disabled={locked} onClick={()=>void lift(r)}>Confirm release of exact service hold</button><button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>setRelease('')}>Keep hold</button></>:<button type="button" style={buttonStyles.secondary} disabled={locked||!!release} onClick={()=>setRelease(r.id)}>Review release of service hold</button>)}</article>)}
 {canWrite&&<div style={{display:'grid',gap:8}}><label style={field}>Service to hold<select value={service} disabled={locked||!!release} onChange={e=>{setService(e.target.value as typeof service);onChange();}}><option value=" ">Choose service</option>{Object.entries(services).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
 <label style={field}>Hold starts<input type="date" value={from} disabled={locked||!!release} onChange={e=>{setFrom(e.target.value);onChange();}}/></label><label style={field}>Hold through (inclusive)<input type="date" value={through} disabled={locked||!!release} onChange={e=>{setThrough(e.target.value);onChange();}}/></label>
 <label style={field}>Operational hold reason<select value={reason} disabled={locked||!!release} onChange={e=>{setReason(e.target.value as typeof reason);onChange();}}><option value=" ">Choose review reason</option>{Object.entries(reasons).map(([k,v])=><option value={k} key={k}>{v}</option>)}</select></label>
 <label><input type="checkbox" checked={confirmed} disabled={locked||!!release||!valid} onChange={e=>setConfirmed(e.target.checked)}/> Confirm the exact service and dates; this is a policy hold, not a medical conclusion.</label><button style={{...buttonStyles.primary,minHeight:44}} type="button" disabled={locked||!!release||!valid||!confirmed} onClick={()=>void create()}>Record exact service hold</button></div>}
 {notice&&<p role="status">{notice}</p>}{uncertain&&<button type="button" style={buttonStyles.secondary} disabled={pending||store.working} onClick={()=>{void store.reload();}}>Refresh current hold records</button>}
 </details>;
}
