'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,space} from '@/lib/design-tokens';
type Row={id:string;title:string;status:string;version:number;data:Record<string,string|number|boolean|null>;canReassign?:boolean;canAccept:boolean};
type Team={id:string;name:string};
type Proof={id:string;reference:string;observed:string;creator:string;recordedAt:number};
type Selection={id:string;expectedVersion:number;expectedAssigneeId:string};
type Batch={action:'reassign';items:Selection[];assigneeId:string;note:string}|{action:'accept';items:Selection[];note:string};
type Review={projectId:string;action:'reassign'|'accept';assigneeId:string|null;note:string;sha256:string;selected:{id:string;version:number;status:string;title:string;location:string;trade:string;assigneeId:string;before:Proof;after:Proof|null}[]};
type Receipt={id:string;requestId:string;recordedAt:string;review:Review;changes:{id:string;version:number;status:string;assigneeId:string;witnessId:string}[];receiptSha256:string};
type Command={batch:Batch;requestId:string;expectedSha256:string};
const hash=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const proof=(p:Proof)=>p&&typeof p.id==='string'&&typeof p.reference==='string'&&typeof p.observed==='string';
function validReview(r:Review,projectId:string){return r?.projectId===projectId&&hash(r.sha256)&&['reassign','accept'].includes(r.action)&&typeof r.note==='string'&&Array.isArray(r.selected)&&r.selected.length>=2&&r.selected.length<=20&&
 new Set(r.selected.map(x=>x.id)).size===r.selected.length&&r.selected.every(x=>typeof x.id==='string'&&Number.isSafeInteger(x.version)&&typeof x.assigneeId==='string'&&proof(x.before)&&(r.action==='accept'?x.status==='ready'&&proof(x.after!):['open','rework'].includes(x.status)));}
