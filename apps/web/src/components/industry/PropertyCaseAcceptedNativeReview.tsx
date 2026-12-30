'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Pin={caseId:string;workId:string;workVersion:number;workDigest:string;sourceVersion:number;reviewDigest:string};
type Ready=Pin&{state:'ready';preview:string};
type Published=Pin&{state:'published';publishedVersion:number;current:boolean};
const hash=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const same=(a:Pin,b:Pin)=>a.caseId===b.caseId&&a.workId===b.workId&&a.workVersion===b.workVersion&&a.workDigest===b.workDigest&&a.sourceVersion===b.sourceVersion&&a.reviewDigest===b.reviewDigest;
export default function PropertyCaseAcceptedNativeReview({tenantId,caseId,caseVersion,workId,disabled,onChanged}:{tenantId:string;caseId:string;caseVersion:number;workId:string;disabled:boolean;onChanged:()=>void}){
 const [review,setReview]=useState<Ready|null>(null),[pending,setPending]=useState<Ready|null>(null),[done,setDone]=useState<Published|null>(null),[checked,setChecked]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[]);
 async function run(mode:'review'|'commit'|'recover'){
  if(disabled||active.current||getActiveTenantId()!==tenantId)return;
  const pin=pending??review;if(mode==='commit'&&(!pin||!checked)||mode==='recover'&&!pending)return;
  const ctl=new AbortController();active.current=ctl;setBusy(true);setMessage('');if(mode==='commit'&&pin)setPending(pin);
  try{
   const response=await fetch('/api/modules/hoa-property-management/private-cases/'+encodeURIComponent(caseId)+'/accepted-native-review',{method:mode==='commit'?'PUT':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,...(mode==='commit'?{'Content-Type':'application/json'}:{})},...(mode==='commit'&&pin?{body:JSON.stringify({workId:pin.workId,workVersion:pin.workVersion,workDigest:pin.workDigest,sourceVersion:pin.sourceVersion,reviewDigest:pin.reviewDigest,residentStatusOnlyConfirmed:true})}:{})});
   if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
   if(!response.ok){if([401,403,404].includes(response.status)||mode==='commit'&&!pending&&[400,409].includes(response.status)){setPending(null);setReview(null);setChecked(false);}throw Error();}
   const d:Ready|Published=await response.json();if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
   if(d.caseId!==caseId||d.workId!==workId||!Number.isInteger(d.workVersion)||!Number.isInteger(d.sourceVersion)||!hash(d.workDigest)||!hash(d.reviewDigest))throw Error();
   if(d.state==='published'&&d.publishedVersion===d.sourceVersion+1&&typeof d.current==='boolean'&&(!pin||same(d,pin))){setDone(d);setPending(null);setReview(null);setChecked(false);setMessage(d.current?'Exact internal maintenance review status recorded. The report remains under review; no notice was sent.':'Original status receipt retained; a later case update is current.');if(mode!=='review')onChanged();return;}
   if(mode==='review'&&d.state==='ready'&&d.sourceVersion===caseVersion&&typeof d.preview==='string'&&d.preview.length<=300){setReview(d);setChecked(false);return;}
   // Recovery may not become an implicit new write or a new reviewed command.
   throw Error();
  }catch{if(!ctl.signal.aborted)setMessage('Exact accepted work or current resident status evidence could not be confirmed. Refresh the report or check the original receipt; no new update was sent.');}
  finally{if(active.current===ctl){active.current=null;if(!ctl.signal.aborted)setBusy(false);}}
 }
 return <details style={{...cardStyle,padding:space.md,minWidth:0,overflowWrap:'anywhere'}}><summary>Review independently accepted native repair</summary>
  <p>Verify the exact linked native order and its independent acceptance before adding a fixed neutral status to the existing resident report. This is not closure, proof of satisfaction, permission to enter or an outbound notice. Private work evidence and staff notes stay private.</p>
  <button type="button" style={buttonStyles.secondary} disabled={busy||disabled||!!pending||!!done} onClick={()=>void run('review')}>Load exact accepted repair review</button>
  {review&&<div style={{display:'grid',gap:space.sm}}><strong>Exact resident-visible preview</strong><p style={{whiteSpace:'pre-wrap'}}>{review.preview}</p><label><input type="checkbox" checked={checked} disabled={busy||disabled||!!pending} onChange={e=>setChecked(e.currentTarget.checked)}/> I reviewed the exact accepted native repair and confirm this status-only update.</label>
  {pending?<><button type="button" style={buttonStyles.primary} disabled={busy||disabled} onClick={()=>void run('recover')}>Check original status without writing</button><button type="button" style={buttonStyles.secondary} disabled={busy||disabled} onClick={()=>void run('commit')}>Retry exact reviewed status</button></>:<button type="button" style={buttonStyles.primary} disabled={busy||disabled||!checked} onClick={()=>void run('commit')}>Record exact reviewed repair status</button>}</div>}
  {done&&<p>Recorded case version {done.publishedVersion}; {done.current?'current':'historical'} receipt.</p>}{message&&<p role="status">{message}</p>}
 </details>;
}
