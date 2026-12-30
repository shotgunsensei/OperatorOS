'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,space} from '@/lib/design-tokens';
type Case={id:string;version:number;status:string;update:string|null};
type Basis={caseId:string;version:number;status:string;available:boolean;update?:string|null;digest?:string|null;acknowledgedAt:string|null};
type Result=Pick<Basis,'caseId'|'version'|'status'|'digest'|'acknowledgedAt'>;
const root='/api/modules/hoa-property-management/private-cases/';
const exact=(basis:Result,item:Case)=>basis?.caseId===item.id&&basis.version===item.version&&basis.status===item.status;
const validDate=(value:unknown)=>typeof value==='string'&&Number.isFinite(Date.parse(value));
async function request<T>(tenant:string,caseId:string,signal:AbortSignal,body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenant)throw new Error('Select the correct organization.');
  const response=await fetch(root+encodeURIComponent(caseId)+'/update-acknowledgment',{signal,cache:'no-store',credentials:'same-origin',redirect:'error',
    method:body?'PUT':'GET',headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  if(getActiveTenantId()!==tenant)throw new Error('Organization changed.');
  if(!response.ok)throw new Error('The current update or acknowledgment could not be verified. Refresh your reports.');
  return await response.json() as T;
}
export default function PropertyCaseAcknowledgment({tenantId,item,mode,disabled}:{tenantId:string;item:Case;mode:'resident'|'reviewer';disabled:boolean}){
  const [basis,setBasis]=useState<Basis|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const active=useRef<AbortController|null>(null);
  useEffect(()=>()=>active.current?.abort(),[]);
  if(!item.update)return null;
  const current=basis&&exact(basis,item)?basis:null;
  function verify(next:Basis){
    if(!exact(next,item)||typeof next.available!=='boolean'||
      (next.acknowledgedAt!==null&&!validDate(next.acknowledgedAt))||
      (mode==='resident'&&next.update!==item.update))throw new Error('This exact public update changed. Refresh your reports.');
    return next;
  }
  function run(action:(signal:AbortSignal)=>Promise<Basis>){
    if(active.current||disabled)return;
    const control=new AbortController();active.current=control;setBusy(true);setError('');
    void action(control.signal).then(next=>{if(!control.signal.aborted)setBasis(next);}).catch(cause=>{
      if(!control.signal.aborted){setBasis(null);setError(cause instanceof Error?cause.message:'Could not confirm acknowledgment.');}
    }).finally(()=>{if(active.current===control){active.current=null;setBusy(false);}});
  }
  function check(){run(async signal=>verify(await request<Basis>(tenantId,item.id,signal)));}
  function acknowledge(){
    if(mode!=='resident'||!current?.available||current.acknowledgedAt||!current.digest||!/^[a-f0-9]{64}$/.test(current.digest))return;
    const digest=current.digest;
    run(async signal=>{
      try{
        const saved=await request<Result>(tenantId,item.id,signal,{expectedVersion:item.version,digest,readConfirmed:true});
        if(!exact(saved,item)||saved.digest!==digest||!validDate(saved.acknowledgedAt))throw new Error('Acknowledgment not confirmed.');
      }catch{/* Exact authorized readback only; no repeated write. */}
      const next=verify(await request<Basis>(tenantId,item.id,signal));
      if(next.digest!==digest||!validDate(next.acknowledgedAt))throw new Error('Could not verify this exact acknowledgment. Refresh your reports.');
      return next;
    });
  }
  return <section style={{display:'grid',gap:space.sm,minWidth:0}} aria-label={mode==='resident'?'Acknowledge resident update':'Resident update acknowledgment'}>
    <small>{mode==='resident'?'Mark only this update as read. This does not accept completed work, close the report, or request emergency help.':
      'Read acknowledgment is not acceptance of work, legal service, or closure. Only the exact currently assigned update is checked.'}</small>
    <button type="button" disabled={busy||disabled} style={buttonStyles.secondary} onClick={check}>
      {mode==='resident'?'Check current update to acknowledge':'Check resident acknowledgment'}</button>
    {busy&&<small role="status">Checking acknowledgment.</small>}{error&&<p role="alert">{error}</p>}
    {current&&(current.acknowledgedAt?<p role="status">Current update acknowledged <time dateTime={current.acknowledgedAt}>{current.acknowledgedAt.slice(0,10)}</time> UTC.</p>:
      !current.available?<p role="status">Current acknowledgment is unavailable.</p>:
      mode==='resident'?<button type="button" disabled={busy||disabled} style={buttonStyles.primary} onClick={acknowledge}>I read this update</button>:
      <p role="status">No acknowledgment recorded for this exact update.</p>)}
  </section>;
}
