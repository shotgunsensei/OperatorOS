'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
const labels={confirmed_duplicate:'Confirmed duplicate; remain excluded',confirmed_nonposting:'Confirmed invalid/conflicting; remain excluded',
 source_reexport_required:'Request a corrected source export internally'};
type Kind=keyof typeof labels;
type Review={sourceVersion:number;sourceSha256:string;sourceReason:string;options:Kind[];receipt:{id:string;reference:string;disposition:Kind;reviewedAt:string}|null};
const pane={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
export default function PosExceptionDisposition({tenantId,sourceId,row,canEdit}:{tenantId:string;sourceId:string;row:number;canEdit:boolean}){
 const [state,setState]=useState<Review|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const request=useRef<AbortController|null>(null);
 useEffect(()=>()=>request.current?.abort(),[]);
 async function load(event?:FormEvent<HTMLFormElement>){
   event?.preventDefault();
   if(request.current||event&&(!state||!canEdit||state.receipt))return;
   const ctl=new AbortController();request.current=ctl;setBusy(true);setError('');
   const form=event?.currentTarget,fields=form?new FormData(form):null;
   try{
     if(getActiveTenantId()!==tenantId)throw new Error('Reselect this shop before reviewing source evidence.');
     const response=await fetch('/api/modules/consignment/industry-operations/pos-exceptions/'+encodeURIComponent(sourceId)+'/'+row,
       {credentials:'same-origin',cache:'no-store',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},
       ...(fields&&state?{method:'POST',body:JSON.stringify({expectedVersion:state.sourceVersion,sourceSha256:state.sourceSha256,sourceReason:state.sourceReason,
         reference:fields.get('reference'),disposition:fields.get('disposition'),reviewed:fields.get('reviewed')==='on'})}:{})});
     const result=await response.json();
     if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
     if(!response.ok)throw new Error(typeof result.error==='string'?result.error:'Could not load source disposition.');
     form?.reset();setState(result);
   }catch(e){if(!ctl.signal.aborted)setError(e instanceof Error?e.message:'Could not load source disposition.');}
   finally{if(request.current===ctl){request.current=null;if(!ctl.signal.aborted)setBusy(false);}}
 }
 return <details style={pane}>
   <summary>Review excluded source row</summary>
   <p>The original row stays excluded. This does not post a sale or contact anyone.</p>
   <button type="button" style={buttonStyles.secondary} onClick={()=>void load()} disabled={busy}>Load row disposition</button>
   {error&&<p role="alert">{error}</p>}
   {state?.receipt?<p role="status">{labels[state.receipt.disposition]} · {state.receipt.reviewedAt.slice(0,10)} UTC · {state.receipt.reference}</p>:
    state&&canEdit&&<form onSubmit={load} style={pane}>
     <label>Review outcome <select name="disposition" defaultValue="" required><option value="">Choose an outcome</option>
      {state.options.map(key=><option key={key} value={key}>{labels[key]}</option>)}</select></label>
     <label>Opaque evidence UUID <input name="reference" autoComplete="off" required pattern="[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}"/></label>
     <label><input type="checkbox" name="reviewed" required/> I matched the original file fingerprint and reviewed this exact row offline.</label>
     <button style={buttonStyles.primary} disabled={busy}>Record row disposition</button>
    </form>}
 </details>;
}
