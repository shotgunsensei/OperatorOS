'use client';
import {useState,useRef} from 'react';
import {getActiveTenantId,type TradeFlowKitJob} from '@/lib/auth';
const panel={display:'grid',gap:10,border:'1px solid var(--tfk-border,#8795a8)',borderRadius:10,padding:12,minWidth:0,overflowWrap:'anywhere' as const};
const money=(c:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(c/100);
type Doc={id:string;number:number|null;status:string;totalCents:number;balanceCents?:number;sourceQuoteId?:string};
type Board={job:{id:string;version:number;title:string;status:string;customerId:string;customerName:string};quotes:Doc[];invoices:Doc[];truncated:boolean};
type Line={description:string;qty:string;price:string};
type Command={requestId:string;jobVersion:number;customerId:string;lineItems:{description:string;quantity:number;unitPriceCents:number}[];taxRateBps:number;notes:string;reviewed:true};
const blank=()=>({description:'',qty:'1',price:''});
const digits=(s:string,max:number)=>/^\d+(?:\.\d{1,2})?$/.test(s)&&Number.isSafeInteger(Math.round(Number(s)*100))&&Math.round(Number(s)*100)<=max?Math.round(Number(s)*100):null;
export default function TradeFlowKitJobRevenueDesk({tenantKey,job,canWrite,pending,routePrefix}:{tenantKey:string;job:TradeFlowKitJob;canWrite:boolean;pending:boolean;routePrefix:string}){
 const [open,setOpen]=useState(false),[board,setBoard]=useState<Board|null>(null),[lines,setLines]=useState<Line[]>([blank()]),[tax,setTax]=useState(''),[notes,setNotes]=useState(''),[verified,setVerified]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[receipt,setReceipt]=useState<{quoteId:string;totalCents:number}|null>(null),[uncertain,setUncertain]=useState<Command|null>(null);
 const running=useRef(false),active=()=>getActiveTenantId()===tenantKey,path='/api/modules/tradeflowkit/jobs/'+encodeURIComponent(job.id)+'/revenue-desk';
 async function load(){if(!active()||running.current)return;running.current=true;setBusy(true);setBoard(null);setError('');try{const res=await fetch(path,{credentials:'same-origin',cache:'no-store',headers:{'X-Tenant-Id':tenantKey}}),r=await res.json();if(!active())return;if(!res.ok||r.job?.id!==job.id||r.job?.customerId!==job.customerId||r.job?.version!==job.version||!Array.isArray(r.quotes)||!Array.isArray(r.invoices)||typeof r.truncated!=='boolean')throw Error('Current exact job changed. Refresh its page before preparing a quote.');setBoard(r);}catch(e){if(active())setError(e instanceof Error?e.message:'Could not confirm current revenue records.');}finally{running.current=false;setBusy(false);}}
 const items=lines.map(l=>({description:l.description.trim(),quantity:/^\d+$/.test(l.qty)?Number(l.qty):0,unitPriceCents:digits(l.price,100000000)}));
 const rate=digits(tax,10000),subtotal=items.reduce((s,l)=>s+l.quantity*(l.unitPriceCents??0),0),valid=rate!==null&&items.every(l=>l.description&&l.description.length<=500&&Number.isInteger(l.quantity)&&l.quantity>=1&&l.quantity<=10000&&l.unitPriceCents!==null)&&Number.isSafeInteger(subtotal)&&subtotal<=1000000000;
 const total=valid?subtotal+Math.round(subtotal*rate!/10000):null,enabled=canWrite&&!pending&&!busy&&!uncertain&&active()&&!!board&&['lead','quoted','scheduled','in_progress','done'].includes(board.job.status);
 const update=(i:number,k:keyof Line,v:string)=>{setLines(old=>old.map((l,n)=>n===i?{...l,[k]:v}:l));setVerified(false);};
 async function submit(recover=false){if(running.current||!active()||(recover?!uncertain:!enabled||!valid||!verified||!board))return;
 const c=uncertain??{requestId:crypto.randomUUID(),jobVersion:job.version,customerId:job.customerId,lineItems:items.map(l=>({...l,unitPriceCents:l.unitPriceCents!})),taxRateBps:rate!,notes:notes.trim(),reviewed:true as const};
 running.current=true;setBusy(true);setError('');setUncertain(c);
 try{const res=await fetch(path+(recover?'/receipt?requestId='+encodeURIComponent(c.requestId):''),{method:recover?'GET':'POST',credentials:'same-origin',cache:'no-store',headers:{'X-Tenant-Id':tenantKey,'Content-Type':'application/json'},...(!recover?{body:JSON.stringify(c)}:{})}),r=await res.json();if(!active())return;
 if(!recover&&res.status===409&&r.code==='JOB_REVENUE_CHANGED'){setUncertain(null);setVerified(false);throw Error(r.error);}
 const base=c.lineItems.reduce((sum,l)=>sum+l.quantity*l.unitPriceCents,0),expected=base+Math.round(base*c.taxRateBps/10000);
 if(!res.ok||typeof r.receiptId!=='string'||r.requestId!==c.requestId||r.jobId!==job.id||r.jobVersion!==c.jobVersion||r.customerId!==c.customerId||r.status!=='draft'||r.quoteVersion!==1||r.totalCents!==expected||typeof r.quoteId!=='string')throw Error('Original quote draft not confirmed. Recover original before submitting another.');
 setReceipt({quoteId:r.quoteId,totalCents:r.totalCents});setUncertain(null);setVerified(false);setLines([blank()]);setTax('');setNotes('');setBoard(null);
 }catch(e){if(active())setError(e instanceof Error?e.message:'Original draft not confirmed.');}finally{running.current=false;setBusy(false);}}
 return <section style={panel} aria-label="Job revenue desk"><button type="button" aria-expanded={open} onClick={()=>{setOpen(v=>!v);if(!open&&!board&&!uncertain)void load();}}>Quotes and billing for this job</button>{open&&<>
 <p>See this customer's exact job documents and prepare a reviewed multi-line draft quote here. This never sends the quote, invoices, accepts payment, or changes the job status.</p>
 <button type="button" disabled={busy||!!uncertain} onClick={()=>void load()}>Refresh exact job documents</button>
 {error&&<p role="alert">{error}</p>}{busy&&<p role="status">Checking original job records.</p>}
 {receipt&&<p role="status">Draft quote confirmed: {money(receipt.totalCents)}. <a href={routePrefix+'/quotes/'+encodeURIComponent(receipt.quoteId)}>Open confirmed draft quote</a></p>}
 {board&&<><strong>{board.job.customerName} · {board.job.title}</strong>
 <div style={panel}><h4>Existing quotes ({board.quotes.length})</h4>{!board.quotes.length&&<small>No current linked quotes.</small>}{board.quotes.map(d=><a key={d.id} href={routePrefix+'/quotes/'+encodeURIComponent(d.id)}>Quote #{d.number??'—'} · {d.status} · {money(d.totalCents)}</a>)}</div>
 <div style={panel}><h4>Existing invoices ({board.invoices.length})</h4>{!board.invoices.length&&<small>No current linked invoices.</small>}{board.invoices.map(d=><a key={d.id} href={routePrefix+'/invoices/'+encodeURIComponent(d.id)}>Invoice #{d.number??'—'} · {d.status} · {money(d.balanceCents??0)} recorded balance</a>)}</div>{board.truncated&&<p>Bounded to 50 documents of each type; more may exist.</p>}
 {canWrite&&<div style={panel}><h4>Prepare draft quote</h4>{lines.map((l,i)=><fieldset key={i} style={panel} disabled={!enabled}><legend>Line {i+1}</legend><label>Item or labor {i+1}<input value={l.description} maxLength={500} onChange={e=>update(i,'description',e.target.value)}/></label><label>Quantity {i+1}<input inputMode="numeric" value={l.qty} onChange={e=>update(i,'qty',e.target.value)}/></label><label>Unit price {i+1} (USD)<input inputMode="decimal" value={l.price} onChange={e=>update(i,'price',e.target.value)}/></label><button type="button" disabled={lines.length===1} onClick={()=>{setLines(old=>old.filter((_,n)=>n!==i));setVerified(false);}}>Remove quote line {i+1}</button></fieldset>)}
 <button type="button" disabled={!enabled||lines.length>=12} onClick={()=>{setLines(old=>[...old,blank()]);setVerified(false);}}>Add quote line</button><label>Reviewed tax rate (%)<input value={tax} inputMode="decimal" disabled={!enabled} onChange={e=>{setTax(e.target.value);setVerified(false);}}/></label><small>Enter the applicable rate explicitly, including zero if appropriate.</small><label>Quote notes<textarea maxLength={4000} disabled={!enabled} value={notes} onChange={e=>{setNotes(e.target.value);setVerified(false);}}/></label>{total!==null&&<strong>Reviewed total {money(total)}</strong>}
 <label><input type="checkbox" checked={verified} disabled={!enabled||!valid} onChange={e=>setVerified(e.target.checked)}/> I reviewed the exact customer, job, line items and tax rate for this draft.</label><button type="button" disabled={!enabled||!valid||!verified} onClick={()=>void submit()}>Save reviewed draft quote</button></div>}</>}
 {uncertain&&<button type="button" disabled={busy} onClick={()=>void submit(true)}>Recover original draft quote</button>}
 </>}</section>;
}
