'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
type Candidate={id:string;version:number;description:string};
type Options={caseId:string;caseVersion:number;options:Candidate[];more:boolean;current:{targetId:string;targetVersion:number;sourceVersion:number}|null};
type Command={expectedVersion:number;targetId:string;targetVersion:number;requestId:string;reviewConfirmed:true};
const card={display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere' as const,padding:12,border:'1px solid currentColor',borderRadius:8};
export default function PropertyCaseDuplicateReview({tenantId,caseId,caseVersion,disabled,onChanged}:{tenantId:string;caseId:string;caseVersion:number;disabled:boolean;onChanged:()=>void}){
 const [desk,setDesk]=useState<Options|null>(null),[chosen,setChosen]=useState(''),[checked,setChecked]=useState(false),[pending,setPending]=useState<Command|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[note,setNote]=useState('');
 const active=useRef<AbortController|null>(null);useEffect(()=>()=>active.current?.abort(),[]);
 const path='/api/modules/hoa-property-management/private-cases/'+encodeURIComponent(caseId);
 async function request<T>(signal:AbortSignal,suffix:string,data?:Command):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw 403;
  const r=await fetch(path+suffix,{method:data?'PUT':'GET',signal,credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,...(data?{'Content-Type':'application/json'}:{})},...(data?{body:JSON.stringify(data)}:{})});
  if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||getActiveTenantId()!==tenantId)throw r.status;
  return await r.json() as T;
 }
 async function review(command?:Command){
  if(active.current||disabled)return;const c=new AbortController();active.current=c;setBusy(true);setError('');setNote('');
  try{
   const original=command??pending;
   if(command){setPending(command);await request(c.signal,'/duplicate-link',command);}
   const d=await request<Options>(c.signal,'/duplicate-options');
   if(c.signal.aborted||getActiveTenantId()!==tenantId)return;
   if(d.caseId!==caseId||!Array.isArray(d.options)||!Number.isSafeInteger(d.caseVersion))throw 409;
   if(original&&(!d.current||d.current.sourceVersion!==original.expectedVersion+1||d.current.targetId!==original.targetId||d.current.targetVersion!==original.targetVersion))throw 409;
   if(!original&&d.caseVersion!==caseVersion){onChanged();throw 409;}
   setDesk(d);setChosen('');setChecked(false);
   if(original){setPending(null);setNote('Exact private duplicate relation confirmed; neither report was closed.');onChanged();}
  }catch{if(!c.signal.aborted){setDesk(null);setError('The exact relation was not confirmed. Check the elected report again before another review.');}}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 const target=desk?.options.find(o=>o.id===chosen);
 return <section style={card} aria-label="Review duplicate resident report">
  <h3>Review a possible duplicate report</h3><p>Respond to the resident’s own duplicate closure request by linking only another active report by the same resident at the same managed unit, assigned to you. This remains private; it neither merges nor closes either report.</p>
  <button type="button" disabled={disabled||busy} onClick={()=>void review()}>{pending?'Check exact saved relation':'Review eligible same-resident reports'}</button>
  {error&&<p role="alert">{error}</p>}{note&&<p role="status">{note}</p>}
  {!!desk?.current&&<p>Current reviewed relation points to another exact active assigned report. Reopen the closure thread to make a separate decision.</p>}
  {desk&&!desk.current&&!pending&&<form style={card} onSubmit={e=>{e.preventDefault();if(!checked||!target||desk.caseVersion!==caseVersion)return;void review({expectedVersion:desk.caseVersion,targetId:target.id,targetVersion:target.version,requestId:crypto.randomUUID(),reviewConfirmed:true});}}>
   <label>Other assigned report<select required value={chosen} disabled={busy||disabled} onChange={e=>{setChosen(e.target.value);setChecked(false);}} style={{display:'block',width:'100%'}}><option value="">Choose exact active report</option>{desk.options.map(s=><option key={s.id} value={s.id}>{s.id} / revision {s.version}</option>)}</select></label>
   {target&&<p>{target.description}</p>}{desk.more&&<p>Only the first 20 eligible reports are shown.</p>}
   <label><input type="checkbox" checked={checked} disabled={busy||disabled||!target} onChange={e=>setChecked(e.target.checked)}/> I reviewed the exact two reports; record this private duplicate relation only.</label>
   <button type="submit" disabled={busy||disabled||!checked||!target}>Record reviewed duplicate relation</button></form>}
  {pending&&<button type="button" disabled={busy||disabled} onClick={()=>{setPending(null);setDesk(null);onChanged();}}>Reopen current review without repeating the write</button>}
 </section>;
}
