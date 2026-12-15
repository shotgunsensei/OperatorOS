'use client';

import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import type {PreventiveNativeOrder} from './PropertyPreventiveWorkOrderDesk';

const root='/api/modules/hoa-property-management/preventive-work-orders';
type Choice={id:string;unitId:string|null;assetLabel:string;nextDue:string};
type Entry={planId:string;dueOn:string};
type Reviewed=Entry&{status:string;sourceDigest:string|null};
type Review={canCreate:boolean;occurrences:Reviewed[]};
type Commit={requestId:string;occurrences:Array<Entry&{sourceDigest:string}>;internalOrdersConfirmed:true};
type Receipt=PreventiveNativeOrder&Entry&{sourceDigest:string;initialState:string};
type OpenReview={status:string;sourceDigest:string|null;canCreate:boolean;receipt:Omit<Receipt,'planId'>|null;workState:string|null};
const openStates=new Set(['reported','assigned','scheduled','awaiting_acceptance','accepted']);
const labels:Record<string,string>={eligible:'Ready for internal work order','order-already-recorded':'Work order already recorded',
 'unit-unavailable':'Managed unit unavailable','occurrence-changed':'Due date changed','not-due':'Not due',
 'internal-review-hold':'Held for a later review'};
const digest=/^[a-f0-9]{64}$/;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const panel={...cardStyle,display:'grid',gap:8,minWidth:0,padding:12,overflowWrap:'anywhere'} as const;
const statusOf=(error:unknown)=>typeof error==='number'?error:0;

