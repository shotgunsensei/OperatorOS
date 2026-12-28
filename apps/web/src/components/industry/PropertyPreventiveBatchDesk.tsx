'use client';

import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import {currentBatchSelection,matchingBatchPlans,type PreventiveBatchChoice as Choice} from './property-preventive-batch-selection';
import type {PreventiveNativeOrder} from './PropertyPreventiveWorkOrderDesk';

const root='/api/modules/hoa-property-management/preventive-work-orders';
type Entry={planId:string;dueOn:string};
type Reviewed=Entry&{status:string;sourceDigest:string|null};
type Review={canCreate:boolean;occurrences:Reviewed[]};
type Commit={requestId:string;occurrences:Array<Entry&{sourceDigest:string}>;internalOrdersConfirmed:true};
type Receipt=PreventiveNativeOrder&Entry&{sourceDigest:string;initialState:string;workState?:string};
type OpenReview={status:string;sourceDigest:string|null;canCreate:boolean;receipt:Omit<Receipt,'planId'>|null;workState:string|null};
const openStates=new Set(['reported','assigned','scheduled','awaiting_acceptance','accepted']);
const labels:Record<string,string>={eligible:'Ready for internal work order','order-already-recorded':'Work order already recorded',
 'unit-unavailable':'Managed unit unavailable','occurrence-changed':'Due date changed','not-due':'Not due',
 'internal-review-hold':'Held for a later review'};
const digest=/^[a-f0-9]{64}$/;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const panel={...cardStyle,display:'grid',gap:8,minWidth:0,padding:12,overflowWrap:'anywhere'} as const;
const statusOf=(error:unknown)=>typeof error==='number'?error:0;

