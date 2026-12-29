'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import type {IndustryRecord as Row} from './useIndustryRecords';
const endpoint='/api/modules/pet-service-manager/industry-operations/waitlist-requeue';
const panel={...cardStyle,display:'grid',gap:8,padding:10,minWidth:0,overflowWrap:'anywhere'} as const,button={...buttonStyles.secondary,minHeight:44};
type Pin={entryId:string;entryVersion:number;classId:string;classVersion:number};type Review=Pin&{tenantId:string;petId:string;petLabel:string;classDate:string;classLabel:string;oldPosition:number;newPosition:number;reviewDigest:string};type Intent=Review&{commandId:string};
const uuid=(v:unknown)=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v),position=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0;
export function PetWaitlistRequeue({tenantId,entry,session,ready,reload}:{tenantId:string;entry:Row;session:Row;ready:boolean;reload:()=>unknown}){
 const {user,captureIdentity}=useAuth(),[review,setReview]=useState<Review|null>(null),[intent,setIntent]=useState<Intent|null>(null),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const scope=JSON.stringify([tenantId,user?.id,entry.id,entry.version,session.id,session.version,ready]),latest=useRef(scope),pending=useRef<AbortController|null>(null);latest.current=scope;
 useEffect(()=>{const clear=()=>{pending.current?.abort();pending.current=null;setReview(null);setIntent(null);setConfirmed(false);setBusy(false);setNotice('');};clear();const hidden=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hidden);return()=>{pending.current?.abort();window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hidden);};},[scope]);
 const pin={entryId:entry.id,entryVersion:entry.version,classId:session.id,classVersion:session.version},visible=!!user&&getActiveTenantId()===tenantId&&entry.tenantId===tenantId&&session.tenantId===tenantId&&entry.status==='deferred'&&session.status==='open'&&entry.data.classId===session.id;
 const exact=(v:Pin)=>v.entryId===pin.entryId&&v.entryVersion===pin.entryVersion&&v.classId===pin.classId&&v.classVersion===pin.classVersion;
 async function run(mode:'review'|'save'|'recover'|'history'){
  if(!visible||!user||!ready||pending.current||!navigator.onLine||document.visibilityState!=='visible'||(mode==='review'||mode==='history')&&intent||mode==='save'&&(!review||!confirmed||intent)||mode==='recover'&&!intent)return;
  const c=new AbortController(),identity=captureIdentity(user),live=()=>!c.signal.aborted&&identity()&&latest.current===scope&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';pending.current=c;setBusy(true);setConfirmed(false);setNotice('');
  async function call(suffix:string,body?:object){if(!live())throw Error();const res=await fetch(endpoint+suffix,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});if(!res.ok||!res.headers.get('cache-control')?.includes('no-store')||!live())throw Error();return res.json();}
  try{
   if(mode==='review'){setReview(null);const v=await call('/preview',pin) as Review;if(v.tenantId!==tenantId||!exact(v)||v.petId!==entry.data.petId||typeof v.petLabel!=='string'||v.classDate!==session.data.date||v.classLabel!==session.title||v.oldPosition!==entry.data.queuePosition||!position(v.newPosition)||v.newPosition<=v.oldPosition||! /^[a-f0-9]{64}$/.test(v.reviewDigest))throw Error();if(live())setReview(v);return;}
   let attempt=intent;
   if(mode==='save'&&review){attempt={...review,commandId:crypto.randomUUID()};setIntent(attempt);setReview(null);try{await call('',{...pin,commandId:attempt.commandId,reviewDigest:attempt.reviewDigest,confirmed:true});}catch{/* read exact receipt, never repeat automatically */}}
   const v=await call('/receipt?entryId='+entry.id),r=v.receipt;
   if(v.tenantId!==tenantId)throw Error();if(!r){if(live()){setIntent(null);setNotice('No exact clearance requeue confirmed. Review current class and eligibility again.');}return;}
   if(!uuid(r.receiptId)||!uuid(r.newEntryId)||!exact(r)||r.petId!==entry.data.petId||r.oldPosition!==entry.data.queuePosition||!position(r.newPosition)||r.newPosition<=r.oldPosition||!position(r.currentVersion)||!['queued','offered','accepted','withdrawn','expired','deferred'].includes(r.currentStatus)||attempt&&(r.commandId!==attempt.commandId||r.reviewDigest!==attempt.reviewDigest||r.newPosition!==attempt.newPosition))throw Error();
   if(live()){setIntent(null);setReview(null);setNotice('Original deferral retained. New fair queue position #'+r.newPosition+'; current state '+r.currentStatus+'.');if(attempt)reload();}
  }catch{if(live())setNotice(mode==='review'?'Current exact clearance or orderly queue is not verified. Use the existing readiness review to resolve the blocker.':'Exact requeue not verified. Check the original receipt before trying again.');}finally{if(pending.current===c){pending.current=null;setBusy(false);}}
 }
 if(!visible)return null;
 return <details aria-label="Return clearance-deferred pet to waitlist" style={panel}><summary>Requeue after clearance returns</summary><p>Review actual current eligibility and create a new fair queue entry at the tail. Original deferral and prior offer remain in history; no old priority, reservation, hold, notice or household access is restored.</p><button type="button" style={button} disabled={!ready||busy||!!intent} onClick={()=>void run('review')}>Review current clearance and queue tail</button>
 {review&&<><strong>{review.petLabel}: original #{review.oldPosition} → new #{review.newPosition}</strong><label><input type="checkbox" checked={confirmed} disabled={busy||!ready} onChange={e=>setConfirmed(e.target.checked)}/> Confirm the cleared pet will join the end of this exact current class queue.</label><button type="button" style={buttonStyles.primary} disabled={!ready||busy||!confirmed} onClick={()=>void run('save')}>Create new native queued entry</button></>}
 {intent?<button type="button" style={button} disabled={busy||!ready} onClick={()=>void run('recover')}>Check original requeue receipt</button>:<button type="button" style={button} disabled={busy||!ready} onClick={()=>void run('history')}>Review previously recorded requeue</button>}{notice&&<p role="status">{notice}</p>}</details>;
}
