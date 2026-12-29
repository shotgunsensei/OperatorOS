'use client';
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import {selectVendorWorkQueue,vendorWorkQueues,type VendorWorkQueue} from './property-vendor-work-queue';
import PropertyVendorDirectory from './PropertyVendorDirectory';
import PropertyVendorProgress from './PropertyVendorProgress';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';

type Work={id:string;unitId?:string;vendorId?:string;revokedAt?:string|null;instructions:string;proof:string|null;
  state:'dispatched'|'proof_submitted'|'accepted';dispatchedAt?:string;proofAt?:string|null;acceptedAt?:string|null;proofDigest?:string|null;assignmentDigest?:string|null;hasProgress?:boolean};
type Correction={original:Work;instructions:string};
type ScopeCorrection=Correction&{reason:string};
type Dispatch={id:string;body:{unitId:string;vendorId:string;instructions:string}};
type Choice={id:string;name:string};
type Directory={units:Choice[];vendors:Choice[];pausedVendorIds?:string[]};
type Mode='manager'|'vendor';
const root='/api/modules/hoa-property-management/vendor-work';
const card={...cardStyle,display:'grid',gap:space.sm,minWidth:0,padding:space.md} as const;
const field={display:'grid',gap:4} as const;
const wrap={overflowWrap:'anywhere',whiteSpace:'pre-wrap'} as const;
const statuses={dispatched:'Dispatched',proof_submitted:'Proof submitted',accepted:'Accepted'};
class WorkError extends Error {constructor(readonly status:number,message:string){super(message);}}
class ProofUnconfirmedError extends Error {}
async function request<T>(tenantId:string,path:string,signal:AbortSignal,body?:unknown,method:'PUT'|'POST'='PUT'):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw new WorkError(403,'Select the correct organization.');
  const response=await fetch(root+path,{signal,cache:'no-store',credentials:'same-origin',redirect:'error',
    method:body===undefined?'GET':method,headers:{'X-Tenant-Id':tenantId,...(body===undefined?{}:{'Content-Type':'application/json'})},
    ...(body===undefined?{}:{body:JSON.stringify(body)})});
  if(getActiveTenantId()!==tenantId)throw new WorkError(403,'Organization changed.');
  if(!response.ok)throw new WorkError(response.status,({400:'Check the work fields.',401:'Sign in again.',
    403:'You no longer have access to this action.',404:'This assignment is no longer available.',
    409:'The work changed. Refresh and check its status.'} as Record<number,string>)[response.status]??'Could not confirm the operation.');
  const data=await response.json() as T;
  if(getActiveTenantId()!==tenantId)throw new WorkError(403,'Organization changed.');
  return data;
}

