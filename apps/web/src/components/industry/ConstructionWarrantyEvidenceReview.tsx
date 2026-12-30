'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {ConstructionWarrantySameAsset} from './ConstructionWarrantySameAsset';
import {matchesWarrantyComparison} from './construction-warranty-compare-receipt';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Asset={id:string;assetTag:string;name:string;edition:number};
type Installation={id:string;title:string;reference:string;entrySha256:string};
type Compared={sha256:string;projectId:string;claim:{id:string;version:number;reported:string|null};
  asset:Asset&{startsOn:string;endsOn:string;writtenReference:string};installation:{entryId:string;packetVersion:number;reference:string;title:string};
  dateFinding:string;legalCoverageDetermined:false};
type Review={id:string;recordedAt:string;decision:'ready_for_manual_review'|'needs_follow_up';reason:string;snapshot:Compared};
type Report={claim:{id:string;version:number;reported:string};assets:Asset[];installEntries:Installation[];
  comparison:Compared|null;current:Review|null;history:Review[]};
const stages={ready_for_manual_review:'Evidence prepared for separate manual review',needs_follow_up:'Evidence needs follow-up'};
const dates:Record<string,string>={within_recorded_dates:'Reported date is between the recorded term dates. Eligibility is not determined.',
  before_recorded_start:'Reported date is before the stated start. Evidence requires follow-up; eligibility is withheld.',
  after_recorded_end:'Reported date is after the stated end. Evidence requires follow-up; eligibility is withheld.',
  invalid_reported_date:'Reported date could not be verified. Eligibility is withheld.'};
const formStyle={display:'grid',gap:space.sm,maxWidth:'36rem'};
function choose(form:FormData,key:string){return String(form.get(key)??'').trim();}
function WrittenCoverageWorksheet({comparison,disabled,hasReason,onCompose}:{comparison:Compared;disabled:boolean;hasReason:boolean;onCompose:(reason:string)=>void}){
 const [term,setTerm]=useState(''),[observation,setObservation]=useState(''),[gap,setGap]=useState('');
 const composed=['Written term / exclusion: '+term.trim(),'Actual callback observation: '+observation.trim(),...(gap.trim()?['Follow-up / evidence gap: '+gap.trim()]:[])].join('\n');
 const field={width:'100%',minHeight:58,boxSizing:'border-box' as const};
 return <details style={{...cardStyle,padding:space.sm,minWidth:0}}>
  <summary>Document a human warranty evidence assessment</summary>
  <div role="region" aria-label="Written warranty evidence assessment" style={{display:'grid',gap:space.sm,minWidth:0}}>
   <p>Record the actual written provision or missing terms, what was observed about the defect, and the remaining decision or evidence needed. A date comparison is not a legal coverage decision.</p>
   <small>Current written reference: {comparison.asset.writtenReference} / installation: {comparison.installation.reference} / exact asset edition {comparison.asset.edition}.</small>
   <label>Actual written term or exclusion reference<textarea value={term} disabled={disabled} maxLength={185} style={field} onChange={e=>setTerm(e.target.value)} placeholder="Document identifier or relevant condition actually reviewed."/></label>
   {!term.trim()&&<button type="button" style={buttonStyles.secondary} disabled={disabled} onClick={()=>setTerm('Written provision not available for review')}>Written provision unavailable</button>}
   <label>Actual defect or condition observed<textarea value={observation} disabled={disabled} maxLength={240} style={field} onChange={e=>setObservation(e.target.value)} placeholder="Observed facts only; do not infer eligibility."/></label>
   <label>Remaining evidence or human follow-up<textarea value={gap} disabled={disabled} maxLength={220} style={field} onChange={e=>setGap(e.target.value)} placeholder="Actual missing document, question or next reviewer."/></label>
   <button type="button" style={buttonStyles.primary} disabled={disabled||hasReason||!term.trim()||!observation.trim()||composed.length>750} onClick={()=>onCompose(composed)}>Build editable assessment reason</button>
   {hasReason&&<small>The current reason is already populated. Edit or clear it below before composing another assessment.</small>}
  </div>
 </details>;
}

