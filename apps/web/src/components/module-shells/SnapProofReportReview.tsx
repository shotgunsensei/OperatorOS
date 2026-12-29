'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId,moduleShellApi} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';

type Row=Record<string,unknown>;
type ReviewReport={id:string;caseId:string;title:string;status:string;version:number;contentHash:string;content:Row};
type Decision='approve'|'reject';
type DecisionIntent={requestId:string;expectedVersion:number;expectedCaseVersion:number;expectedContentHash:string;decision:Decision;reason:string};
const object=(v:unknown):v is Row=>!!v&&typeof v==='object'&&!Array.isArray(v);
const text=(v:unknown)=>typeof v==='string'?v:typeof v==='number'&&Number.isFinite(v)?String(v):'';
const rows=(v:unknown):Row[]=>Array.isArray(v)?v.filter(object):[];
const sectionKeys=['findings','notes','evidence','parts','labor'] as const;
const hash=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const stack={display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
function validReport(row:unknown,jobId:unknown,id:unknown):row is ReviewReport{
 return object(row)&&typeof row.id==='string'&&row.id===id&&row.caseId===jobId&&typeof row.title==='string'&&typeof row.status==='string'&&
  typeof row.version==='number'&&Number.isSafeInteger(row.version)&&row.version>0&&hash(row.contentHash)&&object(row.content);
}
function same(r:ReviewReport,meta:Row){return r.id===meta.id&&r.title===meta.title&&r.version===meta.version&&r.status===meta.status&&r.contentHash===meta.contentHash;}
const cash=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)?'$'+(v/100).toFixed(2):'Not recorded';
function SnapshotRows({title,items,fields}:{title:string;items:Row[];fields:Record<string,string>}){
 return <details open style={{minWidth:0}}><summary>{title} ({items.length})</summary>
  {items.length===0?<p>No records in this saved section.</p>:items.slice(0,200).map((r,i)=><article key={i} style={{...stack,padding:space.sm,borderBottom:'1px solid currentColor'}}>{Object.entries(fields).flatMap(([key,label])=>text(r[key])?[<div key={key}><strong>{label}: </strong>{text(r[key])}</div>]:[])}</article>)}
  {items.length>200&&<p>First 200 of this saved section shown. This preview cannot support a complete review.</p>}
 </details>;
}
export function SnapProofReportReview({job,report,canReview,canSubmit,saving,bind,mutate,onWorkPending,onDecisionRecorded}:{job:Row;report:Row;canReview:boolean;canSubmit:boolean;saving:boolean;bind:(jobId:string,needsWrite?:boolean)=>()=>boolean;mutate:(task:()=>Promise<unknown>)=>void;onWorkPending?:(value:boolean)=>void;onDecisionRecorded?:(id:string)=>void}){
 const [snapshot,setSnapshot]=useState<ReviewReport>(),[working,setWorking]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState(''),[decision,setDecision]=useState<Decision>('reject'),[reason,setReason]=useState(''),[confirmed,setConfirmed]=useState(false),[uncertain,setUncertain]=useState(false);
 const [decisionIntent,setDecisionIntent]=useState<DecisionIntent>();
 useEffect(()=>{onWorkPending?.(working||!!decisionIntent);},[working,decisionIntent,onWorkPending]);useEffect(()=>()=>onWorkPending?.(false),[onWorkPending]);
 const [handoff,setHandoff]=useState(''),[handoffKind,setHandoffKind]=useState<'internal'|'customer'>('internal'),[handoffReady,setHandoffReady]=useState(false);
 const active=useRef<AbortController>(),current=useRef({canReview,canSubmit,saving,report,job});current.current={canReview,canSubmit,saving,report,job};
 useEffect(()=>()=>active.current?.abort(),[]);
 async function read(signal:AbortSignal,owns:()=>boolean){
  const tenant=getActiveTenantId();if(!tenant||!owns())throw Error('Reopen the current organization and report.');
  const res=await fetch('/api/modules/snapproofos/reports/'+encodeURIComponent(String(report.id)),{signal,cache:'no-store',redirect:'error',credentials:'same-origin',headers:{'X-Tenant-Id':tenant}});
  const value=await res.json();if(signal.aborted||!owns()||getActiveTenantId()!==tenant||!res.ok||!res.headers.get('cache-control')?.includes('no-store')||!validReport(value.report,job.id,report.id))throw Error('The exact private report could not be verified.');
  return value.report;
 }
 function load(){if(active.current||saving||decisionIntent)return;const owns=bind(String(job.id));if(!owns())return;const c=new AbortController();active.current=c;setWorking(true);setError('');setMessage('');setSnapshot(undefined);setConfirmed(false);setHandoff('');setHandoffReady(false);setHandoffKind('internal');
  void (async()=>{try{
   const r=await read(c.signal,owns);if(!same(r,current.current.report)){if(uncertain){setMessage('Current saved status: '+r.status+' (revision '+r.version+'). No repeat action was sent. Refresh the report list.');return;}throw Error('The saved report changed. Refresh the job before reviewing it.');}
   if(r.content.schema!=='operatoros.snapproof.report.v2'||!object(r.content.job)||r.content.job.id!==job.id||sectionKeys.some(k=>!Array.isArray(r.content[k])||rows(r.content[k]).length!==(r.content[k] as unknown[]).length))throw Error('This saved report is not a complete supported field snapshot. Use the original review queue.');
   setSnapshot(r);setMessage(uncertain?'Current saved report checked. Check the original review history before preparing another decision.':'Private saved report snapshot loaded.');
  }catch(e){if(!c.signal.aborted&&owns())setError(e instanceof Error?e.message:'Private review unavailable.');}
  finally{if(active.current===c){active.current=undefined;if(!c.signal.aborted)setWorking(false);}}})();
 }
 const complete=!!snapshot&&sectionKeys.every(k=>rows(snapshot.content[k]).length<=200);
 const [submitChecked,setSubmitChecked]=useState(false),[submitIntent,setSubmitIntent]=useState<{expectedVersion:number;expectedContentHash:string;requestId:string}>();
 function submitSaved(){
  if(!snapshot||!complete||!canSubmit||saving||working||active.current||(!submitChecked&&!submitIntent)||!['draft','rejected'].includes(snapshot.status))return;
  const original=snapshot,command=submitIntent??{expectedVersion:original.version,expectedContentHash:original.contentHash,requestId:crypto.randomUUID()},owns=bind(String(job.id),true),c=new AbortController();if(!owns())return;
  active.current=c;setWorking(true);setError('');setMessage('');setSubmitIntent(command);
  void(async()=>{try{
   const fresh=await read(c.signal,owns),now=current.current;
   const prior= same(fresh,original)&&same(fresh,now.report),recovery=!!submitIntent&&fresh.version===original.version+1&&fresh.status==='in_review'&&fresh.contentHash===original.contentHash;
   if(!now.canSubmit||!prior&&!recovery)throw Error('The exact draft or review state changed. No new submission was sent. Refresh the original report list.');
   const receipt=await moduleShellApi.snapproofos.submitReport(original.id,command);
   if(!owns()||c.signal.aborted)return;
   if(receipt.id!==original.id||receipt.caseId!==original.caseId||receipt.version!==original.version+1||receipt.contentHash!==original.contentHash||receipt.status!=='in_review'||receipt.requestId!==command.requestId||!receipt.submissionReceiptId)throw Error('Exact submission receipt unconfirmed. Recover only this original request.');
   setSubmitIntent(undefined);setSubmitChecked(false);setSnapshot(undefined);setMessage('Exact report submitted for independent review; no report was approved or sent.');mutate(async()=>{});
  }catch(e){if(!c.signal.aborted&&owns())setError(e instanceof Error?e.message:'Submission unconfirmed. Recover only the original request.');}
  finally{if(active.current===c){active.current=undefined;if(!c.signal.aborted)setWorking(false);}}})();
 }
 const caseVersion=typeof job.version==='number'&&Number.isSafeInteger(job.version)&&job.version>0?job.version:0;
 function decisionValid(receipt:any,command:DecisionIntent){return typeof receipt?.id==='string'&&!!receipt.id&&receipt.requestId===command.requestId&&receipt.reportId===report.id&&receipt.caseId===job.id&&receipt.previousVersion===command.expectedVersion&&receipt.version===command.expectedVersion+1&&receipt.caseVersion===command.expectedCaseVersion&&receipt.contentHash===command.expectedContentHash&&hash(receipt.snapshotSha256)&&(snapshot?.content.fingerprintEncoding!=='canonical-json-v1'||receipt.snapshotSha256===command.expectedContentHash)&&receipt.status===(command.decision==='approve'?'approved':'rejected')&&typeof receipt.custodyEventId==='string'&&!!receipt.custodyEventId&&hash(receipt.custodyEventHash);}
 async function decisionCall(command:DecisionIntent,signal:AbortSignal,owns:()=>boolean,recheck:boolean){
  const tenant=getActiveTenantId();if(!tenant||!owns())throw Error('Current organization changed.');
  const response=await fetch('/api/modules/snapproofos/reports/'+encodeURIComponent(String(report.id))+(recheck?'/decision-receipts/'+encodeURIComponent(command.requestId):'/decision'),{signal,cache:'no-store',redirect:'error',credentials:'same-origin',method:recheck?'GET':'POST',headers:{'X-Tenant-Id':tenant,'Content-Type':'application/json'},...(recheck?{}:{body:JSON.stringify(command)})});
  const data=await response.json();if(signal.aborted||!owns()||getActiveTenantId()!==tenant||!response.headers.get('cache-control')?.includes('no-store'))throw Error('Exact original review response unconfirmed.');
  if(!response.ok)throw Object.assign(Error(data.error??'Original report review receipt unavailable.'),{definite:response.status===400||response.status===403||response.status===404||response.status===409});
  if(!decisionValid(data.decisionReceipt,command))throw Error('The exact original review receipt could not be verified.');return data.decisionReceipt.id as string;
 }
 function record(recheck=false){
  if(!canReview||saving||working||active.current||(!recheck&&!decisionIntent&&(!snapshot||!complete||!confirmed||!caseVersion||snapshot.status!=='in_review'||(decision==='approve'&&job.proofStatus!=='approved')||(decision==='reject'&&!reason.trim())))||recheck&&!decisionIntent)return;
  const original=snapshot,command=decisionIntent??{requestId:crypto.randomUUID(),expectedVersion:original!.version,expectedCaseVersion:caseVersion,expectedContentHash:original!.contentHash,decision,reason:reason.trim()},owns=bind(String(job.id),!recheck),c=new AbortController();if(!owns())return;active.current=c;setWorking(true);setError('');setMessage('');
  void(async()=>{try{
   if(!decisionIntent){const fresh=await read(c.signal,owns),now=current.current;if(!now.canReview||!original||!same(fresh,original)||!same(fresh,now.report)||now.job.version!==command.expectedCaseVersion||(command.decision==='approve'&&now.job.proofStatus!=='approved'))throw Error('The reviewed report or proof case changed. No decision was sent.');setDecisionIntent(command);setUncertain(true);}
   let id:string;
   try{id=await decisionCall(command,c.signal,owns,recheck);}catch(e){
    if(!recheck&&!decisionIntent&&(e as {definite?:boolean}).definite){setDecisionIntent(undefined);setUncertain(false);setConfirmed(false);throw e;}
    if(recheck)throw e;
    // A lost or malformed response is resolved only through the original receipt.
    id=await decisionCall(command,c.signal,owns,true);
   }
   if(!owns()||c.signal.aborted)return;setDecisionIntent(undefined);setUncertain(false);setConfirmed(false);setSnapshot(undefined);setMessage('Exact reviewed report decision confirmed. Custody receipt '+id+'. Nothing was shared.');onDecisionRecorded?.(id);mutate(async()=>{});
  }catch(e){if(!c.signal.aborted&&owns())setError(e instanceof Error?e.message:'The exact original review decision could not be confirmed.');}
  finally{if(active.current===c){active.current=undefined;if(!c.signal.aborted)setWorking(false);}}})();
 }
 const c=snapshot?.content,j=object(c?.job)?c.job:{},brand=object(c?.branding)?c.branding:{},customer=object(c?.customer)?c.customer:{},totals=object(c?.totals)?c.totals:{};
 function prepareHandoff(kind:'internal'|'customer'){
  if(!snapshot||!complete||uncertain||working||saving||(kind==='customer'&&snapshot.status!=='approved'))return;
  const ref=text(j.reference)||'the selected job';
  setHandoffKind(kind);setHandoffReady(false);
  setHandoff(kind==='internal'?[
   'INTERNAL HANDOFF DRAFT - NOT SENT','Job reference: '+ref,'Saved report: '+snapshot.title,
   'Revision: '+snapshot.version+' / '+snapshot.status.replaceAll('_',' '),'Stored fingerprint: '+snapshot.contentHash,
   '', 'Next action: [add the actual assigned task and owner]','Evidence or file to review: [select the exact record separately]',
   'Due date: [confirm with assignee]','Delivery status: not sent'
  ].join('\n'):[
   'Subject: Field report for '+ref,'','Hello,','','The approved field report "'+snapshot.title+'" is available for the referenced job.',
   'Please review the accompanying report once it has been attached or shared through our approved channel.',
   '', 'If you have any questions about the report, please contact our team.','','Thank you.'
  ].join('\n'));
 }
 function saveHandoff(){
  if(!snapshot||!complete||uncertain||working||saving||!handoffReady||!handoff.trim()||active.current)return;
  const original=snapshot,body=handoff,kind=handoffKind,owns=bind(String(job.id)),controller=new AbortController();
  if(!owns())return;active.current=controller;setWorking(true);setError('');setMessage('');
  void(async()=>{try{
   const fresh=await read(controller.signal,owns);
   if(!same(fresh,original)||!same(fresh,current.current.report)||(kind==='customer'&&fresh.status!=='approved'))throw Error('The saved report changed. Reload it before preparing delivery.');
   if(controller.signal.aborted||!owns())return;
   const blob=new Blob([body],{type:'text/plain;charset=utf-8'}),url=URL.createObjectURL(blob),link=document.createElement('a');
   try{link.href=url;link.download='snapproof-'+original.id+'-r'+original.version+'-'+kind+'-draft.txt';link.click();}
   finally{setTimeout(()=>URL.revokeObjectURL(url),1000);}
   setMessage('Local delivery draft prepared. No message, attachment or report was sent.');setHandoffReady(false);
  }catch(e){if(!controller.signal.aborted&&owns())setError(e instanceof Error?e.message:'Unable to prepare the exact report delivery draft.');}
  finally{if(active.current===controller){active.current=undefined;if(!controller.signal.aborted)setWorking(false);}}})();
 }

 return <section aria-label="Private saved report review" style={{...cardStyle,...stack,padding:space.sm,marginTop:space.sm}}>
  <strong>Review saved field report</strong><p>Inspect the stored snapshot, not today's editable job. This is a private review aid, not an exported PDF or a customer share.</p>
  <button type="button" style={buttonStyles.secondary} disabled={working||saving||!!submitIntent||!!decisionIntent} onClick={()=>{setSubmitChecked(false);load();}}>{uncertain?'Recheck current saved report':'Load exact saved report preview'}</button>
  {error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
  {decisionIntent&&<section aria-label="Original report decision awaiting confirmation" style={{...stack,border:'1px solid currentColor',padding:space.sm}}><p>Original decision: {decisionIntent.decision} / report v{decisionIntent.expectedVersion} / proof case v{decisionIntent.expectedCaseVersion}. No different decision is enabled.</p><button type="button" style={buttonStyles.secondary} disabled={working||saving} onClick={()=>record(true)}>Read original decision receipt without writing</button><button type="button" style={buttonStyles.secondary} disabled={working||saving} onClick={()=>record()}>Retry exact original decision request</button></section>}
  {snapshot&&c&&<>
   <div style={{...stack,padding:space.md,borderTop:'3px solid #dc2626',background:'var(--panel-bg,#17191d)'}}>
    <small>PRIVATE FIELD SNAPSHOT / REVISION {snapshot.version}</small><strong>{text(brand.companyName)||'Organization branding not recorded'}</strong>
    <h4 style={{margin:0}}>{snapshot.title}</h4><p>{text(j.reference)} / {text(j.title)}<br/>{text(customer.name)}<br/>{text(j.description)}</p>
    <p>Saved {text(c.generatedAt)} / {snapshot.status.replaceAll('_',' ')}<br/><small>Stored fingerprint: <code>{snapshot.contentHash}</code></small></p>
    <SnapshotRows title="Findings" items={rows(c.findings)} fields={{title:'Finding',issue:'Issue',cause:'Cause',resolution:'Resolution',description:'Description',recommendation:'Recommendation',category:'Category',severity:'Severity',status:'Status'}}/>
    <SnapshotRows title="Customer-visible notes" items={rows(c.notes)} fields={{body:'Note',createdAt:'Recorded'}}/>
    <SnapshotRows title="Evidence records (metadata only)" items={rows(c.evidence)} fields={{title:'Evidence',evidenceType:'Type',caption:'Caption',description:'Description',status:'Status',attachmentSha256:'Recorded file fingerprint'}}/>
    <SnapshotRows title="Parts" items={rows(c.parts)} fields={{name:'Part',partNumber:'Part number',quantity:'Quantity',notes:'Note'}}/>
    <SnapshotRows title="Labor" items={rows(c.labor)} fields={{description:'Work',hours:'Hours',workDate:'Date'}}/>
    <div style={stack}><strong>Stored customer totals (USD)</strong><span>Parts {cash(totals.partsPriceCents)} / Labor {cash(totals.laborCents)} / Total {cash(totals.totalCents)}</span><small>Recorded totals only; no new billing action.</small></div>
   </div>
   {complete&&!uncertain&&<div style={{...stack,padding:space.md,border:'1px solid currentColor',borderRadius:8}} aria-label="Private delivery draft" role="region">
    <strong>Prepare the handoff</strong><p>Build an editable local note tied to this exact saved revision. No recipient is selected and no mail, external link, report, or attachment is sent.</p>
    <div style={{display:'flex',flexWrap:'wrap',gap:8}}>
     <button type="button" style={buttonStyles.secondary} disabled={working||saving} onClick={()=>prepareHandoff('internal')}>Prepare internal handoff note</button>
     {snapshot.status==='approved'&&<button type="button" style={buttonStyles.secondary} disabled={working||saving} onClick={()=>prepareHandoff('customer')}>Prepare customer cover note</button>}
    </div>
    {snapshot.status!=='approved'&&<small>Customer cover note is available only after report approval.</small>}
    {handoff&&<>
     <label>{handoffKind==='internal'?'Internal handoff draft':'Customer cover draft'}<textarea rows={11} maxLength={8000} value={handoff} disabled={working||saving} style={{display:'block',width:'100%',boxSizing:'border-box',color:'inherit',background:'transparent',resize:'vertical'}} onChange={e=>{setHandoff(e.target.value);setHandoffReady(false);}}/></label>
     <label><input type="checkbox" checked={handoffReady} disabled={working||saving} onChange={e=>setHandoffReady(e.target.checked)}/> I checked this draft and will verify any recipient and accompanying file separately.</label>
     <button type="button" style={buttonStyles.primary} disabled={!handoffReady||!handoff.trim()||working||saving} onClick={saveHandoff}>Download private text draft</button>
     <button type="button" style={buttonStyles.secondary} disabled={working||saving} onClick={()=>{setHandoff('');setHandoffReady(false);}}>Discard local draft</button>
    </>}
   </div>}
   {canSubmit&&complete&&['draft','rejected'].includes(snapshot.status)&&<section aria-label="Submit exact saved report" style={{...stack,padding:space.md,border:'1px solid currentColor',borderRadius:8}}>
    <strong>Send this exact frozen report to internal review</strong><p>Revision {snapshot.version} / {snapshot.contentHash}. Submission records this saved content; it does not approve the proof or send a customer message.</p>
    <label><input type="checkbox" checked={submitChecked} disabled={working||saving||!!submitIntent} onChange={e=>setSubmitChecked(e.target.checked)}/> I checked this exact saved report for independent review.</label>
    <button type="button" style={buttonStyles.primary} disabled={working||saving||!submitChecked&&!submitIntent} onClick={submitSaved}>{submitIntent?'Recover original report submission':'Submit for review'}</button>
    {submitIntent&&<><small>Keep this original command; no different revision or automatic repeat is sent.</small><button type="button" style={buttonStyles.secondary} disabled={working||saving} onClick={()=>mutate(async()=>{})}>Check current report list without submitting</button></>}
   </section>}
   {canReview&&snapshot.status==='in_review'&&!uncertain&&<>
    <label>Internal decision<select value={decision} disabled={saving||working} onChange={e=>{setDecision(e.target.value as Decision);setConfirmed(false);}}><option value="reject">Return for changes</option><option value="approve" disabled={job.proofStatus!=='approved'}>Approve exact report</option></select></label>
    {!caseVersion&&<p>Current proof case revision unavailable; reload the original job before reviewing.</p>}{job.proofStatus!=='approved'&&<p>Approval requires the existing approved proof case; return for changes is still available.</p>}
    <label>Review decision note<textarea style={{width:'100%',boxSizing:'border-box',color:'inherit',background:'transparent'}} maxLength={2000} value={reason} disabled={working||saving} onChange={e=>{setReason(e.target.value);setConfirmed(false);}}/></label>
    <label><input type="checkbox" checked={confirmed} disabled={saving||working||!complete} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed this exact saved report revision and checked the native evidence separately.</label>
    <button type="button" style={buttonStyles.primary} disabled={working||saving||!complete||!confirmed||!caseVersion||(decision==='reject'&&!reason.trim())||(decision==='approve'&&job.proofStatus!=='approved')} onClick={()=>record()}>Record exact report review decision</button>
   </>}
  </>}
 </section>;
}