export default function PropertyPreventiveBatchDesk({tenantId,plans,disabled,onOpenOrder}:{
 tenantId:string;plans:Choice[];disabled:boolean;onOpenOrder?:(order:PreventiveNativeOrder)=>void;
}){
 const [selected,setSelected]=useState<string[]>([]),[review,setReview]=useState<Review|null>(null);
 const [confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false);
 const [error,setError]=useState(''),[notice,setNotice]=useState('');
 const [pending,setPending]=useState<Commit|null>(null);
 const [created,setCreated]=useState<Array<Receipt&{assetLabel:string}>>([]);
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[]);
 const selectedPlans=plans.filter(plan=>selected.includes(plan.id));
 const entries=selectedPlans.map(plan=>({planId:plan.id,dueOn:plan.nextDue})).sort((a,b)=>a.planId.localeCompare(b.planId,'en'));
 const reviewMatches=review?.occurrences.length===entries.length&&review.occurrences.every((item,i)=>
   item.planId===entries[i]?.planId&&item.dueOn===entries[i]?.dueOn);
 const pendingMatches=pending?.occurrences.every((item,i)=>item.planId===entries[i]?.planId&&item.dueOn===entries[i]?.dueOn)&&pending.occurrences.length===entries.length;
 async function request<T>(method:'GET'|'POST'|'PUT',path:string,body:unknown,signal:AbortSignal):Promise<T>{
   if(getActiveTenantId()!==tenantId)throw 403;
   const r=await fetch(root+path,{method,...(method!=='GET'?{body:JSON.stringify(body)}:{}),signal,
     credentials:'same-origin',cache:'no-store',redirect:'error',
     headers:{'X-Tenant-Id':tenantId,...(method==='GET'?{}:{'Content-Type':'application/json'})}});
   if(!r.ok)throw r.status;
   const result=await r.json() as T;
   if(getActiveTenantId()!==tenantId)throw 403;
   return result;
 }
 async function run(action:(signal:AbortSignal)=>Promise<void>){
   if(active.current||disabled)return;
   const controller=new AbortController();active.current=controller;setBusy(true);setError('');setNotice('');
   try{await action(controller.signal);}
   finally{if(active.current===controller){active.current=null;if(!controller.signal.aborted)setBusy(false);}}
 }
 function edit(id:string,checked:boolean){
   setSelected(current=>checked?[...current,id]:current.filter(x=>x!==id));
   setReview(null);setConfirmed(false);setNotice('');setError('');
 }
 function reviewSelected(){
   if(pending||entries.length<2||entries.length>8)return;
   setReview(null);setConfirmed(false);
   void run(async signal=>{
     try{
       const result=await request<Review>('POST','/batches/review',{occurrences:entries},signal);
       if(signal.aborted)return;
       if(!Array.isArray(result?.occurrences)||result.occurrences.length!==entries.length||
         result.occurrences.some((item,i)=>!item||item.planId!==entries[i].planId||item.dueOn!==entries[i].dueOn||
         !Object.hasOwn(labels,item.status)||(item.status==='eligible'?(typeof item.sourceDigest!=='string'||!digest.test(item.sourceDigest)):item.sourceDigest!==null))||
         result.canCreate!==result.occurrences.every(item=>item.status==='eligible'))throw 409;
       setReview(result);
     }catch(cause){
       if(!signal.aborted)setError([401,403].includes(statusOf(cause))?'Current HOA manager access is required.':'Could not verify these exact inspections. Refresh the queue before trying again.');
     }
   });
 }
 function commit(){
   if(pending&&!pendingMatches)return;
   if(!pending&&(!confirmed||!reviewMatches||!review?.canCreate))return;
   const same=pending;
   const input:Commit=same??{requestId:crypto.randomUUID(),internalOrdersConfirmed:true,
      occurrences:review!.occurrences.map(({planId,dueOn,sourceDigest})=>({planId,dueOn,sourceDigest:sourceDigest!}))};
   void run(async signal=>{
     setPending(input);
     try{
       const result=await request<{requestId:string;receipts:Receipt[]}>('PUT','/batches',input,signal);
       if(signal.aborted)return;
       if(result?.requestId!==input.requestId||!Array.isArray(result.receipts)||result.receipts.length!==input.occurrences.length||
         new Set(result.receipts.map(r=>r?.workOrderId)).size!==input.occurrences.length||
         result.receipts.some((r,i)=>r?.initialState!=='reported'||!uuid.test(r.workOrderId)||!uuid.test(r.unitId)||
           r.planId!==input.occurrences[i].planId||r.dueOn!==input.occurrences[i].dueOn||r.sourceDigest!==input.occurrences[i].sourceDigest||
           plans.find(plan=>plan.id===r.planId)?.unitId!==r.unitId))throw 0;
       setCreated(result.receipts.map(r=>({...r,assetLabel:plans.find(plan=>plan.id===r.planId)!.assetLabel})));
       setSelected([]);setPending(null);setReview(null);setConfirmed(false);
       setNotice(result.receipts.length+' internal work orders recorded. None assigned or dispatched.');
     }catch(cause){
       if(signal.aborted)return;
       if([400,401,403,404,409].includes(statusOf(cause))){
         setPending(null);setReview(null);setConfirmed(false);
         setError(same?'Could not confirm the earlier batch. Check existing work-order receipts before creating new orders.':'Could not record this batch. Refresh and review the exact inspections again.');
       }else setError('The result is unconfirmed. Retry the same batch to avoid duplicate work orders.');
     }
   });
 }
 function open(row:Receipt){
   if(!onOpenOrder||pending)return;
   void run(async signal=>{
     try{
       const fresh=await request<OpenReview>('GET','/'+encodeURIComponent(row.planId)+'/occurrences/'+encodeURIComponent(row.dueOn),undefined,signal);
       if(signal.aborted)return;
       const r=fresh?.receipt;
       if(fresh?.canCreate!==false||!fresh.workState||!openStates.has(fresh.workState)||
          (fresh.status!=='eligible'&&fresh.status!=='occurrence-changed')||
          (fresh.status==='eligible'&&fresh.sourceDigest!==row.sourceDigest)||!r||r.workOrderId!==row.workOrderId||
          r.unitId!==row.unitId||r.dueOn!==row.dueOn||r.sourceDigest!==row.sourceDigest)throw 404;
       onOpenOrder({workOrderId:r.workOrderId,unitId:r.unitId});
     }catch(cause){
       if(signal.aborted)return;
       if([401,403].includes(statusOf(cause)))setCreated([]);
       setError('This exact batch work order is no longer available. Check the current inspection or maintenance desk.');
     }
   });
 }
 if(plans.length<2&&!pending&&!created.length)return null;
 return <section aria-label="Internal preventive work-order batch" style={panel}>
   <h3 style={{margin:0}}>Create internal work orders together</h3>
   <p>Select 2–8 due inspections. Orders are recorded together, not assigned, scheduled or dispatched. Inspection due dates stay unchanged.</p>
   <fieldset style={{minWidth:0,display:'grid',gap:8}}>
     <legend>Due inspections</legend>
     {plans.map(plan=><label key={plan.id} style={{minHeight:36}}>
       <input type="checkbox" checked={selected.includes(plan.id)} onChange={e=>edit(plan.id,e.target.checked)}
         disabled={busy||disabled||Boolean(pending)||(!selected.includes(plan.id)&&selected.length>=8)}/> {plan.assetLabel} · {plan.nextDue}
     </label>)}
   </fieldset>
   <button type="button" style={buttonStyles.secondary} onClick={reviewSelected}
     disabled={busy||disabled||Boolean(pending)||entries.length<2}>Review selected inspections</button>
   {reviewMatches&&review&&<section aria-label="Exact batch review">
     <ul>{review.occurrences.map(item=><li key={item.planId}>{plans.find(plan=>plan.id===item.planId)?.assetLabel} · {labels[item.status]}</li>)}</ul>
     {!review.canCreate&&<p>At least one inspection is unavailable. No work orders have been created by this review.</p>}
     {review.canCreate&&!pending&&<label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} disabled={busy||disabled}/>
       {' '}I reviewed these exact inspections and want to create all internal work orders.</label>}
     {review.canCreate&&!pending&&<div><button type="button" style={buttonStyles.primary} disabled={busy||disabled||!confirmed} onClick={commit}>
       Create {entries.length} internal work orders</button></div>}
   </section>}
   {pending&&<button type="button" style={buttonStyles.primary} disabled={busy||disabled||!pendingMatches} onClick={commit}>Retry the same work-order batch</button>}
   {pending&&!pendingMatches&&<p role="alert">The source selection changed. Check earlier work-order receipts before creating new orders.</p>}
   {notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}
   {created.length>0&&<section aria-label="Recorded batch work orders" style={panel}>
     <h4 style={{margin:0}}>Recorded batch work orders</h4>
     <p>Review the exact orders created in this batch. Opening an order does not assign or dispatch it.</p>
     <ul style={{paddingInlineStart:18}}>{created.map(row=><li key={row.workOrderId} style={{marginBlockEnd:8}}>
       <p>{row.assetLabel} · Inspection due {row.dueOn} UTC</p>
       {onOpenOrder&&<button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={disabled||busy||Boolean(pending)}
         onClick={()=>open(row)}>Open {row.assetLabel} work order</button>}
     </li>)}</ul>
   </section>}
 </section>;
}
