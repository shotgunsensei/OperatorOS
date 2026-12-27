'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord as Row} from './useIndustryRecords';
const base='/api/modules/hoa-property-management/industry-operations/native-vendor-closeout';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9-]{36}$/i.test(v),hex=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
type Evidence={jobId:string;proofDigest:string;acceptedAt:string;proof:string;instructions:string};
type Link={id:string;version:number;status:string;jobId:string;sourceCurrent:boolean;canAccept:boolean;canWithdraw:boolean;acceptance:{receiptId:string;recordedAt:string}|null};
type Command={action:'link'|'accept'|'withdraw';workVersion:number;unitId:string;unitVersion:number;requestId:string;confirmed:true;jobId?:string;proofDigest?:string;acceptedAt?:string;resolution?:string;linkId?:string;linkVersion?:number};
const labels={link:'Link exact evidence and submit native resolution',accept:'Independently accept linked native work',withdraw:'Withdraw evidence link without acceptance'};
const control={width:'100%',minHeight:44,whiteSpace:'normal' as const,boxSizing:'border-box' as const};
export default function PropertyNativeVendorCloseout({unit,work,disabled,onChanged}:{unit:Row;work:Row;disabled:boolean;onChanged:()=>void}){
 const {user,captureIdentity}=useAuth(),tenant=unit.tenantId,scope=JSON.stringify([tenant,unit.id,unit.version,work.id,work.version,user?.id]);
 const latest=useRef(scope);latest.current=scope;
 const running=useRef<AbortController|null>(null);
 const [job,setJob]=useState(''),[evidence,setEvidence]=useState<Evidence|null>(null),[link,setLink]=useState<Link|null>(null),[loaded,setLoaded]=useState(false);
 const [resolution,setResolution]=useState(''),[command,setCommand]=useState<Command|null>(null),[sent,setSent]=useState(false),[confirmed,setConfirmed]=useState(false);
 const [busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const source={unitId:unit.id,unitVersion:unit.version,workVersion:work.version},path='/'+work.id;
 useEffect(()=>{
  const clear=()=>{running.current?.abort();running.current=null;setJob('');setEvidence(null);setLink(null);setLoaded(false);setResolution('');setCommand(null);setSent(false);setConfirmed(false);setBusy(false);setMessage('');};
  clear();const hidden=()=>{if(document.visibilityState!=='visible')clear();};document.addEventListener('visibilitychange',hidden);window.addEventListener('offline',clear);window.addEventListener('storage',clear);
  return()=>{running.current?.abort();running.current=null;document.removeEventListener('visibilitychange',hidden);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);};
 },[scope]);
 async function guarded(op:(api:(url:string,body?:object)=>Promise<any>,current:()=>boolean)=>Promise<void>){
  if(!user||disabled||running.current||!navigator.onLine||getActiveTenantId()!==tenant)return;
  const c=new AbortController(),identity=captureIdentity(user),current=()=>identity()&&latest.current===scope&&!c.signal.aborted&&getActiveTenantId()===tenant&&document.visibilityState==='visible';
  running.current=c;setBusy(true);setMessage('');
  const api=async(url:string,body?:object)=>{if(!current())throw Error();const r=await fetch(base+url,{method:body?'POST':'GET',signal:c.signal,credentials:'same-origin',redirect:'error',cache:'no-store',
    headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!current())throw Error();return r.json();};
  try{await op(api,current);}catch{if(current())setMessage('Exact evidence or receipt could not be confirmed. Check the original receipt before another action.');}
  finally{if(running.current===c){running.current=null;setBusy(false);}}
 }
 function load(jobId?:string){
  setEvidence(null);setLink(null);setLoaded(false);
  void guarded(async(api,current)=>{
   const query=new URLSearchParams({unitId:unit.id,unitVersion:String(unit.version),workVersion:String(work.version),...(jobId?{jobId}:{})});
   const v=await api(path+'?'+query),e=v.evidence,l=v.link;
   if(v.tenantId!==tenant||v.workId!==work.id||v.unitId!==unit.id||v.unitVersion!==unit.version||v.workVersion!==work.version||v.workStatus!==work.status||
    (e&&(!uuid(e.jobId)||!hex(e.proofDigest)||!Number.isFinite(Date.parse(e.acceptedAt))||typeof e.proof!=='string'||typeof e.instructions!=='string'))||
    (l&&(!uuid(l.id)||!uuid(l.jobId)||!Number.isInteger(l.version)||!['pending','accepted'].includes(l.status)||typeof l.sourceCurrent!=='boolean'||typeof l.canAccept!=='boolean'||typeof l.canWithdraw!=='boolean'||(l.status==='accepted'&&(!uuid(l.acceptance?.receiptId)||!Number.isFinite(Date.parse(l.acceptance?.recordedAt))))))||
    (jobId&&e?.jobId!==jobId))throw Error();
   if(current()){setEvidence(e);setLink(l);setLoaded(true);}
  });
 }
 function prepare(action:Command['action']){
  if(command||busy)return;
  const common={...source,action,requestId:crypto.randomUUID(),confirmed:true as const};
  if(action==='link'&&evidence&&!link)setCommand({...common,jobId:evidence.jobId,proofDigest:evidence.proofDigest,acceptedAt:evidence.acceptedAt,resolution:resolution.trim()});
  else if(action!=='link'&&link)setCommand({...common,linkId:link.id,linkVersion:link.version,jobId:link.jobId});
  else return;
  setSent(false);setConfirmed(false);
 }
 function perform(write:boolean){
  if(!command||busy||(write&&(!confirmed||sent)))return;
  const cmd=command;
  void guarded(async(api,current)=>{
   const {jobId:_job,...reviewCommand}=cmd;
   if(write){setSent(true);try{await api(path,cmd.action==='link'?cmd:reviewCommand);}catch{/* verify original persisted receipt, never repeat write */}}
   const {receipt:r}=await api(path+'/receipt/'+cmd.requestId);
   if(!r||!uuid(r.id)||!uuid(r.linkId)||r.workId!==work.id||r.unitId!==unit.id||r.unitVersion!==unit.version||r.workVersion!==work.version||r.requestId!==cmd.requestId||
    r.action!==cmd.action||r.jobId!==cmd.jobId||r.nativeWorkVersion!==work.version+1||r.nativeStatus!==({link:'awaiting_acceptance',accept:'accepted',withdraw:'scheduled'})[cmd.action]||
    (cmd.action==='link'?(r.linkVersion!==1||r.proofDigest!==cmd.proofDigest||r.acceptedAt!==cmd.acceptedAt):(r.linkId!==cmd.linkId||r.linkVersion!==cmd.linkVersion!+1)))throw Error();
   if(current()){setMessage('Exact native action recorded. Receipt '+r.id);setCommand(null);setSent(false);setConfirmed(false);onChanged();}
  });
 }
 if(!user||!uuid(tenant))return null;
 return <section aria-label="Link accepted vendor proof" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere',border:'1px solid currentColor',borderRadius:8,padding:12}}>
  <h5>Link accepted vendor proof to this work order</h5>
  <p>Use an already accepted, nonrevoked vendor job reference only. No new assignment, dispatch, notice or payment. Same unit alone does not mean the work matches.</p>
  <button type="button" disabled={busy||disabled||!!command} style={control} onClick={()=>load()}>Load exact vendor closeout</button>
  {message&&<p role="status">{message}</p>}
  {loaded&&!link&&work.status==='scheduled'&&!command&&<>
   <label>Accepted vendor job reference<input style={control} value={job} onChange={e=>{setJob(e.target.value);setEvidence(null);}} maxLength={36}/></label>
   <button type="button" disabled={busy||disabled||!uuid(job)} style={control} onClick={()=>load(job)}>Verify accepted vendor proof</button>
  </>}
  {link&&<p>{link.status==='accepted'?'Linked native work accepted':'Vendor evidence linked; independent native acceptance pending'}: {link.jobId}. {!link.sourceCurrent?'Original source is no longer current.':''}</p>}
  {link?.acceptance&&<p>Verified native acceptance receipt: {link.acceptance.receiptId} at {link.acceptance.recordedAt}</p>}
  {evidence&&<><p>Exact vendor job: {evidence.jobId}; accepted {evidence.acceptedAt}</p><p>Instructions: {evidence.instructions}</p><p>Accepted proof: {evidence.proof}</p></>}
  {evidence&&!link&&!command&&<><label>Native operational resolution<textarea style={control} value={resolution} maxLength={1500} onChange={e=>setResolution(e.target.value)}/></label>
   <button style={control} type="button" disabled={busy||disabled||resolution.trim().length<8} onClick={()=>prepare('link')}>{labels.link}</button></>}
  {link&&!command&&<>{link.canAccept&&<button type="button" style={control} disabled={busy||disabled} onClick={()=>prepare('accept')}>{labels.accept}</button>}
   {link.canWithdraw&&<button type="button" style={control} disabled={busy||disabled} onClick={()=>prepare('withdraw')}>{labels.withdraw}</button>}</>}
  {command&&<><strong>{labels[command.action]}</strong>{!sent?<><label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>
   {command.action==='link'?'I explicitly verified this exact vendor job, work order and resolution represent the same performed work. No inferred match.':command.action==='accept'?'I independently reviewed this exact linked proof and native resolution.':'Return this native order to scheduled without accepting work.'}</label>
   <button type="button" style={control} disabled={!confirmed||busy||disabled} onClick={()=>perform(true)}>Confirm exact vendor closeout action</button></>:
   <button type="button" style={control} disabled={busy||disabled} onClick={()=>perform(false)}>Check original vendor closeout receipt</button>}
   <button type="button" style={control} disabled={busy} onClick={()=>{setCommand(null);setSent(false);setConfirmed(false);setLoaded(false);setLink(null);setEvidence(null);}}>Close review</button></>}
 </section>;
}
