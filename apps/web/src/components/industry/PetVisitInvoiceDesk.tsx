'use client';

import {useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
import type {useIndustryRecords} from './useIndustryRecords';
import {petVisitInvoiceEligibility} from './pet-invoice-eligibility';

type Store=ReturnType<typeof useIndustryRecords>;
type Row=Store['records'][number];
const css={
  panel:{...cardStyle,padding:'clamp(12px, 3vw, 20px)'},
  fields:{display:'grid',gap:9},
  label:{display:'grid',gap:4},
  input:{width:'100%',minHeight:40,boxSizing:'border-box',padding:8,color:semantic.text,background:semantic.bg,
    border:'1px solid '+semantic.border,borderRadius:7},
  buttons:{display:'flex',flexWrap:'wrap',gap:8},
} satisfies Record<string,CSSProperties>;
const money=(cents:unknown)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(Number(cents)/100);
const get=(form:FormData,key:string)=>String(form.get(key)??'').trim();
function toCents(value:string){
  const parts=value.match(/^(\d{1,7})(?:\.(\d{1,2}))?$/);
  return parts?Number(parts[1])*100+Number((parts[2]??'').padEnd(2,'0')):NaN;
}
function draftAmounts(form:FormData){
  const unitCents=toCents(get(form,'unit')),discountCents=toCents(get(form,'discount')||'0'),quantity=Number(get(form,'quantity'));
  const subtotalCents=quantity*unitCents;
  if(!Number.isInteger(quantity)||quantity<1||quantity>20||!Number.isInteger(unitCents)||unitCents<1||unitCents>1000000||
    !Number.isInteger(discountCents)||discountCents<0||discountCents>=subtotalCents)return null;
  return {quantity,unitCents,discountCents,subtotalCents,totalCents:subtotalCents-discountCents};
}
function download(row:Row){
  const data=row.data;
  const content=[
    'Approved internal visit invoice','Not sent or paid by OperatorOS. Tax is not calculated here.',
    'Invoice reference: '+row.id,'Revision: '+data.invoiceRevision,'Approved at: '+data.approvedAt,
    'Pet: '+data.petName,'Service date: '+data.visitDate,'',
    data.lineLabel+' · '+data.quantity+' × '+money(data.unitCents),'Subtotal: '+money(data.subtotalCents),
    'Discount: '+money(data.discountCents),'Total before any applicable tax: '+money(data.totalCents),'Currency: USD','',
  ].join('\n');
  const link=document.createElement('a');
  const href=URL.createObjectURL(new Blob([content],{type:'text/plain;charset=utf-8'}));
  link.href=href;
  link.download='pet-invoice-'+row.id+'-v'+data.invoiceRevision+'.txt';
  link.click();
  window.setTimeout(()=>URL.revokeObjectURL(href),1000);
}
const receiptKeys=['visitId','lineLabel','quantity','unitCents','discountCents','subtotalCents','totalCents','invoiceRevision','petName','visitDate'] as const;
function verifiesInvoiceDecision(saved:Row,prior:Row,status:'approved'|'voided'){
  if(saved.kind!=='visit_invoice'||saved.status!==status||saved.tenantId!==prior.tenantId||
    saved.id!==prior.id||saved.version!==prior.version+1||!receiptKeys.every(key=>saved.data[key]===prior.data[key]))return false;
  return status==='approved'?
    typeof saved.data.approvedAt==='string'&&Number.isFinite(Date.parse(saved.data.approvedAt))&&
    typeof saved.data.approvedBy==='string'&&Boolean(saved.data.approvedBy.trim()):
    !saved.data.approvedAt&&!saved.data.approvedBy;
}
const labels:Record<string,string>={draft:'Draft for internal review',approved:'Approved for handoff',voided:'Voided before approval'};

const evidenceLabel={payment:'External payment evidence',refund:'External refund evidence',reversal:'External reversal evidence'};
type Event=keyof typeof evidenceLabel;
type PaymentSource={row:Row;amount:number;remaining:number};
function validCivilDay(value:unknown):value is string{
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const stamp=Date.parse(value+'T00:00:00Z');
  return Number.isFinite(stamp)&&new Date(stamp).toISOString().slice(0,10)===value;
}
function evidenceCents(value:unknown):value is number{
  return typeof value==='number'&&Number.isSafeInteger(value)&&value>0&&value<=20_000_000;
}
function reviewInvoiceEvidence(records:Row[],invoice:Row){
  const total=invoice.data.totalCents,revision=invoice.data.invoiceRevision;
  let lastDay=invoice.data.visitDate,net=0;
  const today=new Date().toISOString().slice(0,10);
  if(records.length>100||!evidenceCents(total)||!Number.isSafeInteger(revision)||Number(revision)<1||
    !validCivilDay(lastDay))return null;
  const sources=new Map<string,PaymentSource>(),ids=new Set<string>(),references=new Set<string>();
  const csvRows:string[]=[];
  for(const [index,row] of records.entries()){
    const data=row.data;
    if(!row.id||ids.has(row.id)||row.tenantId!==invoice.tenantId||row.status!=='recorded'||row.version!==1||
      data.invoiceId!==invoice.id||data.invoiceVersion!==invoice.version||data.invoiceRevision!==revision||
      data.invoiceTotalCents!==total||data.sequence!==index+1||!evidenceCents(data.amountCents)||
      !validCivilDay(data.externalDate)||data.externalDate<lastDay||data.externalDate>today||data.externalEvidenceVerified!==true||
      typeof data.referenceDigest!=='string'||!/^[a-f0-9]{64}$/.test(data.referenceDigest)||references.has(data.referenceDigest))return null;
    ids.add(row.id);references.add(data.referenceDigest);lastDay=data.externalDate;
    let sourceSequence:string|number|boolean|null='';
    if(data.event==='payment'){
      if(data.sourcePaymentId!==null)return null;
      sources.set(row.id,{row,amount:data.amountCents,remaining:data.amountCents});
      net+=data.amountCents;
    }else{
      const source=typeof data.sourcePaymentId==='string'?sources.get(data.sourcePaymentId):undefined;
      if(!source||source.remaining<data.amountCents||
        (data.event==='reversal'&&(source.remaining!==source.amount||data.amountCents!==source.amount))||
        (data.event!=='reversal'&&data.event!=='refund'))return null;
      source.remaining-=data.amountCents;
      sourceSequence=source.row.data.sequence;
      net-=data.amountCents;
    }
    if(net<0||net>total)return null;
    csvRows.push([data.sequence,data.event,data.externalDate,data.amountCents,sourceSequence].join(','));
  }
  return {sources:[...sources.values()],lastDay,csv:csvRows.length?
    ['sequence,event,external_date,amount_cents,source_payment_sequence',...csvRows].join('\r\n')+'\r\n':null};
}
function EvidenceDesk({invoice,store,canWrite,ready}:{invoice:Row;store:Store;canWrite:boolean;ready:boolean}){
  const [event,setEvent]=useState<Event>('payment'),[sourceId,setSourceId]=useState(''),[error,setError]=useState('');
  const [preparing,setPreparing]=useState(false),[notice,setNotice]=useState('');
  const pending=useRef(false);
  const records=store.records.filter(row=>row.kind==='visit_invoice_evidence'&&row.data.invoiceId===invoice.id)
    .sort((left,right)=>Number(left.data.sequence)-Number(right.data.sequence));
  const reviewed=reviewInvoiceEvidence(records,invoice);
  const usable=Boolean(reviewed)&&ready&&!store.refreshRequired;
  const payments=(reviewed?.sources??[]).filter(source=>source.remaining>0&&
    (event!=='reversal'||source.remaining===source.amount));
  const csv=usable?reviewed?.csv:null;
  function exportCsv(){
    if(!csv)return;
    const href=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
    const link=document.createElement('a');link.href=href;link.download='pet-invoice-external-evidence.csv';link.click();
    window.setTimeout(()=>URL.revokeObjectURL(href),1000);
  }
  async function record(change:FormEvent<HTMLFormElement>){
    change.preventDefault();
    if(!usable||!canWrite||store.working||pending.current||!reviewed||records.length>=100||getActiveTenantId()!==invoice.tenantId)return;
    setNotice('');
    const node=change.currentTarget,fields=new FormData(node),amountCents=toCents(get(fields,'amount'));
    const externalReference=get(fields,'reference'),externalDate=get(fields,'date');
    if(!fields.has('verified')||!Number.isSafeInteger(amountCents)||amountCents<1||amountCents>20000000||
      !/^[A-Za-z][A-Za-z0-9_-]{5,39}$/.test(externalReference)||!validCivilDay(externalDate)){
      setError('Use a positive exact amount, the external date, and an opaque reference.');return;
    }
    if(externalDate<reviewed.lastDay||externalDate>new Date().toISOString().slice(0,10)){
      setError('Use a historical date on or after '+reviewed.lastDay+' and no later than today (UTC).');return;
    }
    const source=payments.find(entry=>entry.row.id===sourceId);
    if(event!=='payment'&&!source){setError('Choose an eligible original payment.');return;}
    if(source&&event==='refund'&&amountCents>source.remaining){
      setError('Use an amount at or below '+money(source.remaining)+' for this recorded payment.');return;
    }
    if(source&&event==='reversal'&&amountCents!==source.amount){
      setError('A reversal requires the original '+money(source.amount)+' amount.');return;
    }
    setError('');
    pending.current=true;setPreparing(true);
    const reference=node.elements.namedItem('reference');
    if(reference instanceof HTMLInputElement)reference.value='';
    try{
      const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([
        'pet-invoice-ref-v1',invoice.tenantId,externalReference.toLowerCase(),
      ])));
      const referenceDigest=Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join('');
      if(getActiveTenantId()!==invoice.tenantId||!node.isConnected)throw new Error('Workspace changed.');
      const sourcePaymentId=event==='payment'?null:sourceId;
      const verify=(saved:Row)=>saved.kind==='visit_invoice_evidence'&&saved.tenantId===invoice.tenantId&&
        saved.data.event===event&&saved.data.amountCents===amountCents&&saved.data.externalDate===externalDate&&
        saved.data.sourcePaymentId===sourcePaymentId&&saved.data.referenceDigest===referenceDigest&&
        !('externalReference' in saved.data)&&typeof saved.data.recordedAt==='string'&&Number.isFinite(Date.parse(saved.data.recordedAt))&&
        Boolean(reviewInvoiceEvidence([...records,saved],invoice));
      await store.create({kind:'visit_invoice_evidence',status:'recorded',title:evidenceLabel[event],data:{invoiceId:invoice.id,
        invoiceVersion:invoice.version,event,amountCents,externalDate,externalReference,
        sourcePaymentId,externalEvidenceVerified:true}},verify);
      if(getActiveTenantId()!==invoice.tenantId||!node.isConnected)return;
      node.reset();setEvent('payment');setSourceId('');setNotice('Verified the retained historical evidence. No funds were moved.');
    }catch{setError('No evidence was confirmed. Check the current invoice and existing references before retrying.');}
    finally{pending.current=false;setPreparing(false);}
  }
  return <section aria-label="Historical external invoice evidence" style={css.panel}>
    <strong>Historical external invoice evidence</strong>
    <p>Record previously verified external activity only. This does not charge, refund or reverse funds. No current balance or settlement status is calculated.</p>
    {!records.length&&<p>No historical evidence recorded here.</p>}
    {reviewed&&records.map(row=><p key={row.id}>Record {row.data.sequence} · {evidenceLabel[row.data.event as Event]} · {row.data.externalDate} · {money(row.data.amountCents)}</p>)}
    {csv&&<button type="button" style={buttonStyles.secondary} onClick={exportCsv}>Download redacted evidence CSV</button>}
    {!reviewed&&<p>Recorded evidence could not be verified. Refresh this invoice before adding or exporting records.</p>}
    {canWrite&&<form aria-label="Record exact external evidence" style={css.fields} onSubmit={change=>void record(change)}>
      <label style={css.label}>Evidence type<select value={event} style={css.input} onChange={e=>{setEvent(e.target.value as Event);setSourceId('');setError('');}}>
        <option value="payment">Payment evidence</option><option value="refund">Refund evidence</option><option value="reversal">Full reversal evidence</option>
      </select></label>
      {event!=='payment'&&<label style={css.label}>Exact original payment<select name="source" style={css.input} required value={sourceId} onChange={e=>{setSourceId(e.target.value);setError('');}}>
        <option value="" disabled>Choose a recorded payment</option>
        {payments.map(({row,remaining})=><option key={row.id} value={row.id}>Record {row.data.sequence} · {row.data.externalDate} · {money(remaining)} eligible</option>)}
      </select></label>}
      {event!=='payment'&&<p>{payments.length?'Eligible amounts apply only to the recorded original payment, not the invoice balance.':'No loaded payment is eligible for this adjustment.'}</p>}
      {records.length>=100&&<p>This invoice reached its historical evidence limit.</p>}
      <label style={css.label}>Recorded amount in USD<input name="amount" inputMode="decimal" style={css.input} required/></label>
      <label style={css.label}>External record date<input name="date" type="date" style={css.input} required/></label>
      <label style={css.label}>Opaque external reference<input name="reference" autoComplete="off" maxLength={40} style={css.input} required/></label>
      <p>Use the external transaction reference, not a customer name, phone, account or card number.</p>
      <label><input name="verified" type="checkbox" required/> I verified the exact amount, date and reference in the external record.</label>
      <button type="submit" style={buttonStyles.primary} disabled={!usable||preparing||store.working||records.length>=100||event!=='payment'&&!payments.some(source=>source.row.id===sourceId)}>Record historical evidence</button>
      {error&&<p role="alert">{error}</p>}
      {notice&&<p role="status">{notice}</p>}
    </form>}
  </section>;
}

