'use client';
import {useRef,useState} from 'react';
import {getActiveTenantId,type TradeFlowKitQuote} from '@/lib/auth';
type Command={requestId:string;version:number;customerId:string;jobId:string;totalCents:number;dueOn:string;reviewed:true};
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export default function TradeFlowKitQuoteFollowup({tenantKey,quote,current,canWrite,pending,routePrefix}:{tenantKey:string;quote:TradeFlowKitQuote;current:()=>boolean;canWrite:boolean;pending:boolean;routePrefix:string}){
 const [open,setOpen]=useState(false),[dueOn,setDueOn]=useState(''),[ack,setAck]=useState(false),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState<Command|null>(null),[taskId,setTaskId]=useState(''),[notice,setNotice]=useState(''),[error,setError]=useState('');
 const running=useRef(false),active=()=>current()&&getActiveTenantId()===tenantKey,today=new Date().toISOString().slice(0,10),latest=new Date(Date.parse(today)+365*86400000).toISOString().slice(0,10);
 const valid=canWrite&&!pending&&!busy&&!taskId&&!uncertain&&quote.status==='sent'&&!!quote.jobId&&active(),ready=valid&&ack&&dueOn>=today&&dueOn<=latest;
 const path='/api/modules/tradeflowkit/quotes/'+encodeURIComponent(quote.id)+'/internal-followup';
 async function act(recover=false){
  if(running.current||!active()||!canWrite||(recover?!uncertain:!ready)||!quote.jobId)return;
  const command:Command=uncertain??{requestId:crypto.randomUUID(),version:quote.version,customerId:quote.customerId,jobId:quote.jobId,totalCents:quote.totalCents,dueOn,reviewed:true};
  running.current=true;setBusy(true);setError('');if(!recover)setUncertain(command);
  try{const res=await fetch(path+(recover?'?requestId='+encodeURIComponent(command.requestId):''),{method:recover?'GET':'POST',credentials:'same-origin',cache:'no-store',headers:{'X-Tenant-Id':tenantKey,'Content-Type':'application/json'},...(!recover?{body:JSON.stringify(command)}:{})}),r=await res.json();if(!active())return;
   if(!recover&&res.status===409&&r.code==='QUOTE_FOLLOWUP_EXISTS'){setUncertain(null);if(typeof r.taskId==='string'&&uuid.test(r.taskId))setTaskId(r.taskId);setNotice(String(r.error));return;}
   if(!recover&&res.status===409&&r.code==='QUOTE_FOLLOWUP_CHANGED'){setUncertain(null);setAck(false);throw Error(String(r.error));}
   if(!res.ok||!uuid.test(r.receiptId)||!uuid.test(r.taskId)||!uuid.test(r.assignedToUserId)||r.requestId!==command.requestId||r.quoteId!==quote.id||r.quoteVersion!==command.version||r.jobId!==command.jobId||r.customerId!==command.customerId||r.totalCents!==command.totalCents||r.dueOn!==command.dueOn)throw Error('Original follow-up not confirmed. Recover the original before creating another.');
   setUncertain(null);setTaskId(r.taskId);setNotice('Internal follow-up assigned to you. The quote, invoice and customer communications were not changed.');
  }catch(e){if(active())setError(e instanceof Error?e.message:'Could not confirm the original follow-up.');}finally{running.current=false;if(active())setBusy(false);}
 }
 if(!canWrite||quote.status!=='sent'||!quote.jobId)return null;
 return <section aria-label="Internal quote follow-up" style={{display:'grid',gap:10,width:'100%',minWidth:0,border:'1px solid var(--tfk-border,#8795a8)',padding:12,borderRadius:8}}>
 <button type="button" aria-expanded={open} onClick={()=>setOpen(v=>!v)}>Schedule internal quote follow-up</button>{open&&<>
  <p>Assign yourself an internal job task to verify the customer's decision. Recorded sent status does not prove delivery; no message, reminder or invoice is sent automatically.</p>
  <label>Follow-up due date (UTC)<input type="date" min={today} max={latest} value={dueOn} disabled={!valid} onChange={e=>{setDueOn(e.target.value);setAck(false);}}/></label>
  {dueOn&&quote.expiresAt&&dueOn>quote.expiresAt.slice(0,10)&&<p role="status">Chosen date is after the recorded quote expiry. Review current pricing and expiry before contacting the customer.</p>}
  <label><input type="checkbox" checked={ack} disabled={!valid} onChange={e=>setAck(e.target.checked)}/> I reviewed the exact quote and linked job and want an internal follow-up task assigned to me.</label>
  <button type="button" disabled={!ready} onClick={()=>void act()}>Create internal follow-up task</button>
  {uncertain&&<button type="button" disabled={busy||pending} onClick={()=>void act(true)}>Recover original follow-up task</button>}
  {notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}
  {taskId&&<a href={routePrefix+'/tasks/'+taskId}>Open exact follow-up task</a>}
 </>}</section>;
}
