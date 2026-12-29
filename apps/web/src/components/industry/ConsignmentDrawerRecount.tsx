'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
import CashDenominationCounter from './CashDenominationCounter';
type Review={closeId:string;closeVersion:number;reviewId:string;receiptDigest:string;expectedCents:number;sealedCents:number;canRecord:boolean;
 receipt:{id:string;reference:string;comparison:string;recountedCents:number;differenceFromSealedCount:number;differenceFromExpected:number;recordedOn:string}|null};
type Attempt={basis:Review;reference:string;recountedCents:number};
const max=4_500_099_954_999;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const safeCents=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0&&n<=max;
const money=(n:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100);
const cents=(v:unknown)=>{
 if(typeof v!=='string'||!/^\d{1,11}(?:\.\d{1,2})?$/.test(v))return null;
 const [whole,fraction='']=v.split('.');return Number(whole)*100+Number(fraction.padEnd(2,'0'));
};
const pane={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
function validView(result:Review,closeId:string,closeVersion:number){
 const r=result?.receipt;
 return !!result&&result.closeId===closeId&&result.closeVersion===closeVersion&&
   typeof result.reviewId==='string'&&uuid.test(result.reviewId)&&typeof result.receiptDigest==='string'&&/^[a-f0-9]{64}$/.test(result.receiptDigest)&&
   safeCents(result.sealedCents)&&safeCents(result.expectedCents)&&typeof result.canRecord==='boolean'&&(r===null||!!r&&!result.canRecord&&
     uuid.test(r.id)&&uuid.test(r.reference)&&safeCents(r.recountedCents)&&typeof r.recordedOn==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(r.recordedOn)&&
     r.differenceFromSealedCount===r.recountedCents-result.sealedCents&&r.differenceFromExpected===r.recountedCents-result.expectedCents&&
     r.comparison===(r.differenceFromSealedCount===0?'matches_sealed_count':'differs_from_sealed_count'));
}
function sameBasis(row:Review,basis:Review){
 return row.closeId===basis.closeId&&row.closeVersion===basis.closeVersion&&row.reviewId===basis.reviewId&&
   row.receiptDigest===basis.receiptDigest&&row.expectedCents===basis.expectedCents&&row.sealedCents===basis.sealedCents;
}
function matchesAttempt(row:Review,attempt:Attempt){
 return sameBasis(row,attempt.basis)&&row.receipt?.reference===attempt.reference&&row.receipt.recountedCents===attempt.recountedCents;
}
export default function ConsignmentDrawerRecount({tenantId,closeId,closeVersion,canEdit}:{tenantId:string;closeId:string;closeVersion:number;canEdit:boolean}){
 const [state,setState]=useState<Review|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const [count,setCount]=useState(''),[reviewed,setReviewed]=useState(false),[uncertain,setUncertain]=useState<Attempt|null>(null);
 const [notSaved,setNotSaved]=useState(false);
 const request=useRef<AbortController|null>(null);
 useEffect(()=>()=>request.current?.abort(),[]);
 function useAmount(amount:string){setCount(amount);setReviewed(false);}
 async function load(event?:FormEvent<HTMLFormElement>){
   event?.preventDefault();
   if(request.current||event&&(!state||!canEdit||!state.canRecord||state.receipt||uncertain))return;
   const fields=event?new FormData(event.currentTarget):null;
   const entered=cents(fields?.get('count')),reference=String(fields?.get('reference')??'');
   if(fields&&(!state||!safeCents(entered)||!uuid.test(reference)||!reviewed)){
     setError('Review the exact evidence UUID, supported count and physical recount attestation.');return;
   }
   const sent=fields&&state&&entered!==null?{basis:state,recountedCents:entered,reference}:null;
   const expected=sent??uncertain;
   const ctl=new AbortController();request.current=ctl;setBusy(true);setError('');setNotSaved(false);
   if(!sent){setState(null);useAmount('');}
   let explicitRefusal=false;
   try{
     if(getActiveTenantId()!==tenantId)throw new Error('Reselect this shop before reviewing drawer evidence.');
     const response=await fetch('/api/modules/consignment/industry-operations/drawer-recounts/'+encodeURIComponent(closeId),
       {credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,
        headers:{'X-Tenant-Id':tenantId,...(sent?{'Content-Type':'application/json'}:{})},
        ...(sent?{method:'POST',body:JSON.stringify({closeVersion,reviewId:sent.basis.reviewId,receiptDigest:sent.basis.receiptDigest,
          reference:sent.reference,recountedCents:sent.recountedCents,reviewed:true})}:{})});
     const result=await response.json();
     if(ctl.signal.aborted)return;
     if(getActiveTenantId()!==tenantId){setState(null);setUncertain(null);useAmount('');return;}
     if(!response.ok){
       explicitRefusal=response.status===400||response.status===403||response.status===404||response.status===409;
       throw new Error(typeof result?.error==='string'?result.error:'Could not load drawer recount.');
     }
     if(!validView(result,closeId,closeVersion))throw new Error('This evidence does not match this sealed drawer.');
     if(expected&&!matchesAttempt(result,expected)){
       const eligibleForRecount=!sent&&canEdit&&result.canRecord&&result.receipt===null&&sameBasis(result,expected.basis);
       if(!eligibleForRecount)throw new Error('The original recount could not be verified from the current evidence.');
       setNotSaved(true);
     }
     setUncertain(null);useAmount('');setState(result);
   }catch(e){
     if(!ctl.signal.aborted){
       setState(null);useAmount('');
       if(expected&&(!sent||!explicitRefusal)){
         setUncertain(expected);setError('Could not confirm this recount. Check the original recount before entering another count.');
       }else setError(e instanceof Error?e.message:'Could not load drawer recount.');
     }
   }
   finally{if(request.current===ctl){request.current=null;if(!ctl.signal.aborted)setBusy(false);}}
 }
 return <details style={pane}>
   <summary>Independent physical drawer recount</summary>
   <p>Complete a new physical count after the first manager review. The sealed close stays unchanged. This does not resolve any cash shortage, move money, or create a correction.</p>
   <button type="button" style={buttonStyles.secondary} onClick={()=>void load()} disabled={busy}>
     {uncertain?'Check original recount':'Load independent recount'}</button>
   {error&&<p role="alert">{error}</p>}
   {notSaved&&<p role="status">No saved recount is visible for this unchanged sealed drawer. Recheck the physical cash and evidence before submitting a new recount.</p>}
   {state?.receipt?<section aria-label="Independent recount receipt" style={pane}>
     <p role="status">{state.receipt.comparison==='matches_sealed_count'?'Matches sealed physical count':'Differs from sealed physical count'} · Recounted {money(state.receipt.recountedCents)}</p>
     <p>Compared with sealed count: {money(state.receipt.differenceFromSealedCount)} · Compared with expected drawer: {money(state.receipt.differenceFromExpected)}.</p>
     <p>{state.receipt.differenceFromExpected===0?'The independent recount reached expected cash. The original variance remains on record.':'The independent recount still differs from expected cash. Keep both counts for finance follow-up.'} No adjustment or payment was recorded.</p>
     <p>{state.receipt.recordedOn} UTC · {state.receipt.reference} · Preserve both counts for finance follow-up.</p><DrawerOperationalDisposition key={state.receipt.id} tenantId={tenantId} state={state} canEdit={canEdit}/>
   </section>:state&&!state.canRecord?<p>A manager who neither counted nor reviewed the original drawer must record this recount.</p>:
    state&&canEdit&&!uncertain&&<form onSubmit={load} style={pane}>
     <CashDenominationCounter key={state.reviewId+':'+state.receiptDigest} disabled={busy} onUse={useAmount} maximumCents={max}/>
     <label>Physical recount in USD <input name="count" inputMode="decimal" required pattern="[0-9]{1,11}([.][0-9]{1,2})?"
       value={count} disabled={busy} onChange={event=>useAmount(event.currentTarget.value)}/></label>
     <label>Opaque evidence UUID <input name="reference" autoComplete="off" required pattern="[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}" disabled={busy} onChange={()=>setReviewed(false)}/></label>
     <label><input type="checkbox" name="reviewed" required checked={reviewed} disabled={busy} onChange={event=>setReviewed(event.currentTarget.checked)}/> I physically recounted cash for this exact sealed drawer after the initial review and verified the evidence reference.</label>
     <button style={buttonStyles.primary} disabled={busy}>Seal independent recount</button>
    </form>}
 </details>;
}

type Outcome='operational_recount_complete'|'finance_review_required';
type DispositionBasis={closeId:string;closeVersion:number;reviewId:string;receiptDigest:string;recountId:string;sealedCents:number;expectedCents:number;recountedCents:number;differenceFromExpected:number};
type Disposition={basis:DispositionBasis;requiredOutcome:Outcome;canRecord:boolean;receipt:{id:string;reference:string;outcome:Outcome;note:string;recordedAt:string;recordedByCurrentManager:boolean}|null};
type DispositionCommand={closeVersion:number;reviewId:string;receiptDigest:string;recountId:string;recountedCents:number;outcome:Outcome;reference:string;note:string;reviewed:true};
function DrawerOperationalDisposition({tenantId,state,canEdit}:{tenantId:string;state:Review;canEdit:boolean}){
 const [view,setView]=useState<Disposition|null>(null),[reference,setReference]=useState(''),[finding,setFinding]=useState(''),[reviewed,setReviewed]=useState(false),[pending,setPending]=useState<DispositionCommand|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState('');const request=useRef(false),record=state.receipt!,b:DispositionBasis={closeId:state.closeId,closeVersion:state.closeVersion,reviewId:state.reviewId,receiptDigest:state.receiptDigest,recountId:record.id,sealedCents:state.sealedCents,expectedCents:state.expectedCents,recountedCents:record.recountedCents,differenceFromExpected:record.differenceFromExpected},outcome:Outcome=b.differenceFromExpected===0?'operational_recount_complete':'finance_review_required',active=()=>getActiveTenantId()===tenantId;
 const valid=(r:Disposition)=>r&&r.basis&&Object.entries(b).every(([k,v])=>r.basis[k as keyof DispositionBasis]===v)&&r.requiredOutcome===outcome&&typeof r.canRecord==='boolean'&&(r.receipt===null||!r.canRecord&&uuid.test(r.receipt.id)&&uuid.test(r.receipt.reference)&&r.receipt.outcome===outcome&&typeof r.receipt.note==='string'&&r.receipt.note.trim()===r.receipt.note&&r.receipt.note.length>=12&&r.receipt.note.length<=240&&Number.isFinite(Date.parse(r.receipt.recordedAt))&&typeof r.receipt.recordedByCurrentManager==='boolean');
 async function run(write=false){if(request.current||!active()||write&&(!canEdit||!view?.canRecord||pending||!reviewed||!uuid.test(reference)||finding.trim().length<12))return;request.current=true;setBusy(true);setError('');setMessage('');const command:DispositionCommand|null=write?{closeVersion:b.closeVersion,reviewId:b.reviewId,receiptDigest:b.receiptDigest,recountId:b.recountId,recountedCents:b.recountedCents,outcome,reference,note:finding.trim(),reviewed:true}:pending;if(write)setPending(command);if(!write)setView(null);try{const res=await fetch('/api/modules/consignment/industry-operations/drawer-recounts/'+encodeURIComponent(b.closeId)+'/disposition',{method:write?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,...(write?{'Content-Type':'application/json'}:{})},...(write?{body:JSON.stringify(command)}:{})}),r=await res.json();if(!active())return;if(!res.ok||!valid(r))throw Error('Exact current operational disposition could not be verified.');if(command){if(!r.receipt||r.receipt.reference!==command.reference||r.receipt.note!==command.note||r.receipt.outcome!==command.outcome||!r.receipt.recordedByCurrentManager){if(!write&&r.receipt===null&&r.canRecord&&canEdit){setPending(null);setReviewed(false);setView(r);setMessage('No saved disposition exists on this unchanged recount. Re-review the factual finding before recording.');return;}throw Error('Original disposition not confirmed. Check original evidence; do not send another write.');}setPending(null);setReference('');setFinding('');setReviewed(false);setMessage('Exact internal drawer disposition recorded. No adjustment or payment was posted.');}setView(r);}catch(e){if(active())setError(e instanceof Error?e.message:'Exact current disposition unavailable.');}finally{request.current=false;setBusy(false);}}
 return <section aria-label="Operational drawer disposition" style={pane}><h4 style={{margin:0}}>Finish drawer investigation or flag finance review</h4><p>Complete only the operational recount task when the independent count reaches expected cash. Otherwise retain a required finance follow-up. The original shortage or overage is never erased, altered or adjusted here.</p><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void run()}>{pending?'Check original drawer disposition':'Load exact operational disposition'}</button>{view&&active()&&<><strong>{outcome==='operational_recount_complete'?'Independent recount reached expected cash':'Finance review required: independent recount still differs'}</strong>{view.receipt?<article style={pane}><strong>{view.receipt.outcome==='operational_recount_complete'?'Operational recount review completed':'Finance review flagged (not sent or resolved)'}</strong><p>{view.receipt.note}</p><small>Evidence {view.receipt.reference} · {view.receipt.recordedAt.slice(0,10)} UTC. Both original counts remain unchanged.</small></article>:canEdit&&view.canRecord&&!pending?<><label>Unique internal evidence UUID<input value={reference} disabled={busy} maxLength={36} onChange={e=>{setReference(e.target.value);setReviewed(false);}}/></label><label>Factual finding and internal next step<textarea value={finding} disabled={busy} maxLength={240} onChange={e=>{setFinding(e.target.value);setReviewed(false);}}/></label><label><input type="checkbox" checked={reviewed} disabled={busy} onChange={e=>setReviewed(e.target.checked)}/> I reviewed this exact original drawer and independent recount. I confirm the required internal disposition and have not recorded any cash adjustment or external financial settlement here.</label><button type="button" style={buttonStyles.primary} disabled={busy||!active()||!reviewed||!uuid.test(reference)||finding.trim().length<12||/[\x00-\x1f\x7f]/.test(finding.trim())} onClick={()=>void run(true)}>{outcome==='operational_recount_complete'?'Record completed operational review':'Record required finance follow-up'}</button></>:!view.canRecord&&!view.receipt?<p>A manager separate from the original cashier must review the disposition.</p>:null}</>}{error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}</section>;
}
