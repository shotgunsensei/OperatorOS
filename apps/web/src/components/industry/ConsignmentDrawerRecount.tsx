'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
type Review={closeVersion:number;reviewId:string;receiptDigest:string;expectedCents:number;sealedCents:number;canRecord:boolean;
 receipt:{id:string;reference:string;comparison:string;recountedCents:number;differenceFromSealedCount:number;differenceFromExpected:number;recordedOn:string}|null};
const money=(n:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100);
const cents=(v:unknown)=>{
 if(typeof v!=='string'||!/^\d{1,11}(?:\.\d{1,2})?$/.test(v))return null;
 const [whole,fraction='']=v.split('.');return Number(whole)*100+Number(fraction.padEnd(2,'0'));
};
const pane={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
export default function ConsignmentDrawerRecount({tenantId,closeId,canEdit}:{tenantId:string;closeId:string;canEdit:boolean}){
 const [state,setState]=useState<Review|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const request=useRef<AbortController|null>(null);
 useEffect(()=>()=>request.current?.abort(),[]);
 async function load(event?:FormEvent<HTMLFormElement>){
   event?.preventDefault();
   if(request.current||event&&(!state||!canEdit||!state.canRecord||state.receipt))return;
   const ctl=new AbortController();request.current=ctl;setBusy(true);setError('');
   const form=event?.currentTarget,fields=form?new FormData(form):null;
   if(!fields)setState(null);
   try{
     if(getActiveTenantId()!==tenantId)throw new Error('Reselect this shop before reviewing drawer evidence.');
     const response=await fetch('/api/modules/consignment/industry-operations/drawer-recounts/'+encodeURIComponent(closeId),
       {credentials:'same-origin',cache:'no-store',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},
       ...(fields&&state?{method:'POST',body:JSON.stringify({closeVersion:state.closeVersion,reviewId:state.reviewId,receiptDigest:state.receiptDigest,
         reference:fields.get('reference'),recountedCents:cents(fields.get('count')),reviewed:fields.get('reviewed')==='on'})}:{})});
     const result=await response.json();
     if(ctl.signal.aborted)return;
     if(getActiveTenantId()!==tenantId){setState(null);return;}
     if(!response.ok)throw new Error(typeof result.error==='string'?result.error:'Could not load drawer recount.');
     form?.reset();setState(result);
   }catch(e){
     if(!ctl.signal.aborted){
       setState(null);setError(e instanceof Error?e.message:'Could not load drawer recount.');
     }
   }
   finally{if(request.current===ctl){request.current=null;if(!ctl.signal.aborted)setBusy(false);}}
 }
 return <details style={pane}>
   <summary>Independent physical drawer recount</summary>
   <p>Complete a new physical count after the first manager review. The sealed close stays unchanged. This does not resolve any cash shortage, move money, or create a correction.</p>
   <button type="button" style={buttonStyles.secondary} onClick={()=>void load()} disabled={busy}>Load independent recount</button>
   {error&&<p role="alert">{error}</p>}
   {state?.receipt?<section aria-label="Independent recount receipt" style={pane}>
     <p role="status">{state.receipt.comparison==='matches_sealed_count'?'Matches sealed physical count':'Differs from sealed physical count'} · Recounted {money(state.receipt.recountedCents)}</p>
     <p>Compared with sealed count: {money(state.receipt.differenceFromSealedCount)} · Compared with expected drawer: {money(state.receipt.differenceFromExpected)}.</p>
     <p>{state.receipt.differenceFromExpected===0?'The independent recount reached expected cash. The original variance remains on record.':'The independent recount still differs from expected cash. Keep both counts for finance follow-up.'} No adjustment or payment was recorded.</p>
     <p>{state.receipt.recordedOn} UTC · {state.receipt.reference} · Preserve both counts for finance follow-up.</p>
   </section>:state&&!state.canRecord?<p>A manager who neither counted nor reviewed the original drawer must record this recount.</p>:
    state&&canEdit&&<form onSubmit={load} style={pane}>
     <label>Physical recount in USD <input name="count" inputMode="decimal" required pattern="[0-9]{1,11}([.][0-9]{1,2})?"/></label>
     <label>Opaque evidence UUID <input name="reference" autoComplete="off" required pattern="[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}"/></label>
     <label><input type="checkbox" name="reviewed" required/> I physically recounted cash for this exact sealed drawer after the initial review and verified the evidence reference.</label>
     <button style={buttonStyles.primary} disabled={busy}>Seal independent recount</button>
    </form>}
 </details>;
}
