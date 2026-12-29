'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {useAuth} from '@/components/AuthProvider';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Work={id:string;title:string;kind:string;status:string;version:number;due:string|null};
type Receipt={id:string;projectId:string;actorId:string;requestId:string;before:string;after:string;previousVersion:number;nextVersion:number;
 reason:string;reviewSha256:string;commitments:Work[];commitmentsChanged:false;recordedAt:string};
type Review={current:{id:string;title:string;status:string;version:number;targetDate:string;commitments:Work[]};sha256:string;history:Receipt[];historyHasMore:boolean};
type Command={requestId:string;expectedSha256:string;expectedVersion:number;action:'hold'|'resume';reason:string;confirmedUnchangedCommitments:true};
const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const field={minHeight:44,width:'100%',boxSizing:'border-box' as const};
const labels:Record<string,string>={'industry_v1:permit':'Permit follow-up','industry_v1:crew_milestone':'Crew milestone','construction_crew_dispatch_v1':'Crew appointment',
 'industry_v1:closeout':'Turnover requirement','industry_v1:warranty':'Warranty claim','construction_field_punch_v1':'Punch work','industry_v1:inspection':'Scheduled inspection'};
export function ConstructionProjectHold({tenantId,projectId,canWrite,onChanged}:{tenantId:string;projectId:string;canWrite:boolean;onChanged:()=>void|Promise<unknown>}){
 const {user,captureIdentity}=useAuth();
 const [review,setReview]=useState<Review>(),[pending,setPending]=useState<Command>(),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const ctrl=useRef(new AbortController()),running=useRef(false);
 useEffect(()=>{const c=new AbortController();ctrl.current=c;running.current=false;setReview(undefined);setPending(undefined);setBusy(false);setError('');setNotice('');return()=>c.abort();},[tenantId,projectId,user?.id]);
 async function request<T>(body?:Command):Promise<T>{
  const signal=ctrl.current.signal;
  if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Organization changed. Reopen this project.');
  const res=await fetch('/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/hold-review',{signal,cache:'no-store',credentials:'include',
   headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},...(body?{method:'POST',body:JSON.stringify(body)}:{})});
  const packet=await res.json();if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Organization changed. Reopen this project.');
  if(!res.ok)throw Object.assign(Error(packet.error??'Project action unconfirmed.'),{status:res.status});return packet;
 }
 async function run(fn:()=>Promise<void>){
  if(running.current)return;const signal=ctrl.current.signal;running.current=true;setBusy(true);setError('');setNotice('');
  try{await fn();}catch(e){if(!signal.aborted)setError(e instanceof Error?e.message:'Project action unconfirmed.');}
  finally{if(!signal.aborted){running.current=false;setBusy(false);}}
 }
 async function load(){
  if(!user)return;const still=captureIdentity(user);const data=await request<Review>();
  if(!still()||data.current.id!==projectId||!['active','on_hold'].includes(data.current.status)||!Number.isSafeInteger(data.current.version)||
   !/^[a-f0-9]{64}$/.test(data.sha256)||!Array.isArray(data.current.commitments)||data.current.commitments.length>200||!Array.isArray(data.history))
   throw Error('Exact project work could not be verified.');
  setReview(data);
 }
 function update(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(!review||!user||!canWrite||pending||running.current)return;const f=new FormData(e.currentTarget);
  if(f.get('confirmed')!=='on')return;const c:Command={requestId:crypto.randomUUID(),expectedSha256:review.sha256,expectedVersion:review.current.version,
   action:review.current.status==='active'?'hold':'resume',reason:String(f.get('reason')??'').trim(),confirmedUnchangedCommitments:true};
  setPending(c);void run(()=>save(c,false));
 }
 async function save(c:Command,retry:boolean){
  if(!user||!canWrite)return;const still=captureIdentity(user);
  let data:{receipt:Receipt;replayed:boolean};
  try{data=await request(c);}catch(e){if(!retry&&[400,403,404,409].includes((e as {status?:number}).status??0)){setPending(undefined);setReview(undefined);}throw e;}
  if(!still())return;const r=data.receipt;
  if(!r?.id||r.projectId!==projectId||r.actorId!==user.id||r.requestId!==c.requestId||r.previousVersion!==c.expectedVersion||
   r.nextVersion!==c.expectedVersion+1||r.reviewSha256!==c.expectedSha256||r.reason!==c.reason||r.commitmentsChanged!==false||r.after!==(c.action==='hold'?'on_hold':'active')||
   !Array.isArray(r.commitments)||!Number.isFinite(Date.parse(r.recordedAt)))throw Error('Exact project result unconfirmed. Recover the same action.');
  setPending(undefined);setReview(undefined);setNotice('Internal project status recorded. Review existing commitments separately; none were canceled or changed.');
  await onChanged();
 }
 return <section aria-label="Reviewed project hold or resume" style={panel}>
  <h4 style={{margin:0}}>Reviewed project hold or resume</h4>
  <p style={{margin:0}}>Review current recorded commitments before changing the internal project status. Existing jobs, permits, visits, staff appointments and deadlines are not canceled, rescheduled or officially approved by this action.</p>
  <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={busy||!!pending} onClick={()=>void run(load)}>Review current project commitments</button>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
  {review&&<><p><strong>{review.current.status==='active'?'Active project':'Project on hold'}</strong> / Target {review.current.targetDate} / {review.current.commitments.length} recorded open commitments.</p>
   {review.current.commitments.length?<ul>{review.current.commitments.map(w=><li key={w.id}>{labels[w.kind]??w.kind}: {w.title} / {w.status.replaceAll('_',' ')} / {w.due??'No date recorded'}</li>)}</ul>:<p>No open commitments in the reviewed categories.</p>}
   {review.history.length>0&&<details><summary>Recent reviewed project status history</summary><ul>{review.history.map(r=><li key={r.id}>{new Date(r.recordedAt).toLocaleString()} / {r.before} to {r.after} / {r.reason}</li>)}</ul>{review.historyHasMore&&<small>Showing the latest 10 reviewed changes.</small>}</details>}
   {canWrite&&!pending&&<form style={{display:'grid',gap:space.sm}} onSubmit={update}>
    <label>Actual reason for {review.current.status==='active'?'hold':'resume'}<textarea name="reason" required minLength={4} maxLength={750} style={field}/></label>
    <label><input type="checkbox" name="confirmed" required/> I reviewed the recorded commitments and understand they remain unchanged.</label>
    <button type="submit" style={{...buttonStyles.primary,minHeight:44}} disabled={busy}>{review.current.status==='active'?'Record reviewed project hold':'Record reviewed project resume'}</button>
   </form>}
  </>}
  {pending&&<button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={busy} onClick={()=>void run(()=>save(pending,true))}>Recover exact project status action</button>}
 </section>;
}
