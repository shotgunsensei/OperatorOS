'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import ChurchBlockerWork from './ChurchBlockerWork';
import ChurchReadinessCreateBatch from './ChurchReadinessCreateBatch';
import {getActiveTenantId} from '@/lib/auth';
import type {ChurchBlockerTarget} from './ChurchReadinessQueue';
import { downloadFieldReport, churchAfterActionHandoff } from './field-service-reports';
import type { IndustryRecord, useIndustryRecords } from './useIndustryRecords';

type Workflow=ReturnType<typeof useIndustryRecords>;
type Props={
  service:IndustryRecord;records:IndustryRecord[];disabled:boolean;canWrite:boolean;canManage:boolean;target?:ChurchBlockerTarget|null;
  reload?:()=>void;create:Workflow['create'];update:Workflow['update'];run:(action:()=>Promise<unknown>,success?:()=>void)=>Promise<unknown>;
};
export default function ChurchReadiness({service,records,disabled,canWrite,canManage,create,update,run,target,reload}:Props) {
  const [showBatch,setShowBatch]=useState(false);
  const [resolvedReceipt,setResolvedReceipt]=useState<{serviceId:string;receiptId:string}|null>(null);
  const blockers=records.filter(row=>row.kind==='service_blocker'&&row.data.serviceId===service.id);
  const panel=useRef<HTMLDetailsElement>(null),destination=useRef<HTMLHeadingElement>(null);
  const focused=useRef<ChurchBlockerTarget|null>(null);
  const exact=!!target&&canManage&&!disabled&&service.tenantId===target.tenantId&&service.id===target.serviceId&&
    service.status==='planned'&&service.version===target.serviceVersion&&getActiveTenantId()===target.tenantId&&
    blockers.some(row=>row.tenantId===target.tenantId&&row.id===target.blockerId&&row.version===target.blockerVersion&&row.status==='open');
  useEffect(()=>{
    if(target&&target!==focused.current&&exact&&panel.current&&destination.current){
      focused.current=target;
      panel.current.open=true;
      destination.current.focus();
    }
  },[target,exact]);
  const packets=records.filter(row=>row.kind==='service_after_action'&&row.data.serviceId===service.id);
  const field=(f:FormData,key:string)=>String(f.get(key)??'');
  function onAdd(event:FormEvent<HTMLFormElement>,kind:'service_blocker'|'service_after_action') {
    event.preventDefault();
    const form=event.currentTarget,f=new FormData(form);
    const data:Record<string,string>=kind==='service_blocker'?{serviceId:service.id,owner:field(f,'owner'),due:field(f,'due'),detail:field(f,'detail'),decision:''}
      : {serviceId:service.id,summary:field(f,'summary'),followUp:field(f,'followUp')};
    void run(()=>create({kind:kind,title:field(f,'title'),status:kind==='service_blocker'?'open':'recorded',data}),()=>form.reset());
  }
  return <details ref={panel}>
    <summary>Readiness and after-action ({blockers.filter(row=>row.status==='open').length} open blockers)</summary>
    {resolvedReceipt?.serviceId===service.id&&<p role="status">Native blocker resolved after independent assigned-work review. Receipt {resolvedReceipt.receiptId}.</p>}
    <p>Open blockers prevent recording the service as held. A workspace manager can sign an exception instead of marking a blocker resolved.</p>
    {blockers.map(row=><article key={row.id+'-'+row.version} aria-label={row.title}>
      <h4 ref={exact&&target?.blockerId===row.id?destination:undefined} tabIndex={-1}>{row.title}</h4><p>{String(row.data.owner)} · due <time>{String(row.data.due)}</time> · {row.status==='exception'?'Manager exception signed':row.status}</p>
      <p style={{whiteSpace:'pre-wrap'}}>{String(row.data.detail)}</p>
      {row.status!=='open'&&<p style={{whiteSpace:'pre-wrap'}}><strong>Locked decision:</strong> {String(row.data.decision)}</p>}
      {canWrite&&<ChurchBlockerWork service={service} blocker={row} canManage={canManage} disabled={disabled} onChanged={reload} onResolved={id=>{setResolvedReceipt({serviceId:service.id,receiptId:id});reload?.();}}/>}
      {canWrite&&service.status==='planned'&&row.status==='open'&&<form onSubmit={e=>{
        e.preventDefault();
        const f=new FormData(e.currentTarget);
        const status=(e.nativeEvent as SubmitEvent).submitter?.getAttribute('value')==='exception'?'exception':'resolved';
        if(status==='exception'&&!canManage)return;
        void run(()=>update(row,{status,data:{...row.data,decision:field(f,'decision')}}));
      }}>
        <label>Decision note <textarea name="decision" required maxLength={450}/></label>
        <button type="submit" value="resolved" disabled={disabled}>Mark resolved</button>
        {canManage&&<button type="submit" value="exception" disabled={disabled}>Sign manager exception</button>}
      </form>}
    </article>)}
    {canWrite&&canManage&&service.status==='planned'&&<><button type="button" disabled={disabled} onClick={()=>setShowBatch(v=>!v)}>{showBatch?'Close readiness quick entry':'Open readiness quick entry'}</button>{showBatch&&<ChurchReadinessCreateBatch key={service.id} service={service} records={records} disabled={disabled} onSaved={()=>reload?.()}/>}</>}
    {canWrite&&service.status==='planned'&&<form aria-label="Add readiness blocker" onSubmit={e=>onAdd(e,'service_blocker')}>
      <label>Blocker <input name="title" required maxLength={160}/></label>
      <label>Responsible team or owner <input name="owner" required maxLength={90}/></label>
      <label>Due date <input name="due" type="date" required/></label>
      <label>Details <textarea name="detail" required maxLength={450}/></label>
      <button type="submit" disabled={disabled}>Record blocker</button>
    </form>}
    {packets.map(row=>{
      const handoff=churchAfterActionHandoff(service,row,records);
      return <article key={row.id} aria-label={row.title}>
      <h4>{row.title} · version {row.version}</h4>
      <p style={{whiteSpace:'pre-wrap'}}>{String(row.data.summary)}</p>
      {row.data.followUp&&<p style={{whiteSpace:'pre-wrap'}}>Follow-up: {String(row.data.followUp)}</p>}
      <button type="button" disabled={disabled||handoff===null} onClick={()=>{
        if(handoff!==null)downloadFieldReport('church-after-action',row.id,handoff);
      }}>Download locked record</button>
    </article>;
    })}
    {canWrite&&canManage&&service.status==='completed'&&<form aria-label="Record after-action" onSubmit={e=>onAdd(e,'service_after_action')}>
      <p>Saved records are locked and visible to members with Church Ops access. Add a separate follow-up instead of editing a saved record.</p>
      <label>Record title <input name="title" required maxLength={160}/></label>
      <label>After-action summary <textarea name="summary" required maxLength={800}/></label>
      <label>Follow-up <textarea name="followUp" maxLength={450}/></label>
      <button type="submit" disabled={disabled}>Save locked after-action</button>
    </form>}
  </details>;
}
