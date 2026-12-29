'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
import {recoverUnsavedCustodyDraft} from './consignment-custody-draft';
type Placement={id:string;sequence:number;destination:string;previousBin:string|null;condition:string;movedOn:string;reference:string;recordedByCurrentManager:boolean;inspection?:boolean;physicalTag?:string};
type Storage={canRecord:boolean;history:Placement[]};
type Review={storage?:Storage;physicalBasis?:{sku:string;consignorReference:string};returnId:string;returnVersion:number;stockVersion:number;returnedOn:string;canRecord:boolean;
 handoff:{id:string;reference:string;handoffOn:string;recordedByCurrentManager:boolean;physicalTag?:string;consignorReference?:string}|null};
type Attempt={tenantId:string;returnId:string;returnVersion:number;stockVersion:number;reference:FormDataEntryValue|null;handoffOn:FormDataEntryValue|null;reviewed:boolean;storageId?:string;physicalTag?:string;consignorReference?:string};
const matchesBasis=(review:Review,attempt:Attempt)=>review.returnId===attempt.returnId&&
 review.returnVersion===attempt.returnVersion&&review.stockVersion===attempt.stockVersion&&review.storage?.history.at(-1)?.id===attempt.storageId;
export function matchesOwnHandoff(review:Review,attempt:Attempt){
 return matchesBasis(review,attempt)&&review.canRecord===false&&review.handoff?.recordedByCurrentManager===true&&typeof review.handoff.id==='string'&&!!review.handoff.id&&
   review.handoff.reference===attempt.reference&&review.handoff.handoffOn===attempt.handoffOn&&
   (attempt.physicalTag===undefined||review.handoff.physicalTag===attempt.physicalTag&&review.handoff.consignorReference===attempt.consignorReference);
}
const pane={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
export default function ConsignmentReturnQuarantine({tenantId,returnId,canEdit}:{tenantId:string;returnId:string;canEdit:boolean}){
 const [state,setState]=useState<Review|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[storagePending,setStoragePending]=useState(false);
 const request=useRef<AbortController|null>(null);
 const [recovery,setRecovery]=useState<Attempt|null>(null);
 const [recovered,setRecovered]=useState(false),[notSaved,setNotSaved]=useState(false);
 const [restored,setRestored]=useState<ReturnType<typeof recoverUnsavedCustodyDraft>>(null);
 useEffect(()=>()=>request.current?.abort(),[]);
 async function load(event?:FormEvent<HTMLFormElement>){
   event?.preventDefault();
   if(request.current||storagePending||event&&(!state||!canEdit||!state.canRecord||state.handoff||recovery||!state.physicalBasis))return;
   const ctl=new AbortController();request.current=ctl;setBusy(true);setError('');setRecovered(false);setNotSaved(false);setRestored(null);
   const form=event?.currentTarget,fields=form?new FormData(form):null;
   // A previous review is not evidence that the current source still agrees.
   setState(null);
   const attempt=fields&&state?{tenantId,returnId,returnVersion:state.returnVersion,stockVersion:state.stockVersion,
     reference:fields.get('reference'),handoffOn:fields.get('day'),physicalTag:String(fields.get('physicalTag')??'').trim(),consignorReference:String(fields.get('consignorReference')??'').trim(),reviewed:fields.get('reviewed')==='on',...(state.storage?.history.at(-1)?{storageId:state.storage.history.at(-1)!.id}:{})}:null;
   if(attempt&&(attempt.physicalTag!==state?.physicalBasis?.sku||attempt.consignorReference!==state?.physicalBasis?.consignorReference)){setState(state);request.current=null;setBusy(false);setError('Scan the exact returned tag and match the original consignor reference before handoff.');return;}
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
       reference:attempt.reference,handoffOn:attempt.handoffOn,reviewed:attempt.reviewed,physicalTag:attempt.physicalTag,consignorReference:attempt.consignorReference,...(attempt.storageId?{storageId:attempt.storageId}:{}),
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
   <button type="button" style={buttonStyles.secondary} onClick={()=>void load()} disabled={busy||storagePending}>{recovery?'Check original handoff':'Load quarantine custody'}</button>
   {busy&&<p role="status">Checking current custody evidence…</p>}
   {error&&<p role="alert">{error}</p>}
   {notSaved&&<p role="status">No saved handoff receipt is visible for this unchanged return. Reverify the physical handoff before submitting.</p>}
   {restored&&<p>Date and evidence reference restored. Check the witness box again only after reverifying.</p>}
   {recovered&&<p>The handoff was confirmed from the original saved receipt after the request was interrupted. No repeat submission was made.</p>}
   {state?.storage&&<QuarantineStorage tenantId={tenantId} basis={state} storage={state.storage} enabled={canEdit&&!recovery} onVerified={setState} onPending={setStoragePending}/>}
   {state?.handoff?<p role="status">Physical handoff to original consignor recorded · {state.handoff.handoffOn} UTC · {state.handoff.reference}{state.handoff.physicalTag&&<> · Physically matched tag {state.handoff.physicalTag} / consignor reference {state.handoff.consignorReference}</>}</p>:
    state&&!state.canRecord?<p>A different manager must verify the completed handoff.</p>:
    state&&canEdit&&!storagePending&&!state.physicalBasis?<p role="alert">Original tag or consignor reference is unavailable. Do not hand back this return until verified.</p>:
    state&&canEdit&&!storagePending&&<form onSubmit={load} style={pane}>
     <p>Original recorded tag: <strong>{state.physicalBasis?.sku}</strong>; consignor reference: <strong>{state.physicalBasis?.consignorReference}</strong>. Match the item and consignor evidence before handback.</p>
     <label>Scan actual returned tag <input name="physicalTag" autoComplete="off" maxLength={48} required /></label>
     <label>Verified original consignor reference <input name="consignorReference" autoComplete="off" maxLength={90} required /></label>
     <label>Actual handoff date (UTC) <input name="day" type="date" defaultValue={restored?.handoffOn??''} min={state.storage?.history.at(-1)?.movedOn??state.returnedOn} max={new Date().toISOString().slice(0,10)} required/></label>
     <label>Opaque custody evidence UUID <input name="reference" defaultValue={restored?.reference??''} autoComplete="off" required pattern="[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}"/></label>
     <label><input type="checkbox" name="reviewed" required/> I witnessed handoff of this exact tagged item to the verified original consignor and checked the retained evidence. Do not enter names or contact details.</label>
     <button style={buttonStyles.primary} disabled={busy}>Seal verified handoff</button>
    </form>}
 </details>;
}

/** This desk records actual quarantined placement only; it cannot release stock or change the refund. */
function QuarantineStorage({tenantId,basis,storage,enabled,onVerified,onPending}:{tenantId:string;basis:Review;storage:Storage;enabled:boolean;onVerified:(v:Review)=>void;onPending:(v:boolean)=>void}){
 const [busy,setBusy]=useState(false),[message,setMessage]=useState(''),[inspection,setInspection]=useState(false),[uncertain,setUncertain]=useState<{returnVersion:number;stockVersion:number;priorId:string|null;destination:string;condition:string;movedOn:string;reference:string;reviewed:true;inspection?:true;physicalTag?:string}|null>(null);
 const request=useRef<AbortController|null>(null);useEffect(()=>()=>request.current?.abort(),[]);
 const latest=storage.history.at(-1),url='/api/modules/consignment/industry-operations/return-quarantine/'+encodeURIComponent(basis.returnId);
 async function run(event?:FormEvent<HTMLFormElement>){
   event?.preventDefault();if(request.current||getActiveTenantId()!==tenantId||event&&(!enabled||!storage.canRecord||uncertain))return;
   const form=event?.currentTarget,f=form?new FormData(form):null;
   const attempt=f?{returnVersion:basis.returnVersion,stockVersion:basis.stockVersion,priorId:latest?.id??null,destination:inspection?latest?.destination??'':String(f.get('bin')??'').trim().toUpperCase(),condition:String(f.get('condition')??''),movedOn:String(f.get('date')??''),reference:String(f.get('reference')??''),reviewed:true as const,...(inspection?{inspection:true as const,physicalTag:String(f.get('physicalTag')??'').trim()}:{})}:uncertain;
   if(!attempt||f&&f.get('reviewed')!=='on')return;
   if(f&&inspection&&(!latest||attempt.condition===latest.condition||!basis.physicalBasis||attempt.physicalTag!==basis.physicalBasis.sku)){setMessage('Scan the exact quarantined tag and choose an actually changed condition.');return;}
   const ctl=new AbortController();request.current=ctl;setBusy(true);setMessage('');onPending(true);
   try{
    const res=await fetch(url+(f?(attempt.inspection?'/storage-condition':'/storage'):''),{credentials:'same-origin',cache:'no-store',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},...(f?{method:'POST',body:JSON.stringify(attempt.inspection?Object.fromEntries(Object.entries(attempt).filter(([key])=>key!=='inspection')):attempt)}:{})});
    const reply=await res.json() as Review;if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
    const history=reply.storage?.history;
    const match=Array.isArray(history)&&history.find((r,i)=>r.reference===attempt.reference&&r.recordedByCurrentManager===true&&r.sequence===i+1&&(history[i-1]?.id??null)===attempt.priorId&&r.destination===attempt.destination&&r.condition===attempt.condition&&r.movedOn===attempt.movedOn&&Boolean(r.inspection)===Boolean(attempt.inspection)&&(!attempt.inspection||r.physicalTag===attempt.physicalTag));
    if(!f&&res.ok&&reply.returnId===basis.returnId&&reply.returnVersion===attempt.returnVersion&&reply.stockVersion===attempt.stockVersion&&Array.isArray(history)&&!match&&reply.storage?.canRecord===true&&(history.at(-1)?.id??null)===attempt.priorId){
      setUncertain(null);setMessage('No placement was saved for this unchanged source. Reverify the physical item and enter evidence again.');onVerified(reply);onPending(false);return;
    }
    if(!res.ok||reply.returnId!==basis.returnId||reply.returnVersion!==attempt.returnVersion||reply.stockVersion!==attempt.stockVersion||!match){
      setUncertain(attempt);setMessage('Placement not confirmed. Check the exact original receipt; do not submit again.');return;
    }
    setUncertain(null);setInspection(false);setMessage(attempt.inspection?'Exact condition inspection confirmed in the same quarantine bin.':'Exact original placement confirmed.');onVerified(reply);onPending(false);form?.reset();
   }catch{if(!ctl.signal.aborted){setUncertain(attempt);setMessage('Placement not confirmed. Check the exact original receipt; do not submit again.');}}
   finally{request.current=null;if(!ctl.signal.aborted)setBusy(false);}
 }
 return <section aria-label="Quarantine placement evidence" style={pane}>
  <h3>Quarantine storage</h3><p>Record a witnessed physical location, move or changed condition in the existing bin for this returned item. It stays out of sale. No payment, payable or original return is changed.</p>
  {latest&&<p>{basis.handoff?'Last recorded location before handback':'Current recorded quarantine location'}: {latest.destination}; {latest.condition.replaceAll('_',' ')}; {latest.movedOn} UTC.</p>}
  {storage.history.length>0&&<details><summary>Placement history ({storage.history.length})</summary><ul>{storage.history.map(r=><li key={r.id}>{r.sequence}. {r.inspection?'Inspected in '+r.destination:(r.previousBin??'Original quarantine')+' to '+r.destination}; {r.condition.replaceAll('_',' ')}; {r.movedOn} UTC; reference {r.reference}</li>)}</ul></details>}
  {message&&<p role={uncertain?'alert':'status'}>{message}</p>}
  {uncertain?<button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void run()}>Check original quarantine placement</button>:
   enabled&&storage.canRecord&&<form style={pane} onSubmit={e=>void run(e)}>
    {latest&&basis.physicalBasis&&<label><input type="checkbox" checked={inspection} disabled={busy} onChange={e=>setInspection(e.target.checked)}/> Inspect changed physical condition in the same recorded bin (no move)</label>}
    {inspection?<><strong>Current quarantine bin: {latest?.destination}</strong><label>Scan actual inspected tag <input name="physicalTag" autoComplete="off" maxLength={48} required/></label></>:<label>Named quarantine bin <input name="bin" required maxLength={51} autoComplete="off" placeholder="BACK/Q1"/></label>}
    <label>Physical condition <select name="condition" required defaultValue=""><option value="">Choose witnessed condition</option><option value="inspection_pending">Inspection pending</option><option value="damaged">Damaged</option><option value="ready_for_consignor">Ready for original consignor</option></select></label>
    <label>Actual placement date (UTC) <input name="date" type="date" required min={latest?.movedOn??basis.returnedOn} max={new Date().toISOString().slice(0,10)}/></label>
    <label>Placement evidence UUID <input name="reference" required autoComplete="off" pattern="[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}"/></label>
    <label><input name="reviewed" type="checkbox" required/> I witnessed the exact item at this quarantine location.</label>
    <button style={buttonStyles.primary} disabled={busy}>{inspection?'Record witnessed condition inspection':'Record actual quarantine placement'}</button>
   </form>}
 </section>;
}
