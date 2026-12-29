'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {PropertyBlockerClearanceCohort,type BlockerWorkOption} from './PropertyBlockerClearanceCohort';
import {getActiveTenantId} from '@/lib/auth';
import PropertyBlockerFilingCohort from './PropertyBlockerFilingCohort';
type Receipt={id:string;workVersion:number;sourceDigest:string;kind:string;receiptHash:string;clearanceHash:string|null;
 operationalEvidenceOnly?:boolean;recordedAt?:string;reviewedAt?:string|null};
type Desk={workVersion:number;sourceDigest:string|null;canRecord:boolean;current:Receipt|null;canClear:boolean;history:Receipt[];more:boolean};
const kinds:Record<string,string>={'scope-confirmation':'Scope needs confirmation','site-readiness':'Site readiness not verified',
 'schedule-confirmation':'Schedule not confirmed','work-evidence':'Work evidence incomplete'};
type Props={tenantId:string;unitId:string;workId:string;workOptions?:BlockerWorkOption[]};
type Witness=Pick<Receipt,'id'|'workVersion'|'sourceDigest'|'kind'>&{receiptHash?:string;clearing:boolean};
const sha=(value:unknown)=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const matches=(row:Receipt|undefined,basis:Witness):row is Receipt=>Boolean(row&&row.id===basis.id&&
 row.workVersion===basis.workVersion&&row.kind===basis.kind&&row.sourceDigest===basis.sourceDigest&&sha(row.sourceDigest)&&
 sha(row.receiptHash)&&(!basis.receiptHash||row.receiptHash===basis.receiptHash)&&
 (sha(row.clearanceHash)||(!basis.clearing&&row.clearanceHash===null)));
const retainedFiling=(row:Receipt|undefined,basis:Witness)=>matches(row,basis)&&
 row.operationalEvidenceOnly===true&&typeof row.recordedAt==='string'&&Number.isFinite(Date.parse(row.recordedAt));
function retainedClearance(desk:Desk,row:Receipt|undefined,basis:Witness){
 const current=desk?.current;
 return basis.clearing&&!!basis.receiptHash&&desk?.workVersion===basis.workVersion&&desk?.sourceDigest===basis.sourceDigest&&
   matches(row,basis)&&matches(current??undefined,basis)&&row.operationalEvidenceOnly===true&&current?.operationalEvidenceOnly===true&&
   !!row.reviewedAt&&Number.isFinite(Date.parse(row.reviewedAt))&&current.reviewedAt===row.reviewedAt&&current.clearanceHash===row.clearanceHash;
}
class UnverifiedBlockerReceipt extends Error {}