function validReceipt(r:Receipt,projectId:string){return r&&typeof r.id==='string'&&typeof r.requestId==='string'&&hash(r.receiptSha256)&&validReview(r.review,projectId)&&Array.isArray(r.changes)&&r.changes.length===r.review.selected.length&&r.review.selected.every(x=>r.changes.filter(c=>c.id===x.id&&c.version===x.version+1&&typeof c.witnessId==='string'&&(r.review.action==='accept'?c.status==='accepted'&&c.assigneeId===x.assigneeId:c.status===x.status&&c.assigneeId===r.review.assigneeId)).length===1);}
export function ConstructionPunchBatch({tenantId,projectId,records,team,disabled,onRefresh,onBusy}:{tenantId:string;projectId:string;records:Row[];team:Team[];disabled:boolean;onRefresh:()=>Promise<void>;onBusy:(value:boolean)=>void}){
 const [opened,setOpened]=useState(false),[action,setAction]=useState<'reassign'|'accept'>('reassign'),[ids,setIds]=useState<string[]>([]),[worker,setWorker]=useState(''),[note,setNote]=useState('');
 const [review,setReview]=useState<Review>(),[receipt,setReceipt]=useState<Receipt>(),[history,setHistory]=useState<Receipt[]>(),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<Command>(),[working,setWorking]=useState(false),[error,setError]=useState('');
 const flight=useRef<AbortController>(),busy=useRef(false);
 const path='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/punch-list';
 const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
 const eligible=records.filter(r=>r.data.projectId===projectId&&(action==='accept'?r.canAccept&&r.status==='ready':r.canReassign&&['open','rework'].includes(r.status)&&r.data.assigneeId!==worker));
 const selected=eligible.filter(r=>ids.includes(r.id));
 const name=(id:string)=>team.find(x=>x.id===id)?.name??id;
 function clearReview(){setReview(undefined);setReceipt(undefined);setConfirmed(false);setError('');}
 function close(){setOpened(false);setIds([]);setWorker('');setNote('');setPending(undefined);setHistory(undefined);clearReview();}
 useEffect(()=>()=>{flight.current?.abort();busy.current=false;onBusy(false);},[tenantId,projectId]); // eslint-disable-line react-hooks/exhaustive-deps
 async function api(suffix:string,init:RequestInit={}){if(getActiveTenantId()!==tenantId)throw Error('Organization changed. Reopen the job.');const r=await fetch(path+suffix,{...init,cache:'no-store',credentials:'same-origin',headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId}});const data=await r.json();if(getActiveTenantId()!==tenantId)throw Error('Organization changed. Reopen the job.');if(!r.ok)throw Error(typeof data.error==='string'?data.error:'Could not verify the punch batch.');return data;}
 async function run(fn:(signal:AbortSignal)=>Promise<void>){if(busy.current||disabled)return;const c=new AbortController();flight.current=c;busy.current=true;setWorking(true);onBusy(true);setError('');try{await fn(c.signal);}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Could not confirm the batch.');}finally{if(flight.current===c){flight.current=undefined;busy.current=false;setWorking(false);onBusy(false);}}}
 function batch():Batch{const items=selected.map(r=>({id:r.id,expectedVersion:r.version,expectedAssigneeId:String(r.data.assigneeId)})).sort((a,b)=>a.id.localeCompare(b.id));return action==='reassign'?{action,items,assigneeId:worker,note:note.trim()}:{action,items,note:note.trim()};}
 function compare(){if(selected.length<2||selected.length!==ids.length||selected.length>20||note.trim().length<4||(action==='reassign'&&!worker))return;clearReview();const c=batch();void run(async signal=>{const result=await api('/batch-review',{signal,method:'POST',body:JSON.stringify(c)});const r=result.review as Review;
    if(!validReview(r,projectId)||r.action!==c.action||r.assigneeId!==(c.action==='reassign'?c.assigneeId:null)||r.note!==c.note||r.selected.length!==c.items.length||!c.items.every(i=>r.selected.some(x=>x.id===i.id&&x.version===i.expectedVersion&&x.assigneeId===i.expectedAssigneeId)))throw Error('The reviewed punch batch did not match the exact selected items.');if(!signal.aborted)setReview(r);});}
 function apply(){if(!review||!confirmed||working)return;const basis=review;const items=basis.selected.map(r=>({id:r.id,expectedVersion:r.version,expectedAssigneeId:r.assigneeId}));const reviewedBatch:Batch=basis.action==='reassign'?{action:'reassign',items,assigneeId:basis.assigneeId!,note:basis.note}:{action:'accept',items,note:basis.note};const c=pending??{batch:reviewedBatch,requestId:crypto.randomUUID(),expectedSha256:review.sha256};setPending(c);
   void run(async signal=>{const exact=(r:Receipt)=>validReceipt(r,projectId)&&r.requestId===c.requestId&&JSON.stringify(r.review)===JSON.stringify(basis);let result:Receipt|undefined;
     try{const value=await api('/batch-apply',{signal,method:'POST',body:JSON.stringify(c)});if(exact(value.receipt))result=value.receipt;}catch{/* Read only the exact request, never automatically repeat the write. */}
     if(!result){try{const value=await api('/batch-receipts/'+encodeURIComponent(c.requestId),{signal});if(exact(value.receipt))result=value.receipt;}catch{/* Remains unconfirmed. */}}
     if(signal.aborted)return;if(!result)throw Error('The batch is not confirmed. Retry that exact request, or close and refresh the job before starting a new selection.');
     setReceipt(result);setPending(undefined);setConfirmed(false);setReview(undefined);setIds([]);try{await onRefresh();}catch{setError('The batch receipt is saved, but the current punch list needs a refresh.');}
   });}
 function historyRead(){void run(async signal=>{const data=await api('/batch-receipts',{signal});if(!Array.isArray(data.receipts)||data.receipts.some((r:Receipt)=>!validReceipt(r,projectId)))throw Error('Batch history could not be verified.');if(!signal.aborted)setHistory(data.receipts);});}
 const locked=disabled||working||!!pending;
 return <section aria-label="Reviewed punch batch" style={{display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere'}}>
   <button type="button" style={button} aria-expanded={opened} disabled={working} onClick={()=>opened?close():setOpened(true)}>{opened?'Close batch punch actions':'Review multiple punch items'}</button>
   {opened&&<><p>Atomically reassign two to twenty selected open items or independently accept ready items. All selected evidence and ownership must still match the reviewed versions. No photos or external notices are fabricated.</p>
     {error&&<p role="alert">{error}</p>}{working&&<p role="status">Checking the exact punch batch.</p>}
     <label>Batch action <select value={action} disabled={locked} onChange={e=>{setAction(e.target.value as 'reassign'|'accept');setIds([]);clearReview();}}><option value="reassign">Reassign open / returned items</option><option value="accept">Independently accept ready items</option></select></label>
     {action==='reassign'&&<label>Replacement worker <select value={worker} disabled={locked} onChange={e=>{setWorker(e.target.value);setIds([]);clearReview();}}><option value="">Select replacement</option>{team.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label>}
     <fieldset disabled={locked} style={{minWidth:0}}><legend>Eligible items in the current location/search view</legend>{eligible.map(r=><label key={r.id} style={{display:'block',paddingBlock:6}}><input type="checkbox" checked={ids.includes(r.id)} disabled={!ids.includes(r.id)&&ids.length>=20} onChange={e=>{setIds(old=>e.target.checked?[...old,r.id]:old.filter(id=>id!==r.id));clearReview();}}/> {r.title} · {String(r.data.location)} · {String(r.data.trade)} · {name(String(r.data.assigneeId))}</label>)}
       {!eligible.length&&<p>No eligible items in this view.</p>}
       <button type="button" style={button} onClick={()=>{setIds(eligible.slice(0,20).map(r=>r.id));clearReview();}}>Select up to 20 eligible items</button>{' '}<button type="button" style={button} onClick={()=>{setIds([]);clearReview();}}>Clear selection</button>
     </fieldset>
     <p>{selected.length} selected.{selected.length!==ids.length?' Some selected items are no longer in this view. Clear or select the current items.':''}</p>
     <label>{action==='reassign'?'Reason for reassigning selected items':'Independent acceptance findings for all selected items'}<textarea maxLength={750} value={note} disabled={locked} onChange={e=>{setNote(e.target.value);clearReview();}} style={{width:'100%',boxSizing:'border-box'}}/></label>
     <button type="button" style={button} disabled={locked||selected.length<2||selected.length!==ids.length||note.trim().length<4||(action==='reassign'&&!worker)} onClick={compare}>Review exact selected items</button>
     {review&&<section aria-label="Exact batch evidence review" style={{display:'grid',gap:space.sm}}><h4>{review.action==='accept'?'Independent completion review':'Replacement assignment review'}</h4>
       <ul>{review.selected.map(r=><li key={r.id}><strong>{r.title}</strong> · {r.location} / {r.trade} · {name(r.assigneeId)}<br/>Before: {r.before.reference} ({r.before.observed}){r.after&&<><br/>{review.action==='accept'?'After':'Returned proof'}: {r.after.reference} ({r.after.observed})</>}</li>)}</ul>
       {review.action==='reassign'&&<p>Replacement: {name(review.assigneeId!)}. Each worker must record fresh proof after this handoff.</p>}
       <label><input type="checkbox" checked={confirmed} disabled={locked} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed every exact selected item, evidence reference and ownership before applying this batch.</label>
       <button type="button" style={buttonStyles.primary} disabled={disabled||working||!confirmed} onClick={apply}>{pending?'Retry exact batch':'Apply reviewed punch batch'}</button>
     </section>}
     {receipt&&<p role="status">All {receipt.changes.length} punch items updated in one saved batch. Native {receipt.review.action==='accept'?'independent acceptance decisions':'assignment handoffs'} retained.</p>}
     <button type="button" style={button} disabled={locked} onClick={historyRead}>Load recent batch receipts</button>
     {history&&<ul>{history.map(r=><li key={r.id}>{r.recordedAt} · {r.review.action==='accept'?'Accepted':'Reassigned'} {r.changes.length} exact items · {r.review.note}<ul>{r.review.selected.map(i=><li key={i.id}>{i.title} · {i.location} / {i.trade}</li>)}</ul></li>)}</ul>}
   </>}
 </section>;
}
