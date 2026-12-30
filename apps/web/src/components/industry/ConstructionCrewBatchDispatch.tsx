'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Milestone={projectId:string;projectTitle:string;milestoneId:string;milestoneTitle:string;version:number;plannedStart:string;plannedDue:string};
type Team={id:string;name:string};
type Choice={assigneeId:string;start:string;end:string;assignmentNote:string};
type Appointment={requestId:string;milestoneId:string;assigneeId:string;startsAt:string;endsAt:string;assignmentNote:string};
type Batch={batchId:string;items:{projectId:string;expectedMilestoneVersion:number;appointment:Appointment}[]};
type Reviewed={body:Batch;reviewSha256:string};
const base='/api/modules/permit-warranty/crew-batch-dispatch',stack={display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const field={width:'100%',minHeight:44,boxSizing:'border-box' as const};
function utc(text:string){const d=new Date(text+'Z');return Number.isFinite(+d)?d.toISOString():'';}
export function ConstructionCrewBatchDispatch({tenantId}:{tenantId:string}){
 const [opened,setOpened]=useState(false),[milestones,setMilestones]=useState<Milestone[]>(),[team,setTeam]=useState<Team[]>([]),[truncated,setTruncated]=useState(false),
 [choices,setChoices]=useState<Record<string,Choice>>({}),[review,setReview]=useState<Reviewed>(),[confirmed,setConfirmed]=useState(false),
 [submitted,setSubmitted]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[]);
 async function request(signal:AbortSignal,path:string,body?:object){
  if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Reopen your current organization.');
  const res=await fetch(base+path,{method:body?'POST':'GET',signal,credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  const data=await res.json();if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('The organization changed.');
  if(!res.headers.get('cache-control')?.includes('no-store'))throw Error('The exact private dispatch response could not be verified.');
  if(!res.ok){if([400,401,403,404,409].includes(res.status)){setReview(undefined);setSubmitted(false);setConfirmed(false);throw Error(data.error??'The exact batch changed. Review again.');}throw Error('Exact dispatch receipt unconfirmed. Recover only the original batch.');}
  return data;
 }
 async function run(fn:(signal:AbortSignal)=>Promise<void>){
  if(active.current)return;const c=new AbortController();active.current=c;setBusy(true);setError('');setNotice('');
  try{await fn(c.signal);}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Current dispatch unavailable.');}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 function load(){setMilestones(undefined);setChoices({});setReview(undefined);setConfirmed(false);void run(async signal=>{
  const data=await request(signal,'');if(!Array.isArray(data.milestones)||data.milestones.length>200||!Array.isArray(data.team)||data.team.length>100||typeof data.truncated!=='boolean')throw Error('Current dispatch candidates unavailable.');
  setMilestones(data.milestones);setTeam(data.team);setTruncated(data.truncated);
 });}
 const selected=(milestones??[]).filter(m=>!!choices[m.milestoneId]);
 const ready=selected.length>=2&&selected.length<=10&&selected.every(m=>{const c=choices[m.milestoneId];return !!c.assigneeId&&!!utc(c.start)&&!!utc(c.end)&&utc(c.start)<utc(c.end);});
 function modify(m:Milestone,patch:Partial<Choice>){setChoices(old=>({...old,[m.milestoneId]:{...(old[m.milestoneId]??{assigneeId:'',start:'',end:'',assignmentNote:''}),...patch}}));}
 function inspect(){
  if(!ready||review)return;
  const body:Batch={batchId:crypto.randomUUID(),items:selected.map(m=>{const c=choices[m.milestoneId];return {projectId:m.projectId,expectedMilestoneVersion:m.version,appointment:{requestId:crypto.randomUUID(),milestoneId:m.milestoneId,assigneeId:c.assigneeId,startsAt:utc(c.start),endsAt:utc(c.end),assignmentNote:c.assignmentNote.trim()}};})};
  void run(async signal=>{const result=await request(signal,'/review',body);
   if(!/^[a-f0-9]{64}$/.test(result.reviewSha256)||!Array.isArray(result.items)||result.items.length!==body.items.length||body.items.some((r,i)=>{
    const v=result.items[i],a=v?.appointment,c=r.appointment;return v?.projectId!==r.projectId||v?.milestone?.id!==c.milestoneId||v.milestone.version!==r.expectedMilestoneVersion||
     a?.requestId!==c.requestId||a.assigneeId!==c.assigneeId||a.startsAt!==c.startsAt||a.endsAt!==c.endsAt||a.assignmentNote!==c.assignmentNote;
   }))throw Error('Exact colleague and window review could not be verified.');
   setReview({body,reviewSha256:result.reviewSha256});setConfirmed(false);setSubmitted(false);
  });
 }
 function apply(){if(!review||(!confirmed&&!submitted))return;const original=review;setSubmitted(true);void run(async signal=>{
  const result=await request(signal,'/apply',original),r=result.receipt;
  if(!r?.id||r.batchId!==original.body.batchId||r.reviewSha256!==original.reviewSha256||!Array.isArray(r.appointments)||r.appointments.length!==original.body.items.length||
   original.body.items.some((q,i)=>{const a=r.appointments[i],c=q.appointment;return !a?.id||a.projectId!==q.projectId||a.requestId!==c.requestId||a.milestoneId!==c.milestoneId||a.assigneeId!==c.assigneeId||a.startsAt!==c.startsAt||a.endsAt!==c.endsAt;}))
   throw Error('Exact dispatch receipt unconfirmed. Recover only the original batch.');
  setNotice('Confirmed '+r.appointments.length+' native internal crew appointments. Independent worker acknowledgement remains required. Receipt '+r.id+'.');
  setReview(undefined);setSubmitted(false);setConfirmed(false);setMilestones(undefined);setChoices({});
 });}
 return <section aria-label="Reviewed internal crew batch dispatch" style={{...cardStyle,...stack,padding:space.sm}}>
  <button type="button" style={buttonStyles.secondary} disabled={busy||submitted} onClick={()=>setOpened(v=>!v)}>{opened?'Hide batch dispatch':'Assign multiple native crew visits'}</button>
  {opened&&<><p>Choose two to ten separate milestone visits and eligible team members. Review actual current prerequisites, existing crew and warranty conflicts, and proposed overlapping times. This schedules only internal native visits; no authority booking or notification.</p>
   <button type="button" style={buttonStyles.secondary} disabled={busy||!!review} onClick={load}>Load unassigned native milestones</button>
   {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}{truncated&&<p>Bounded list; further milestones or staff may exist.</p>}
   {milestones?.map(m=><article key={m.milestoneId} style={{...stack,borderTop:'1px solid currentColor',paddingBlock:space.xs}}>
    <label><input type="checkbox" checked={!!choices[m.milestoneId]} disabled={busy||!!review} onChange={e=>{if(e.target.checked)modify(m,{});else setChoices(old=>{const next={...old};delete next[m.milestoneId];return next;});}}/> {m.projectTitle} / {m.milestoneTitle}</label>
    {choices[m.milestoneId]&&<><p>Recorded planning dates {m.plannedStart} to {m.plannedDue} (UTC).</p><label>Assigned worker for {m.milestoneTitle}<select style={field} value={choices[m.milestoneId].assigneeId} disabled={!!review||busy} onChange={e=>modify(m,{assigneeId:e.target.value})}><option value="">Choose actual worker</option>{team.map(w=><option value={w.id} key={w.id}>{w.name}</option>)}</select></label>
     <label>Visit start UTC for {m.milestoneTitle}<input style={field} type="datetime-local" value={choices[m.milestoneId].start} disabled={!!review||busy} onChange={e=>modify(m,{start:e.target.value})}/></label>
     <label>Visit end UTC for {m.milestoneTitle}<input style={field} type="datetime-local" value={choices[m.milestoneId].end} disabled={!!review||busy} onChange={e=>modify(m,{end:e.target.value})}/></label>
     <label>Assignment note for {m.milestoneTitle}<textarea style={field} maxLength={750} value={choices[m.milestoneId].assignmentNote} disabled={!!review||busy} onChange={e=>modify(m,{assignmentNote:e.target.value})}/></label></>}
   </article>)}
   {!!milestones&&!review&&<button type="button" style={buttonStyles.secondary} disabled={!ready||busy} onClick={inspect}>Review all proposed crew windows</button>}
   {review&&<div style={stack}><strong>Exact reviewed internal appointments: {review.body.items.length}</strong><p>All current recorded prerequisites ready, no recorded conflicting windows, and no selected overlapping worker windows. This is not proof of authority availability.</p>
    {!submitted&&<><label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed each actual worker, milestone and internal UTC window.</label><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>{setReview(undefined);setConfirmed(false);}}>Change proposed assignments</button></>}
    <button type="button" style={buttonStyles.primary} disabled={busy||(!confirmed&&!submitted)} onClick={apply}>Record or recover exact crew batch</button>
   </div>}
  </>}
 </section>;
}
