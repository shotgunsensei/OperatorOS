'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,space} from '@/lib/design-tokens';
type Source={id:string;unitId:string;revision:number;digest:string};
type Basis={workId:string;workVersion:number;workDigest:string};
type Command=Basis&{revision:number;issueDigest:string;evidenceId:string;notes:string;performedConfirmed:true};
type Response={issue:{id:string;unitId:string;revision:number;status:string};evidence:{id:string;kind:string;sourceRef:string;notes:string};link:{issueId:string;unitId:string;workId:string;workVersion:number;workDigest:string;issueDigest:string;evidenceId:string;fromRevision:number;revision:number;notesDigest:string;commandDigest:string}};
const field={display:'grid',gap:space.sm,minWidth:0} as const;
export default function PropertyIssueMaintenanceCheck({tenantId,issue,basis,disabled,onChanged}:{tenantId:string;issue:Source;basis:Basis;disabled:boolean;onChanged:()=>void}){
 const active=useRef<AbortController|null>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[pending,setPending]=useState<Command|null>(null),[stale,setStale]=useState(false);
 useEffect(()=>()=>active.current?.abort(),[]);
 const locked=disabled||busy||!!pending||stale;
 async function send(body:Command){
  if(disabled||active.current||stale)return;
  const c=new AbortController();active.current=c;setBusy(true);setError('');let terminal=false;
  try{
   if(getActiveTenantId()!==tenantId)throw Error('Organization changed.');
   const res=await fetch('/api/modules/hoa-property-management/issue-cure/'+encodeURIComponent(issue.id)+'/accepted-maintenance-check',{
    method:'PUT',signal:c.signal,cache:'no-store',credentials:'same-origin',redirect:'error',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify(body)});
   if(getActiveTenantId()!==tenantId)throw Error('Organization changed.');
   if(!res.ok){if([400,401,403,404,409].includes(res.status)){terminal=true;setPending(null);setStale(true);}throw Error('The exact accepted work or current issue check could not be confirmed.');}
   const r=await res.json() as Response;if(c.signal.aborted)return;
   const l=r.link,e=r.evidence,i=r.issue;
   if(!l||!e||!i||i.id!==issue.id||i.unitId!==issue.unitId||i.revision<body.revision+1||l.issueId!==issue.id||l.unitId!==issue.unitId||
    l.workId!==body.workId||l.workVersion!==body.workVersion||l.workDigest!==body.workDigest||l.issueDigest!==body.issueDigest||
    l.evidenceId!==body.evidenceId||l.fromRevision!==body.revision||l.revision!==body.revision+1||
    e.id!==body.evidenceId||e.kind!=='cure_check'||e.sourceRef!=='WORK-'+body.workId||e.notes!==body.notes||!/^[a-f0-9]{64}$/.test(l.commandDigest))throw Error('Exact check receipt not verified.');
   setPending(null);onChanged();
  }catch(e){if(!c.signal.aborted){setError(e instanceof Error?e.message:'Could not confirm the field check.');if(!terminal)setPending(body);}}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 function submit(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(locked)return;
  const form=new FormData(e.currentTarget);if(form.get('confirmed')!=='on')return;
  const body:Command={...basis,revision:issue.revision,issueDigest:issue.digest,evidenceId:crypto.randomUUID(),notes:String(form.get('notes')??'').trim(),performedConfirmed:true};
  setPending(body);void send(body);
 }
 return <form aria-label="Record performed post-repair check" style={field} onSubmit={submit}>
  <h4>Record actual post-repair field check</h4>
  <p>Linked maintenance has an independently accepted native work record at version {basis.workVersion}. Record only what you personally checked after the repair. This is not a resolved issue or legal finding; separate independent issue review remains required.</p>
  {error&&<p role="alert">{error}</p>}
  {pending&&!stale&&<button type="button" disabled={busy||disabled} style={buttonStyles.secondary} onClick={()=>void send(pending)}>Retry exact field check</button>}
  {stale&&<button type="button" disabled={busy||disabled} style={buttonStyles.secondary} onClick={onChanged}>Reopen exact issue</button>}
  <label style={field}>Actual field-check observation<textarea name="notes" minLength={5} maxLength={600} rows={3} required disabled={locked}/></label>
  <label><input name="confirmed" type="checkbox" required disabled={locked}/> I personally performed this post-repair check and recorded the actual observation above.</label>
  <button disabled={locked} style={buttonStyles.primary}>Record performed field check</button>
 </form>;
}
