'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
import {recoverUnsavedCustodyDraft} from './consignment-custody-draft';
type Review={returnId:string;returnVersion:number;stockVersion:number;returnedOn:string;canRecord:boolean;
 handoff:{id:string;reference:string;handoffOn:string;recordedByCurrentManager:boolean}|null};
type Attempt={tenantId:string;returnId:string;returnVersion:number;stockVersion:number;reference:FormDataEntryValue|null;handoffOn:FormDataEntryValue|null;reviewed:boolean};
const matchesBasis=(review:Review,attempt:Attempt)=>review.returnId===attempt.returnId&&
 review.returnVersion===attempt.returnVersion&&review.stockVersion===attempt.stockVersion;
export function matchesOwnHandoff(review:Review,attempt:Attempt){
 return matchesBasis(review,attempt)&&review.canRecord===false&&review.handoff?.recordedByCurrentManager===true&&typeof review.handoff.id==='string'&&!!review.handoff.id&&
   review.handoff.reference===attempt.reference&&review.handoff.handoffOn===attempt.handoffOn;
}
const pane={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
export default function ConsignmentReturnQuarantine({tenantId,returnId,canEdit}:{tenantId:string;returnId:string;canEdit:boolean}){
 const [state,setState]=useState<Review|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const request=useRef<AbortController|null>(null);
 const [recovery,setRecovery]=useState<Attempt|null>(null);
 const [recovered,setRecovered]=useState(false),[notSaved,setNotSaved]=useState(false);
 const [restored,setRestored]=useState<ReturnType<typeof recoverUnsavedCustodyDraft>>(null);
 useEffect(()=>()=>request.current?.abort(),[]);
 async function load(event?:FormEvent<HTMLFormElement>){
   event?.preventDefault();
   if(request.current||event&&(!state||!canEdit||!state.canRecord||state.handoff||recovery))return;
   const ctl=new AbortController();request.current=ctl;setBusy(true);setError('');setRecovered(false);setNotSaved(false);setRestored(null);
   const form=event?.currentTarget,fields=form?new FormData(form):null;
   // A previous review is not evidence that the current source still agrees.
   setState(null);
   const attempt=fields&&state?{tenantId,returnId,returnVersion:state.returnVersion,stockVersion:state.stockVersion,
     reference:fields.get('reference'),handoffOn:fields.get('day'),reviewed:fields.get('reviewed')==='on'}:null;
   const url='/api/modules/consignment/industry-operations/return-quarantine/'+encodeURIComponent(returnId);
   const options:RequestInit={credentials:'same-origin',cache:'no-store',signal:ctl.signal,
     headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'}};
   const stillCurrent=()=>!ctl.signal.aborted&&getActiveTenantId()===tenantId;
   const uncertain='Could not confirm this handoff attempt. Check the original receipt before submitting again.';
   function finishCheck(receipt:Review|null,original:Attempt,explicit:boolean){
     if(!stillCurrent())return;
     if(receipt&&tenantId===original.tenantId&&returnId===original.returnId){
       if(matchesOwnHandoff(receipt,original)){setState(receipt);setRecovery(null);setRecovered(true);return;}
       if(explicit&&canEdit&&matchesBasis(receipt,original)&&receipt.canRecord===true&&receipt.handoff===null){
         setRestored(recoverUnsavedCustodyDraft(receipt,original,{tenantId,returnId}));
         setState(receipt);setRecovery(null);setNotSaved(true);return;
       }
     }
     setError(uncertain);
   }
   async function recover(){
     if(!attempt||!stillCurrent())return;
     setRecovery(attempt);
     try{
       const check=await fetch(url,options);
       const receipt=check.ok?await check.json():null;
       if(!stillCurrent())return;
       finishCheck(receipt,attempt,false);return;
     }catch{/* Treat unavailable or malformed evidence as unknown. */}
     if(stillCurrent())setError(uncertain);
   }
   try{
     if(getActiveTenantId()!==tenantId)throw new Error('Reselect this shop before reviewing return custody evidence.');
     const response=await fetch(url,{...options,...(attempt?{method:'POST',body:JSON.stringify({
       returnVersion:attempt.returnVersion,stockVersion:attempt.stockVersion,
       reference:attempt.reference,handoffOn:attempt.handoffOn,reviewed:attempt.reviewed,
     })}:{})});
     if(attempt&&(response.status===408||response.status>=500)){await recover();return;}
     const result=await response.json().catch(()=>null);
     if(!stillCurrent())return;
     if(recovery){finishCheck(response.ok?result:null,recovery,true);return;}
     if(!response.ok){
       // A correctable rejection must not lose the evidence inputs. Keep them private
       // and do not reopen the form until a manager explicitly rechecks the same sources.
       if(attempt&&(response.status===400||response.status===409))setRecovery(attempt);
       setError(typeof result?.error==='string'?result.error:'Could not load quarantine handoff.');
       return;
     }
     if(attempt&&(!result||!matchesOwnHandoff(result,attempt))){await recover();return;}
     if(result?.returnId!==returnId)throw new Error('The custody response did not match this original return.');
     form?.reset();setState(result);
   }catch(e){
     if(attempt){await recover();return;}
     if(stillCurrent())setError(recovery?uncertain:e instanceof Error?e.message:'Could not load quarantine handoff.');
   }
   finally{if(request.current===ctl){request.current=null;if(!ctl.signal.aborted)setBusy(false);}}
 }
 return <details style={pane}>
   <summary>Complete quarantine custody record</summary>
   <p>Record an already-completed physical handoff to the original verified consignor. This does not release stock for sale, authorize pickup, or change the refund or payable.</p>
   <button type="button" style={buttonStyles.secondary} onClick={()=>void load()} disabled={busy}>{recovery?'Check original handoff':'Load quarantine custody'}</button>
   {busy&&<p role="status">Checking current custody evidence…</p>}
   {error&&<p role="alert">{error}</p>}
   {notSaved&&<p role="status">No saved handoff receipt is visible for this unchanged return. Reverify the physical handoff before submitting.</p>}
   {restored&&<p>Date and evidence reference restored. Check the witness box again only after reverifying.</p>}
   {recovered&&<p>The handoff was confirmed from the original saved receipt after the request was interrupted. No repeat submission was made.</p>}
   {state?.handoff?<p role="status">Physical handoff to original consignor recorded · {state.handoff.handoffOn} UTC · {state.handoff.reference}</p>:
    state&&!state.canRecord?<p>A different manager must verify the completed handoff.</p>:
    state&&canEdit&&<form onSubmit={load} style={pane}>
     <label>Actual handoff date (UTC) <input name="day" type="date" defaultValue={restored?.handoffOn??''} min={state.returnedOn} max={new Date().toISOString().slice(0,10)} required/></label>
     <label>Opaque custody evidence UUID <input name="reference" defaultValue={restored?.reference??''} autoComplete="off" required pattern="[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}"/></label>
     <label><input type="checkbox" name="reviewed" required/> I witnessed handoff of this exact tagged item to the verified original consignor and checked the retained evidence. Do not enter names or contact details.</label>
     <button style={buttonStyles.primary} disabled={busy}>Seal verified handoff</button>
    </form>}
 </details>;
}
