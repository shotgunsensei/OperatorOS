'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Pass={id:string;version:number;reference:string;occurred:string};
type Work={id:string;projectId:string;projectTitle:string;inspectionId:string;failureId:string;version:number;due:string;findings:string;instructions:string;proof:{id:string;version:number;reference:string;observed:string};privateProof:boolean;passes:Pass[];passesTruncated:boolean};
type Command={action:'return';requestId:string;expectedVersion:number;expectedEvidenceId:string;expectedEvidenceVersion:number;reason:string}|{action:'verify';expectedVersion:number;reinspectionId:string};
type Attempt={row:Work;command:Command};
const base='/api/modules/permit-warranty',stack={display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const valid=(r:Work)=>!!r&&typeof r.id==='string'&&typeof r.projectId==='string'&&Number.isSafeInteger(r.version)&&!!r.proof?.id&&Number.isSafeInteger(r.proof.version)&&typeof r.privateProof==='boolean'&&Array.isArray(r.passes)&&r.passes.length<=50;
export function ConstructionCorrectionReviewWork({tenantId,canWrite,openJob}:{tenantId:string;canWrite:boolean;openJob:(job:string,id:string)=>void}){
 const {user,captureIdentity}=useAuth(),[rows,setRows]=useState<Work[]>(),[selected,setSelected]=useState<string>(),[decision,setDecision]=useState(''),
 [pass,setPass]=useState(''),[reason,setReason]=useState(''),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<Attempt>(),
 [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[truncated,setTruncated]=useState(false),[unverified,setUnverified]=useState(0);
 const active=useRef<AbortController|null>(null);
 useEffect(()=>{active.current?.abort();active.current=null;setRows(undefined);setSelected(undefined);setPending(undefined);setConfirmed(false);setDecision('');setPass('');setReason('');setBusy(false);setError('');setNotice('');return()=>active.current?.abort();},[tenantId,user?.id]);
 async function request(signal:AbortSignal,path:string,body?:object){
  if(!user||signal.aborted||getActiveTenantId()!==tenantId)throw Error('Reopen the current organization.');
  const same=captureIdentity(user),res=await fetch(base+path,{method:body?'PATCH':'GET',signal,credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  const result=await res.json();if(signal.aborted||!same()||getActiveTenantId()!==tenantId)throw Error('The current organization or account changed.');
  if(!res.ok||!res.headers.get('cache-control')?.includes('no-store'))throw Error(result.error??'Exact correction review unavailable.');
  return result;
 }
 async function run(fn:(signal:AbortSignal)=>Promise<void>){
  if(active.current)return;const c=new AbortController();active.current=c;setBusy(true);setError('');setNotice('');
  try{await fn(c.signal);}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Exact correction unavailable.');}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 async function load(signal:AbortSignal){
  const data=await request(signal,'/correction-review-work');if(!Array.isArray(data.work)||data.work.length>100||data.work.some((r:Work)=>!valid(r))||typeof data.truncated!=='boolean'||!Number.isSafeInteger(data.unverified))throw Error('Current submitted corrections could not be verified.');
  setRows(data.work);setTruncated(data.truncated);setUnverified(data.unverified);
 }
 const path=(p:Attempt)=>'/projects/'+encodeURIComponent(p.row.projectId)+'/inspection-corrections';
 function refresh(){setRows(undefined);setSelected(undefined);setDecision('');setPass('');setReason('');setConfirmed(false);void run(load);}
 function close(){setPending(undefined);setSelected(undefined);setDecision('');setPass('');setReason('');setConfirmed(false);}
 async function recoverVerify(signal:AbortSignal,p:Attempt){
  if(p.command.action!=='verify')return;
  const result=await request(signal,path(p)),r=result.records?.find((v:{id:string})=>v.id===p.row.id);
  if(!r||r.version!==p.row.version+1||r.status!=='verified'||r.data?.projectId!==p.row.projectId||r.data?.failureId!==p.row.failureId||r.data?.evidenceId!==p.row.proof.id||r.data?.reinspectionId!==p.command.reinspectionId||r.data?.verifiedBy!==user?.id)
   throw Error('Exact verification unconfirmed. Recheck the original correction; verification is never repeated here.');
  close();setRows(undefined);setNotice('Exact native correction verified against its recorded later passing reinspection. No authority result was changed.');
 }
 async function returnProof(signal:AbortSignal,p:Attempt){
  if(p.command.action!=='return')return;
  const result=await request(signal,path(p)+'/'+encodeURIComponent(p.row.id),p.command),r=result.record,receipt=r?.returned;
  if(!r||r.id!==p.row.id||r.version!==p.row.version+1||r.status!=='assigned'||r.data?.projectId!==p.row.projectId||r.data?.failureId!==p.row.failureId||
   !receipt?.id||r.data?.lastReturnId!==receipt.id||receipt.evidenceId!==p.row.proof.id||receipt.evidenceVersion!==p.row.proof.version||receipt.reason!==p.command.reason)
   throw Error('Exact return receipt unconfirmed. Retry only the same original return.');
  close();setRows(undefined);setNotice('Exact correction proof returned for a fresh worker reference. Original history retained.');
 }
 function submit(r:Work){
  if(!canWrite||!confirmed||pending||r.privateProof)return;
  const command:Command|undefined=decision==='return'&&reason.trim().length>=6?{action:'return',requestId:crypto.randomUUID(),expectedVersion:r.version,expectedEvidenceId:r.proof.id,expectedEvidenceVersion:r.proof.version,reason:reason.trim()}:
   decision==='verify'&&r.passes.some(p=>p.id===pass)?{action:'verify',expectedVersion:r.version,reinspectionId:pass}:undefined;
  if(!command)return;const attempt={row:r,command};setPending(attempt);
  void run(async signal=>{if(command.action==='return'){await returnProof(signal,attempt);}else{try{await request(signal,path(attempt)+'/'+encodeURIComponent(r.id),command);}catch{/* read exact native outcome, never repeat verify */}await recoverVerify(signal,attempt);}});
 }
 if(!user)return null;
 return <section aria-label="Submitted correction review across jobs" style={{...cardStyle,...stack,padding:space.md}}>
  <h3>Submitted correction review across jobs</h3><p>Independently review actual assigned worker proof. Return an inadequate reference or verify native repair only against a recorded later passing reinspection. Private-file proof stays in the original job.</p>
  <button type="button" style={buttonStyles.secondary} disabled={busy||!!pending} onClick={refresh}>Refresh submitted correction reviews</button>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}{truncated&&<p>First 100 submitted corrections shown.</p>}{unverified>0&&<p>{unverified} current assignments withheld because their original source could not be verified.</p>}
  {pending&&<div style={stack}><strong>Original independent decision unconfirmed for {pending.row.projectTitle}</strong>{pending.command.action==='return'?<button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void run(signal=>returnProof(signal,pending))}>Recover original correction return</button>:<button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void run(signal=>recoverVerify(signal,pending))}>Recheck original correction verification</button>}<button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>openJob(pending.row.projectId,pending.row.id)}>Open original correction</button></div>}
  {rows&&rows.length===0&&<p>No independently reviewable submitted corrections.</p>}
  {rows?.map(r=><article key={r.id+':'+r.version} style={{...stack,borderTop:'1px solid currentColor',paddingBlock:space.sm}}>
   <strong>{r.projectTitle} / {r.findings}</strong><p>Due {r.due}; assignment {r.instructions}. Repair reference {r.proof.reference}; observed {r.proof.observed}.</p>
   <button type="button" style={buttonStyles.secondary} disabled={busy||!!pending} onClick={()=>openJob(r.projectId,r.id)}>Open native correction and proof</button>
   {r.privateProof?<p>Private file attached. Review this proof in the native job.</p>:canWrite&&<><button type="button" style={buttonStyles.primary} disabled={busy||!!pending} onClick={()=>{setSelected(v=>v===r.id?undefined:r.id);setDecision('');setReason('');setPass('');setConfirmed(false);}}>Review exact submitted repair</button>
    {selected===r.id&&!pending&&<><label>Independent disposition<select value={decision} onChange={e=>{setDecision(e.target.value);setConfirmed(false);}} style={{minHeight:44,width:'100%'}}><option value="">Select exact action</option><option value="return">Return for fresh reference</option>{r.passes.length>0&&<option value="verify">Verify with recorded later passing reinspection</option>}</select></label>
     {r.passes.length===0&&<p>No later recorded passing reinspection is eligible. Native verification is withheld.</p>}{r.passesTruncated&&<p>First 50 passing candidates checked.</p>}
     {decision==='return'&&<label>Reason for return<textarea value={reason} onChange={e=>{setReason(e.target.value);setConfirmed(false);}} maxLength={400}/></label>}
     {decision==='verify'&&<label>Actual later passing reinspection<select value={pass} onChange={e=>{setPass(e.target.value);setConfirmed(false);}} style={{minHeight:44,width:'100%'}}><option value="">Choose recorded passing reinspection</option>{r.passes.map(p=><option key={p.id} value={p.id}>{p.reference} / {p.occurred}</option>)}</select></label>}
     {decision&&<><label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I independently reviewed this exact submitted repair and selected disposition.</label><button type="button" style={buttonStyles.primary} disabled={busy||!confirmed||(decision==='return'?reason.trim().length<6:!pass)} onClick={()=>submit(r)}>Record independent correction decision</button></>}
    </>}
   </>}
  </article>)}
 </section>;
}