export function ConstructionWarrantyEvidenceReview({tenantId,projectId,claimId,claimVersion,canWrite}:{
  tenantId:string;projectId:string;claimId:string;claimVersion:number;canWrite:boolean;
}){
  const [opened,setOpened]=useState(false),[report,setReport]=useState<Report>(),[assetId,setAssetId]=useState(''),[entryId,setEntryId]=useState('');
  const [seq,setSeq]=useState(0),[working,setWorking]=useState(false),[problem,setProblem]=useState(''),[message,setMessage]=useState('');
  const busy=useRef(false),pending=useRef<{key:string;id:string}>();
  const [reasonDraft,setReasonDraft]=useState<{scope:string;text:string}>();
  const root='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/warranty/'+encodeURIComponent(claimId)+'/evidence-review';
  async function request<T>(suffix:string,init:RequestInit={}):Promise<T>{
    const current=()=>{if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen the callback.');};
    current();const response=await fetch(root+suffix,{...init,cache:'no-store',credentials:'include',
      headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'}});
    const data=await response.json();current();
    if(!response.ok)throw new Error(typeof data.error==='string'?data.error:'The evidence review could not be confirmed.');
    return data as T;
  }
  useEffect(()=>{
    if(!opened)return;
    const c=new AbortController(),q=new URLSearchParams();
    if(assetId)q.set('assetId',assetId);
    if(assetId&&entryId)q.set('entryId',entryId);
    setProblem('');setReport(prior=>prior?{...prior,comparison:null,current:null}:undefined);
    void request<Report>(q.size?'?'+q.toString():'',{signal:c.signal}).then(value=>{if(!c.signal.aborted)setReport(value);})
      .catch(e=>{if(!c.signal.aborted)setProblem(e instanceof Error?e.message:'The evidence review could not load.');});
    return ()=>c.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[root,tenantId,opened,assetId,entryId,seq,claimVersion]);
  function changeAsset(id:string){setReport(r=>r?{...r,comparison:null,installEntries:[]}:undefined);setAssetId(id);setEntryId('');}
  function changeEntry(id:string){setReport(r=>r?{...r,comparison:null}:undefined);setEntryId(id);}
  async function save(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(!canWrite||busy.current||!report?.comparison)return;
    const f=new FormData(e.currentTarget),source=report.comparison;
    const input={assetId,entryId,expectedSourceSha256:source.sha256,previousReviewId:report.history[0]?.id??null,
      decision:choose(f,'decision'),reason:choose(f,'reason'),confirmed:f.has('confirmed')};
    const key=JSON.stringify(input);if(pending.current?.key!==key)pending.current={key,id:crypto.randomUUID()};
    busy.current=true;setWorking(true);setProblem('');setMessage('');
    try{
      const result=await request<{review?:Review&{projectId:string;claimId:string;sourceSha256:string;
        previousReviewId:string|null;legalCoverageDetermined:false}}>('',{method:'POST',body:JSON.stringify({...input,requestId:pending.current.id})});
      const receipt=result?.review,basis=receipt?.snapshot;
      if(!receipt||typeof receipt.id!=='string'||!receipt.id||receipt.projectId!==projectId||
        receipt.claimId!==claimId||receipt.sourceSha256!==source.sha256||receipt.previousReviewId!==input.previousReviewId||
        receipt.decision!==input.decision||receipt.reason!==input.reason||receipt.legalCoverageDetermined!==false||
        !matchesWarrantyComparison(basis,source)||basis?.projectId!==projectId||
        basis.claim?.id!==claimId||basis.claim.version!==claimVersion||basis.asset?.id!==assetId||
        basis.installation?.entryId!==entryId){
        throw new Error('The exact warranty review receipt could not be verified. Retry the same review without changing its details.');
      }
      pending.current=undefined;setReasonDraft(undefined);setMessage('Internal evidence review saved. Coverage, dispatch and payments are unchanged.');setSeq(n=>n+1);
    }catch(e){setProblem(e instanceof Error?e.message:'Reload the exact records or retry the same review.');}
    finally{busy.current=false;setWorking(false);}
  }
  return <details style={{...cardStyle,padding:space.sm,overflowWrap:'anywhere'}} onToggle={e=>setOpened(e.currentTarget.open)}>
    <summary>Review warranty evidence for this callback</summary>
    <p>Match this callback to a current equipment edition and an exact referenced signed turnover entry. This is not a legal coverage or service dispatch decision.</p>
    <button type="button" style={buttonStyles.secondary} disabled={working} onClick={()=>{changeAsset('');setSeq(n=>n+1);}}>Reload claim evidence</button>
    {problem&&<p role="alert">{problem}</p>}{message&&<p role="status">{message}</p>}
    {opened&&!report&&!problem&&<p>Checking current job evidence…</p>}
    {report&&<>
      <p>Recorded callback report date: {report.claim.reported||'Not verified'} · Claim version {report.claim.version}.</p>
      {report.current?<p>{stages[report.current.decision]}. No eligibility determination.</p>
        :report.history.length>0?<p>Earlier review is historical. Recheck the current claim and asset sources.</p>:<p>No current evidence review. Eligibility is not determined.</p>}
      {report.current&&report.claim.version===claimVersion&&<ConstructionWarrantySameAsset
        key={JSON.stringify([tenantId,projectId,claimId,claimVersion,report.current.id])} tenantId={tenantId} projectId={projectId}
        claimId={claimId} claimVersion={claimVersion} reviewId={report.current.id} canWrite={canWrite}/>}
      {!report.assets.length?<p>Record an exact equipment warranty edition from an attested turnover packet first.</p>:
        <label>Current equipment edition <select value={assetId} disabled={working} onChange={e=>changeAsset(e.target.value)}>
          <option value="">Choose equipment</option>{report.assets.map(a=><option key={a.id} value={a.id}>{a.assetTag} · {a.name} · Edition {a.edition}</option>)}
        </select></label>}
      {assetId&&report.installEntries.length>0&&<label>Referenced turnover entry <select value={entryId} disabled={working} onChange={e=>changeEntry(e.target.value)}>
        <option value="">Choose the actual install record reference</option>{report.installEntries.map(x=><option key={x.id} value={x.id}>{x.title} · {x.reference}</option>)}
      </select></label>}
      {report.comparison&&<section aria-label="Exact claim evidence">
        <p>Stated dates: {report.comparison.asset.startsOn} to {report.comparison.asset.endsOn} · Written warranty reference {report.comparison.asset.writtenReference}.</p>
        <p>Attested turnover v{report.comparison.installation.packetVersion} · {report.comparison.installation.title} · {report.comparison.installation.reference}.</p>
        <p>{dates[report.comparison.dateFinding]}</p>
        {canWrite&&<form key={report.comparison.sha256} style={formStyle} onSubmit={e=>void save(e)}>
          <label>Internal evidence decision <select name="decision" required defaultValue=""><option value="">Choose decision</option>
            {report.comparison.dateFinding==='within_recorded_dates'&&<option value="ready_for_manual_review">Prepare evidence for separate manual review</option>}
            <option value="needs_follow_up">Record evidence follow-up needed</option>
          </select></label>
          <WrittenCoverageWorksheet key={report.comparison.sha256} comparison={report.comparison} disabled={working} hasReason={reasonDraft?.scope===report.comparison.sha256&&!!reasonDraft?.text.trim()} onCompose={text=>setReasonDraft({scope:report.comparison!.sha256,text})}/>
          <label>Internal review reason <textarea name="reason" required minLength={6} maxLength={750} disabled={working} value={reasonDraft?.scope===report.comparison.sha256?reasonDraft?.text??'':''} onChange={e=>setReasonDraft({scope:report.comparison!.sha256,text:e.target.value})}/></label>
          <label><input name="confirmed" type="checkbox" required/> I checked that the selected turnover entry applies to this equipment and callback.</label>
          <button style={buttonStyles.primary} disabled={working}>Save exact evidence review</button>
        </form>}
      </section>}
      {!!report.history.length&&<details><summary>Saved warranty evidence reviews</summary><ol>{report.history.map(r=><li key={r.id}>
        {r.recordedAt} · {r.id===report.current?.id?'Current internal evidence':'Historical'} · {stages[r.decision]} · {r.reason}
        <p>{r.snapshot.asset.assetTag} · Equipment edition {r.snapshot.asset.edition} · {r.snapshot.installation.reference} · Claim v{r.snapshot.claim.version}</p>
      </li>)}</ol></details>}
    </>}
  </details>;
}
