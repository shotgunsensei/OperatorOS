'use client';

import {ConstructionWorkOrderTemplates} from './ConstructionWorkOrderTemplates';
import {ConstructionWorkOrderCompletion} from './ConstructionWorkOrderCompletion';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';

type Fields=Record<string,string|number|boolean|null>;
type Order={id:string;title:string;status:string;version:number;data:Fields;canRespond:boolean;canReplace:boolean;canResolveClarification:boolean;canWithdraw?:boolean};
type Binding={id:string;assigneeId:string;name:string;title:string;crew:string;workArea:string;endsAt:string};
type Queue={orders:Order[];eligible:Binding[]};
const deck={...cardStyle,padding:space.md,display:'grid',gap:space.sm,overflowWrap:'anywhere' as const};
const formStyle={display:'grid',gap:space.sm,maxWidth:'38rem'};
const status:Record<string,string>={issued:'Issued internally',acknowledged:'Acknowledged',clarification_requested:'Clarification requested',unable_to_accept:'Unable to accept',superseded:'Superseded',withdrawn:'Withdrawn internally'};
const withdrawalReasons={scope_incorrect:'Scope was incorrect',superseded_direction:'Direction is obsolete',
  work_not_required:'Work is not required',unsafe_instruction:'Instructions should not be followed'} as const;
const val=(f:FormData,key:string)=>String(f.get(key)??'').trim();
const positiveVersion=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0;
const fingerprint=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
const key=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=128;
const searchText=(v:string)=>v.normalize('NFKD').replace(/\p{M}+/gu,'').toLowerCase().trim();
const plain=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const directionFields=['projectId','dispatchId','assigneeId','chainId','scope','workRole','trade','due'] as const;
const questionFields=['edition','editionSha256','receiptId','response','respondedBy','responseNote'] as const;
function answerBasis(order:Order,projectId:string){
  const d=order.data;
  return order.status==='clarification_requested'&&order.canResolveClarification===true&&key(order.id)&&
    positiveVersion(order.version)&&d?.projectId===projectId&&key(d.dispatchId)&&key(d.assigneeId)&&key(d.chainId)&&
    key(d.receiptId)&&d.respondedBy===d.assigneeId&&d.response==='clarification_requested'&&
    positiveVersion(d.edition)&&d.edition<25&&fingerprint(d.editionSha256);
}
function exactClarification(value:unknown,prior:Order,answer:string):value is Order{
  if(!plain(value)||!plain(value.data)||!key(value.id)||value.id===prior.id||value.title!==prior.title||
    value.status!=='issued'||value.version!==1||value.canRespond!==false||value.canResolveClarification!==false)return false;
  const d=value.data,p=prior.data;
  return directionFields.every(k=>d[k]===p[k])&&d.previousId===prior.id&&
    positiveVersion(p.edition)&&d.edition===p.edition+1&&fingerprint(d.editionSha256)&&d.editionSha256!==p.editionSha256&&
    d.clarificationReceiptId===p.receiptId&&d.clarificationPriorEditionSha256===p.editionSha256&&d.clarificationAnswer===answer&&
    key(d.clarificationAnsweredBy)&&d.clarificationAnsweredBy!==p.assigneeId&&
    d.receiptId===undefined&&d.response===undefined;
}
function exactOrderHistory(value:Order,prior:Order){
  return value.status==='superseded'&&value.version===prior.version+1&&value.title===prior.title&&
    value.data&&[...directionFields,...questionFields].every(k=>value.data[k]===prior.data[k]);
}


