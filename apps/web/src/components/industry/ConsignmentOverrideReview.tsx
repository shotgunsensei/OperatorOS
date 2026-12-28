'use client';
import {useState,useRef,useEffect,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';
type Evidence={kind:'split_exception';reference:string;tag:string;baseShareBps:number;exceptionShareBps:number;askingCents:number;reason:string}|{kind:'checkout_pricing';reference:string;itemCount:number;listedCents:number;discountCents:number;proceedsCents:number;taxCents:number;taxRateBps:number;reason:string};
type Proof={sourceId:string;sourceVersion:number;sourceDigest:string;evidence:Evidence;role:'owner_admin'|'delegated_manager';sourceRecordedByMe:boolean;canReview:boolean;review:null|{id:string;outcome:string;reference:string;reason:string;reviewedOn:string;reviewerRole:string;recordedByMe:boolean}};
type Attempt={sourceVersion:number;sourceDigest:string;outcome:string;reference:string;reason:string;reviewed:true};
const panel={...cardStyle,padding:space.md,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const money=(n:number)=>'$'+(n/100).toFixed(2),percent=(n:number)=>(n/100).toFixed(2)+'%';
const roleLabel=(r:string)=>r==='owner_admin'?'Owner / admin':'Delegated manager';
const whole=(n:unknown)=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0;
const id=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
function valid(p:Proof,source:IndustryRecord){
 if(!p||p.sourceId!==source.id||p.sourceVersion!==source.version||! /^[a-f0-9]{64}$/.test(p.sourceDigest)||!['owner_admin','delegated_manager'].includes(p.role)||typeof p.sourceRecordedByMe!=='boolean'||typeof p.canReview!=='boolean'||p.sourceRecordedByMe&&p.canReview||p.review&&p.canReview||!p.evidence||typeof p.evidence.reference!=='string'||typeof p.evidence.reason!=='string')return false;
 const e=p.evidence;
 if(source.kind==='intake_split_exception'){
  if(e.kind!=='split_exception'||e.reference!==source.data.reference||e.tag!==source.data.sku||e.baseShareBps!==source.data.baseShareBps||e.exceptionShareBps!==source.data.exceptionShareBps||e.askingCents!==source.data.askingCents||e.reason!==source.data.reason)return false;
 }else if(e.kind!=='checkout_pricing'||e.reference!==source.data.tenderReference||e.itemCount!==source.data.itemCount||e.proceedsCents!==source.data.proceedsCents||e.taxCents!==source.data.externalTaxCents||
    ![e.listedCents,e.discountCents,e.proceedsCents,e.taxCents,e.taxRateBps].every(whole)||e.listedCents-e.discountCents!==e.proceedsCents)return false;
 return p.review===null||!!p.review&&id(p.review.id)&&['verified','needs_followup'].includes(p.review.outcome)&&typeof p.review.reference==='string'&&typeof p.review.reason==='string'&&typeof p.review.reviewedOn==='string'&&['owner_admin','delegated_manager'].includes(p.review.reviewerRole)&&typeof p.review.recordedByMe==='boolean';
}
export default function ConsignmentOverrideReview({tenantId,records,canEdit}:{tenantId:string;records:IndustryRecord[];canEdit:boolean}){
 const [selected,setSelected]=useState(''),[proof,setProof]=useState<Proof|null>(null),[pending,setPending]=useState<Attempt|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const ctl=useRef<AbortController|null>(null);useEffect(()=>()=>ctl.current?.abort(),[]);
 const sources=records.filter(r=>r.tenantId===tenantId&&r.status==='recorded'&&(r.kind==='intake_split_exception'||r.kind==='recorded_cart'&&typeof r.data.pricingReview==='string'));
 const source=sources.find(r=>r.id===selected),current=proof&&source&&valid(proof,source)?proof:null;
 async function request(event?:FormEvent<HTMLFormElement>){
  event?.preventDefault();if(ctl.current||!source||getActiveTenantId()!==tenantId||event&&(!canEdit||!current?.canReview||pending))return;
  const f=event?new FormData(event.currentTarget):null;
  const attempt=f&&current?{sourceVersion:current.sourceVersion,sourceDigest:current.sourceDigest,outcome:String(f.get('outcome')??''),reference:String(f.get('reference')??'').trim().toUpperCase(),reason:String(f.get('reason')??'').trim(),reviewed:true as const}:pending;
  if(f&&f.get('verified')!=='on')return;
  const c=new AbortController();ctl.current=c;setBusy(true);setError('');setNotice('');setProof(null);
  try{
   const res=await fetch('/api/modules/consignment/industry-operations/override-review/'+encodeURIComponent(source.id),{credentials:'same-origin',cache:'no-store',signal:c.signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},...(f?{method:'POST',body:JSON.stringify(attempt)}:{})});
   const value=await res.json() as Proof;if(c.signal.aborted||getActiveTenantId()!==tenantId)return;
   if(!res.ok||!valid(value,source))throw new Error('Exact original override evidence unavailable or changed.');
   if(attempt){
    if(value.sourceDigest===attempt.sourceDigest&&value.review?.recordedByMe===true&&value.review.reference===attempt.reference&&value.review.reason===attempt.reason&&value.review.outcome===attempt.outcome){setPending(null);setNotice('Exact independent review receipt confirmed. No payment or approval was made.');}
    else if(!f&&value.sourceDigest===attempt.sourceDigest&&value.review===null&&value.canReview){setPending(null);setNotice('No review receipt was saved. Reverify original evidence before entering a new review.');}
    else throw new Error('The original review receipt is not confirmed. Check without submitting again.');
   }
   setProof(value);
  }catch(e){if(!c.signal.aborted&&getActiveTenantId()===tenantId){if(attempt)setPending(attempt);setError(attempt?'Review receipt not confirmed. Check the original without another write.':e instanceof Error?e.message:'Could not load exact original override evidence.');}}
  finally{ctl.current=null;if(!c.signal.aborted)setBusy(false);}
 }
 return <section style={panel} aria-label="Independent override review desk">
  <h2>Independent override reviews</h2><p>Existing owner/admin or delegated manager only. Review recorded item split exceptions and manager pricing receipts; this is an audit acknowledgment, not approval to spend, refund or change an agreement. The original operator cannot review their own override.</p>
  <label>Original override <select value={selected} disabled={busy||!!pending} onChange={e=>{setSelected(e.target.value);setProof(null);setError('');setNotice('');}}><option value="">Choose exact original receipt</option>{sources.map(r=><option key={r.id} value={r.id}>{r.kind==='intake_split_exception'?'Split exception '+String(r.data.reference):'Manager pricing '+String(r.data.tenderReference)}</option>)}</select></label>
  <button type="button" style={buttonStyles.secondary} disabled={!source||busy} onClick={()=>void request()}>{pending?'Check original review receipt':'Load exact override evidence'}</button>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
  {current&&<section aria-label="Verified original override" style={panel}>
   <p>Current access: {roleLabel(current.role)}. Exact original receipt revision {current.sourceVersion}. Reference {current.evidence.reference}.</p>
   {current.evidence.kind==='split_exception'?<p>{current.evidence.tag}: original {percent(current.evidence.baseShareBps)}, exception {percent(current.evidence.exceptionShareBps)}, original asking {money(current.evidence.askingCents)}.</p>:<p>{current.evidence.itemCount} items; listed {money(current.evidence.listedCents)}, discount {money(current.evidence.discountCents)}, net {money(current.evidence.proceedsCents)}, recorded tax {money(current.evidence.taxCents)}.</p>}
   <p>Original reason: {current.evidence.reason.replaceAll('_',' ')}.</p>
   {current.review?<p>Original independent review: {current.review.outcome.replaceAll('_',' ')}; {current.review.reference}; {roleLabel(current.review.reviewerRole)}; {current.review.reviewedOn} UTC. {current.review.reason}</p>:current.sourceRecordedByMe?<p>A different existing authorized manager must independently review this override.</p>:!current.canReview?<p>New independent review is not enabled. Original evidence remains available.</p>:canEdit&&!pending&&<form style={panel} onSubmit={e=>void request(e)}>
    <label>Audit outcome <select name="outcome" required defaultValue=""><option value="">Choose outcome</option><option value="verified">Reviewed supporting evidence</option><option value="needs_followup">Needs follow-up</option></select></label>
    <label>Independent review evidence reference <input name="reference" required minLength={3} maxLength={80}/></label>
    <label>Independent review notes <textarea name="reason" required minLength={10} maxLength={180}/></label>
    <label><input type="checkbox" name="verified" required/> I reviewed this exact recorded override and the retained supporting evidence. This does not authorize a financial action.</label>
    <button style={buttonStyles.primary} disabled={busy}>Record independent review</button>
   </form>}
  </section>}
 </section>;
}
