'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';

type State={stockId:string;stage:'donated'|'picked_up';version:number;originalOn:string|null;report:{id:string;observedOn:string;reference:string;reason:string;canConfirm:boolean}|null;
 closure:{id:string;outcome:'witnessed_physical_handback'|'verified_donation_documentation'|'cannot_verify';reference:string;confirmedOn:string}|null};
type Intent={action:'report'|'confirm';expectedVersion:number;reportId:string|null;observedOn:FormDataEntryValue|null;
 reference:FormDataEntryValue|null;reason:FormDataEntryValue|null;reviewed:boolean};
type Pending={intent:Intent;original:State};
function validDay(value:unknown){
 if(typeof value!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(value))return false;
 const now=Date.parse(value+'T00:00:00Z');
 return Number.isFinite(now)&&new Date(now).toISOString().slice(0,10)===value;
}
const pane={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
export default function ConsignmentPhysicalHandback({tenantId,stockId,version,originalOn,canEdit,donation=false}:{
 tenantId:string;stockId:string;version:number;originalOn?:unknown;canEdit:boolean;donation?:boolean;
}){
 const [state,setState]=useState<State|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const [pending,setPending]=useState<Pending|null>(null),[restored,setRestored]=useState<Intent|null>(null);
 const request=useRef<AbortController|null>(null);
 useEffect(()=>()=>request.current?.abort(),[]);
 async function load(event?:FormEvent<HTMLFormElement>){
   event?.preventDefault();
   if(request.current||event&&(pending||!state||!canEdit||state.closure||state.report&&!state.report.canConfirm))return;
   if(getActiveTenantId()!==tenantId){setState(null);setPending(null);setRestored(null);setError('Reselect this shop before opening pickup evidence.');return;}
   const ctl=new AbortController();request.current=ctl;setBusy(true);setError('');
   const form=event?.currentTarget,data=form?new FormData(form):null;
   const original=state;
   const attempt:Intent|null=data&&original?{action:original.report?'confirm':'report',expectedVersion:original.version,
     reportId:original.report?.id??null,observedOn:original.report?null:data.get('observedOn'),reference:data.get('reference'),
     reason:original.report?data.get('outcome'):donation?'reported_donation_documentation_gap':'reported_physical_return',
     reviewed:data.get('reviewed')==='on'}:null;
   const basis=attempt&&original?{intent:attempt,original}:pending;
   setState(null);
   const current=()=>!ctl.signal.aborted&&getActiveTenantId()===tenantId;
   let ambiguous=false;
   const path='/api/modules/consignment/industry-operations/physical-handbacks/'+encodeURIComponent(stockId);
   async function read(mutation=false):Promise<State>{
     if(!current())throw new Error('Reselect this shop before opening pickup evidence.');
     if(mutation)ambiguous=true;
     const result=await fetch(path,{
       credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},
       ...(mutation?{method:'POST',body:JSON.stringify(attempt)}:{})});
     if(mutation&&result.status>=400&&result.status<500&&result.status!==408)ambiguous=false;
     const body=await result.json();
     if(!result.ok)throw new Error(typeof body?.error==='string'?body.error:'Could not load physical handback.');
     if(body?.stockId!==stockId||body?.stage!==(donation?'donated':'picked_up')||body.version!==version||
       (validDay(originalOn)&&body.originalOn!==originalOn))throw new Error(
       donation?'The result did not match this completed donation.':'The result did not match this recorded pickup.');
     return body as State;
   }
   function sameReport(body:State,before:State){
     if(!before.report)return body.report===null;
     return !!body.report&&body.report.id===before.report.id&&body.report.reference===before.report.reference&&
       body.report.observedOn===before.report.observedOn&&body.report.reason===before.report.reason;
   }
   function matches(body:State){
     if(!basis||body.version!==basis.intent.expectedVersion||body.originalOn!==basis.original.originalOn||
       typeof body.report?.id!=='string'||!body.report.id)return false;
     const {intent,original:before}=basis;
     if(intent.action==='report')return body.report.reference===intent.reference&&body.report.observedOn===intent.observedOn&&
       body.report.reason===intent.reason;
     return body.report.id===intent.reportId&&sameReport(body,before)&&typeof body.closure?.id==='string'&&!!body.closure.id&&
       body.closure.reference===intent.reference&&body.closure.outcome===intent.reason&&validDay(body.closure.confirmedOn);
   }
   function sameUnsubmitted(body:State){
     return !!basis&&body.version===basis.intent.expectedVersion&&body.originalOn===basis.original.originalOn&&body.closure===null&&
       sameReport(body,basis.original)&&(basis.intent.action==='report'||body.report?.canConfirm===true);
   }
   function accept(next:State){setPending(null);setRestored(null);setState(next);}
   try{
     const next=await read(Boolean(attempt));
     if(!current())return;
     if(basis&&!matches(next)){
       if(!attempt&&sameUnsubmitted(next)){
         setPending(null);setRestored(basis.intent);setState(next);
         setError('No matching submission was recorded. Review the restored fields before deciding whether to submit again.');
         return;
       }
       throw new Error('The result did not match this exact custody review.');
     }
     form?.reset();accept(next);
   }catch(e){
     if(!current())return;
     if(attempt&&ambiguous){
       try{
         const next=await read();
         if(!current())return;
         if(matches(next)){accept(next);return;}
       }catch{/* An unavailable or different read cannot confirm this submission. */}
       if(current()&&basis){setPending(basis);setError('Could not verify this exact custody review. Check the original submission without sending it again.');}
     }else setError(e instanceof Error?e.message:'Could not open physical handback.');
   }finally{if(request.current===ctl){request.current=null;if(!ctl.signal.aborted)setBusy(false);}}
 }
 return <details style={pane}>
   <summary>{donation?'Completed donation documentation review':'Physical handback discrepancy'}</summary>
   <p>{donation?'Record a documentation gap for an already recorded donation with frozen custody terms. Independent review records evidence only. It does not authorize donation, undo handoff or change legal ownership or funds.':'Record evidence if an item was physically brought back after an already recorded pickup. This does not undo the pickup, relist the item, or release funds.'}</p>
   <button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void load()}>{pending?'Check original custody submission':donation?'Load completed donation evidence':'Load physical handback review'}</button>
   {error&&<p role="alert">{error}</p>}
   {state&&<section aria-label={donation?'Completed donation evidence':'Physical handback evidence'} style={pane}>
     <p>{donation?'Original recorded donation':'Original recorded pickup'}: {state.originalOn??'Evidence unavailable'} UTC</p>
     {state.report&&<p>{donation?'Documentation gap recorded':'Reported handback'}: {state.report.observedOn} UTC · {state.report.reference}</p>}
     {state.closure?<p role="status">{state.closure.outcome==='witnessed_physical_handback'?'Independently witnessed handback':state.closure.outcome==='verified_donation_documentation'?'Independently checked original donation evidence':donation?'Closed: original donation evidence could not be verified':'Closed: physical handback could not be verified'} · {state.closure.confirmedOn} UTC · {state.closure.reference}</p>:
       state.report&&!state.report.canConfirm?<p>{donation?'Awaiting independent review of the original donation evidence. No stock was changed.':'Awaiting independent review or original pickup changed. No stock was changed.'}</p>:
       canEdit&&<form key={state.report?.id??'report'} style={pane} onSubmit={load}>
         {!state.report?<label>{donation?'Documentation gap observed on (UTC)':'Physically returned on (UTC)'} <input name="observedOn" type="date" defaultValue={typeof restored?.observedOn==='string'?restored.observedOn:''} min={state.originalOn??undefined} max={new Date().toISOString().slice(0,10)} required/></label>:
           <label>Independent outcome <select name="outcome" defaultValue={typeof restored?.reason==='string'?restored.reason:''} required><option value="">Choose observed outcome</option>
             {donation?<option value="verified_donation_documentation">Checked original donation evidence</option>:<option value="witnessed_physical_handback">Witnessed physical handback</option>}<option value="cannot_verify">Could not independently verify</option></select></label>}
         <label>Opaque evidence UUID <input name="reference" defaultValue={typeof restored?.reference==='string'?restored.reference:''} required pattern="[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}" autoComplete="off"/></label>
         <label><input name="reviewed" type="checkbox" required/> {donation?'I reviewed the original completed donation and retained evidence. No names or contact details.':'I reviewed the original pickup and recorded physical evidence. No names or contact details.'}</label>
         <button style={buttonStyles.primary} disabled={busy}>{state.report?'Close with independent evidence':donation?'Record donation documentation gap':'Record physical handback report'}</button>
       </form>}
   </section>}
 </details>;
}
