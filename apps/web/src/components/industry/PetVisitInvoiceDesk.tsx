'use client';

import {useState,type CSSProperties,type FormEvent} from 'react';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import type {useIndustryRecords} from './useIndustryRecords';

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
const labels:Record<string,string>={draft:'Draft for internal review',approved:'Approved for handoff',voided:'Voided before approval'};

export function PetVisitInvoiceDesk({store,canWrite,ready}:{store:Store;canWrite:boolean;ready:boolean}){
  const [error,setError]=useState('');
  if(!store.canManage)return null;
  const invoices=store.records.filter(row=>row.kind==='visit_invoice');
  const visits=store.records.filter(row=>row.kind==='service_booking'&&row.status==='completed'&&!row.data.packageId&&
    !invoices.some(invoice=>invoice.data.visitId===row.id&&invoice.status!=='voided'));
  const pets=store.records.filter(row=>row.kind==='pet_profile');
  async function create(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const node=event.currentTarget,form=new FormData(node);
    const unitCents=toCents(get(form,'unit')),discountCents=toCents(get(form,'discount')||'0'),quantity=Number(get(form,'quantity'));
    if(!Number.isInteger(quantity)||quantity<1||quantity>20||!Number.isInteger(unitCents)||unitCents<1||unitCents>1000000||
      !Number.isInteger(discountCents)||discountCents<0||discountCents>=quantity*unitCents){
      setError('Enter valid USD amounts with at most two decimal places. The discount must be smaller than the subtotal.');
      return;
    }
    setError('');
    try{
      await store.create({kind:'visit_invoice',status:'draft',title:'Visit invoice',data:{visitId:get(form,'visit'),
        lineLabel:get(form,'description'),quantity,unitCents,discountCents}});
      node.reset();
    }catch{}
  }
  return <details aria-label="Pet visit invoices" style={css.panel}>
    <summary>Visit invoices</summary>
    <p>Managers can prepare one approved internal record per completed standalone visit. Package visits are excluded. No tax calculation, payment, or email is performed here.</p>
    {canWrite&&visits.length>0&&<form style={css.fields} aria-label="Draft visit invoice" onSubmit={event=>void create(event)}>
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
      {error&&<p role="alert">{error}</p>}
      <div><button style={buttonStyles.primary} disabled={!ready}>Create invoice draft</button></div>
    </form>}
    {canWrite&&!visits.length&&<p>No completed standalone visits are available to invoice.</p>}
    {invoices.map(row=><article key={row.id} aria-label={String(row.data.petName)+' invoice '+row.data.invoiceRevision} style={css.panel}>
      <strong>{row.data.petName} · {row.data.visitDate} · Revision {row.data.invoiceRevision}</strong>
      <p>{labels[row.status]}</p>
      <p>{row.data.lineLabel} · {row.data.quantity} × {money(row.data.unitCents)}<br/>
        Subtotal {money(row.data.subtotalCents)} · Discount {money(row.data.discountCents)}<br/>
        <strong>Total before any applicable tax: {money(row.data.totalCents)}</strong></p>
      {row.status==='draft'&&canWrite&&<div style={css.buttons}>
        <button type="button" disabled={!ready} style={buttonStyles.primary} onClick={()=>{
          if(window.confirm('Approve this exact billing record? It will be locked and will not be sent or charged.'))
            void store.update(row,{status:'approved'}).catch(()=>{});
        }}>Approve invoice</button>
        <button type="button" disabled={!ready} style={buttonStyles.secondary} onClick={()=>{
          if(window.confirm('Void this draft and retain it in the history?'))
            void store.update(row,{status:'voided'}).catch(()=>{});
        }}>Void invoice draft</button>
      </div>}
      {row.status==='approved'&&<div><button type="button" style={buttonStyles.secondary} onClick={()=>download(row)}>Download approved record</button></div>}
    </article>)}
  </details>;
}