export default function PropertyOperationsBlockerDesk(props:Props){
 return <ScopedBlockerDesk key={JSON.stringify([props.tenantId,props.unitId,props.workId])} {...props}/>;
}
function ScopedBlockerDesk({tenantId,unitId,workId,workOptions=[]}:Props){
 const root='/api/modules/hoa-property-management/operations-blockers/'+encodeURIComponent(unitId)+'/orders/'+encodeURIComponent(workId);
 const [desk,setDesk]=useState<Desk|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
 const active=useRef<AbortController|null>(null),pending=useRef<{id:string;key:string}|null>(null);
 async function request<T>(signal:AbortSignal,path='',body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw 403;
  const response=await fetch(root+path,{signal,method:body?'PUT':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
    headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},
    ...(body?{body:JSON.stringify(body)}:{})});
  if(getActiveTenantId()!==tenantId)throw 403;
  if(!response.ok)throw response.status;
  return await response.json() as T;
 }
 async function run(path?:string,body?:unknown,message?:string,witness?:Witness){
  active.current?.abort();const c=new AbortController();active.current=c;setBusy(true);setError('');setNotice('');
  if(!path)setDesk(null);
  try{
   let written:Receipt|undefined,recoverFiling=false,recoverClearance=false;
   if(path){
    try{
     written=await request<Receipt>(AbortSignal.any([c.signal,AbortSignal.timeout(12_000)]),path,body);
     recoverFiling=Boolean(witness&&!witness.clearing&&!matches(written,witness));
    }catch(status){
     const uncertain=typeof status!=='number'||status>=500||status===408;
     if(c.signal.aborted||!witness||!uncertain)throw status;
     recoverClearance=witness.clearing;
     recoverFiling=!witness.clearing;
    }
   }
   const snapshot=await request<Desk>(AbortSignal.any([c.signal,AbortSignal.timeout(12_000)]));
   if(c.signal.aborted)return;
   if(getActiveTenantId()!==tenantId)throw 403;
   if(!snapshot||!Array.isArray(snapshot.history)||typeof snapshot.canRecord!=='boolean'||typeof snapshot.canClear!=='boolean')
    throw new Error('Blocker evidence response unavailable.');
   if(witness){
    const history=Array.isArray(snapshot?.history)?snapshot.history.filter(row=>row?.id===witness.id):[];
    const persisted=history.length===1?history[0]:undefined;
    if(recoverClearance){
     if(!retainedClearance(snapshot,persisted,witness))throw new UnverifiedBlockerReceipt();
    }else if(recoverFiling){
     if(!retainedFiling(persisted,witness))throw new UnverifiedBlockerReceipt();
    }else if(!matches(written,witness)||!matches(persisted,witness)||persisted.receiptHash!==written.receiptHash||
      (written.clearanceHash!==null&&persisted.clearanceHash!==written.clearanceHash))
      throw new UnverifiedBlockerReceipt();
   }
   setDesk(snapshot);
   if(path){pending.current=null;setNotice(recoverClearance?'An independent clearance is on record for this exact work version. No second clearance was sent.':
    recoverFiling?'Verified the retained blocker for this exact version. The work order did not change.':message??'Recorded.');}
  }catch(status){
   if(c.signal.aborted)return;
   if(status===401||status===403||status===404){setDesk(null);pending.current=null;}
   else if(!path){setDesk(null);setError('Could not load current blocker evidence. Refresh to try again.');}
   else if(status===409){setError('The exact work order version changed or already has a record. Refresh evidence.');}
   else if(status instanceof UnverifiedBlockerReceipt)setError('Could not verify the exact blocker receipt. Retry the same action or refresh.');
   else if(path)setError('Could not confirm the change. Retry the exact action or refresh.');
  }finally{if(!c.signal.aborted)setBusy(false);}
 }
 useEffect(()=>{void run();return()=>active.current?.abort();},[tenantId,unitId,workId]);
 function file(event:FormEvent<HTMLFormElement>){
  event.preventDefault();const input=new FormData(event.currentTarget);
  if(busy||!desk?.canRecord||!desk.sourceDigest||input.get('verified')!=='on')return;
  const body={expectedVersion:desk.workVersion,sourceDigest:desk.sourceDigest,kind:String(input.get('kind')),exactWorkBlockerConfirmed:true};
  const key=JSON.stringify(body);
  if(!pending.current||pending.current.key!==key)pending.current={id:crypto.randomUUID(),key};
  const id=pending.current.id;
  void run('/events/'+id,body,'Blocker recorded for this exact version. The work order did not change.',
    {id,workVersion:body.expectedVersion,sourceDigest:body.sourceDigest,kind:body.kind,clearing:false});
 }
 function clear(event:FormEvent<HTMLFormElement>){
  event.preventDefault();const input=new FormData(event.currentTarget);
  if(busy||!desk?.canClear||!desk.current||input.get('verified')!=='on')return;
  const {id,workVersion,sourceDigest,kind,receiptHash}=desk.current;
  void run('/events/'+id+'/clear',{receiptHash,independentEvidenceConfirmed:true},
   'Independent clearance recorded. The work order did not change.',{id,workVersion,sourceDigest,kind,receiptHash,clearing:true});
 }
 if(!desk){
  if(!busy&&!error)return null;
  return <section aria-label="Private work order blocker evidence" style={{display:'grid',gap:8,minWidth:0}}>
   <h3>Private work order blocker evidence</h3>
   {busy?<p role="status">Loading current blocker evidence…</p>:<p role="alert">{error}</p>}
   <div><button type="button" disabled={busy} onClick={()=>void run()}>Refresh blocker evidence</button></div>
  </section>;
 }
 return <section aria-label="Private work order blocker evidence" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <h3>Private work order blocker evidence</h3>
  <p>Internal evidence only. This does not alter assignments, scheduling, access, or work acceptance.</p>
  <div><button type="button" disabled={busy} onClick={()=>void run()}>Refresh blocker evidence</button></div>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
  {desk.canRecord&&<form onSubmit={file} style={{display:'grid',gap:7}}>
   <label>Blocker to track<select name="kind" required defaultValue="" style={{display:'block',maxWidth:'100%'}}>
    <option value="">Select one blocker type</option>
    {Object.entries(kinds).map(([value,label])=><option key={value} value={value}>{label}</option>)}
   </select></label>
   <label><input type="checkbox" required name="verified"/> I verified this blocker on the current order version.</label>
   <div><button type="submit" disabled={busy}>Record exact work order blocker</button></div>
  </form>}
  {desk.current&&<p>{kinds[desk.current.kind]} · {desk.current.clearanceHash?'Independently cleared':'Awaiting independent clearance'}.</p>}
  {desk.canClear&&<form onSubmit={clear}>
   <label><input type="checkbox" required name="verified"/> I independently verified this exact blocker is no longer present.</label>
   <div><button type="submit" disabled={busy}>Record independent blocker clearance</button></div>
  </form>}
  {workOptions.length>=2&&<PropertyBlockerFilingCohort tenantId={tenantId} options={workOptions} onChanged={()=>void run()}/>}
  {desk.canClear&&workOptions.length>=2&&<PropertyBlockerClearanceCohort tenantId={tenantId} options={workOptions} onChanged={()=>void run()}/>}
  {!!desk.history.length&&<details><summary>Blocker history</summary><ul>
   {desk.history.map(row=><li key={row.id}>Work version {row.workVersion}: {kinds[row.kind]}. {row.clearanceHash?'Independent clearance retained':'No clearance recorded'}.</li>)}
  </ul>{desk.more&&<p>Showing the most recent 100 records.</p>}</details>}
 </section>;
}
