'use client';

import { useRef,useState,type FormEvent } from 'react';
import { foodRegisterApi as api,getActiveTenantId,type FoodRegisterDiscountAudit,type FoodRegisterDiscountCommand } from '@/lib/auth';
import { buttonStyles,cardStyle,semantic } from '@/lib/design-tokens';

const button={...buttonStyles.secondary,minHeight:46} as const;
const field={boxSizing:'border-box',width:'100%',minHeight:44,padding:8,background:semantic.bg,color:semantic.text,
  border:'1px solid '+semantic.border,borderRadius:6} as const;
const panel={...cardStyle,display:'grid',gap:8,padding:12,minWidth:0} as const;
const money=(value:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(value/100);
const message=(error:unknown)=>error&&typeof error==='object'&&'error' in error&&typeof error.error==='string'
  ?error.error:error instanceof Error&&error.message==='Could not verify this exact discount approval.'
    ?error.message:'Could not confirm the discount. Retry the original reference.';
const known=(error:unknown)=>error&&typeof error==='object'&&'code' in error&&typeof error.code==='string'&&!error.code.endsWith('_RETRY');
export type DiscountApprovalBasis={orderId:string;id:string;command:FoodRegisterDiscountCommand;amountCents:number;
  subtotalCents:number;originalTaxCents:number;originalTotalCents:number};
export function exactApproval(saved:FoodRegisterDiscountAudit,attempt:DiscountApprovalBasis){
  const {command,amountCents,subtotalCents}=attempt,compIndex='compLineIndex' in command?command.compLineIndex:undefined;
  const original=saved?.originalQuote,discounted=saved?.discountedQuote;
  if(!original||!discounted||saved.id!==attempt.id||saved.orderId!==attempt.orderId||
    saved.expectedVersion!==command.expectedVersion||saved.version!==command.expectedVersion+1||
    saved.reason!==command.reason||saved.amountCents!==amountCents||discounted.discountCents!==amountCents||
    discounted.compLineIndex!==compIndex||discounted.discountRequestId!==('requestId' in command?command.requestId:undefined)||original.totalCents!==attempt.originalTotalCents||
    original.taxCents!==attempt.originalTaxCents||original.tipCents!==discounted.tipCents||
    !Number.isSafeInteger(discounted.taxCents)||discounted.taxCents<0||discounted.taxCents>original.taxCents||
    original.totalCents!==subtotalCents+original.taxCents+original.tipCents||
    discounted.totalCents!==subtotalCents-amountCents+discounted.taxCents+discounted.tipCents)return false;
  return Array.isArray(original.lines)&&Array.isArray(discounted.lines)&&
    JSON.stringify(original.lines)===JSON.stringify(discounted.lines)&&
    (compIndex===undefined||original.lines[compIndex]?.lineCents===amountCents);
}

export default function FoodTruckDiscountDesk({tenant,drawer,onApplied}:{
  tenant:string;drawer:string;onApplied?:(approval:FoodRegisterDiscountAudit)=>void;
}){
  const [page,setPage]=useState<Awaited<ReturnType<typeof api.discountCandidates>>|null>(null);
  const [orderId,setOrderId]=useState('');
  const [approvalType,setApprovalType]=useState<'discount'|'comp'>('discount');
  const [approved,setApproved]=useState<FoodRegisterDiscountAudit|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [pending,setPending]=useState<DiscountApprovalBasis|null>(null);
  const lock=useRef(false);
  const chosen=page?.tickets.find(ticket=>ticket.orderId===orderId);
  const disabled=busy||!!pending;
  const requested=chosen?.discountRequest;
  const [declineReason,setDeclineReason]=useState('');

  async function run(work:()=>Promise<void>){
    if(lock.current)return;
    lock.current=true;setError('');setBusy(true);
    try{await work();}catch(err){setError(message(err));}
    finally{lock.current=false;setBusy(false);}
  }
  const load=(after?:string)=>void run(async()=>{
    const result=await api.discountCandidates(tenant,drawer,after);
    setPage(prior=>({...result,tickets:after?[...(prior?.tickets??[]),...result.tickets]:result.tickets}));
    if(!after){setOrderId('');setApprovalType('discount');}
  });
  function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(getActiveTenantId()!==tenant||!pending&&!chosen)return;
    const form=new FormData(event.currentTarget);
    const amount=/^(\d{1,2})(?:\.(\d{1,2}))?$/.exec(String(form.get('amount')??'').trim());
    const amountCents=amount?Number(amount[1])*100+Number((amount[2]??'').padEnd(2,'0')):0;
    const reason=String(form.get('reason')??'').trim();
    const compRef=String(form.get('compLine')??'');
    const compLine=/^\d{1,2}$/.test(compRef)?chosen?.compLines?.find(line=>line.index===Number(compRef)):undefined;
    if(!pending&&!requested&&(!chosen||!reason||(approvalType==='comp'?!compLine:amountCents<=0||amountCents>chosen.limitCents))){
      setError(approvalType==='comp'?'Choose one eligible item and enter a reason.':'Enter a positive discount within the ticket limit and a reason.');return;
    }
    if(!pending&&requested&&(!chosen||!requested.canReview||requested.drawerId!==drawer||requested.orderId!==chosen.orderId||requested.expectedVersion!==chosen.version))return;
    const request=pending??(chosen?{id:requested?.id??crypto.randomUUID(),orderId:chosen.orderId,
      amountCents:requested?.amountCents??compLine?.amountCents??amountCents,subtotalCents:chosen.subtotalCents,
      originalTaxCents:chosen.taxCents,originalTotalCents:chosen.totalCents,
      command:{...(requested?{requestId:requested.id,...(requested.compLineIndex!==undefined?{compLineIndex:requested.compLineIndex}:{amountCents:requested.amountCents})}:compLine?{compLineIndex:compLine.index}:{amountCents}),expectedVersion:chosen.version,reason:requested?.reason??reason}}:null);
    if(!request)return;
    void run(async()=>{
      setPending(request);setApproved(null);
      try{
        const saved=await api.approveDiscount(tenant,drawer,request.orderId,request.id,request.command);
        if(getActiveTenantId()!==tenant||!exactApproval(saved,request))throw new Error('Could not verify this exact discount approval.');
        setPending(null);setApproved(saved);setOrderId('');setApprovalType('discount');onApplied?.(saved);
        setPage(data=>data?{...data,tickets:data.tickets.filter(ticket=>ticket.orderId!==request.orderId)}:data);
      }catch(err){if(known(err)){setPending(null);setPage(null);setOrderId('');}throw err;}
    });
  }

  function decline(){
    if(!requested?.canReview||!declineReason.trim()||getActiveTenantId()!==tenant)return;
    void run(async()=>{
      const saved=await api.declineDiscountRequest(tenant,drawer,requested.orderId,requested.id,{expectedVersion:requested.expectedVersion,reason:declineReason.trim()});
      if(getActiveTenantId()!==tenant||saved.id!==requested.id||saved.orderId!==requested.orderId||saved.drawerId!==drawer||saved.status!=='declined'||saved.declineReason!==declineReason.trim())throw new Error('Could not verify this exact discount approval.');
      setPage(p=>p?{...p,tickets:p.tickets.map(t=>t.orderId===requested.orderId?{...t,discountRequest:undefined}:t)}:p);setDeclineReason('');setOrderId('');
    });
  }
  return <details>
    <summary>Manager discounts</summary>
    <section aria-label="Manager discounts" style={panel}>
      <p>Approve one discount or comp on an unpaid ticket. A normal discount is limited to half the pre-tax total and $50. A manager can instead comp one eligible item up to $50 if another item remains payable. Refresh the approved ticket to verify its exact adjusted balance before taking cash.</p>
      <button type="button" style={button} disabled={disabled} onClick={()=>load()}>{page?'Refresh unpaid tickets':'Find eligible unpaid tickets'}</button>
      {error&&<p role="alert">{error}</p>}
      {approved&&<p role="status">{approved.discountedQuote.compLineIndex===undefined?'Discount':'Comp'} approved: {money(approved.amountCents)} · New total {money(approved.discountedQuote.totalCents)}</p>}
      {page?.tickets.length===0&&<p>No eligible unpaid tickets on this page.</p>}
      {(page&&page.tickets.length>0||pending)&&<form aria-label="Authorize register discount" onSubmit={submit} style={panel}>
        {pending?<p>Retry this original approval without entering another discount.</p>:<>
          <label>Unpaid ticket<select style={field} value={orderId} required disabled={disabled} onChange={e=>{setOrderId(e.currentTarget.value);setApprovalType('discount');}}>
            <option value="">Choose a ticket</option>
            {page?.tickets.map(t=><option key={t.orderId} value={t.orderId}>Ticket {t.orderId.slice(-6).toUpperCase()} - {money(t.totalCents)}{t.discountRequest?' - Discount requested':''}</option>)}
          </select></label>
          {chosen&&<>
            <p>Pre-tax subtotal {money(chosen.subtotalCents)} · Maximum discount {money(chosen.limitCents)}</p>
            {requested?<section aria-label="Review cashier discount request" style={{display:'grid',gap:8,overflowWrap:'anywhere'}}>
              <strong>Requested by {requested.requesterName||requested.requesterId}</strong>
              <p>{requested.compLineIndex!==undefined?'Comp '+requested.compLineName+(requested.compVariantName?' - '+requested.compVariantName:''):'Discount'} {money(requested.amountCents)} · Original total {money(requested.totalCents)} · Original tax {money(requested.taxCents)}</p>
              <p>Reason: {requested.reason}</p>
              <p>Exact ticket revision {requested.expectedVersion}. Review this request before the cashier takes money; tax is recalculated on approval.</p>
              {!requested.canReview?<p>A different authorized manager must review this request.</p>:<>
                <label>Decline reason<input style={field} maxLength={240} value={declineReason} onChange={e=>setDeclineReason(e.currentTarget.value)}/></label>
                <button type="button" style={button} disabled={busy||!declineReason.trim()} onClick={decline}>Decline discount request</button>
              </>}
            </section>:<>
            {!!chosen.compLines?.length&&<label>Approval type<select style={field} value={approvalType} disabled={disabled}
              onChange={e=>setApprovalType(e.currentTarget.value==='comp'?'comp':'discount')}>
              <option value="discount">Standard discount</option><option value="comp">Comp one item</option>
            </select></label>}
            {approvalType==='comp'?<label>Comp item<select name="compLine" style={field} required defaultValue="" disabled={disabled}>
              <option value="">Choose one item</option>
              {chosen.compLines?.map(line=><option key={line.index} value={line.index}>
                Line {line.index+1}: {line.name}{line.variantName?' · '+line.variantName:''} · {money(line.amountCents)}
              </option>)}
            </select></label>:<label>Discount amount<input name="amount" style={field} inputMode="decimal" maxLength={5} required disabled={disabled}/></label>}
            <label>Approval reason<input name="reason" style={field} maxLength={240} required disabled={disabled} placeholder="No personal details"/></label>
            </>}
          </>}
        </>}
        <button style={button} disabled={busy||(!chosen&&!pending)||!!requested&&!requested.canReview}>{pending?'Retry original discount approval':requested?(requested.compLineIndex!==undefined?'Approve requested item comp':'Approve requested discount'):approvalType==='comp'?'Approve item comp':'Approve discount'}</button>
      </form>}
      {page?.nextCursor&&<button type="button" style={button} disabled={disabled} onClick={()=>load(page.nextCursor??undefined)}>More unpaid tickets</button>}
    </section>
  </details>;
}

