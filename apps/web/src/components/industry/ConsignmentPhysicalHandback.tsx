'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';

type State={version:number;originalOn:string|null;report:{id:string;observedOn:string;reference:string;canConfirm:boolean}|null;
 closure:{id:string;outcome:'witnessed_physical_handback'|'cannot_verify';reference:string;confirmedOn:string}|null};
const pane={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
export default function ConsignmentPhysicalHandback({tenantId,stockId,canEdit}:{tenantId:string;stockId:string;canEdit:boolean}){
 const [state,setState]=useState<State|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const request=useRef<AbortController|null>(null);
 useEffect(()=>()=>request.current?.abort(),[]);
 async function load(event?:FormEvent<HTMLFormElement>){
   event?.preventDefault();
   if(request.current||event&&(!state||!canEdit||state.closure||state.report&&!state.report.canConfirm))return;
   const ctl=new AbortController();request.current=ctl;setBusy(true);setError('');
   const form=event?.currentTarget,data=form?new FormData(form):null;
   try{
     if(getActiveTenantId()!==tenantId)throw new Error('Reselect this shop before opening pickup evidence.');
     const result=await fetch('/api/modules/consignment/industry-operations/physical-handbacks/'+encodeURIComponent(stockId),{
       credentials:'same-origin',cache:'no-store',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},
       ...(data&&state?{method:'POST',body:JSON.stringify({action:state.report?'confirm':'report',expectedVersion:state.version,
         reportId:state.report?.id??null,observedOn:state.report?null:data.get('observedOn'),reference:data.get('reference'),
         reason:state.report?data.get('outcome'):'reported_physical_return',reviewed:data.get('reviewed')==='on'})}:{})});
     const body=await result.json();
     if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
     if(!result.ok)throw new Error(typeof body.error==='string'?body.error:'Could not load physical handback.');
     form?.reset();setState(body);
   }catch(e){if(!ctl.signal.aborted)setError(e instanceof Error?e.message:'Could not open physical handback.');}
   finally{if(request.current===ctl){request.current=null;if(!ctl.signal.aborted)setBusy(false);}}
 }
 return <details style={pane}>
   <summary>Physical handback discrepancy</summary>
   <p>Record evidence if an item was physically brought back after an already recorded pickup. This does not undo the pickup, relist the item, or release funds.</p>
   <button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void load()}>Load physical handback review</button>
   {error&&<p role="alert">{error}</p>}
   {state&&<section aria-label="Physical handback evidence" style={pane}>
     <p>Original recorded pickup: {state.originalOn??'Evidence unavailable'} UTC</p>
     {state.report&&<p>Reported handback: {state.report.observedOn} UTC · {state.report.reference}</p>}
     {state.closure?<p role="status">{state.closure.outcome==='witnessed_physical_handback'?'Independently witnessed handback':'Closed: physical handback could not be verified'} · {state.closure.confirmedOn} UTC · {state.closure.reference}</p>:
       state.report&&!state.report.canConfirm?<p>Awaiting independent review or original pickup changed. No stock was changed.</p>:
       canEdit&&<form key={state.report?.id??'report'} style={pane} onSubmit={load}>
         {!state.report?<label>Physically returned on (UTC) <input name="observedOn" type="date" min={state.originalOn??undefined} max={new Date().toISOString().slice(0,10)} required/></label>:
           <label>Independent outcome <select name="outcome" defaultValue="" required><option value="">Choose observed outcome</option>
             <option value="witnessed_physical_handback">Witnessed physical handback</option><option value="cannot_verify">Could not independently verify</option></select></label>}
         <label>Opaque evidence UUID <input name="reference" required pattern="[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}" autoComplete="off"/></label>
         <label><input name="reviewed" type="checkbox" required/> I reviewed the original pickup and recorded physical evidence. No names or contact details.</label>
         <button style={buttonStyles.primary} disabled={busy}>{state.report?'Close with independent evidence':'Record physical handback report'}</button>
       </form>}
   </section>}
 </details>;
}
