'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
type Session={id:string;tenantId:string;planId:string;version:number;title:string;focus:string;scheduledFor:string|null;estimatedMinutes:number;completedAt?:string|null;activityCountedAt?:string|null};
type Remediation={studySetId:string;attemptId:string;sessionId:string;missedCount:number;title:string;focus:string;estimatedMinutes:number;session:Session|null;created:boolean};
const card={display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere' as const,padding:12,border:'1px solid #a5b4fc',borderRadius:8,background:'#1a1836',color:'#f5f3ff'};
export default function StudyForgeQuizRemediation({tenantId,setId,attemptId,missedCount,disabled,onSaved}:{tenantId:string;setId:string;attemptId:string;missedCount:number;disabled:boolean;onSaved:()=>void}){
 const [view,setView]=useState<Remediation|null>(null),[date,setDate]=useState(''),[pending,setPending]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const active=useRef<AbortController|null>(null);useEffect(()=>()=>active.current?.abort(),[]);
 async function review(write=false){
  if(active.current||disabled)return;const c=new AbortController();active.current=c;setBusy(true);setError('');setNotice('');
  try{
   if(getActiveTenantId()!==tenantId)throw 403;
   if(write)setPending(true);
   const response=await fetch('/api/modules/studyforge-ai/study-sets/'+encodeURIComponent(setId)+'/quiz-attempts/'+encodeURIComponent(attemptId)+'/remediation',{method:write?'PUT':'GET',signal:c.signal,credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,...(write?{'Content-Type':'application/json'}:{})},...(write?{body:JSON.stringify({confirmed:true,scheduledFor:date||null})}:{})});
   if(!response.ok||!response.headers.get('cache-control')?.includes('no-store')||getActiveTenantId()!==tenantId)throw response.status;
   const d=await response.json() as Remediation;
   if(c.signal.aborted||getActiveTenantId()!==tenantId)return;
   if(d.studySetId!==setId||d.attemptId!==attemptId||d.missedCount!==missedCount||!d.sessionId||!d.title||!d.focus||!Number.isInteger(d.estimatedMinutes)||
      (d.session&&(d.session.id!==d.sessionId||d.session.tenantId!==tenantId||d.session.title!==d.title||d.session.focus!==d.focus))||
      ((write||pending)&&!d.session))throw 409;
   setView(d);
   if(d.session){setPending(false);setNotice(d.created?'Missed-question practice added to your native study plan.':'Existing exact missed-question practice is already in your native study plan.');if(write||pending)onSaved();}
  }catch{if(!c.signal.aborted){setView(null);setError('The exact practice plan is unconfirmed. Check its saved state before requesting another change.');}}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 return <section aria-label="Plan missed-question practice" style={card}><h4>Turn your missed questions into next practice</h4><p>Use this actual scored attempt to plan specific recall work. No new quiz, score, AI generation or credit use.</p>
 <button type="button" disabled={busy||disabled} onClick={()=>void review()}>{pending?'Check original planned practice':'Review next practice session'}</button>
 {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}{view&&<><strong>{view.title}</strong><p style={{whiteSpace:'pre-wrap'}}>{view.focus}</p><p>{view.estimatedMinutes} suggested minutes.</p>
 {view.session?<p>Saved session: {view.session.scheduledFor?String(view.session.scheduledFor).slice(0,10):'Flexible'} / {view.session.completedAt?'Completed':'Not completed'}.</p>:!pending&&<form style={card} onSubmit={e=>{e.preventDefault();if(new FormData(e.currentTarget).get('confirmed')==='on')void review(true);}}>
 <label>Practice date (optional)<input type="date" value={date} disabled={busy||disabled} onChange={e=>setDate(e.target.value)}/></label><label><input type="checkbox" name="confirmed" required disabled={busy||disabled}/> Add this actual missed-question review to my study plan.</label><button disabled={busy||disabled}>Add targeted practice</button></form>}</>}
 </section>;
}
