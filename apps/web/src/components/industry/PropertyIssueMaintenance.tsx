'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,space} from '@/lib/design-tokens';
type Source={id:string;unitId:string;revision:number;digest:string};
type Command={revision:number;digest:string;title:string;description:string;category:string;priority:string;dueDate:string;operationalOnlyConfirmed:true};
type Receipt={issueId:string;unitId:string;workId:string;revision:number;sourceDigest:string;commandDigest:string;title:string;description:string;category:string;priority:string;dueDate:string};
const field={display:'grid',gap:space.sm,minWidth:0} as const;
export default function PropertyIssueMaintenance({tenantId,issue,disabled,onSaved}:{tenantId:string;issue:Source;disabled:boolean;onSaved:()=>void}){
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[saved,setSaved]=useState<string|null>(null),[pending,setPending]=useState<Command|null>(null),[stale,setStale]=useState(false);
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[]);
 const locked=disabled||busy||!!pending||!!saved||stale;
 async function submitCommand(body:Command){
  if(disabled||active.current||saved||stale)return;
  const c=new AbortController();active.current=c;setBusy(true);setError('');let terminal=false;
  try{
   if(getActiveTenantId()!==tenantId)throw Error('Organization changed.');
   const res=await fetch('/api/modules/hoa-property-management/issue-cure/'+encodeURIComponent(issue.id)+'/create-maintenance',
    {method:'PUT',signal:c.signal,cache:'no-store',credentials:'same-origin',redirect:'error',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify(body)});
   if(getActiveTenantId()!==tenantId)throw Error('Organization changed.');
   if(!res.ok){
    if([400,401,403,404,409].includes(res.status)){terminal=true;setPending(null);setStale(true);}
    throw Error(res.status===409?'The issue or maintenance scope changed. Reopen the exact issue before retrying.':'Could not confirm the work order.');
   }
   const payload=await res.json() as {receipt:Receipt};
   if(c.signal.aborted)return;
   const r=payload.receipt;
   if(!r||r.issueId!==issue.id||r.unitId!==issue.unitId||r.revision!==body.revision||r.sourceDigest!==body.digest||
     r.title!==body.title||r.description!==body.description||r.category!==body.category||r.priority!==body.priority||r.dueDate!==body.dueDate||
     !/^[a-f0-9]{64}$/.test(r.commandDigest)||!/^[a-f0-9-]{36}$/i.test(r.workId))throw Error('The exact operational order could not be confirmed.');
   setSaved(r.workId);setPending(null);onSaved();
  }catch(e){if(!c.signal.aborted){setError(e instanceof Error?e.message:'Could not confirm work.');if(!terminal)setPending(current=>current??body);}}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 function submit(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(locked)return;
  const form=new FormData(e.currentTarget),value=(k:string)=>String(form.get(k)??'').trim();
  if(form.get('confirmed')!=='on')return;
  const body:Command={revision:issue.revision,digest:issue.digest,title:value('title'),description:value('description'),category:value('category'),priority:value('priority'),dueDate:value('due'),operationalOnlyConfirmed:true};
  setPending(body);void submitCommand(body);
 }
 return <form aria-label="Create operational maintenance from internal issue" style={field} onSubmit={submit}>
  <h4>Record separate maintenance work</h4>
  <p>Enter only the practical repair scope for operational staff. Do not include resident details, issue allegations, private evidence, names, or legal conclusions. Nothing is copied from the private issue. This does not close, resolve, or dispatch the issue.</p>
  {error&&<p role="alert">{error}</p>}
  {saved&&<p role="status">Unassigned maintenance recorded: {saved}. Use the maintenance work board for assignment and independent acceptance.</p>}
  {pending&&!stale&&<button type="button" disabled={disabled||busy} style={buttonStyles.secondary} onClick={()=>void submitCommand(pending)}>Retry exact operational work order</button>}
  {stale&&<button type="button" disabled={disabled||busy} style={buttonStyles.secondary} onClick={onSaved}>Reopen current issue</button>}
  <label style={field}>Operational work title<input name="title" minLength={4} maxLength={160} required disabled={locked}/></label>
  <label style={field}>Operational repair scope<textarea name="description" minLength={10} maxLength={2000} required rows={3} disabled={locked}/></label>
  <label style={field}>Repair category<select name="category" required disabled={locked}><option value="other">Other</option><option value="plumbing">Plumbing</option><option value="electrical">Electrical</option><option value="exterior">Exterior</option><option value="grounds">Grounds</option><option value="common_area">Common area</option></select></label>
  <label style={field}>Repair priority<select name="priority" disabled={locked}><option value="standard">Standard</option><option value="planned">Planned</option><option value="urgent">Urgent</option></select></label>
  <label style={field}>Operational work due date<input name="due" type="date" min="2000-01-01" max="2099-12-31" required disabled={locked}/></label>
  <label><input name="confirmed" type="checkbox" required disabled={locked}/> I verified an actual separate repair need and entered only operational work details.</label>
  <button style={buttonStyles.primary} disabled={locked}>Record unassigned maintenance work</button>
 </form>;
}
