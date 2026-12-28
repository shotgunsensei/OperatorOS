'use client';

import {PetRenewalScheduleReplacement} from './PetRenewalScheduleReplacement';
import {useEffect,useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,semantic} from '@/lib/design-tokens';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';

type Store=ReturnType<typeof useIndustryRecords>;
type Row=IndustryRecord;
const stack:CSSProperties={display:'grid',gap:8};
const input:CSSProperties={minHeight:40,width:'100%',boxSizing:'border-box',padding:8,color:semantic.text,background:semantic.bg,
  border:'1px solid '+semantic.border,borderRadius:7};
const get=(form:FormData,key:string)=>String(form.get(key)??'').trim();
function validDay(value:unknown):value is string{
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const utc=Date.parse(value+'T00:00:00Z');
  return Number.isFinite(utc)&&new Date(utc).toISOString().slice(0,10)===value;
}
const labels:Record<string,string>={draft:'Ready for manager review',paused:'Renewal paused · no credits issued',approved:'Approval recorded · verify successor',voided:'Voided draft'};

function CheckRenewalReceipt({pack,row,working}:{pack:Row;row:Row;working:boolean}){
  const [notice,setNotice]=useState(''),[checking,setChecking]=useState(false);
  const pending=useRef<AbortController|null>(null);
  useEffect(()=>()=>pending.current?.abort(),[]);
  async function check(includeCurrent=false){
    if(working||pending.current||getActiveTenantId()!==pack.tenantId)return;
    const controller=new AbortController();pending.current=controller;setChecking(true);setNotice('');
    try{
      const query=new URLSearchParams({packageId:pack.id,renewalId:row.id,expectedVersion:String(row.version),expectedStatus:row.status,
        ...(includeCurrent?{includeCurrent:'1'}:{})});
      const res=await fetch('/api/modules/pet-service-manager/industry-operations/renewal-receipt?'+query,
        {headers:{'X-Tenant-Id':pack.tenantId},credentials:'same-origin',cache:'no-store',signal:controller.signal});
      if(!res.ok)throw new Error();
      const r=await res.json() as Record<string,unknown>;
      if(r.packageId!==pack.id||r.renewalId!==row.id)throw new Error();
      if(controller.signal.aborted||getActiveTenantId()!==pack.tenantId)return;
      if(r.state==='not_issued'&&row.status==='draft'&&r.renewalVersion===row.version){
        setNotice('This exact draft had not issued a successor when checked. No changes made.');
      }else if(r.state==='issued'&&r.renewalVersion===row.version+(row.status==='draft'?1:0)&&
        typeof r.successorPackageId==='string'&&r.successorPackageId!==pack.id&&
        r.credits===row.data.credits&&r.validFrom===row.data.validFrom&&r.validThrough===row.data.validThrough){
        if(!includeCurrent){
          setNotice('Successor verified · '+String(r.credits)+' originally issued credits · '+String(r.validFrom)+' through '+
            String(r.validThrough)+'. This is not the current balance. No changes made.');
          return;
        }
        const balance=r.creditBalance as Record<string,unknown>|null|undefined;
        if(!balance||balance.packageId!==r.successorPackageId||balance.packageVersion!==1)throw new Error();
        if(balance.state==='unverified'){
          setNotice('Original issuance verified. Current balance unavailable because the exact credit history could not be reconciled. No changes made.');
          return;
        }
        if(balance.state!=='verified'||!validDay(balance.asOf)||!validDay(r.validFrom)||!validDay(r.validThrough)||r.validThrough<r.validFrom||
          ![balance.unallocated,balance.reserved,balance.consumed].every(value=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0))throw new Error();
        const dateNotice=balance.asOf<r.validFrom?'The successor is not yet valid for visits.':
          balance.asOf>r.validThrough?'The successor is past its stated validity window.':
            'This balance does not confirm eligibility for a specific visit.';
        setNotice('Checked '+balance.asOf+' UTC: '+String(r.credits)+' originally issued · '+String(balance.unallocated)+' unallocated · '+
          String(balance.reserved)+' reserved · '+String(balance.consumed)+' consumed. '+dateNotice+' Not a booking or payment approval.');
      }else throw new Error();
    }catch{
      if(!controller.signal.aborted&&getActiveTenantId()===pack.tenantId)
        setNotice(includeCurrent?'The exact successor balance could not be verified. Refresh the wallet and check again.':
          'Issuance could not be verified. Refresh the wallet before attempting another change.');
    }finally{
      if(!controller.signal.aborted){pending.current=null;setChecking(false);}
    }
  }
  return <div>
    <button type="button" style={buttonStyles.secondary} disabled={working||checking}
      onClick={()=>void check()}>Check exact successor receipt</button>{' '}
    <button type="button" style={buttonStyles.secondary} disabled={working||checking}
      onClick={()=>void check(true)}>Check successor credit balance</button>
    {notice&&<p role="status">{notice}</p>}
  </div>;
}

