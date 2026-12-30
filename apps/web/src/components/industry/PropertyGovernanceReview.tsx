'use client';
import {useEffect,useState,useRef,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Kind='visit'|'guideline'|'hearing'|'term'|'advisory';
type Policy={documentId:string;title:string;revision:number;digest:string};
type Details={kind:Kind;officerId?:string;[key:string]:unknown};
type RecordRow={id:string;sourceRevision:number;authorId:string;reviewerId:string;digest:string;status:string;details:Details;reason:string|null};
type Desk={actorId:string;source:{digest:string;revision:number;authorId?:string;reviewerId?:string;policy?:Policy;items?:{id:string;ownerId:string}[];officerIds?:string[];startAt?:string;endAt?:string};policies:Policy[];officers:{id:string;name:string}[];records:RecordRow[];canPrepare:boolean};
const root='/api/modules/hoa-property-management/governance-review';
const titles={visit:'Actual visit observation and sign-off',guideline:'Exact guideline checklist',hearing:'Private hearing and cure record',term:'Internal term designation and expiring handoff',advisory:'Nonbinding eligibility and policy review'};
const field={display:'grid',gap:4,minWidth:0} as const;
const val=(f:FormData,k:string)=>String(f.get(k)??'').trim();
export default function PropertyGovernanceReview({tenantId,kind,sourceId,sourceVersion}:{tenantId:string;kind:Kind;sourceId:string;sourceVersion?:number}){
 return <DeskView key={[tenantId,kind,sourceId,sourceVersion].join(':')} tenantId={tenantId} kind={kind} sourceId={sourceId}/>;
}
function DeskView({tenantId,kind,sourceId}:{tenantId:string;kind:Kind;sourceId:string}){
 const [desk,setDesk]=useState<Desk|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[open,setOpen]=useState(false);
 const [pending,setPending]=useState<{path:string;body:unknown}|null>(null);
 const abort=useRef(new AbortController()),path=root+'/'+kind+'/'+encodeURIComponent(sourceId);
 async function request(url:string,body?:unknown){if(getActiveTenantId()!==tenantId)throw Error();const r=await fetch(url,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',signal:abort.current.signal,redirect:'error',headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});if(!r.ok||getActiveTenantId()!==tenantId)throw Error();return r.json();}
 async function refresh(){const d=await request(path) as Desk;if(!d.source?.digest||!Array.isArray(d.records))throw Error();setDesk(d);}
 useEffect(()=>{abort.current=new AbortController();void refresh().catch(()=>{});return()=>abort.current.abort();},[tenantId,kind,sourceId]);
 if(!desk)return null;
 const name=(id:string)=>desk.officers.find(x=>x.id===id)?.name??'Previously eligible officer';
 const blocked=busy||!!pending;
 async function send(url:string,body:unknown){setBusy(true);setPending({path:url,body});setMessage('');try{await request(url,body);await refresh();setPending(null);setMessage('Exact internal receipt confirmed.');}catch{setMessage('Result unconfirmed. Retry the identical request or refresh; do not submit a different one.');}finally{setBusy(false);}}
 function prepare(e:FormEvent<HTMLFormElement>){e.preventDefault();const f=new FormData(e.currentTarget);
  try{let details:Details={kind};const choose=desk?.policies.find(p=>p.documentId===val(f,'policy')),policy=choose?{documentId:choose.documentId,revision:choose.revision,digest:choose.digest}:null;
   const iso=(k:string)=>new Date(val(f,k)).toISOString();
   if(kind==='visit')details={kind,arrivedAt:iso('arrived'),departedAt:iso('departed'),outcome:val(f,'outcome'),observation:val(f,'observation')};
   if(kind==='guideline')details={kind,checks:val(f,'checks').split(/\r?\n/).filter(Boolean).map(row=>{const [section,result,...evidence]=row.split('|').map(x=>x.trim());if(!section||!result||!evidence.length)throw Error();return {section,result,evidence:evidence.join('|')};})};
   if(kind==='hearing')details={kind,policy,scheduledAt:iso('scheduled'),observedAt:iso('observed'),outcome:val(f,'outcome'),recordReference:val(f,'recordReference'),cureProposal:val(f,'cureProposal')};
   if(kind==='term'){const item=desk?.source.items?.find(i=>i.id===val(f,'action'));if(!item)throw Error();details={kind,policy,actionId:item.id,officerId:item.ownerId,role:val(f,'role'),startsOn:val(f,'starts'),endsOn:val(f,'ends'),handoff:val(f,'handoff')};}
   if(kind==='advisory')details={kind,policy,eligibilityBasis:val(f,'basis'),requireActiveTerms:f.get('terms')==='on',nonbindingConfirmed:true};
   if(!desk)throw Error();void send(path,{requestId:crypto.randomUUID(),expectedDigest:desk.source.digest,reviewerId:desk.source.reviewerId??val(f,'reviewer'),details,confirmed:true});
  }catch{setMessage('Complete all exact source and review fields.');}
 }
 function transition(e:FormEvent<HTMLFormElement>,r:RecordRow){e.preventDefault();const f=new FormData(e.currentTarget);void send(path+'/'+r.id,{requestId:crypto.randomUUID(),digest:r.digest,action:val(f,'action'),reason:val(f,'reason'),confirmed:true});}
 return <section style={{...cardStyle,display:'grid',gap:space.sm,minWidth:0}} aria-label={titles[kind]}>
  <button type="button" aria-expanded={open} style={buttonStyles.secondary} onClick={()=>setOpen(v=>!v)}>{titles[kind]}</button>
  {open&&<><p>Private internal record, bound to current source version {desk.source.revision}. It does not authorize external booking, access, notice, fines, legal findings, office or binding election.</p>
  {desk.canPrepare&&<form onSubmit={prepare} style={{display:'grid',gap:space.sm}}>
   {desk.source.reviewerId?<p>Exact assigned reviewer: {name(desk.source.reviewerId)}</p>:<label style={field}>Independent reviewer<select name="reviewer" required disabled={blocked}><option value="">Choose a different eligible officer</option>{desk.officers.filter(o=>o.id!==desk.actorId).map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select></label>}
   {['hearing','term','advisory'].includes(kind)&&<label style={field}>Current indexed policy edition<select name="policy" required disabled={blocked}><option value="">Choose actual approved policy</option>{desk.policies.map(p=><option key={p.documentId} value={p.documentId}>{p.title} · revision {p.revision}</option>)}</select></label>}
   {kind==='visit'&&<><p>Proposed UTC window: {desk.source.startAt} to {desk.source.endAt}. Record actual observed times in this device's local time.</p>
    <label style={field}>Observed arrival<input type="datetime-local" name="arrived" required disabled={blocked}/></label><label style={field}>Observed departure<input type="datetime-local" name="departed" required disabled={blocked}/></label>
    <label style={field}>Observation<select name="outcome" required disabled={blocked}><option value="observed_complete">Observed work complete</option><option value="observed_incomplete">Observed work incomplete</option><option value="no_access">Observed no access</option></select></label>
    <label style={field}>Physical observation<textarea name="observation" required minLength={8} maxLength={500} disabled={blocked}/></label></>}
   {kind==='guideline'&&<><p>Checklist must cite the exact indexed guideline sections. No automatic recommendation.</p><label style={field}>One section | meets, exception or not_applicable | evidence per line<textarea name="checks" required rows={6} disabled={blocked}/></label></>}
   {kind==='hearing'&&<><label style={field}>Previously scheduled internal time<input name="scheduled" type="datetime-local" required disabled={blocked}/></label>
    <label style={field}>Observed time<input name="observed" type="datetime-local" required disabled={blocked}/></label>
    <label style={field}>Internal outcome<select name="outcome" required disabled={blocked}><option value="heard">Heard</option><option value="adjourned">Adjourned</option><option value="not_held">Not held</option></select></label>
    <label style={field}>Exact private hearing record reference<textarea name="recordReference" minLength={8} maxLength={500} required disabled={blocked}/></label><label style={field}>Cure or follow-up proposal (not a legal outcome)<textarea name="cureProposal" required minLength={8} maxLength={500} disabled={blocked}/></label></>}
   {kind==='term'&&<><label style={field}>Recorded signed action and assigned officer<select name="action" required disabled={blocked}><option value="">Choose signed action</option>{desk.source.items?.map(i=><option key={i.id} value={i.id}>{name(i.ownerId)} · {i.id.slice(0,8)}</option>)}</select></label>
    <label style={field}>Internal responsibility<select name="role" required disabled={blocked}><option value="records">Records</option><option value="maintenance">Maintenance</option><option value="finance">Finance coordination</option><option value="board_coordination">Board coordination</option></select></label>
    <label style={field}>Starts<input name="starts" type="date" required disabled={blocked}/></label><label style={field}>Expires<input name="ends" type="date" required disabled={blocked}/></label>
    <label style={field}>Private handoff responsibilities<textarea name="handoff" minLength={8} maxLength={500} required disabled={blocked}/></label></>}
   {kind==='advisory'&&<><p>Review the exact proposed roster ({desk.source.officerIds?.length??0}) and policy; no binding, weighted or proxy voting authority.</p><label style={field}>Eligibility evidence and governing rationale<textarea name="basis" required minLength={8} maxLength={500} disabled={blocked}/></label><label><input name="terms" type="checkbox" disabled={blocked}/> Require current acknowledged internal term designation for every proposed officer</label></>}
   <label><input type="checkbox" required disabled={blocked}/> I confirm the exact current source and internal-only scope.</label><button style={buttonStyles.primary} disabled={blocked}>Prepare for independent review</button>
  </form>}
  {desk.records.map(r=><section key={r.id} style={{...cardStyle,display:'grid',gap:space.sm}}>
   <h4>{r.status} · source version {r.sourceRevision}</h4><p>Prepared by {name(r.authorId)} · reviewed by {name(r.reviewerId)}</p>
   <pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{JSON.stringify(r.details,null,2)}</pre>{r.reason&&<p>{r.reason}</p>}
   {((r.status==='pending'&&[r.authorId,r.reviewerId].includes(desk.actorId))||(['accepted','acknowledged'].includes(r.status)&&[r.authorId,r.reviewerId].includes(desk.actorId))||kind==='term'&&r.status==='accepted'&&r.details.officerId===desk.actorId)&&
    <form onSubmit={e=>transition(e,r)} style={{display:'grid',gap:space.sm}}>
    <label style={field}>Exact action<select name="action" required disabled={blocked}><option value="">Choose action</option>{r.status==='pending'&&r.reviewerId===desk.actorId&&<><option value="accept">Independently accept internal record</option><option value="return">Return for correction</option></>}
     {kind==='term'&&r.status==='accepted'&&r.details.officerId===desk.actorId&&<option value="acknowledge">Acknowledge term handoff</option>}
     {['pending','accepted','acknowledged'].includes(r.status)&&[r.authorId,r.reviewerId].includes(desk.actorId)&&<option value="withdraw">Withdraw exact record</option>}</select></label>
    <label style={field}>Reason / sign-off note<textarea name="reason" minLength={8} maxLength={500} required disabled={blocked}/></label><label><input type="checkbox" required disabled={blocked}/> Confirm exact internal record and no external authority.</label><button style={buttonStyles.secondary} disabled={blocked}>Save exact action</button></form>}
  </section>)}
  {message&&<p role="status">{message}</p>}{pending&&<button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void send(pending.path,pending.body)}>Retry exact original action</button>}
  <button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void refresh().catch(()=>setMessage('Current source unavailable.'))}>Refresh exact source</button></>}
 </section>;
}