export function ConstructionSubcontractorOrders({tenantId,projectId,canManage,canWrite,focusId}:{
  tenantId:string;projectId:string;canManage:boolean;canWrite:boolean;focusId?:string;
}){
  const [queue,setQueue]=useState<Queue>();
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  const [working,setWorking]=useState(false),[templateBusy,setTemplateBusy]=useState(false);
  const [rev,setRev]=useState(0);
  const [filter,setFilter]=useState('all');
  const [search,setSearch]=useState('');
  const searchInput=useRef<HTMLInputElement>(null);
  const controller=useRef<AbortController>();
  const pending=useRef<{key:string;id:string}>();
  const clarificationPending=useRef<{key:string;id:string}>();
  const busy=useRef(false);
  const base='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/subcontractor-work-orders';
  function same(){if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen the job work orders.');}
  async function api<T>(path:string,opts:RequestInit={}){
    same();const response=await fetch(base+path,{...opts,cache:'no-store',credentials:'include',
      headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'}});
    const result=await response.json();same();
    if(!response.ok)throw new Error(typeof result.error==='string'?result.error:'The work-order request could not be confirmed.');
    return result as T;
  }
  useEffect(()=>{
    const ctrl=new AbortController();controller.current=ctrl;pending.current=undefined;clarificationPending.current=undefined;busy.current=false;
    setQueue(undefined);setFilter('all');setSearch('');setError('');setMessage('');setWorking(false);
    void (async()=>{
      try{
        if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen the job work orders.');
        const response=await fetch(base,{signal:ctrl.signal,cache:'no-store',credentials:'include',headers:{'X-Tenant-Id':tenantId}});
        const body=await response.json();
        if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen the job work orders.');
        if(!response.ok)throw new Error(typeof body.error==='string'?body.error:'The work-order queue could not load.');
        if(!ctrl.signal.aborted)setQueue(body as Queue);
      }catch(e){if(!ctrl.signal.aborted)setError(e instanceof Error?e.message:'The work orders could not load.');}
    })();
    return()=>ctrl.abort();
  },[base,tenantId,rev]);
  useEffect(()=>{
    if(!focusId||!queue?.orders.some(o=>o.id===focusId))return;
    setFilter('all');setSearch('');
    const frame=requestAnimationFrame(()=>document.getElementById('construction-record-'+focusId)?.focus());
    return()=>cancelAnimationFrame(frame);
  },[focusId,queue]);
  async function post(path:string,data:Record<string,string|number|null>,notice:string,reset?:HTMLFormElement,verify?:(result:unknown,requestId:string)=>boolean,verifyMessage='The exact withdrawal receipt was not confirmed.'){
    if(!controller.current||busy.current||templateBusy)return;
    const {signal}=controller.current;busy.current=true;setWorking(true);setError('');setMessage('');
    const refresh=async()=>{const current=await api<Queue>('',{signal});if(!signal.aborted)setQueue(current);};
    try{
      const key=path+JSON.stringify(data);
      if(pending.current?.key!==key)pending.current={key,id:crypto.randomUUID()};
      const requestId=pending.current.id;
      const result=await api(path,{signal,method:'POST',body:JSON.stringify({...data,requestId})});
      if(verify&&!verify(result,requestId))throw new Error(verifyMessage);
      if(signal.aborted)return;
      pending.current=undefined;reset?.reset();setMessage(notice);await refresh();
    }catch(e){
      if(!signal.aborted){
        setError(e instanceof Error?e.message:'The work order could not be confirmed.');
        try{await refresh();}catch{/* No change inferred. */}
      }
    }finally{if(!signal.aborted){busy.current=false;setWorking(false);}}
  }
  function issue(event:FormEvent<HTMLFormElement>,prior?:Order){
    event.preventDefault();
    const target=event.currentTarget,f=new FormData(target),dispatchId=val(f,'dispatch');
    const bindings=queue?.eligible.filter(row=>row.id===dispatchId)??[],binding=bindings[0];
    if(!canWrite||!canManage||busy.current||bindings.length!==1||!key(binding.assigneeId)||
      (prior?.status==='unable_to_accept'&&binding.assigneeId===prior.data.assigneeId)||
      (prior&&(!positiveVersion(prior.data.edition)||!key(prior.data.chainId))))return;
    const direction={dispatchId,title:val(f,'title'),trade:val(f,'trade'),workRole:val(f,'role'),scope:val(f,'scope'),due:val(f,'due')};
    const {title,...fields}=direction;
    void post(prior?'/'+encodeURIComponent(prior.id)+'/replace':'',{
      ...direction,...(prior?{expectedVersion:prior.version,reason:val(f,'reason')}:{}),
    },prior?'Replacement issued. The earlier scope and response were kept.':'Internal work order issued. No message was sent.',target,
    (result,requestId)=>{
      const order=(result as {workOrder?:unknown}|null)?.workOrder;
      if(!plain(order)||!plain(order.data)||!key(order.id)||order.id===prior?.id||
        order.title!==title||order.status!=='issued'||order.version!==1)return false;
      const data=order.data;
      return Object.entries(fields).every(([field,value])=>data[field]===value)&&data.projectId===projectId&&
        data.assigneeId===binding.assigneeId&&data.edition===(prior?Number(prior.data.edition)+1:1)&&
        data.previousId===(prior?.id??null)&&data.chainId===(prior?prior.data.chainId:requestId)&&
        fingerprint(data.editionSha256)&&data.receiptId===undefined&&data.response===undefined;
    },'The exact issued work order was not confirmed. The draft is kept; check the current orders before retrying.');
  }
  function response(event:FormEvent<HTMLFormElement>,row:Order){
    event.preventDefault();
    if(!canWrite||!row.canRespond||busy.current)return;
    const target=event.currentTarget,f=new FormData(target),decision=val(f,'decision'),note=val(f,'note');
    if(decision!=='acknowledged'&&decision!=='clarification_requested'&&decision!=='unable_to_accept')return;
    if(decision==='unable_to_accept'&&!note){setMessage('');setError('Explain why you are unable to accept these directions.');return;}
    void post('/'+row.id+'/respond',{expectedVersion:row.version,decision,note},
      decision==='unable_to_accept'?'Work order returned to the manager. Your appointment was not changed.':'Response recorded for this exact work-order edition.',target,result=>{
        const saved=(result as {workOrder?:Order}|null)?.workOrder,facts=saved?.data;
        return !!facts&&saved.id===row.id&&saved.version===row.version+1&&saved.status===decision&&saved.canRespond===false&&
          facts.projectId===projectId&&facts.dispatchId===row.data.dispatchId&&typeof facts.dispatchId==='string'&&
          facts.edition===row.data.edition&&typeof facts.edition==='number'&&facts.editionSha256===row.data.editionSha256&&
          typeof facts.editionSha256==='string'&&/^[a-f0-9]{64}$/.test(facts.editionSha256)&&
          facts.assigneeId===row.data.assigneeId&&typeof facts.assigneeId==='string'&&facts.respondedBy===facts.assigneeId&&
          facts.response===decision&&facts.responseNote===note&&typeof facts.receiptId==='string'&&!!facts.receiptId;
      },'The exact work-order receipt was not confirmed. Check the recorded response before retrying.');
  }
  async function answer(event:FormEvent<HTMLFormElement>,row:Order){
    event.preventDefault();
    if(!controller.current||busy.current||!canWrite||!canManage||!answerBasis(row,projectId))return;
    const target=event.currentTarget,explanation=val(new FormData(target),'answer');
    if(explanation.length<4||explanation.length>1500)return;
    const {signal}=controller.current;
    const body={expectedVersion:row.version,expectedReceiptId:String(row.data.receiptId),
      expectedEditionSha256:String(row.data.editionSha256),answer:explanation};
    const path='/'+encodeURIComponent(row.id)+'/resolve-clarification';
    const operation=path+JSON.stringify(body);
    if(clarificationPending.current?.key!==operation)clarificationPending.current={key:operation,id:crypto.randomUUID()};
    const requestId=clarificationPending.current.id;
    const cannotVerify='Could not verify the exact clarified edition. The answer draft is kept. Check the current work orders before trying again.';
    busy.current=true;setWorking(true);setError('');setMessage('');
    try{
      same();
      const result=await api<{workOrder?:unknown}>(path,{signal,redirect:'error',method:'POST',body:JSON.stringify({...body,requestId})})
        .catch(()=>null);
      if(signal.aborted)return;
      const replied=exactClarification(result?.workOrder,row,explanation)?result?.workOrder:null;
      const current=await api<Queue>('',{signal,redirect:'error'});
      if(signal.aborted)return;
      if(!Array.isArray(current?.orders)||!Array.isArray(current.eligible))throw new Error(cannotVerify);
      const history=current.orders.filter(o=>o.id===row.id);
      const successors=current.orders.filter(o=>o?.data?.previousId===row.id);
      if(history.length!==1||successors.length!==1||!exactOrderHistory(history[0],row)||
        !exactClarification(successors[0],row,explanation)||history[0].data.successorId!==successors[0].id||
        (replied&&replied.id!==successors[0].id))throw new Error(cannotVerify);
      clarificationPending.current=undefined;target.reset();setQueue(current);
      setMessage('Verified the retained clarified edition. The same assigned worker must acknowledge it. No message was sent.');
    }catch{
      if(!signal.aborted){
        if(getActiveTenantId()!==tenantId){setQueue(undefined);clarificationPending.current=undefined;}
        setError(cannotVerify);
      }
    }finally{if(!signal.aborted){busy.current=false;setWorking(false);}}
  }
  function withdraw(event:FormEvent<HTMLFormElement>,row:Order){
    event.preventDefault();
    if(!canWrite||!canManage||!row.canWithdraw||busy.current)return;
    const target=event.currentTarget,fields=new FormData(target),reasonCode=val(fields,'withdrawalReason');
    const editionSha256=String(row.data.editionSha256??'');
    if(!fields.get('confirmed')||!Object.hasOwn(withdrawalReasons,reasonCode)||!/^[a-f0-9]{64}$/.test(editionSha256))return;
    void post('/'+row.id+'/withdraw',{expectedVersion:row.version,expectedEditionSha256:editionSha256,
      expectedReceiptId:typeof row.data.receiptId==='string'?row.data.receiptId:null,reasonCode},
      'Internal direction withdrawn. The appointment and prior response are unchanged. No message was sent.',target,
      result=>{
        const receipt=(result as {receipt?:{id?:string;orderId?:string;fromVersion?:number;reasonCode?:string}}|null)?.receipt;
        return !!receipt?.id&&receipt.orderId===row.id&&receipt.fromVersion===row.version&&receipt.reasonCode===reasonCode;
      });
  }
  function orderForm(prior?:Order){
    const returned=prior?.status==='unable_to_accept';
    const choices=(queue?.eligible??[]).filter(a=>!returned||a.assigneeId!==prior?.data.assigneeId);
    const defaultAssignment=returned?'':choices.some(a=>a.id===prior?.data.dispatchId)?String(prior?.data.dispatchId):'';
    return <form style={formStyle} onSubmit={e=>issue(e,prior)}>
      <label>Current named job assignment <select name="dispatch" required defaultValue={defaultAssignment}>
        <option value="" disabled>Select existing job assignment</option>
        {choices.map(a=><option key={a.id} value={a.id}>{a.name} · {a.title} · {a.workArea}</option>)}</select></label>
      <label>Internal work-order title <input name="title" required minLength={2} maxLength={160} defaultValue={prior?.title}/></label>
      <label>Subcontractor or trade label <input name="trade" required maxLength={120} defaultValue={String(prior?.data.trade??'')}/></label>
      <label>Assigned work role <input name="role" required maxLength={120} defaultValue={String(prior?.data.workRole??'')}/></label>
      <label>Exact work instructions <textarea name="scope" required maxLength={1800} defaultValue={String(prior?.data.scope??'')}/></label>
      <label>Internal due date <input name="due" type="date" required defaultValue={String(prior?.data.due??'')}/></label>
      {prior&&<label>Reason for replacing this edition <textarea name="reason" required maxLength={750}/></label>}
      <button type="submit" style={buttonStyles.secondary} disabled={working||templateBusy}>{prior?'Issue replacement edition':'Issue internal work order'}</button>
    </form>;
  }
  const showResponse=canWrite&&!canManage,showClarification=canWrite&&canManage;
  const currentFilter=(filter==='needs-response'&&!showResponse)||(filter==='needs-clarification'&&!showClarification)?'all':filter;
  const terms=searchText(search).split(/\s+/).filter(Boolean);
  const matches=(order:Order)=>{
    const visible=currentFilter==='all'||(currentFilter==='needs-response'?order.status==='issued'&&order.canRespond:
      currentFilter==='needs-clarification'?order.status==='clarification_requested'&&order.canResolveClarification:order.status===currentFilter);
    if(!visible||!terms.length)return visible;
    const searchable=[order.title,order.data.trade,order.data.assigneeName,order.data.workRole,order.data.workArea,order.data.due]
      .filter((value):value is string=>typeof value==='string').map(searchText);
    return terms.every(term=>searchable.some(value=>value.includes(term)));
  };
  const loaded=queue?.orders.length??0,shown=new Set(queue?.orders.filter(matches).map(order=>order.id)??[]);
  return <section aria-label="Internal subcontractor work orders" style={deck}>
    <h4>Internal subcontractor work orders</h4>
    <p>Only an existing, currently assigned member on this job can respond. This does not invite a vendor, create a contract, grant portal access, or send a message.</p>
    {error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
    <button type="button" style={buttonStyles.secondary} disabled={working||templateBusy} onClick={()=>setRev(v=>v+1)}>Refresh work orders</button>
    {canManage&&canWrite&&queue&&<ConstructionWorkOrderTemplates key={'templates:'+tenantId+':'+projectId} tenantId={tenantId} projectId={projectId} bindings={queue.eligible} disabled={working||templateBusy} onBusy={setTemplateBusy} onIssued={()=>setRev(v=>v+1)}/>}
    {queue?.orders.length===0&&<p>No work orders visible for this job.</p>}
    {loaded>0&&<label style={formStyle}>Filter issued work orders
      <select value={currentFilter} style={{minHeight:44,maxWidth:'100%'}} disabled={working||templateBusy}
        onChange={event=>setFilter(event.currentTarget.value)}>
        <option value="all">All loaded work orders</option>
        {showResponse&&<option value="needs-response">Needs my response</option>}
        {showClarification&&<option value="needs-clarification">Needs manager answer</option>}
        {Object.entries(status).map(([state,label])=><option key={state} value={state}>{label}</option>)}
      </select>
    </label>}
    {loaded>0&&<label style={formStyle}>Find loaded work orders
      <input ref={searchInput} type="search" maxLength={120} value={search} disabled={working||templateBusy}
        style={{minHeight:44,width:'100%',minWidth:0,boxSizing:'border-box'}}
        onChange={event=>setSearch(event.currentTarget.value)} placeholder="Title, trade, assigned worker, area or date"/>
    </label>}
    {search&&loaded>0&&<button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={working||templateBusy}
      onClick={()=>{setSearch('');searchInput.current?.focus();}}>Clear work-order search</button>}
    {loaded>0&&(currentFilter!=='all'||terms.length>0)&&<p aria-live="polite">Showing {shown.size} of {loaded} loaded work orders.</p>}
    {loaded>0&&shown.size===0&&<p>No loaded work orders match this filter.</p>}
    {canManage&&canWrite&&queue&&(queue.eligible.length>0?<details><summary>New subcontractor work order</summary>{orderForm()}</details>:
      <p>Schedule an active named crew appointment on this job before issuing a work order.</p>)}
    {queue?.orders.map(o=><article key={o.id} hidden={!shown.has(o.id)} style={{...formStyle,display:shown.has(o.id)?formStyle.display:'none',
      borderTop:'1px solid currentColor',paddingBlock:space.sm}}>
      <h5 id={'construction-record-'+o.id} tabIndex={-1}>{o.title} · Edition {String(o.data.edition)} · {status[o.status]??o.status}</h5>
      <p>{String(o.data.trade)} · {String(o.data.assigneeName)} · {String(o.data.workRole)} · Due {String(o.data.due)}</p>
      <p>{String(o.data.workArea)} · {String(o.data.scope)}</p>
      {o.data.receiptId&&<p>Recorded response: {status[String(o.data.response)]??String(o.data.response)}
        {o.data.responseNote?' · '+String(o.data.responseNote):''}</p>}
      {(o.status==='acknowledged'||canManage&&['superseded','withdrawn'].includes(o.status))&&typeof o.data.editionSha256==='string'&&<ConstructionWorkOrderCompletion key={tenantId+projectId+o.id+o.version} tenantId={tenantId} projectId={projectId} orderId={o.id} orderVersion={o.version} editionSha256={o.data.editionSha256} canWrite={canWrite} disabled={working||templateBusy}/>}
      {o.data.clarificationReceiptId&&<p><strong>Manager clarification:</strong> {String(o.data.clarificationAnswer)}.
        {' '}This new edition requires a fresh worker response.</p>}
      {canWrite&&o.canResolveClarification&&<details><summary>Answer this exact worker question</summary>
        <form style={formStyle} onSubmit={e=>void answer(e,o)}>
          <p>Answer the open clarification for this edition. The same worker and instructions are kept.</p>
          <label>Manager clarification answer <textarea name="answer" required minLength={4} maxLength={1500}/></label>
          <button style={buttonStyles.secondary} type="submit" disabled={working||templateBusy}>Issue clarified edition for reacknowledgment</button>
        </form>
      </details>}
      {o.data.supersededReason&&<small>Replacement reason: {String(o.data.supersededReason)}</small>}
      {canWrite&&o.canRespond&&<form style={formStyle} onSubmit={e=>response(e,o)}>
        <label>Response to this exact edition <select name="decision">
          <option value="acknowledged">Acknowledge scope</option><option value="clarification_requested">Request clarification</option>
          <option value="unable_to_accept">Unable to accept — return directions</option></select></label>
        <label>Notes for the manager <textarea name="note" maxLength={750}/></label>
        <small>Explain why when returning these directions. Returning them is not a cancellation of your appointment or a contractual decision.</small>
        <button type="submit" disabled={working||templateBusy} style={buttonStyles.secondary}>Record written response</button>
      </form>}
      {canManage&&o.status==='withdrawn'&&o.data.withdrawalReceiptId&&<p>
        Withdrawn: {withdrawalReasons[String(o.data.withdrawalReason) as keyof typeof withdrawalReasons]??'Internal direction withdrawn'}.
        {' '}Receipt {String(o.data.withdrawalReceiptId)}. The appointment and recorded response stay in history.
      </p>}
      {canManage&&canWrite&&o.canWithdraw&&<details><summary>Withdraw this internal direction</summary>
        <form style={formStyle} aria-label="Withdraw exact work direction" onSubmit={e=>withdraw(e,o)}>
          <p>The earlier direction and response stay in history. The crew appointment is not cancelled. No message is sent.</p>
          <label>Withdrawal reason <select name="withdrawalReason" defaultValue="" required>
            <option value="" disabled>Select the reason</option>
            {Object.entries(withdrawalReasons).map(([key,label])=><option key={key} value={key}>{label}</option>)}
          </select></label>
          <label><input type="checkbox" name="confirmed" required/> I reviewed this exact edition and want to withdraw its direction.</label>
          <button type="submit" style={buttonStyles.secondary} disabled={working||templateBusy}>Record internal withdrawal</button>
        </form>
      </details>}
      {o.status==='unable_to_accept'&&<p>The worker returned this direction for manager review. It is not acknowledged. The original appointment is unchanged.</p>}
      {canWrite&&o.canReplace&&o.status==='unable_to_accept'&&
        ((queue?.eligible??[]).some(a=>a.assigneeId!==o.data.assigneeId)?<details><summary>Reissue to another current worker</summary>
          <p>Review the recorded return and deliberately choose a different currently assigned worker. A new edition requires their written response.</p>{orderForm(o)}</details>:
          <p>No different current assigned worker is available in this job for reissue. Review the native crew assignments, or withdraw this direction separately.</p>)}
      {canWrite&&o.canReplace&&o.status!=='unable_to_accept'&&!!queue?.eligible.length&&<details><summary>Replace scope or assignment separately</summary>{o.canResolveClarification&&
          <p>This is not an answer to the worker’s question. Use the clarification action to answer and require reacknowledgment from the same worker.</p>}{orderForm(o)}</details>}
    </article>)}
  </section>;
}