export function FoodTruckDiscountAudit({tenant,drawer,order}:{tenant:string;drawer:string;order:string}){
  const [audit,setAudit]=useState<FoodRegisterDiscountAudit|null>(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const lock=useRef(false);
  async function load(){
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');
    try{setAudit(await api.discountAudit(tenant,drawer,order));}
    catch(err){setError(message(err));}
    finally{lock.current=false;setBusy(false);}
  }
  return <section aria-label="Manager discount journal" style={panel}>
    <button type="button" style={button} disabled={busy} onClick={()=>void load()}>View discount approval</button>
    {error&&<p role="alert">{error}</p>}
    {audit&&<>
      <p>{audit.discountedQuote.compLineIndex===undefined?'Approved discount':'Approved item comp'} {money(audit.amountCents)} · Original {money(audit.originalQuote.totalCents)} · {audit.discountedQuote.compLineIndex===undefined?'After discount':'After comp'} {money(audit.discountedQuote.totalCents)}</p>
      {audit.discountedQuote.compLineIndex!==undefined&&<p>Comped item: {audit.originalQuote.lines[audit.discountedQuote.compLineIndex]?.name}</p>}
      <p>Approval reason: {audit.reason}</p>
      {audit.discountedQuote.discountRequestId&&<p>Original cashier request: {audit.discountedQuote.discountRequestId}</p>}
      <time dateTime={audit.approvedAt}>{new Date(audit.approvedAt).toLocaleString()}</time>
    </>}
  </section>;
}