export function PetPackageRenewal({pack,store,canWrite}:{pack:Row;store:Store;canWrite:boolean}){
  const [draftError,setDraftError]=useState('');
  if(!store.canManage||!pack.data.serviceType||!pack.data.validThrough)return null;
  const history=store.records.filter(row=>row.tenantId===pack.tenantId&&row.kind==='package_renewal'&&row.data.packageId===pack.id);
  const end=pack.data.validThrough;
  const followingDay=validDay(end)?new Date(Date.parse(end+'T00:00:00Z')+86400000).toISOString().split('T')[0]:null;
  const earliest=validDay(followingDay)?followingDay:null;
  const canDraft=canWrite&&earliest!==null&&!history.some(row=>['draft','paused','approved'].includes(row.status));
  const disabled=store.working||store.refreshRequired;
  const active=()=>getActiveTenantId()===pack.tenantId&&!disabled&&canWrite;
  const termsMatch=(row:Row)=>earliest!==null&&row.data.previousValidThrough===end&&
    validDay(row.data.validFrom)&&validDay(row.data.validThrough)&&row.data.validFrom>=earliest&&row.data.validThrough>=row.data.validFrom;
  async function preview(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!active()||!canDraft||earliest===null)return;
    const form=new FormData(event.currentTarget);
    const validFrom=get(form,'renewalFrom'),validThrough=get(form,'renewalThrough'),credits=Number(get(form,'renewalCredits'));
    if(!validDay(validFrom)||!validDay(validThrough)||validFrom<earliest||validThrough<validFrom||
      !Number.isSafeInteger(credits)||credits<1||credits>1000){
      setDraftError('Choose valid dates after the old cycle, with the end on or after the start, and 1–1,000 credits.');return;
    }
    setDraftError('');
    await store.create({kind:'package_renewal',title:'Visit package renewal',status:'draft',data:{packageId:pack.id,
      successorLabel:get(form,'renewalName'),credits,validFrom,validThrough}}).catch(()=>{});
  }
  return <details aria-label={'Renew '+pack.title}>
    <summary>Review next package cycle</summary>
    <p>Choose the new cycle’s start, end, and newly issued credits. Service and no-show policy stay the same. The original balance is not transferred, and no payment or notification is made.</p>
    {earliest===null&&<p role="alert">The previous package end date could not be verified. Review the original package before starting or resuming a renewal.</p>}
    {canDraft&&<form aria-label={'Draft renewal for '+pack.title} style={stack} onSubmit={event=>void preview(event)}>
      <label style={stack}>Next package name<input name="renewalName" maxLength={120} required style={input}/></label>
      <label style={stack}>New cycle credits<input name="renewalCredits" type="number" min={1} max={1000} step={1} required style={input}/></label>
      <label style={stack}>Next cycle starts<input name="renewalFrom" type="date" min={earliest??undefined} required style={input}/></label>
      <label style={stack}>Next cycle ends<input name="renewalThrough" type="date" min={earliest??undefined} required style={input}/></label>
      {draftError&&<p role="alert">{draftError}</p>}
      <div><button style={buttonStyles.secondary} disabled={disabled}>Preview next cycle</button></div>
    </form>}
    {history.map(row=><article key={row.id} style={{...stack,padding:'10px 0'}} aria-label={String(row.data.successorLabel)+' renewal'}>
      <strong>{row.data.successorLabel} · {labels[row.status]}</strong>
      <span>{row.data.validFrom} through {row.data.validThrough} · {row.data.credits} new credits</span>
      <span>Previous package ends {row.data.previousValidThrough}. No-show credit: {row.data.noShowPolicy==='consume'?'consumed':'returned'}.</span>
      {['draft','approved'].includes(row.status)&&<CheckRenewalReceipt
        key={pack.tenantId+':'+row.id+':'+row.version} pack={pack} row={row} working={store.working}/>}
      {canWrite&&<PetRenewalScheduleReplacement pack={pack} row={row} ready={!disabled} reload={store.reload}/>}
      {canWrite&&['draft','paused'].includes(row.status)&&<div>
        {!termsMatch(row)&&earliest!==null&&<p>The reviewed dates no longer match this package. Check the original before resuming or issuing credits.</p>}
        {row.status==='paused'&&termsMatch(row)&&<button type="button" style={buttonStyles.secondary} disabled={disabled}
          onClick={()=>{if(active())void store.update(row,{status:'draft'}).catch(()=>{});}}>Resume renewal review</button>}
        {row.status==='draft'&&<>
        {termsMatch(row)&&<button type="button" style={buttonStyles.primary} disabled={disabled} onClick={()=>{
          if(active()&&window.confirm('Issue this exact successor package? It will not carry existing credits or charge the customer.'))
            void store.update(row,{status:'approved'}).then(()=>store.reload()).catch(()=>{});
        }}>Approve and issue successor</button>}{' '}
        <button type="button" style={buttonStyles.secondary} disabled={disabled}
          onClick={()=>{if(active())void store.update(row,{status:'paused'}).catch(()=>{});}}>Pause renewal</button>
        </>}{' '}
        <button type="button" style={buttonStyles.secondary} disabled={disabled}
          onClick={()=>{if(active())void store.update(row,{status:'voided'}).catch(()=>{});}}>Void renewal draft</button>
      </div>}
    </article>)}
  </details>;
}