type Props={tenantId:string;mode:Mode;onManualRefresh?:()=>void};
export default function PropertyVendorWork(props:Props){
  return <Workspace key={props.tenantId+':'+props.mode} {...props}/>;
}
function Workspace({tenantId,mode,onManualRefresh}:Props){
  const [rows,setRows]=useState<Work[]>([]);
  const [workQueue,setWorkQueue]=useState<VendorWorkQueue>('all');
  const [directory,setDirectory]=useState<Directory|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [retry,setRetry]=useState(false);
  const [groupUnits,setGroupUnits]=useState<string[]>([]);
  const [groupVendor,setGroupVendor]=useState('');
  const [groupInstructions,setGroupInstructions]=useState('');
  const [groupConfirmed,setGroupConfirmed]=useState(false);
  const [pendingDispatchGroup,setPendingDispatchGroup]=useState<{requestId:string;body:{vendorId:string;instructions:string;units:{unitId:string;jobId:string}[];eachUnitReviewed:true}}|null>(null);

  const [proofNeedsRefresh,setProofNeedsRefresh]=useState<ReadonlySet<string>>(()=>new Set());
  const [pendingRevocations,setPendingRevocations]=useState<ReadonlyMap<string,Work>>(()=>new Map());
  const [withdrawSelection,setWithdrawSelection]=useState<ReadonlyMap<string,Work>>(()=>new Map());
  const [pendingWithdrawal,setPendingWithdrawal]=useState<{requestId:string;rows:Work[]}|null>(null);
  const [pendingCorrection,setPendingCorrection]=useState<Correction|null>(null);
  const [pendingScope,setPendingScope]=useState<ScopeCorrection|null>(null);
  const [correctionChoices,setCorrectionChoices]=useState<ReadonlyMap<string,Correction>>(()=>new Map());
  const [pendingCorrectionCohort,setPendingCorrectionCohort]=useState<Correction[]|null>(null);
  const [pendingAcceptance,setPendingAcceptance]=useState<ReadonlyMap<string,Work>>(()=>new Map());
  const [cohortSelection,setCohortSelection]=useState<ReadonlyMap<string,Work>>(()=>new Map());
  const [pendingCohort,setPendingCohort]=useState<Work[]|null>(null);
  const active=useRef<AbortController|null>(null);
  const pending=useRef<Dispatch|null>(null);
  const form=useRef<HTMLFormElement|null>(null);
  const update=(next:Work)=>setRows(current=>current.some(row=>row.id===next.id)?current.map(row=>row.id===next.id?next:row):[next,...current].slice(0,100));
  const responseMessage='Could not confirm the operation. Check the current work before retrying.';
  const run=useCallback(async(fn:(signal:AbortSignal)=>Promise<void>)=>{
    if(active.current)return;
    const controller=new AbortController();active.current=controller;setBusy(true);setError('');setNotice('');
    try{await fn(controller.signal);}catch(cause){
      if(!controller.signal.aborted){
        if(cause instanceof WorkError&&[401,403,404].includes(cause.status)){setRows([]);setDirectory(null);setGroupUnits([]);setGroupVendor('');setGroupInstructions('');setGroupConfirmed(false);setPendingDispatchGroup(null);setWithdrawSelection(new Map());setPendingWithdrawal(null);setPendingAcceptance(new Map());setPendingRevocations(new Map());setPendingCorrection(null);setPendingScope(null);setCorrectionChoices(new Map());setPendingCorrectionCohort(null);setCohortSelection(new Map());setPendingCohort(null);}
        setError(cause instanceof WorkError||cause instanceof ProofUnconfirmedError?cause.message:responseMessage);
      }
    }finally{
      if(active.current===controller){active.current=null;if(!controller.signal.aborted)setBusy(false);}
    }
  },[responseMessage]);
  const refresh=useCallback(()=>{
    void run(async signal=>{
      const overview=await request<{work:Work[]}>(tenantId,mode==='manager'?'/routing':'/mine',signal);
      const choices=mode==='manager'?await request<Directory>(tenantId,'/routing-options',signal):null;
      if(!signal.aborted){setRows(overview.work);setDirectory(choices);setGroupConfirmed(false);setGroupUnits(old=>old.filter(id=>!!choices?.units.some(unit=>unit.id===id)));setProofNeedsRefresh(new Set());setWithdrawSelection(new Map());setCohortSelection(new Map());setCorrectionChoices(new Map());}
    });
  },[mode,run,tenantId]);
  useEffect(()=>{refresh();return()=>{active.current?.abort();active.current=null;pending.current=null;};},[refresh]);
  function exactDispatch(row:Work|undefined,draft:Dispatch){
    return !!row&&row.id===draft.id&&row.unitId===draft.body.unitId&&row.vendorId===draft.body.vendorId&&
      row.instructions===draft.body.instructions&&Object.hasOwn(statuses,row.state)&&
      typeof row.dispatchedAt==='string'&&Number.isFinite(Date.parse(row.dispatchedAt))&&
      (row.revokedAt===null||(typeof row.revokedAt==='string'&&Number.isFinite(Date.parse(row.revokedAt))));
  }
  function confirmDispatch(row:Work,readback:boolean){
    pending.current=null;setRetry(false);form.current?.reset();update(row);
    setNotice(row.revokedAt?'Original dispatch found. Vendor access has already been revoked.':
      readback?'Confirmed the original private dispatch.':'Work dispatched privately.');
  }
  function checkDispatch(){
    const draft=pending.current;
    if(mode!=='manager'||!draft||!retry)return;
    void run(async signal=>{
      const overview=await request<{work:Work[]}>(tenantId,'/routing',signal);
      if(signal.aborted)return;
      const matches=Array.isArray(overview?.work)?overview.work.filter(row=>row?.id===draft.id):[];
      if(matches.length!==1||!exactDispatch(matches[0],draft))
        throw new ProofUnconfirmedError('Could not verify the original dispatch in the current work list.');
      confirmDispatch(matches[0],true);
    });
  }
  function dispatch(event?:FormEvent<HTMLFormElement>){
    event?.preventDefault();
    if(mode!=='manager'||active.current||!directory)return;
    if(event&&!pending.current){
      const data=new FormData(event.currentTarget);
      if(directory.pausedVendorIds?.includes(String(data.get('vendor')??'')))return;
      pending.current={id:crypto.randomUUID(),body:{unitId:String(data.get('unit')??''),vendorId:String(data.get('vendor')??''),
        instructions:String(data.get('instructions')??'').trim()}};
    }
    const draft=pending.current;if(!draft)return;
    void run(async signal=>{
      try{
        const row=await request<Work>(tenantId,'/'+draft.id,signal,draft.body);
        if(signal.aborted)return;
        if(!exactDispatch(row,draft))throw new ProofUnconfirmedError('Could not verify the original dispatch response.');
        confirmDispatch(row,false);
      }catch(cause){
        if(!signal.aborted){
          if(cause instanceof WorkError&&[400,401,403,404,409].includes(cause.status)){pending.current=null;setRetry(false);}
          else setRetry(true);
        }
        throw cause;
      }
    });
  }
  function dispatchGroup(recover=false){
    if(mode!=='manager'||active.current||!directory)return;
    const command=pendingDispatchGroup??(!recover&&groupConfirmed&&groupUnits.length>=2&&groupUnits.length<=8&&
      groupUnits.every(id=>directory.units.some(unit=>unit.id===id))&&directory.vendors.some(v=>v.id===groupVendor)&&
      !directory.pausedVendorIds?.includes(groupVendor)&&groupInstructions.trim().length>=10&&groupInstructions.trim().length<=1500
      ?{requestId:crypto.randomUUID(),body:{vendorId:groupVendor,instructions:groupInstructions.trim(),units:groupUnits.map(unitId=>({unitId,jobId:crypto.randomUUID()})),eachUnitReviewed:true as const}}:null);
    if(!command)return;setPendingDispatchGroup(command);
    void run(async signal=>{
      let result:{work:Work[]};
      try{result=await request<{work:Work[]}>(tenantId,'/dispatch-cohorts/'+command.requestId+(recover?'/recover':''),signal,command.body,recover?'POST':'PUT');}
      catch(cause){if(!signal.aborted&&!pendingDispatchGroup&&!recover&&cause instanceof WorkError&&[400,404,409].includes(cause.status)){setPendingDispatchGroup(null);setGroupConfirmed(false);}throw cause;}
      if(signal.aborted)return;
      if(!Array.isArray(result?.work)||result.work.length!==command.body.units.length||
        !command.body.units.every(entry=>result.work.filter(row=>exactDispatch(row,{id:entry.jobId,body:{unitId:entry.unitId,vendorId:command.body.vendorId,instructions:command.body.instructions}})).length===1))
        throw new ProofUnconfirmedError('Could not verify the exact private group.');
      result.work.forEach(update);setPendingDispatchGroup(null);setGroupUnits([]);setGroupVendor('');setGroupInstructions('');setGroupConfirmed(false);
      setNotice(recover?'Confirmed the original private dispatch group. Current states are shown; no new assignment was made.':'Confirmed the exact private dispatch group. Current states are shown.');
    });
  }
  function submitProof(row:Work,proof:string){
    if(mode!=='vendor'||busy||proofNeedsRefresh.has(row.id)||row.state!=='dispatched'||row.revokedAt||
      proof.length<10||proof.length>1500)return;
    const path='/'+encodeURIComponent(row.id)+'/proof';
    const sameSavedProof=(next:Work|undefined|null)=>!!next&&next.id===row.id&&next.instructions===row.instructions&&
      !next.revokedAt&&(next.state==='proof_submitted'||next.state==='accepted')&&next.proof===proof&&
      typeof next.proofAt==='string'&&Number.isFinite(Date.parse(next.proofAt));
    const block=()=>setProofNeedsRefresh(current=>new Set([...current,row.id]));
    const unverified='Could not verify the original completion proof. Refresh work before submitting anything again.';
    void run(async signal=>{
      try {
        const saved=await request<Work>(tenantId,path,signal,{proof});
        if(signal.aborted)return;
        if(!sameSavedProof(saved))throw new Error('Proof response does not match the submitted assignment.');
        update(saved);setNotice('Completion proof saved.');
      }catch(cause){
        if(signal.aborted)return;
        if(cause instanceof WorkError&&cause.status>=400&&cause.status<500&&cause.status!==408){
          if(cause.status===409)block();
          throw cause;
        }
        block();
        let work:Work[];
        try {
          const overview=await request<{work:Work[]}>(tenantId,'/mine',signal);
          if(signal.aborted)return;
          if(!Array.isArray(overview?.work))throw new ProofUnconfirmedError(unverified);
          work=overview.work;
        }catch(readError){
          if(readError instanceof WorkError&&[401,403,404].includes(readError.status))throw readError;
          throw new ProofUnconfirmedError(unverified);
        }
        const matches=work.filter(next=>next?.id===row.id);
        if(matches.length===1&&sameSavedProof(matches[0])){
          update(matches[0]);setNotice('Confirmed the original completion proof was saved.');return;
        }
        if(matches.length===0)setRows(current=>current.filter(next=>next.id!==row.id));
        throw new ProofUnconfirmedError(unverified);
      }
    });
  }
  function exactRevocation(next:Work|undefined|null,original:Work):next is Work{
    return !!next&&next.id===original.id&&next.unitId===original.unitId&&next.vendorId===original.vendorId&&
      next.instructions===original.instructions&&typeof next.dispatchedAt==='string'&&
      next.dispatchedAt===original.dispatchedAt&&Object.hasOwn(statuses,next.state)&&typeof next.revokedAt==='string'&&
      Date.parse(next.revokedAt)>=Date.parse(next.dispatchedAt);
  }
  function confirmRevocation(next:Work,readback:boolean){
    setPendingRevocations(current=>{const remaining=new Map(current);remaining.delete(next.id);return remaining;});
    update(next);setNotice(readback?'Confirmed vendor access was revoked. Work history is retained.':
      'Vendor access revoked; work history retained.');
  }
  async function readRevocation(original:Work,signal:AbortSignal){
    const unverified='Could not confirm the original revocation. Check its saved status before taking another action.';
    try{
      const overview=await request<{work:Work[]}>(tenantId,'/routing',signal);
      if(signal.aborted)return;
      const exact=Array.isArray(overview?.work)?overview.work.filter(row=>row?.id===original.id):[];
      if(exact.length!==1||!exactRevocation(exact[0],original))throw new ProofUnconfirmedError(unverified);
      confirmRevocation(exact[0],true);
    }catch(cause){
      if(cause instanceof WorkError&&[401,403,404].includes(cause.status))throw cause;
      throw new ProofUnconfirmedError(unverified);
    }
  }
  function withdrawCohort(command:{requestId:string;rows:Work[]},recover=false){
    if(mode!=='manager'||active.current||command.rows.length<2||command.rows.length>10)return;
    const path='/revocation-cohorts/'+encodeURIComponent(command.requestId),body={reviewedWork:command.rows.map(row=>({jobId:row.id,assignmentDigest:row.assignmentDigest})),confirmed:true};
    if(!recover)setPendingWithdrawal(command);
    void run(async signal=>{
      try{
        const response=await request<{requestId:string;work:Work[]}>(tenantId,path+(recover?'/recover':''),signal,body,recover?'POST':'PUT');
        if(signal.aborted)return;
        if(response.requestId!==command.requestId||!Array.isArray(response.work)||response.work.length!==command.rows.length||
          !command.rows.every(original=>response.work.filter(row=>exactRevocation(row,original)&&row.state==='dispatched'&&row.proof===null&&row.assignmentDigest===original.assignmentDigest).length===1))throw new ProofUnconfirmedError('Exact cohort revocation could not be confirmed.');
        for(const row of response.work)update(row);
        setPendingWithdrawal(null);setWithdrawSelection(new Map());setNotice('Selected unstarted vendor assignments revoked. Work history retained; nothing sent or cancelled externally.');
      }catch(cause){if(!recover&&cause instanceof WorkError&&[400,401,403,404,409].includes(cause.status)){setPendingWithdrawal(null);setWithdrawSelection(new Map());}throw cause;}
    });
  }
  function revoke(row:Work){
    if(mode!=='manager'||active.current||pendingCorrection?.original.id===row.id||pendingScope?.original.id===row.id||withdrawSelection.has(row.id)||pendingWithdrawal?.rows.some(r=>r.id===row.id)||row.revokedAt||pendingRevocations.has(row.id)||pendingAcceptance.has(row.id))return;
    void run(async signal=>{
      try{
        const next=await request<Work>(tenantId,'/'+encodeURIComponent(row.id)+'/revoke',signal,{});
        if(signal.aborted)return;
        if(!exactRevocation(next,row))throw new ProofUnconfirmedError('Could not confirm the original revocation.');
        confirmRevocation(next,false);
      }catch(cause){
        if(signal.aborted)return;
        if(cause instanceof WorkError&&cause.status>=400&&cause.status<500&&![408,409].includes(cause.status))throw cause;
        setPendingRevocations(current=>new Map([...current,[row.id,row]]));
        await readRevocation(row,signal);
      }
    });
  }
  function exactAcceptance(next:Work|undefined,original:Work):next is Work{
    return !!next&&next.id===original.id&&next.unitId===original.unitId&&next.vendorId===original.vendorId&&
      next.instructions===original.instructions&&next.dispatchedAt===original.dispatchedAt&&next.proof===original.proof&&
      next.proofAt===original.proofAt&&next.proofDigest===original.proofDigest&&next.state==='accepted'&&next.revokedAt===null&&
      typeof next.acceptedAt==='string'&&typeof next.proofAt==='string'&&Date.parse(next.acceptedAt)>=Date.parse(next.proofAt);
  }
  function confirmAcceptance(next:Work,readback:boolean){
    setPendingAcceptance(current=>{const remaining=new Map(current);remaining.delete(next.id);return remaining;});
    update(next);
    setNotice(readback?'Verified the original reviewed work was accepted.':'Reviewed work accepted.');
  }
  async function readAcceptance(original:Work,signal:AbortSignal){
    const unverified='Could not verify this exact vendor acceptance. Check the saved acceptance before taking another action.';
    try{
      const overview=await request<{work:Work[]}>(tenantId,'/routing',signal);
      if(signal.aborted)return;
      const matches=Array.isArray(overview?.work)?overview.work.filter(row=>row?.id===original.id):[];
      if(matches.length!==1||!exactAcceptance(matches[0],original))throw new ProofUnconfirmedError(unverified);
      confirmAcceptance(matches[0],true);
    }catch(cause){
      if(cause instanceof WorkError&&[401,403,404].includes(cause.status))throw cause;
      throw new ProofUnconfirmedError(unverified);
    }
  }
  function acceptCohort(originals:Work[],recover=false){
    if(mode!=='manager'||active.current||originals.length<2||originals.length>10)return;
    if(!recover)setPendingCohort(originals);
    const body={reviewedWork:originals.map(row=>({jobId:row.id,proofDigest:row.proofDigest})),eachProofReviewed:true};
    void run(async signal=>{
      try{
        const result=await request<{work:Work[]}>(tenantId,'/acceptance-cohort'+(recover?'/recover':''),signal,body,recover?'POST':'PUT');
        if(signal.aborted)return;
        if(!Array.isArray(result?.work)||result.work.length!==originals.length||originals.some((row,i)=>!exactAcceptance(result.work[i],row)))
          throw new ProofUnconfirmedError('Could not verify each exact vendor acceptance. Check the original cohort before taking another action.');
        result.work.forEach(update);setPendingCohort(null);setCohortSelection(new Map());
        setNotice(recover?'Verified the original reviewed work cohort was accepted. No new acceptance sent.':'Each selected vendor proof was accepted. No payment or notice sent.');
      }catch(cause){if(!recover&&cause instanceof WorkError&&[400,401,403,404,409].includes(cause.status)){setPendingCohort(null);setCohortSelection(new Map());}throw cause;}
    });
  }
  function acceptReviewed(row:Work){
    if(mode!=='manager'||busy||pendingCorrection?.original.id===row.id||pendingRevocations.has(row.id)||pendingAcceptance.has(row.id)||row.revokedAt||
      row.state!=='proof_submitted'||!row.unitId||!row.vendorId||!row.proof||
      typeof row.proofAt!=='string'||!Number.isFinite(Date.parse(row.proofAt))||
      typeof row.dispatchedAt!=='string'||!Number.isFinite(Date.parse(row.dispatchedAt))||
      !row.proofDigest||!(/^[a-f0-9]{64}$/).test(row.proofDigest))return;
    void run(async signal=>{
      try{
        const next=await request<Work>(tenantId,'/'+encodeURIComponent(row.id)+'/accept',signal,{proofDigest:row.proofDigest});
        if(signal.aborted)return;
        if(!exactAcceptance(next,row))throw new ProofUnconfirmedError('Could not confirm this exact acceptance.');
        confirmAcceptance(next,false);
      }catch(cause){
        if(signal.aborted)return;
        if(cause instanceof WorkError&&cause.status>=400&&cause.status<500&&cause.status!==408){
          if(cause.status===409)setRows(current=>current.filter(item=>item.id!==row.id));
          throw cause;
        }
        setPendingAcceptance(current=>new Map([...current,[row.id,row]]));
        await readAcceptance(row,signal);
      }
    });
  }
  async function exactCorrection(result:{prior:Work;replacement:Work},draft:Correction){
    const {original,instructions}=draft,{prior,replacement}=result;
    if(!original.proofDigest||!globalThis.crypto?.subtle||!prior||!replacement)return false;
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['hoa-vendor-proof-correction-v1',tenantId,original.id,original.proofDigest])))),n=>n.toString(16).padStart(2,'0')).join('');
    const expected=`${hash.slice(0,8)}-${hash.slice(8,12)}-8${hash.slice(13,16)}-8${hash.slice(17,20)}-${hash.slice(20,32)}`;
    return prior.id===original.id&&prior.unitId===original.unitId&&prior.vendorId===original.vendorId&&prior.proof===original.proof&&prior.proofDigest===original.proofDigest&&prior.proofAt===original.proofAt&&prior.instructions===original.instructions&&prior.state==='proof_submitted'&&
      typeof prior.revokedAt==='string'&&Number.isFinite(Date.parse(prior.revokedAt))&&replacement.id===expected&&replacement.unitId===original.unitId&&replacement.vendorId===original.vendorId&&replacement.instructions===instructions&&replacement.dispatchedAt===prior.revokedAt;
  }
  function returnProof(draft:Correction,recover=false){
    if(mode!=='manager'||active.current||!draft.original.proofDigest||pendingCorrectionCohort||correctionChoices.has(draft.original.id))return;
    if(!recover)setPendingCorrection(draft);
    void run(async signal=>{try{
      const path='/'+encodeURIComponent(draft.original.id)+'/return-proof'+(recover?'/recover':'');
      const result=await request<{prior:Work;replacement:Work}>(tenantId,path,signal,{proofDigest:draft.original.proofDigest,instructions:draft.instructions,internalOnlyConfirmed:true},recover?'POST':'PUT');
      if(signal.aborted)return;if(!await exactCorrection(result,draft)||signal.aborted)throw new ProofUnconfirmedError('Could not verify the exact corrective assignment. Check saved correction before continuing.');
      update(result.prior);update(result.replacement);setPendingCorrection(null);setNotice('Original proof retained; previous access revoked and corrective work assigned privately. No notice sent.');
    }catch(cause){if(signal.aborted)return;if(!recover&&cause instanceof WorkError&&[400,401,403,404,409].includes(cause.status))setPendingCorrection(null);throw cause;}});
  }
  function returnCorrectionCohort(drafts:Correction[],recover=false){
    if(mode!=='manager'||active.current||drafts.length<2||drafts.length>8||!crypto.subtle||drafts.some(d=>!d.original.proofDigest||d.instructions.length<10||d.instructions.length>1500||d.instructions===d.original.instructions))return;
    if(!recover&&!pendingCorrectionCohort&&drafts.some(d=>!rows.some(r=>r.id===d.original.id&&r.state==='proof_submitted'&&!r.revokedAt&&r.proofDigest===d.original.proofDigest))){setError('A selected proof changed. Refresh before preparing corrected work.');return;}
    if(!recover)setPendingCorrectionCohort(drafts);
    const body={reviewedWork:drafts.map(d=>({jobId:d.original.id,proofDigest:d.original.proofDigest,instructions:d.instructions})),eachProofReviewed:true,internalOnlyConfirmed:true};
    void run(async signal=>{try{
      const result=await request<{corrections:{prior:Work;replacement:Work}[]}>(tenantId,'/correction-cohort'+(recover?'/recover':''),signal,body,recover?'POST':'PUT');
      if(signal.aborted)return;
      if(!Array.isArray(result.corrections)||result.corrections.length!==drafts.length||new Set(result.corrections.map(r=>r.prior.id)).size!==drafts.length||new Set(result.corrections.map(r=>r.prior.revokedAt)).size!==1)throw new ProofUnconfirmedError('Could not verify every original corrective assignment. Check the exact cohort.');
      for(const draft of drafts){const r=result.corrections.find(x=>x.prior.id===draft.original.id);if(!r||!await exactCorrection(r,draft))throw new ProofUnconfirmedError('Could not verify every original corrective assignment. Check the exact cohort.');}
      if(signal.aborted||getActiveTenantId()!==tenantId)return;
      for(const row of result.corrections){update(row.prior);update(row.replacement);}setPendingCorrectionCohort(null);setCorrectionChoices(new Map());setNotice('Every reviewed original proof was retained and replaced by exact separate private corrective work. No notice, payment or visit was created.');
    }catch(cause){if(signal.aborted)return;if(!recover&&cause instanceof WorkError&&[400,401,403,404,409].includes(cause.status)&&!pendingCorrectionCohort)setPendingCorrectionCohort(null);throw cause;}});
  }
  const visibleRows=mode==='manager'?selectVendorWorkQueue(rows,workQueue,new Set(pendingRevocations.keys())):rows;
  function correctUnstarted(draft:ScopeCorrection,recover=false){
    if(mode!=='manager'||active.current||!draft.original.assignmentDigest||!draft.original.unitId||!draft.original.vendorId||!globalThis.crypto?.subtle)return;
    setPendingScope(draft);void run(async signal=>{
      const {original,instructions,reason}=draft,path='/'+encodeURIComponent(original.id)+'/correct-unstarted-scope',body={assignmentDigest:original.assignmentDigest,instructions,reason,confirmed:true};
      let result:{prior:Work;replacement:Work;reason:string};try{result=await request(tenantId,path+(recover?'/recover':''),signal,body,recover?'POST':'PUT');}catch(cause){if(recover||signal.aborted)throw cause;result=await request(tenantId,path+'/recover',signal,body,'POST');}
      const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['private_hoa_vendor_unstarted_scope_correction_v1',tenantId,original.id,original.assignmentDigest,'replacement'])))),n=>n.toString(16).padStart(2,'0')).join('');
      const nextId=`${digest.slice(0,8)}-${digest.slice(8,12)}-8${digest.slice(13,16)}-8${digest.slice(17,20)}-${digest.slice(20,32)}`,{prior,replacement}=result;
      if(!prior||!replacement||result.reason!==reason||prior.id!==original.id||prior.unitId!==original.unitId||prior.vendorId!==original.vendorId||prior.instructions!==original.instructions||prior.assignmentDigest!==original.assignmentDigest||prior.state!=='dispatched'||prior.proof!==null||typeof prior.revokedAt!=='string'||replacement.id!==nextId||replacement.unitId!==original.unitId||replacement.vendorId!==original.vendorId||replacement.instructions!==instructions||replacement.dispatchedAt!==prior.revokedAt)throw new ProofUnconfirmedError('Exact unstarted scope correction could not be confirmed.');
      if(!signal.aborted&&getActiveTenantId()===tenantId){update(prior);update(replacement);setPendingScope(null);setNotice('Original assignment retained and access revoked; exact corrected assignment recorded privately. No notice sent.');}
    });
  }
  // A general refresh can show a saved revocation or a bounded list that
  // omits it. Keep the exact read-back action without calling revoke again.
  const detachedRevocations=[...pendingRevocations.values()].filter(original=>
    !rows.some(row=>row.id===original.id&&!row.revokedAt));
  return <section aria-label={mode==='manager'?'Dispatch vendor work':'Your assigned vendor work'} style={card}>
    <h2>{mode==='manager'?'Private vendor dispatch':'Your assigned work'}</h2>
    <button disabled={busy||retry} type="button" style={buttonStyles.secondary} onClick={()=>{
      // Covered work and offers may have changed since the last read. Do not
      // leave earlier authorized instructions visible during revalidation.
      if(mode==='vendor'){setRows([]);onManualRefresh?.();}
      refresh();
    }}>Refresh work</button>
    {busy&&<p role="status">Working…</p>}{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {mode==='manager'&&detachedRevocations.length>0&&<section aria-label="Unconfirmed vendor revocations" style={card}>
      <p>Check the original saved revocation. This will not revoke the assignment again.</p>
      {detachedRevocations.map(row=><button key={row.id} type="button" style={buttonStyles.secondary}
        disabled={busy} onClick={()=>void run(signal=>readRevocation(row,signal))}>Check saved revocation for {row.id}</button>)}
    </section>}
    {mode==='manager'&&pendingWithdrawal&&<section style={card} aria-label="Unconfirmed vendor revocation cohort"><p>Verify the same selected assignment revocations without another write.</p><button type="button" disabled={busy} style={buttonStyles.secondary} onClick={()=>withdrawCohort(pendingWithdrawal,true)}>Check original revocation cohort</button><button type="button" disabled={busy} style={buttonStyles.secondary} onClick={()=>{setPendingWithdrawal(null);setWithdrawSelection(new Map());refresh();}}>Discard recovery and reload current work</button></section>}
    {mode==='manager'&&withdrawSelection.size>0&&!pendingWithdrawal&&<form style={card} aria-label="Withdraw unstarted vendor assignments" onSubmit={event=>{event.preventDefault();if(new FormData(event.currentTarget).get('confirmed')==='on')withdrawCohort({requestId:crypto.randomUUID(),rows:[...withdrawSelection.values()]});}}>
      <h3>Withdraw {withdrawSelection.size} unstarted vendor assignments</h3><p>Remove access to every selected exact assignment in one operation. If a completion proof was submitted or a record changed, none are revoked. No notice, external booking cancellation, payment or completion.</p>
      {[...withdrawSelection.values()].map(row=><div key={row.id} style={field}><strong>{directory?.units.find(u=>u.id===row.unitId)?.name??row.unitId} · {directory?.vendors.find(v=>v.id===row.vendorId)?.name??row.vendorId}</strong><p style={wrap}>{row.instructions}</p></div>)}
      <label><input name="confirmed" type="checkbox" required disabled={busy}/> I reviewed all selected assignments and authorize private access withdrawal only.</label><button style={buttonStyles.primary} disabled={busy||withdrawSelection.size<2}>Revoke selected assignments together</button><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>setWithdrawSelection(new Map())}>Clear selected assignments</button>
    </form>}
    {mode==='manager'&&pendingCorrection&&<section aria-label="Unconfirmed vendor proof correction" style={card}><p>Check the original saved corrective work. This does not issue another assignment.</p><button type="button" disabled={busy} style={buttonStyles.secondary} onClick={()=>returnProof(pendingCorrection,true)}>Check saved proof correction</button></section>}
    {mode==='manager'&&pendingAcceptance.size>0&&<section aria-label="Unconfirmed vendor acceptances" style={card}>
      <p>Check the original saved acceptance. This will not send another acceptance.</p>
      {[...pendingAcceptance.values()].map(row=><button key={row.id} type="button" style={buttonStyles.secondary}
        disabled={busy} onClick={()=>void run(signal=>readAcceptance(row,signal))}>Check saved acceptance for {row.id}</button>)}
    </section>}
    {mode==='manager'&&pendingCohort&&<section aria-label="Unconfirmed vendor acceptance cohort" style={card}><p>Check the original {pendingCohort.length} reviewed proofs without another acceptance.</p><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>acceptCohort(pendingCohort,true)}>Check saved vendor acceptance cohort</button><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>acceptCohort(pendingCohort)}>Retry exact vendor acceptance cohort</button></section>}
    {mode==='manager'&&pendingCorrectionCohort&&<section aria-label="Unconfirmed vendor correction cohort" style={card}><p>Check the exact selected original proofs and their saved corrective assignments without writing again.</p><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>returnCorrectionCohort(pendingCorrectionCohort,true)}>Check saved vendor correction cohort</button><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>returnCorrectionCohort(pendingCorrectionCohort)}>Retry exact vendor correction cohort</button></section>}
    {mode==='manager'&&correctionChoices.size>0&&!pendingCorrectionCohort&&<form aria-label="Reviewed vendor corrective work cohort" style={card} onSubmit={event=>{event.preventDefault();if(new FormData(event.currentTarget).get('confirmed')==='on')returnCorrectionCohort([...correctionChoices.values()].map(d=>({...d,instructions:d.instructions.trim()})));}}>
      <h3>Return {correctionChoices.size} reviewed vendor proofs together</h3><p>Every original is retained and revoked only if all exact reviewed proofs can be replaced by separate same-unit, same-vendor internal corrective assignments. No notice or booking is sent. Do not include resident contact details, private case notes or entry codes.</p>
      {[...correctionChoices.values()].map(({original,instructions})=><section key={original.id} style={card}><strong>Work {original.id}</strong><p style={wrap}>Original instructions: {original.instructions}</p><p style={wrap}>Original proof: {original.proof}</p><label style={field}>Corrective instructions for {original.id}<textarea required minLength={10} maxLength={1500} rows={3} disabled={busy} value={instructions} onChange={event=>{const value=event.currentTarget.value;setCorrectionChoices(current=>new Map([...current,[original.id,{original,instructions:value}]]));}}/></label></section>)}
      <label><input name="confirmed" type="checkbox" required disabled={busy}/> I separately reviewed each exact proof and corrected private work instruction.</label><button style={buttonStyles.primary} disabled={busy||correctionChoices.size<2||[...correctionChoices.values()].some(d=>d.instructions.trim().length<10||d.instructions.trim()===d.original.instructions)}>Return selected proofs for corrective work</button><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>setCorrectionChoices(new Map())}>Clear selected corrective work</button>
    </form>}
    {mode==='manager'&&cohortSelection.size>0&&!pendingCohort&&<form aria-label="Reviewed vendor completion cohort" style={card} onSubmit={event=>{event.preventDefault();if(new FormData(event.currentTarget).get('eachReviewed')==='on')acceptCohort([...cohortSelection.values()]);}}>
      <h3>{cohortSelection.size} separately reviewed vendor proofs</h3><p>Each selected exact completion must be independently reviewed. This accepts physical work only, not payment, invoice or notice.</p>
      <label><input type="checkbox" required name="eachReviewed" disabled={busy}/> I verified every selected proof against its assignment.</label>
      <button style={buttonStyles.primary} disabled={busy||cohortSelection.size<2}>Accept selected reviewed vendor work</button>
      <button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>setCohortSelection(new Map())}>Clear selected proofs</button>
    </form>}
    {mode==='manager'&&directory&&<PropertyVendorDirectory tenantId={tenantId} vendors={directory.vendors} onAvailabilityChanged={refresh} onChoose={id=>{
      if(busy||retry||directory.pausedVendorIds?.includes(id))return;
      const selector=form.current?.elements.namedItem('vendor');
      if(selector instanceof HTMLSelectElement){selector.value=id;selector.focus();}
    }}/>}
    {mode==='manager'&&directory&&<form ref={form} style={card} onSubmit={dispatch}>
      <label style={field}>Property unit<select name="unit" required defaultValue="" disabled={busy||retry}>
        <option value="" disabled>Select a unit</option>
        {directory.units.map(unit=><option key={unit.id} value={unit.id}>{unit.name}</option>)}
      </select></label>
      <label style={field}>Authorized vendor account<select name="vendor" required defaultValue="" disabled={busy||retry}>
        <option value="" disabled>Select a vendor</option>
        {directory.vendors.map(vendor=><option key={vendor.id} value={vendor.id} disabled={directory.pausedVendorIds?.includes(vendor.id)}>{vendor.name}{directory.pausedVendorIds?.includes(vendor.id)?' · routing paused':''}</option>)}
      </select></label>
      <label style={field}>Vendor instructions<textarea name="instructions" minLength={10} maxLength={1500} required rows={4} disabled={busy||retry}/></label>
      <small>The vendor sees these instructions. Do not include door codes, resident contact details, or private case notes.</small>
      {retry?<div style={{display:'flex',flexWrap:'wrap',gap:space.sm}}>
        <button type="button" disabled={busy} onClick={checkDispatch} style={buttonStyles.primary}>Check original dispatch</button>
        <button type="button" disabled={busy} onClick={()=>dispatch()} style={buttonStyles.secondary}>Retry the same dispatch</button>
      </div>:
        <button disabled={busy||!directory.vendors.length||!directory.units.length} style={buttonStyles.primary}>Dispatch privately</button>}
    </form>}
    {mode==='manager'&&directory&&<details style={card}><summary>Dispatch the same operational task to several units</summary>
      <p>Choose 2–8 verified units and one already authorized vendor. This privately creates separate assignments together, not notices, bookings or entry permission.</p>
      <label style={field}>Group vendor<select value={groupVendor} disabled={busy||!!pendingDispatchGroup} onChange={e=>{setGroupVendor(e.currentTarget.value);setGroupConfirmed(false);}}>
        <option value="">Select vendor</option>{directory.vendors.map(v=><option key={v.id} value={v.id} disabled={directory.pausedVendorIds?.includes(v.id)}>{v.name}</option>)}
      </select></label>
      <fieldset disabled={busy||!!pendingDispatchGroup} style={{...field,minWidth:0,maxHeight:280,overflowY:'auto'}}><legend>Verified property units ({groupUnits.length}/8)</legend>
        {directory.units.map(unit=><label key={unit.id}><input type="checkbox" checked={groupUnits.includes(unit.id)} disabled={!groupUnits.includes(unit.id)&&groupUnits.length>=8}
          onChange={e=>{const checked=e.currentTarget.checked;setGroupUnits(old=>checked?[...old,unit.id]:old.filter(id=>id!==unit.id));setGroupConfirmed(false);}}/> {unit.name}</label>)}
      </fieldset>
      <label style={field}>Same operational instructions for each selected unit<textarea value={groupInstructions} rows={3} maxLength={1500} disabled={busy||!!pendingDispatchGroup}
        onChange={e=>{setGroupInstructions(e.currentTarget.value);setGroupConfirmed(false);}}/></label>
      <small>Do not include resident information, access codes or private case notes.</small>
      <label><input type="checkbox" checked={groupConfirmed} disabled={busy||!!pendingDispatchGroup} onChange={e=>setGroupConfirmed(e.currentTarget.checked)}/> I reviewed every selected unit and confirmed the same work instructions apply.</label>
      {pendingDispatchGroup?<div style={field}><p>Confirmation is pending. Check the exact original group before retrying.</p>
        <button type="button" disabled={busy} onClick={()=>dispatchGroup(true)} style={buttonStyles.primary}>Check original group</button>
        <button type="button" disabled={busy} onClick={()=>dispatchGroup()} style={buttonStyles.secondary}>Retry exact group</button>
      </div>:<button type="button" disabled={busy||!groupConfirmed||groupUnits.length<2||!groupVendor||groupInstructions.trim().length<10} onClick={()=>dispatchGroup()} style={buttonStyles.primary}>Dispatch reviewed group privately</button>}
    </details>}
    {mode==='manager'&&rows.length>0&&<div style={field}>
      <label style={field}>Work queue
        <select value={workQueue} onChange={event=>setWorkQueue(event.currentTarget.value as VendorWorkQueue)} style={{minHeight:44,minWidth:0}}>
          {vendorWorkQueues.map(queue=><option key={queue.id} value={queue.id}>{queue.label}</option>)}
        </select>
      </label>
      <p role="status">{visibleRows.length} of {rows.length} loaded assignments shown.</p>
      {workQueue!=='all'&&pendingRevocations.size>0&&<small>Work with a revocation to verify stays visible in every queue.</small>}
    </div>}
    {pendingScope&&<><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>correctUnstarted(pendingScope,true)}>Check original instructions correction</button><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>{setPendingScope(null);refresh();}}>Discard recovery and refresh current assignments</button></>}
    {!visibleRows.length&&!busy&&<p>{rows.length?'No loaded assignments match this queue.':'No work assignments to show.'}</p>}
    {visibleRows.map(row=><article key={row.id} aria-label={'Work '+row.id} style={card}>
      <strong>{pendingRevocations.has(row.id)&&row.revokedAt?'Revocation not yet verified':row.revokedAt?'Vendor access revoked':statuses[row.state]}</strong>
      <small style={wrap}>Reference {row.id}</small>
      {mode==='manager'&&row.unitId&&<small style={wrap}>Unit: {directory?.units.find(choice=>choice.id===row.unitId)?.name??row.unitId}</small>}
      <p style={wrap}>{row.instructions}</p>
      {row.proof&&<p style={wrap}><strong>Completion proof:</strong> {row.proof}</p>}
      {row.hasProgress&&<p role="status">Actual work checkpoints recorded. Unstarted replacement is unavailable; separate access revocation remains available.</p>}
      <PropertyVendorProgress key={row.id+':'+row.revokedAt} tenantId={tenantId} jobId={row.id} mode={mode} disabled={busy} revoked={!!row.revokedAt} onObserved={mode==='manager'?()=>{setRows(old=>old.map(r=>r.id===row.id?{...r,hasProgress:true}:r));setWithdrawSelection(old=>{const next=new Map(old);next.delete(row.id);return next;});}:undefined}/>

      {mode==='vendor'&&row.state==='dispatched'&&<form style={field} onSubmit={event=>{
        event.preventDefault();const data=new FormData(event.currentTarget);submitProof(row,String(data.get('proof')??'').trim());
      }}>
        <label style={field}>Completion proof<textarea name="proof" required minLength={10} maxLength={1500} rows={4} disabled={busy||proofNeedsRefresh.has(row.id)}/></label>
        <small>Saved proof cannot be edited. If the response is lost, we check this assignment before asking you to refresh.</small>
        <button disabled={busy||proofNeedsRefresh.has(row.id)} style={buttonStyles.primary}>Submit completion proof</button>
      </form>}
      {mode==='manager'&&!row.revokedAt&&<>
        {row.state==='dispatched'&&!row.hasProgress&&row.assignmentDigest&&row.unitId&&row.vendorId&&<details><summary>Correct pre-acknowledgment instructions</summary><form style={field} onSubmit={event=>{event.preventDefault();const data=new FormData(event.currentTarget),instructions=String(data.get('instructions')??'').trim(),reason=String(data.get('reason')??'').trim();if(!pendingScope&&!withdrawSelection.has(row.id)&&!pendingRevocations.has(row.id)&&data.get('confirmed')==='on'&&instructions!==row.instructions&&instructions.length>=10&&reason.length>=8)correctUnstarted({original:row,instructions,reason});}}><p>Only for exact unstarted work with no existing offer response, quote or visit proposal. Keep original assignment in history and give the same eligible vendor new sanitized instructions. No notice or booking.</p><label style={field}>Corrected private instructions<textarea name="instructions" required minLength={10} maxLength={1500} rows={4} defaultValue={row.instructions} disabled={busy||!!pendingScope}/></label><label style={field}>Reason for correction<textarea name="reason" required minLength={8} maxLength={500} rows={2} disabled={busy||!!pendingScope}/></label><label><input type="checkbox" name="confirmed" required disabled={busy||!!pendingScope}/> Confirm exact internal replacement only.</label><button style={buttonStyles.secondary} disabled={busy||!!pendingScope||withdrawSelection.has(row.id)||pendingRevocations.has(row.id)}>Replace unstarted assignment instructions</button></form></details>}

        {row.state==='dispatched'&&!row.hasProgress&&row.assignmentDigest&&/^[a-f0-9]{64}$/.test(row.assignmentDigest)&&<label><input type="checkbox" checked={withdrawSelection.has(row.id)} disabled={busy||pendingScope?.original.id===row.id||!!pendingWithdrawal||pendingRevocations.has(row.id)||(!withdrawSelection.has(row.id)&&withdrawSelection.size>=10)} onChange={event=>{const checked=event.currentTarget.checked;setWithdrawSelection(current=>{const next=new Map(current);if(checked)next.set(row.id,row);else next.delete(row.id);return next;});}}/> Select unstarted assignment for access withdrawal</label>}
        {row.state==='proof_submitted'&&row.unitId&&row.vendorId&&row.proof&&row.proofDigest&&/^[a-f0-9]{64}$/.test(row.proofDigest)&&<label><input type="checkbox" checked={correctionChoices.has(row.id)} disabled={busy||!!pendingCorrectionCohort||!!pendingCohort||cohortSelection.has(row.id)||pendingAcceptance.has(row.id)||pendingRevocations.has(row.id)||!!pendingCorrection||(!correctionChoices.has(row.id)&&correctionChoices.size>=8)} onChange={event=>{const checked=event.currentTarget.checked;setCorrectionChoices(current=>{const next=new Map(current);if(checked)next.set(row.id,{original:row,instructions:''});else next.delete(row.id);return next;});}}/> Select this exact proof for corrective work cohort</label>}
        {row.state==='proof_submitted'&&row.unitId&&row.vendorId&&row.proof&&row.proofDigest&&/^[a-f0-9]{64}$/.test(row.proofDigest)&&<label><input type="checkbox" checked={cohortSelection.has(row.id)} disabled={busy||!!pendingCorrectionCohort||correctionChoices.has(row.id)||!!pendingCohort||pendingAcceptance.has(row.id)||pendingRevocations.has(row.id)||pendingCorrection?.original.id===row.id||(!cohortSelection.has(row.id)&&cohortSelection.size>=10)} onChange={event=>{const checked=event.currentTarget.checked;setCohortSelection(current=>{const next=new Map(current);if(checked)next.set(row.id,row);else next.delete(row.id);return next;});}}/> I reviewed this exact proof for the acceptance cohort</label>}
        {row.state==='proof_submitted'&&(row.proof&&row.proofDigest&&/^[a-f0-9]{64}$/.test(row.proofDigest)
          ? <button type="button" style={buttonStyles.primary} disabled={busy||!!pendingCorrectionCohort||correctionChoices.has(row.id)||!!pendingCohort||cohortSelection.has(row.id)||pendingCorrection?.original.id===row.id||pendingRevocations.has(row.id)||pendingAcceptance.has(row.id)} onClick={()=>acceptReviewed(row)}>Accept reviewed work</button>
          : <p>Refresh work before accepting this proof.</p>)}
        {row.state==='proof_submitted'&&row.proofDigest&&/^[a-f0-9]{64}$/.test(row.proofDigest)&&<details><summary>Return proof for corrected work</summary><form aria-label="Return exact vendor proof for corrective work" style={field} onSubmit={event=>{event.preventDefault();const data=new FormData(event.currentTarget);if(data.get('confirmCorrection')!=='on'||pendingCorrection||pendingCohort||cohortSelection.has(row.id))return;returnProof({original:row,instructions:String(data.get('correctionBrief')??'').trim()});}}><p>The original proof remains unchanged. The same existing vendor receives a separate corrective work assignment for the same unit; no visit is booked, or notice sent.</p><label style={field}>Corrected sanitized work instructions<textarea name="correctionBrief" required minLength={10} maxLength={1500} rows={4} disabled={busy||!!pendingCorrectionCohort||correctionChoices.has(row.id)||!!pendingCorrection||!!pendingCohort||cohortSelection.has(row.id)||pendingAcceptance.has(row.id)||pendingRevocations.has(row.id)}/></label><label><input name="confirmCorrection" type="checkbox" required disabled={busy||!!pendingCorrectionCohort||correctionChoices.has(row.id)||!!pendingCorrection||!!pendingCohort||cohortSelection.has(row.id)}/> I reviewed this exact proof and authorize corrected internal work only.</label><button style={buttonStyles.secondary} disabled={busy||!!pendingCorrectionCohort||correctionChoices.has(row.id)||!!pendingCorrection||!!pendingCohort||cohortSelection.has(row.id)||pendingAcceptance.has(row.id)||pendingRevocations.has(row.id)}>Return proof and assign corrective work</button></form></details>}
        <details><summary>Revoke vendor access</summary><p>The vendor will no longer see this assignment. Work history is kept.</p>
          <button type="button" style={buttonStyles.secondary} disabled={busy||pendingScope?.original.id===row.id||withdrawSelection.has(row.id)||!!pendingWithdrawal?.rows.some(r=>r.id===row.id)||!!pendingCorrectionCohort||correctionChoices.has(row.id)||!!pendingCohort||cohortSelection.has(row.id)||pendingCorrection?.original.id===row.id||pendingRevocations.has(row.id)||pendingAcceptance.has(row.id)} onClick={()=>revoke(row)}>Confirm revocation</button>
          {pendingRevocations.has(row.id)&&<button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>{
            const original=pendingRevocations.get(row.id);if(original)void run(signal=>readRevocation(original,signal));
          }}>Check saved revocation</button>}
        </details>
      </>}
    </article>)}
  </section>;
}