export default function PropertyPreventiveBatchDesk({tenantId,plans,units,disabled,onOpenOrder}:{
 tenantId:string;plans:Choice[];units:Array<{id:string;name:string}>;disabled:boolean;onOpenOrder?:(order:PreventiveNativeOrder)=>void;
}){
 const [selected,setSelected]=useState<Choice[]>([]),[review,setReview]=useState<Review|null>(null);
 const [confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false);
 const [error,setError]=useState(''),[notice,setNotice]=useState('');
 const [pending,setPending]=useState<Commit|null>(null);
 const [receiptAbsent,setReceiptAbsent]=useState(false);
 const [find,setFind]=useState(''),[onlySelected,setOnlySelected]=useState(false);
 const [unitFilter,setUnitFilter]=useState('');
 const searchInput=useRef<HTMLInputElement>(null);
 const [created,setCreated]=useState<Array<Receipt&{assetLabel:string}>>([]);
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[]);
 const {current:selectedPlans,stale}=currentBatchSelection(plans,selected);
 const selectedIds=new Set(selectedPlans.map(plan=>plan.id));
 const unitNames=new Map(units.map(unit=>[unit.id,unit.name]));
 const unitMissing=Boolean(unitFilter&&!unitNames.has(unitFilter));
 const unitScope=unitMissing?[]:plans.filter(plan=>!unitFilter||plan.unitId===unitFilter);
 const shown=onlySelected?plans.filter(plan=>selectedIds.has(plan.id)):matchingBatchPlans(unitScope,find);
 const hidden=selectedPlans.filter(plan=>!shown.includes(plan)).length;
 const clearingAllowed=!disabled&&!busy&&!pending;
 const entries=selectedPlans.map(plan=>({planId:plan.id,dueOn:plan.nextDue})).sort((a,b)=>a.planId.localeCompare(b.planId,'en'));
 const reviewMatches=!stale.length&&review?.occurrences.length===entries.length&&review.occurrences.every((item,i)=>
   item.planId===entries[i]?.planId&&item.dueOn===entries[i]?.dueOn);
 const pendingMatches=!stale.length&&pending?.occurrences.every((item,i)=>item.planId===entries[i]?.planId&&item.dueOn===entries[i]?.dueOn)&&pending.occurrences.length===entries.length;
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
 function resetReview(){
   setReview(null);setConfirmed(false);setNotice('');setError('');
 }
 function edit(plan:Choice,checked:boolean){
   if(!clearingAllowed)return;
   setSelected(current=>checked?[...current.filter(pick=>pick.id!==plan.id),plan]:current.filter(pick=>pick.id!==plan.id));
   resetReview();
 }
 function clearChanged(){
   if(!clearingAllowed)return;
   setSelected(selectedPlans);resetReview();
 }
 function reviewSelected(){
   if(pending||stale.length||entries.length<2||entries.length>8)return;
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
 function confirmReceipt(result:{requestId:string;receipts:Receipt[]},input:Commit,recovered:boolean){
   const picks=selected;
   if(result?.requestId!==input.requestId||!Array.isArray(result.receipts)||result.receipts.length!==input.occurrences.length||
      new Set(result.receipts.map(r=>r?.workOrderId)).size!==input.occurrences.length||
      result.receipts.some((r,i)=>r?.initialState!=='reported'||!uuid.test(r.workOrderId)||!uuid.test(r.unitId)||
        r.planId!==input.occurrences[i].planId||r.dueOn!==input.occurrences[i].dueOn||r.sourceDigest!==input.occurrences[i].sourceDigest||
        picks.find(plan=>plan.id===r.planId)?.unitId!==r.unitId||
        (recovered&&r.workState!=='work-order-unavailable'&&!openStates.has(r.workState??''))))throw 0;
   setCreated(result.receipts.map(r=>({...r,assetLabel:picks.find(plan=>plan.id===r.planId)!.assetLabel})));
   setSelected([]);setOnlySelected(false);setPending(null);setReview(null);setConfirmed(false);setReceiptAbsent(false);
   setNotice(recovered?result.receipts.length+' original internal work-order receipts recovered. No new orders were created by this check.':
     result.receipts.length+' internal work orders recorded. None assigned or dispatched.');
 }
 function recover(){
   if(!pending)return;
   const input=pending;
   void run(async signal=>{
     setReceiptAbsent(false);
     try{
       const result=await request<{requestId:string;receipts:Receipt[]}>('POST','/batches/recover',input,signal);
       if(!signal.aborted)confirmReceipt(result,input,true);
     }catch(cause){
       if(signal.aborted)return;
       if(statusOf(cause)===404){setReceiptAbsent(true);setNotice('No exact batch receipt was found. No work orders were created by this check.');}
       else setError('Could not verify the exact earlier batch receipt. No new orders were requested. Check current records before taking further action.');
     }
   });
 }
 function commit(){
   if(stale.length||(pending&&(!pendingMatches||!receiptAbsent)))return;
   if(!pending&&(!confirmed||!reviewMatches||!review?.canCreate))return;
   const same=pending;
   const input:Commit=same??{requestId:crypto.randomUUID(),internalOrdersConfirmed:true,
      occurrences:review!.occurrences.map(({planId,dueOn,sourceDigest})=>({planId,dueOn,sourceDigest:sourceDigest!}))};
   void run(async signal=>{
     setPending(input);setReceiptAbsent(false);
     try{
       const result=await request<{requestId:string;receipts:Receipt[]}>('PUT','/batches',input,signal);
       if(signal.aborted)return;
       confirmReceipt(result,input,false);
     }catch(cause){
       if(signal.aborted)return;
       if([400,401,403,404,409].includes(statusOf(cause))){
         setPending(null);setReview(null);setConfirmed(false);
         setError(same?'Could not confirm the earlier batch. Check existing work-order receipts before creating new orders.':'Could not record this batch. Refresh and review the exact inspections again.');
       }else setError('The result is unconfirmed. Check the exact batch receipt before retrying.');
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
 if(plans.length<2&&!selected.length&&!pending&&!created.length)return null;
 return <section aria-label="Internal preventive work-order batch" style={panel}>
   <h3 style={{margin:0}}>Create internal work orders together</h3>
   <p>Select 2–8 due inspections. Orders are recorded together, not assigned, scheduled or dispatched. Inspection due dates stay unchanged.</p>
   <fieldset style={{minWidth:0,display:'grid',gap:8}}>
     <legend>Due inspections</legend>
     <label>Find due inspections <input ref={searchInput} type="search" value={find} maxLength={100}
       style={{display:'block',boxSizing:'border-box',width:'100%',minWidth:0,minHeight:44}} disabled={busy||disabled}
       placeholder="Asset or due date (UTC)" onChange={e=>{setFind(e.currentTarget.value);setOnlySelected(false);}}/></label>
     <label>Filter due inspections by unit <select value={unitFilter}
       style={{display:'block',boxSizing:'border-box',width:'100%',minWidth:0,minHeight:44}} disabled={busy||disabled||onlySelected}
       onChange={e=>setUnitFilter(e.currentTarget.value)}>
       <option value="">All units</option>
       {unitMissing&&<option value={unitFilter} disabled>Previously selected unit</option>}
       {units.map(unit=><option key={unit.id} value={unit.id}>{unit.name}</option>)}
     </select></label>
     {(selectedPlans.length>0||onlySelected)&&<button type="button" style={buttonStyles.secondary} disabled={busy||disabled}
       onClick={()=>setOnlySelected(!onlySelected)}>{onlySelected?'Return to due inspection filters':'Show selected inspections'}</button>}
     {find&&!onlySelected&&<button type="button" style={buttonStyles.secondary} disabled={busy||disabled}
       onClick={()=>{setFind('');searchInput.current?.focus();}}>Clear due inspection search</button>}
     {(find||unitFilter||selected.length>0||onlySelected)&&<p aria-live="polite">{selectedPlans.length} selected{hidden?' · '+hidden+' kept selected outside this view':''}.</p>}
     {!shown.length&&<p>{onlySelected?'No current selections yet.':unitMissing?'The selected unit is no longer in this queue. Choose another unit to see its inspections.':'No due inspections match these filters.'}</p>}
     {stale.length>0&&<div>
       <p role="alert">Some checked inspections changed or are no longer due. Review their current records before creating orders.</p>
       <ul>{stale.map(pick=><li key={pick.id}>{pick.assetLabel} · originally due {pick.nextDue} UTC</li>)}</ul>
       {!pending&&<button type="button" style={buttonStyles.secondary} disabled={!clearingAllowed}
         onClick={clearChanged}>Remove changed selections</button>}
     </div>}
     {shown.map(plan=><label key={plan.id} style={{minHeight:36}}>
       <input type="checkbox" checked={selectedIds.has(plan.id)} onChange={e=>edit(plan,e.target.checked)}
         disabled={!clearingAllowed||(!selected.some(pick=>pick.id===plan.id)&&selected.length>=8)}/> {plan.assetLabel} · {unitNames.get(plan.unitId??'')??'Unit not listed'} · {plan.nextDue}
     </label>)}
   </fieldset>
   <button type="button" style={buttonStyles.secondary} onClick={reviewSelected}
     disabled={busy||disabled||Boolean(pending)||stale.length>0||entries.length<2}>Review selected inspections</button>
   {reviewMatches&&review&&<section aria-label="Exact batch review">
     <ul>{review.occurrences.map(item=><li key={item.planId}>{plans.find(plan=>plan.id===item.planId)?.assetLabel} · {unitNames.get(plans.find(plan=>plan.id===item.planId)?.unitId??'')??'Unit not listed'} · {item.dueOn} UTC · {labels[item.status]}</li>)}</ul>
     {!review.canCreate&&<p>At least one inspection is unavailable. No work orders have been created by this review.</p>}
     {review.canCreate&&!pending&&<label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} disabled={busy||disabled}/>
       {' '}I reviewed these exact inspections and want to create all internal work orders.</label>}
     {review.canCreate&&!pending&&<div><button type="button" style={buttonStyles.primary} disabled={busy||disabled||!confirmed} onClick={commit}>
       Create {entries.length} internal work orders</button></div>}
   </section>}
   {pending&&<button type="button" style={buttonStyles.primary} disabled={busy||disabled} onClick={recover}>Check exact batch receipt</button>}
   {pending&&receiptAbsent&&<button type="button" style={buttonStyles.secondary} disabled={busy||disabled||!pendingMatches} onClick={commit}>Retry the same work-order batch</button>}
   {pending&&!pendingMatches&&<p role="alert">The source selection changed. You can still check the original batch receipt, but cannot retry this changed selection.</p>}
   {notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}
   {created.length>0&&<section aria-label="Recorded batch work orders" style={panel}>
     <h4 style={{margin:0}}>Recorded batch work orders</h4>
     <p>Review the exact orders created in this batch. Opening an order does not assign or dispatch it.</p>
     <ul style={{paddingInlineStart:18}}>{created.map(row=><li key={row.workOrderId} style={{marginBlockEnd:8}}>
       <p>{row.assetLabel} · Inspection due {row.dueOn} UTC</p>
       {row.workState==='work-order-unavailable'&&<p>Original receipt verified; current work order unavailable.</p>}
       {onOpenOrder&&row.workState!=='work-order-unavailable'&&<button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={disabled||busy||Boolean(pending)}
         onClick={()=>open(row)}>Open {row.assetLabel} work order</button>}
     </li>)}</ul>
   </section>}
 </section>;
}
