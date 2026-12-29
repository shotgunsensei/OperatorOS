'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Command={requestId:string;expectedVersion:number;expectedDigest:string;previousReviewerId:string;replacementReviewerId:string;reason:string;unchangedProposalConfirmed:true};
export type ReviewerRecoveryReceipt={draftId:string;requestId:string;previousVersion:number;previousDigest:string;previousReviewerId:string;replacementReviewerId:string;newVersion:number;newDigest:string;previousStatus:'draft'|'reviewed';reason:string;recordedAt:string};
export default function PropertyAdvisoryReviewerRecovery({tenantId,draftId,version,digest,reviewerId,officers,disabled,onChanged}:{tenantId:string;draftId:string;version:number;digest:string;reviewerId:string;officers:{id:string;name:string}[];disabled:boolean;onChanged:()=>void}){
 const [pending,setPending]=useState<Command|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[]);
 async function run(command:Command,recover=false){
  if(disabled||active.current||getActiveTenantId()!==tenantId)return;const ctl=new AbortController();active.current=ctl;setBusy(true);setPending(command);setMessage('');
  try{
   const res=await fetch('/api/modules/hoa-property-management/advisory-polls/drafts/'+encodeURIComponent(draftId)+'/replace-unavailable-reviewer'+(recover?'/'+encodeURIComponent(command.requestId):''),{method:recover?'GET':'PUT',cache:'no-store',credentials:'same-origin',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,...(!recover?{'Content-Type':'application/json'}:{})},...(!recover?{body:JSON.stringify(command)}:{})});
   if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;if(!res.ok){if([401,403,404].includes(res.status)||!pending&&!recover&&[400,409].includes(res.status))setPending(null);throw Error();}
   const r:ReviewerRecoveryReceipt=await res.json();if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
   if(r.draftId!==draftId||r.requestId!==command.requestId||r.previousVersion!==version||r.previousDigest!==digest||r.previousReviewerId!==reviewerId||r.replacementReviewerId!==command.replacementReviewerId||r.newVersion!==version+1||r.reason!==command.reason||!/^[a-f0-9]{64}$/.test(r.newDigest))throw Error();
   setPending(null);setMessage('Exact unchanged private proposal moved to a replacement reviewer. Fresh independent review is required; no poll opened.');onChanged();
  }catch{if(!ctl.signal.aborted)setMessage('Exact reviewer recovery could not be confirmed. Check the original receipt before another action.');}
  finally{if(active.current===ctl){active.current=null;if(!ctl.signal.aborted)setBusy(false);}}
 }
 function submit(e:FormEvent<HTMLFormElement>){e.preventDefault();if(pending)return;const f=new FormData(e.currentTarget),replacement=String(f.get('replacement'));if(f.get('confirm')==='on'&&officers.some(o=>o.id===replacement)&&replacement!==reviewerId)void run({requestId:crypto.randomUUID(),expectedVersion:version,expectedDigest:digest,previousReviewerId:reviewerId,replacementReviewerId:replacement,reason:String(f.get('reason')).trim(),unchangedProposalConfirmed:true});}
 return <details style={{...cardStyle,padding:space.md,minWidth:0}}><summary>Recover unavailable independent reviewer</summary><p>Keep this exact nonbinding question, choices and proposed roster unchanged. The previous review is retained privately, but a fresh independent review is required before any poll can open.</p><form onSubmit={submit} style={{display:'grid',gap:space.sm}}>
 <fieldset disabled={busy||disabled||!!pending} style={{display:'grid',gap:space.sm,minWidth:0}}><label>Current eligible independent replacement <select name="replacement" required defaultValue=""><option value="">Choose a different officer</option>{officers.filter(o=>o.id!==reviewerId).map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select></label>
 <label>Reason for reviewer replacement<textarea name="reason" minLength={8} maxLength={500} rows={3} required/></label><label><input name="confirm" type="checkbox" required/> Confirm unchanged proposal and eligibility, with a fresh review required.</label></fieldset>
 {pending?<><button type="button" disabled={busy||disabled} style={buttonStyles.primary} onClick={()=>void run(pending,true)}>Check original reviewer recovery</button><button type="button" disabled={busy||disabled} style={buttonStyles.secondary} onClick={()=>void run(pending)}>Retry exact reviewer recovery</button></>:<button disabled={busy||disabled} style={buttonStyles.primary}>Assign replacement reviewer</button>}</form>{message&&<p role="status">{message}</p>}
 </details>;
}
