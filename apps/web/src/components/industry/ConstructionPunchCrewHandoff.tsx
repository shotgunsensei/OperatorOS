'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Task={id:string;projectId:string;jobTitle:string;title:string;version:number;status:string;location:string;trade:string;assigneeId:string;beforeReference:string;openBlockerId?:string|null};
type Team={id:string;name:string};
type Command={requestId:string;assigneeId:string;reason:string;items:{projectId:string;id:string;expectedVersion:number;expectedAssigneeId:string}[]};
type Fact={projectId:string;id:string;title:string;location:string;trade:string;version:number;status:string;assigneeId:string;before:{id:string;reference:string;observed:string};returned:{id:string;reference:string;observed:string}|null;blockerId:string|null;blockerReason:string|null};
type Review={input:Command;sha256:string;selected:Fact[]};
const root='/api/modules/permit-warranty',path='/punch-agenda/crew-handoff',stack={display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const},field={width:'100%',minHeight:44,boxSizing:'border-box' as const};
export function ConstructionPunchCrewHandoff({tenantId,openJob}:{tenantId:string;openJob:(job:string,id:string)=>void}){
 const [open,setOpen]=useState(false),[rows,setRows]=useState<Task[]>(),[team,setTeam]=useState<Team[]>([]),[worker,setWorker]=useState(''),[ids,setIds]=useState<string[]>([]),[reason,setReason]=useState(''),[review,setReview]=useState<Review>(),[confirmed,setConfirmed]=useState(false),[attempted,setAttempted]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[truncated,setTruncated]=useState(false);
 const active=useRef<AbortController|null>(null);useEffect(()=>()=>active.current?.abort(),[tenantId]);
 const name=(id:string)=>team.find(t=>t.id===id)?.name??'Prior team member';
 async function request(signal:AbortSignal,url:string,body?:object){
  if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Reopen the current organization.');
  const r=await fetch(root+url,{signal,credentials:'same-origin',cache:'no-store',redirect:'error',method:body?'POST':'GET',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});const data=await r.json();
  if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('The organization changed.');if(!r.headers.get('cache-control')?.includes('no-store'))throw Error('Private response unconfirmed.');if(!r.ok)throw Error(data.error??'Exact crew handoff unconfirmed.');return data;
 }
 async function run(fn:(signal:AbortSignal)=>Promise<void>){if(active.current)return;const c=new AbortController();active.current=c;setBusy(true);setError('');try{await fn(c.signal);}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Current crew handoff unavailable.');}finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}}
 function clear(){setReview(undefined);setConfirmed(false);setAttempted(false);}
 function load(){setRows(undefined);setTeam([]);setWorker('');setIds([]);setNotice('');clear();void run(async signal=>{
  const data=await request(signal,'/punch-agenda');if(!Array.isArray(data.rows)||data.rows.length>200||typeof data.truncated!=='boolean')throw Error('Current punch work unconfirmed.');const work=(data.rows as Task[]).filter(r=>['open','rework'].includes(r.status));
  if(work.length){const roster=await request(signal,'/projects/'+encodeURIComponent(work[0].projectId)+'/inspection-corrections/team');if(!Array.isArray(roster.team)||roster.team.some((t:Team)=>!t.id||!t.name))throw Error('Current eligible roster unconfirmed.');setTeam(roster.team);}
  setRows(work);setTruncated(data.truncated);
 });}
 const selected=(rows??[]).filter(r=>ids.includes(r.id)&&r.assigneeId!==worker),eligible=(rows??[]).filter(r=>r.assigneeId!==worker);
 function compare(){if(!worker||selected.length<2||selected.length>20||selected.length!==ids.length||reason.trim().length<4)return;const input={requestId:crypto.randomUUID(),assigneeId:worker,reason:reason.trim(),items:selected.map(r=>({projectId:r.projectId,id:r.id,expectedVersion:r.version,expectedAssigneeId:r.assigneeId}))};void run(async signal=>{
  const data=await request(signal,path+'/review',input);if(!/^[a-f0-9]{64}$/.test(data.sha256)||!Array.isArray(data.selected)||data.selected.length!==selected.length||selected.some((r,i)=>{const f=data.selected[i];return f?.id!==r.id||f.projectId!==r.projectId||f.version!==r.version||f.assigneeId!==r.assigneeId||f.status!==r.status||f.before?.reference!==r.beforeReference||!f.before?.id||f.blockerId!==(r.openBlockerId??null);} ))throw Error('Exact selected handoff review unconfirmed.');setReview({input,sha256:data.sha256,selected:data.selected});setConfirmed(false);
 });}
 function save(readOnly=false){if(!review||(!confirmed&&!attempted))return;const original=review;setAttempted(true);void run(async signal=>{
  const data=await request(signal,readOnly?path+'/receipts/'+encodeURIComponent(original.input.requestId):path+'/apply',readOnly?undefined:{input:original.input,expectedSha256:original.sha256,confirmedHandoffs:true});const r=data.receipt;
  if(!r?.id||r.requestId!==original.input.requestId||r.expectedSha256!==original.sha256||r.assigneeId!==original.input.assigneeId||r.reason!==original.input.reason||!Array.isArray(r.changes)||r.changes.length!==original.selected.length||original.selected.some((f,i)=>{const c=r.changes[i];return c?.projectId!==f.projectId||c.id!==f.id||c.version!==f.version||c.nextVersion!==f.version+1||c.status!==f.status||c.assigneeId!==f.assigneeId||c.newAssigneeId!==original.input.assigneeId||c.before?.id!==f.before.id||c.returned?.id!==f.returned?.id||c.blockerId!==f.blockerId||!c.witnessId;}))throw Error('Exact native handoffs unconfirmed. Recover only the original request.');
  setNotice('Confirmed '+r.changes.length+' assignments transferred to '+name(r.assigneeId)+'. Existing blockers remain; fresh worker proof is required.');clear();setRows(undefined);setIds([]);
 });}
 return <section aria-label="Cross-job crew handoffs" style={{...cardStyle,...stack,padding:space.sm}}>
  <button type="button" style={buttonStyles.secondary} disabled={busy||attempted} aria-expanded={open} onClick={()=>setOpen(v=>!v)}>{open?'Hide crew handoff desk':'Rebalance punch assignments across jobs'}</button>
  {open&&<><p>When a crew member is unavailable, transfer two to twenty actual open or returned assignments to one eligible replacement. Every job retains its own evidence, unresolved blockers and native handoff history.</p><button type="button" style={buttonStyles.secondary} disabled={busy||attempted} onClick={load}>Load current assignments and workers</button>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}{truncated&&<p>Only the first 200 prioritized records were inspected.</p>}
  {rows&&<><label>Replacement worker<select style={field} disabled={busy||!!review} value={worker} onChange={e=>{setWorker(e.target.value);setIds([]);clear();}}><option value="">Select current eligible worker</option>{team.map(t=><option key={t.id} value={t.id}>{t.name}{team.filter(x=>x.name===t.name).length>1?' · '+t.id:''}</option>)}</select></label>
   {worker&&eligible.map(r=><article key={r.id} style={{...stack,borderTop:'1px solid currentColor',paddingBlock:space.xs}}><label><input type="checkbox" checked={ids.includes(r.id)} disabled={busy||!!review||(!ids.includes(r.id)&&ids.length>=20)} onChange={e=>setIds(old=>e.target.checked?[...old,r.id]:old.filter(x=>x!==r.id))}/> <strong>{r.jobTitle} / {r.title}</strong></label><span>{r.location} · {r.trade} · {name(r.assigneeId)} · {r.status==='rework'?'Returned':'Open'}{r.openBlockerId?' · Blocked':''}</span><button type="button" style={buttonStyles.secondary} disabled={busy||!!review} onClick={()=>openJob(r.projectId,r.id)}>Open original item</button></article>)}
   <label>Actual reason for crew change<textarea style={field} maxLength={750} disabled={busy||!!review} value={reason} onChange={e=>setReason(e.target.value)}/></label>
   {!review&&<button type="button" style={buttonStyles.primary} disabled={busy||selected.length<2||reason.trim().length<4} onClick={compare}>Review {selected.length} selected handoffs</button>}
  </>}
  {review&&<div style={stack}><strong>Transfer {review.selected.length} assignments to {name(review.input.assigneeId)}</strong>{review.selected.map(f=><p key={f.id}>{f.title} · {f.location} / {f.trade}; original proof {f.before.reference}{f.returned?' · Returned proof '+f.returned.reference:''}{f.blockerId?' · Blocker remains: '+f.blockerReason:''}</p>)}
   {!attempted&&<><label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed each actual assignment and understand that fresh after-work proof remains required.</label><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={clear}>Change selection</button></>}
   <button type="button" style={buttonStyles.primary} disabled={busy||(!confirmed&&!attempted)} onClick={()=>save()}>{attempted?'Retry same exact handoffs':'Transfer reviewed assignments'}</button>{attempted&&<button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>save(true)}>Recover original handoff receipt (read-only)</button>}
  </div>}
  </>}
 </section>;
}
