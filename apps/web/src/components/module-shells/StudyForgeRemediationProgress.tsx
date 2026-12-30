'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
type Assessment={attemptId:string;completedAt:string;scorePercent:number;recoveredQuestionNumbers:number[];remainingQuestionNumbers:number[];newlyMissedQuestionNumbers:number[]};
type Result={studySetId:string;attemptId:string;sessionId:string;originalScorePercent:number;originalMissedCount:number;practiceCompletedAt:string|null;state:'practice-not-planned'|'practice-not-completed'|'awaiting-reassessment'|'reassessment-recorded';assessments:Assessment[];more:boolean};
const pane={display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere' as const,padding:12,border:'1px solid #818cf8',borderRadius:8,background:'#171426',color:'#f5f3ff'};
const numbers=(value:unknown):value is number[]=>Array.isArray(value)&&value.every(n=>Number.isSafeInteger(n)&&n>=1)&&new Set(value).size===value.length;
export default function StudyForgeRemediationProgress({tenantId,setId,attemptId,disabled}:{tenantId:string;setId:string;attemptId:string;disabled:boolean}){
 const [result,setResult]=useState<Result|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[selected,setSelected]=useState('');
 const active=useRef<AbortController|null>(null);useEffect(()=>()=>active.current?.abort(),[]);
 async function read(){
  if(active.current||disabled)return;const c=new AbortController();active.current=c;setBusy(true);setError('');setResult(null);setSelected('');
  try{
   if(getActiveTenantId()!==tenantId)throw 403;
   const r=await fetch('/api/modules/studyforge-ai/study-sets/'+encodeURIComponent(setId)+'/quiz-attempts/'+encodeURIComponent(attemptId)+'/remediation/progress',{credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenantId}});
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||getActiveTenantId()!==tenantId)throw 409;
   const d=await r.json() as Result;
   if(c.signal.aborted||getActiveTenantId()!==tenantId)return;
   if(d.studySetId!==setId||d.attemptId!==attemptId||!d.sessionId||!Number.isSafeInteger(d.originalMissedCount)||!Number.isFinite(d.originalScorePercent)||
     !['practice-not-planned','practice-not-completed','awaiting-reassessment','reassessment-recorded'].includes(d.state)||!Array.isArray(d.assessments)||
     (d.state==='reassessment-recorded')!==(d.assessments.length>0)||d.assessments.some(a=>!a.attemptId||a.attemptId===attemptId||!Number.isFinite(a.scorePercent)||
       !Number.isFinite(Date.parse(a.completedAt))||Date.parse(a.completedAt)<=Date.parse(d.practiceCompletedAt??'')||!numbers(a.recoveredQuestionNumbers)||!numbers(a.remainingQuestionNumbers)||!numbers(a.newlyMissedQuestionNumbers)||
       new Set([...a.recoveredQuestionNumbers,...a.remainingQuestionNumbers,...a.newlyMissedQuestionNumbers]).size!==a.recoveredQuestionNumbers.length+a.remainingQuestionNumbers.length+a.newlyMissedQuestionNumbers.length||
       a.recoveredQuestionNumbers.length+a.remainingQuestionNumbers.length!==d.originalMissedCount))throw 409;
   setResult(d);setSelected(d.assessments[0]?.attemptId??'');
  }catch{if(!c.signal.aborted)setError('Current exact practice and reassessment evidence could not be confirmed. No improvement is inferred.');}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 const chosen=result?.assessments.find(a=>a.attemptId===selected);
 return <section style={pane} aria-label="Review targeted practice progress"><h4>Review mastery after targeted practice</h4>
 <p>Compare the original saved score against a separate native quiz completed after your targeted practice. No additional grading or attempt is recorded here.</p>
 <button type="button" disabled={disabled||busy} onClick={()=>void read()}>Check actual reassessment history</button>{error&&<p role="alert">{error}</p>}
 {result&&<><strong>Original attempt: {result.originalScorePercent}% / {result.originalMissedCount} missed</strong>
 {result.state==='practice-not-planned'&&<p>No exact targeted practice was planned for this attempt.</p>}
 {result.state==='practice-not-completed'&&<p>Finish and record the actual targeted native practice before comparing.</p>}
 {result.state==='awaiting-reassessment'&&<p>Practice was completed. Take a new normal quiz using the existing assessment workflow; its normal account limits apply.</p>}
 {!!result.assessments.length&&<label>Independent saved reassessment<select style={{display:'block',width:'100%'}} value={selected} onChange={e=>setSelected(e.target.value)}>{result.assessments.map(a=><option key={a.attemptId} value={a.attemptId}>{new Date(a.completedAt).toLocaleString()} / {a.scorePercent}%</option>)}</select></label>}
 {chosen&&<div style={pane}><strong>Separate recorded score: {chosen.scorePercent}%</strong><p>Originally missed, now correct: {chosen.recoveredQuestionNumbers.join(', ')||'None'}</p><p>Originally missed, still missed: {chosen.remainingQuestionNumbers.join(', ')||'None'}</p><p>Originally correct, now missed: {chosen.newlyMissedQuestionNumbers.join(', ')||'None'}</p><p>Numbers refer to saved quiz questions; practice completion alone is not proof of improvement or causation.</p></div>}
 {result.more&&<p>Showing the 20 most recent exact reassessments.</p>}</>}
 </section>;
}