export function PetVisitInvoiceDesk({store,canWrite,ready}:{store:Store;canWrite:boolean;ready:boolean}){
  const [error,setError]=useState('');
  const [preview,setPreview]=useState<ReturnType<typeof draftAmounts>>(null);
  const [decisionError,setDecisionError]=useState('');
  const writable=canWrite&&ready&&!store.working&&!store.refreshRequired;
  if(!store.canManage)return null;
  const invoices=store.records.filter(row=>row.kind==='visit_invoice');
  const availability=store.records.filter(row=>row.kind==='service_booking'&&row.status==='completed')
    .map(visit=>({visit,status:petVisitInvoiceEligibility(visit,invoices)}));
  const visits=availability.filter(item=>item.status==='eligible').map(item=>item.visit);
  const excluded=availability.length-visits.length;
  const pets=store.records.filter(row=>row.kind==='pet_profile');
  async function create(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const node=event.currentTarget,form=new FormData(node);
    const amounts=draftAmounts(form);
    if(!amounts){
      setError('Enter valid USD amounts with at most two decimal places. The discount must be smaller than the subtotal.');
      return;
    }
    const visit=visits.find(row=>row.id===get(form,'visit')),lineLabel=get(form,'description');
    if(!visit||!writable||getActiveTenantId()!==visit.tenantId)return;
    const pet=pets.find(row=>row.id===visit.data.petId&&row.tenantId===visit.tenantId);
    if(!pet||!lineLabel){setError('Select a completed visit and enter its billing description.');return;}
    const petName=pet.title.replace(/[\x00-\x1f\x7f]+/g,' ').trim()||'Pet';
    setError('');
    try{
      await store.create({kind:'visit_invoice',status:'draft',title:'Visit invoice',data:{visitId:visit.id,
        lineLabel,quantity:amounts.quantity,unitCents:amounts.unitCents,discountCents:amounts.discountCents}},saved=>
        saved.kind==='visit_invoice'&&saved.status==='draft'&&saved.tenantId===visit.tenantId&&saved.version===1&&
        Boolean(saved.id)&&saved.data.visitId===visit.id&&saved.data.visitDate===visit.data.date&&
        saved.data.petName===petName&&saved.data.lineLabel===lineLabel&&
        Number.isSafeInteger(saved.data.invoiceRevision)&&Number(saved.data.invoiceRevision)>0&&
        !saved.data.approvedAt&&!saved.data.approvedBy&&
        Object.entries(amounts).every(([key,value])=>saved.data[key]===value));
      if(node.isConnected&&getActiveTenantId()===visit.tenantId){node.reset();setPreview(null);}
    }catch{
      if(node.isConnected&&getActiveTenantId()===visit.tenantId)setError('Invoice draft not confirmed. Refresh and check this visit before retrying.');
    }
  }
  async function decide(row:Row,status:'approved'|'voided'){
    if(!writable||getActiveTenantId()!==row.tenantId)return;
    setDecisionError('');
    try{await store.update(row,{status},saved=>verifiesInvoiceDecision(saved,row,status));}
    catch{if(getActiveTenantId()===row.tenantId)setDecisionError('Invoice change not confirmed. Refresh and check this exact invoice before retrying.');}
  }
  return <details aria-label="Pet visit invoices" style={css.panel}>
    <summary>Visit invoices</summary>
    <p>Managers can prepare one approved internal record per completed standalone visit. Package visits are excluded. No tax calculation, payment, or email is performed here.</p>
    {canWrite&&visits.length>0&&<form style={css.fields} aria-label="Draft visit invoice" onChange={event=>setPreview(draftAmounts(new FormData(event.currentTarget)))} onSubmit={event=>void create(event)}>
      <fieldset disabled={store.working} style={{...css.fields,minWidth:0,border:0,margin:0,padding:0}}>
        <label style={css.label}>Completed visit<select name="visit" style={css.input} required defaultValue="">
          <option value="">Choose a completed standalone visit</option>
          {visits.map(visit=><option value={visit.id} key={visit.id}>
            {visit.data.date} · {pets.find(pet=>pet.id===visit.data.petId)?.title??'Pet'} · {visit.title}
          </option>)}
        </select></label>
        <label style={css.label}>Billing description<input name="description" style={css.input} placeholder="Private training session" maxLength={120} required/></label>
        <label style={css.label}>Units<input name="quantity" type="number" min={1} max={20} step={1} defaultValue={1} style={css.input} required/></label>
        <label style={css.label}>Unit price in USD<input name="unit" inputMode="decimal" placeholder="75.00" style={css.input} required/></label>
        <label style={css.label}>Discount in USD (optional)<input name="discount" inputMode="decimal" placeholder="0.00" style={css.input}/></label>
        <section aria-label="Draft totals preview" style={css.panel}>
          <strong>Draft totals preview</strong>
          <div aria-live="polite">{preview?<p>Subtotal {money(preview.subtotalCents)} · Discount {money(preview.discountCents)}<br/>
            <strong>Total before any applicable tax: {money(preview.totalCents)}</strong></p>:
            <p>Enter valid units, unit price and optional discount to see the total.</p>}</div>
          <small>Preview only. Nothing is saved, sent or charged.</small>
        </section>
        {error&&<p role="alert">{error}</p>}
        <div><button style={buttonStyles.primary} disabled={!writable}>Create invoice draft</button></div>
      </fieldset>
    </form>}
    {canWrite&&!visits.length&&<p>No completed standalone visits are available to invoice.</p>}
    {canWrite&&excluded>0&&<details style={css.panel}>
      <summary>Why some completed visits are not available</summary>
      <p>Counts reflect only visits and invoice history loaded here.</p>
      <ul>{([
        ['package','Part of a package'],
        ['draft','Invoice draft already exists'],
        ['approved','Invoice already approved'],
        ['existing','Other invoice record needs review'],
      ] as const).map(([status,label])=>{
        const count=availability.filter(item=>item.status===status).length;
        return count>0?<li key={status}>{label}: {count}</li>:null;
      })}</ul>
    </details>}
    {decisionError&&<p role="alert">{decisionError}</p>}
    {invoices.map(row=><article key={row.id} aria-label={String(row.data.petName)+' invoice '+row.data.invoiceRevision} style={css.panel}>
      <strong>{row.data.petName} · {row.data.visitDate} · Revision {row.data.invoiceRevision}</strong>
      <p>{labels[row.status]}</p>
      <p>{row.data.lineLabel} · {row.data.quantity} × {money(row.data.unitCents)}<br/>
        Subtotal {money(row.data.subtotalCents)} · Discount {money(row.data.discountCents)}<br/>
        <strong>Total before any applicable tax: {money(row.data.totalCents)}</strong></p>
      {row.status==='draft'&&canWrite&&<div style={css.buttons}>
        <button type="button" disabled={!writable} style={buttonStyles.primary} onClick={()=>{
          if(window.confirm('Approve this exact billing record? It will be locked and will not be sent or charged.'))
            void decide(row,'approved');
        }}>Approve invoice</button>
        <button type="button" disabled={!writable} style={buttonStyles.secondary} onClick={()=>{
          if(window.confirm('Void this draft and retain it in the history?'))
            void decide(row,'voided');
        }}>Void invoice draft</button>
      </div>}
      {row.status==='approved'&&<><div><button type="button" style={buttonStyles.secondary} disabled={!ready||store.refreshRequired||store.working} onClick={()=>{if(getActiveTenantId()===row.tenantId)download(row);}}>Download approved record</button></div>
        <EvidenceDesk key={row.id+':'+row.version} invoice={row} store={store} canWrite={canWrite} ready={ready}/>
      </>}
    </article>)}
  </details>;
}
