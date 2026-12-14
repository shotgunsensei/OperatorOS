'use client';

import type {CSSProperties,FormEvent} from 'react';
import {buttonStyles,semantic} from '@/lib/design-tokens';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';

type Store=ReturnType<typeof useIndustryRecords>;
type Row=IndustryRecord;
const stack:CSSProperties={display:'grid',gap:8};
const input:CSSProperties={minHeight:40,width:'100%',boxSizing:'border-box',padding:8,color:semantic.text,background:semantic.bg,
  border:'1px solid '+semantic.border,borderRadius:7};
const get=(form:FormData,key:string)=>String(form.get(key)??'').trim();
const labels:Record<string,string>={draft:'Ready for manager review',paused:'Renewal paused · no credits issued',approved:'First successor issued',voided:'Voided draft'};

export function PetPackageRenewal({pack,store,canWrite}:{pack:Row;store:Store;canWrite:boolean}){
  if(!store.canManage||!pack.data.serviceType||!pack.data.validThrough)return null;
  const history=store.records.filter(row=>row.kind==='package_renewal'&&row.data.packageId===pack.id);
  const canDraft=canWrite&&!history.some(row=>['draft','paused','approved'].includes(row.status));
  const disabled=store.working||store.refreshRequired;
  const earliest=new Date(Date.parse(String(pack.data.validThrough))+86400000).toISOString().slice(0,10);
  async function preview(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const form=new FormData(event.currentTarget);
    await store.create({kind:'package_renewal',title:'Visit package renewal',status:'draft',data:{packageId:pack.id,
      successorLabel:get(form,'renewalName'),credits:Number(get(form,'renewalCredits')),
      validFrom:get(form,'renewalFrom'),validThrough:get(form,'renewalThrough')}}).catch(()=>{});
  }
  return <details aria-label={'Renew '+pack.title}>
    <summary>Review next package cycle</summary>
    <p>Choose the new cycle’s start, end, and newly issued credits. Service and no-show policy stay the same. The original balance is not transferred, and no payment or notification is made.</p>
    {canDraft&&<form aria-label={'Draft renewal for '+pack.title} style={stack} onSubmit={event=>void preview(event)}>
      <label style={stack}>Next package name<input name="renewalName" maxLength={120} required style={input}/></label>
      <label style={stack}>New cycle credits<input name="renewalCredits" type="number" min={1} max={1000} step={1} required style={input}/></label>
      <label style={stack}>Next cycle starts<input name="renewalFrom" type="date" min={earliest} required style={input}/></label>
      <label style={stack}>Next cycle ends<input name="renewalThrough" type="date" min={earliest} required style={input}/></label>
      <div><button style={buttonStyles.secondary} disabled={disabled}>Preview next cycle</button></div>
    </form>}
    {history.map(row=><article key={row.id} style={{...stack,padding:'10px 0'}} aria-label={String(row.data.successorLabel)+' renewal'}>
      <strong>{row.data.successorLabel} · {labels[row.status]}</strong>
      <span>{row.data.validFrom} through {row.data.validThrough} · {row.data.credits} new credits</span>
      <span>Previous package ends {row.data.previousValidThrough}. No-show credit: {row.data.noShowPolicy==='consume'?'consumed':'returned'}.</span>
      {canWrite&&['draft','paused'].includes(row.status)&&<div>
        {row.status==='paused'?<button type="button" style={buttonStyles.secondary} disabled={disabled}
          onClick={()=>void store.update(row,{status:'draft'}).catch(()=>{})}>Resume renewal review</button>:<>
        <button type="button" style={buttonStyles.primary} disabled={disabled} onClick={()=>{
          if(window.confirm('Issue this exact successor package? It will not carry existing credits or charge the customer.'))
            void store.update(row,{status:'approved'}).then(()=>store.reload()).catch(()=>{});
        }}>Approve and issue successor</button>{' '}
        <button type="button" style={buttonStyles.secondary} disabled={disabled}
          onClick={()=>void store.update(row,{status:'paused'}).catch(()=>{})}>Pause renewal</button>
        </>}{' '}
        <button type="button" style={buttonStyles.secondary} disabled={disabled}
          onClick={()=>void store.update(row,{status:'voided'}).catch(()=>{})}>Void renewal draft</button>
      </div>}
    </article>)}
  </details>;
}
