'use client';
import {ConstructionAssignedFieldWalk} from './ConstructionAssignedFieldWalk';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {ConstructionReturnedPreparation} from './ConstructionReturnedPreparation';
import {buttonStyles,space} from '@/lib/design-tokens';
type Requirement={label:string;category:string};
type CaptureFields={title:string;observed:string;reference:string;observation:string};
const blankCapture=():CaptureFields=>({title:'',observed:'',reference:'',observation:''});
type Template={id:string;version:number;title:string;trade:string;requirements:Requirement[];sha256:string};
type Evidence={id:string;version:number;title:string;category:string;reference:string;observed:string;creator:string};
type Head={inspectionId:string;inspectionVersion:number;title:string;status:string;scheduledDate:string;permitId:string;permitVersion:number;projectId:string;canPrepare:boolean;reason:string};
type Plan={id:string;requestId:string;sha256:string;recordedAt:string;facts:{projectId:string;inspectionId:string;head:Head;template:Template;previousPlanId:string|null;recordedBy:string}};
type Prep={id:string;requestId:string;sha256:string;recordedAt:string;facts:{projectId:string;inspectionId:string;planId:string;planSha256:string;evidence:{requirementIndex:number;label:string;category:string;source:Evidence}[];note:string;recordedBy:string}};
type Decision={id:string;requestId:string;sha256:string;recordedAt:string;facts:{projectId:string;inspectionId:string;planId:string;planSha256:string;preparationId:string;preparationSha256:string;decision:'accept'|'return';note:string;recordedBy:string}};
type Report={head:Head;templates:Template[];evidence:Evidence[];plans:Plan[];preparations:Prep[];decisions:Decision[];current:{plan:Plan|null;preparation:Prep|null;decision:Decision|null;current:boolean;canPrepare:boolean;canReview:boolean}};
const kinds=['photo_reference','report_reference','correction','field_note'];const labels:Record<string,string>={photo_reference:'Photo reference',report_reference:'Report reference',correction:'Correction reference',field_note:'Field note with reference'};
const validHash=(s:unknown)=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
export function ConstructionPreinspectionPlan({tenantId,projectId,inspectionId,canWrite,nativeRevision}:{tenantId:string;projectId:string;inspectionId:string;canWrite:boolean;nativeRevision:string}){
 const [open,setOpen]=useState(false),[report,setReport]=useState<Report>(),[selected,setSelected]=useState(''),[title,setTitle]=useState(''),[trade,setTrade]=useState(''),[requirements,setRequirements]=useState<Requirement[]>([{label:'',category:'report_reference'}]),[revise,setRevise]=useState(false);
 const [sources,setSources]=useState<Record<number,string>>({}),[prepNote,setPrepNote]=useState(''),[decision,setDecision]=useState<'accept'|'return'>('accept'),[decisionNote,setDecisionNote]=useState(''),[confirmed,setConfirmed]=useState(false),[working,setWorking]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [captureIndex,setCaptureIndex]=useState<number|null>(null),[captured,setCaptured]=useState({title:'',observed:'',reference:'',observation:''}),[captureConfirmed,setCaptureConfirmed]=useState(false);
 const [groupOpen,setGroupOpen]=useState(false),[groupDraft,setGroupDraft]=useState<Record<number,CaptureFields>>({}),[groupConfirmed,setGroupConfirmed]=useState(false);
 const flight=useRef<AbortController>(),busy=useRef(false),request=useRef<{key:string;id:string}>();
 const path='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/inspections/'+encodeURIComponent(inspectionId)+'/preinspection-plan';
 const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const},input={display:'block',width:'100%',minWidth:0,maxWidth:'100%',boxSizing:'border-box' as const};
 const template=report?.templates.find(t=>t.id+':'+t.version===selected),current=report?.current,plan=current?.plan,prep=current?.preparation;
 function remember(key:string){if(request.current?.key!==key)request.current={key,id:crypto.randomUUID()};return request.current.id;}
 async function api(suffix='',init:RequestInit={}){if(getActiveTenantId()!==tenantId)throw Error('Organization changed. Reopen inspection.');const r=await fetch(path+suffix,{...init,credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId}});const data=await r.json();if(getActiveTenantId()!==tenantId)throw Error('Organization changed. Reopen inspection.');if(!r.ok)throw Error(typeof data.error==='string'?data.error:'Could not verify preparation.');return data;}
 async function read(signal:AbortSignal){const data=await api('',{signal}) as Report;if(data.head?.projectId!==projectId||data.head.inspectionId!==inspectionId||!Array.isArray(data.templates)||!Array.isArray(data.evidence)||!Array.isArray(data.plans)||!Array.isArray(data.preparations)||!Array.isArray(data.decisions)||!data.current)throw Error('Current inspection preparation could not be verified.');return data;}
 async function run(action:(signal:AbortSignal)=>Promise<void>){if(busy.current)return;const c=new AbortController();flight.current=c;busy.current=true;setWorking(true);setError('');setNotice('');try{await action(c.signal);}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Could not confirm exact preparation.');}finally{if(flight.current===c){flight.current=undefined;busy.current=false;setWorking(false);}}}
 function load(){void run(async signal=>{const r=await read(signal);if(!signal.aborted){setReport(r);setSources({});setConfirmed(false);setCaptureIndex(null);setCaptureConfirmed(false);setGroupOpen(false);setGroupDraft({});setGroupConfirmed(false);}});}
 useEffect(()=>{if(!open)return;load();return()=>{flight.current?.abort();flight.current=undefined;busy.current=false;}; // eslint-disable-next-line react-hooks/exhaustive-deps
 },[open,path,tenantId,nativeRevision]);
 function templateSave(){const c={templateId:revise?template?.id??null:null,expectedVersion:revise?template?.version??0:0,title:title.trim(),trade:trade.trim(),requirements:requirements.map(r=>({...r,label:r.label.trim()}))};if(!canWrite||!c.title||!c.trade||c.requirements.some(r=>!r.label))return;const id=remember(JSON.stringify(c));void run(async signal=>{const result=await api('/templates',{signal,method:'POST',body:JSON.stringify({...c,requestId:id})});const t=result.template as Template;if(!t||!validHash(t.sha256)||t.version!==c.expectedVersion+1||t.title!==c.title||t.trade!==c.trade||JSON.stringify(t.requirements)!==JSON.stringify(c.requirements))throw Error('Template save was not confirmed. Retry exact request.');const fresh=await read(signal);if(!signal.aborted){setReport(fresh);setSelected(t.id+':'+t.version);setRevise(false);setTitle('');setTrade('');setRequirements([{label:'',category:'report_reference'}]);request.current=undefined;setNotice('Trade-specific template edition saved.');}});}
 const exact=(r:Plan|Prep|Decision,id:string)=>r&&r.requestId===id&&validHash(r.sha256)&&r.facts.projectId===projectId&&r.facts.inspectionId===inspectionId;
 function savePlan(){if(!template||!report?.head.canPrepare||!canWrite)return;const c={templateId:template.id,templateVersion:template.version,templateSha256:template.sha256,expectedInspectionVersion:report.head.inspectionVersion,expectedPermitVersion:report.head.permitVersion,previousPlanId:plan?.id??null};const id=remember(JSON.stringify(c));void run(async signal=>{let result:Plan|undefined;try{const data=await api('',{signal,method:'POST',body:JSON.stringify({...c,requestId:id})});result=data.plan;}catch{/* Check retained exact request once. */}
 const fresh=await read(signal);if(signal.aborted)return;const r=fresh.plans.find(p=>exact(p,id)&&p.facts.template.sha256===c.templateSha256&&p.facts.head.inspectionVersion===c.expectedInspectionVersion&&p.facts.head.permitVersion===c.expectedPermitVersion&&p.facts.previousPlanId===c.previousPlanId);if(!r||(result&&result.id!==r.id))throw Error('Exact plan not confirmed. Retry the saved request or reload.');setReport(fresh);setSources({});setPrepNote('');setGroupOpen(false);setGroupDraft({});setGroupConfirmed(false);request.current=undefined;setNotice('Exact scheduled-inspection plan retained.');});}
 const chosen=plan?.facts.template.requirements.map((r,i)=>report?.evidence.find(e=>e.id===sources[i]&&e.category===r.category))??[];
 const canSubmit=!!plan&&!!current?.canPrepare&&chosen.length>0&&chosen.every(Boolean)&&new Set(chosen.map(x=>x?.id)).size===chosen.length&&prepNote.trim().length>=6;
 function prepare(){if(!plan||!canSubmit||!canWrite)return;const c={planId:plan.id,planSha256:plan.sha256,evidence:chosen.map((e,i)=>({requirementIndex:i,evidenceId:e!.id,evidenceVersion:e!.version})),note:prepNote.trim()};const id=remember(JSON.stringify(c));void run(async signal=>{let result:Prep|undefined;try{const data=await api('/prepare',{signal,method:'POST',body:JSON.stringify({...c,requestId:id})});result=data.preparation;}catch{/* Read exact retained preparation. */}
 const fresh=await read(signal);if(signal.aborted)return;const r=fresh.preparations.find(p=>exact(p,id)&&p.facts.planId===c.planId&&p.facts.planSha256===c.planSha256&&p.facts.note===c.note&&p.facts.evidence.length===c.evidence.length&&c.evidence.every(e=>p.facts.evidence.some(x=>x.requirementIndex===e.requirementIndex&&x.source.id===e.evidenceId&&x.source.version===e.evidenceVersion)));if(!r||(result&&result.id!==r.id))throw Error('Preparation not confirmed. Retry the exact saved request or reload.');setReport(fresh);setPrepNote('');request.current=undefined;setNotice('Exact preparation retained for independent manager review.');});}
 const captureReady=!!plan&&!!current?.canPrepare&&captureIndex!==null&&chosen.every((e,i)=>i===captureIndex||!!e)&&
  new Set(chosen.filter((_,i)=>i!==captureIndex).map(e=>e?.id)).size===chosen.length-1&&prepNote.trim().length>=6&&captureConfirmed&&Object.values(captured).every(v=>v.trim().length>0);
 function capturePrepare(){if(!plan||!canWrite||!captureReady||captureIndex===null)return;
  const c={planId:plan.id,planSha256:plan.sha256,evidence:chosen.flatMap((e,i)=>i===captureIndex?[]:[{requirementIndex:i,evidenceId:e!.id,evidenceVersion:e!.version}]),
   capture:{requirementIndex:captureIndex,title:captured.title.trim(),observed:captured.observed,reference:captured.reference.trim(),observation:captured.observation.trim()},note:prepNote.trim(),confirmedActualReference:true as const};
  const id=remember(JSON.stringify(c));void run(async signal=>{
   let result:Prep|undefined;try{result=(await api('/capture-and-prepare',{signal,method:'POST',body:JSON.stringify({...c,requestId:id})})).preparation;}catch{/* Read the exact committed capture and preparation. */}
   const fresh=await read(signal);if(signal.aborted)return;
   const r=fresh.preparations.find(p=>exact(p,id)&&p.facts.planId===c.planId&&p.facts.planSha256===c.planSha256&&p.facts.note===c.note&&p.facts.evidence.length===c.evidence.length+1&&
    c.evidence.every(e=>p.facts.evidence.some(x=>x.requirementIndex===e.requirementIndex&&x.source.id===e.evidenceId&&x.source.version===e.evidenceVersion))&&
    p.facts.evidence.some(x=>x.requirementIndex===c.capture.requirementIndex&&x.source.title===c.capture.title&&x.source.observed===c.capture.observed&&x.source.reference===c.capture.reference));
   if(!r||(result&&r.id!==result.id))throw Error('The actual reference and preparation could not be confirmed. Retry the exact saved request or reload.');
   setReport(fresh);setCaptureIndex(null);setCaptureConfirmed(false);setCaptured({title:'',observed:'',reference:'',observation:''});setPrepNote('');request.current=undefined;setNotice('Actual native field reference recorded and exact preparation submitted for independent review.');
  });
 }
 const captureIndexes=Object.keys(groupDraft).map(Number).sort((a,b)=>a-b);
 const groupReady=!!plan&&!!current?.canPrepare&&captureIndexes.length>=2&&captureIndexes.every(i=>chosen[i]===undefined&&Object.values(groupDraft[i]).every(v=>v.trim()))&&
  chosen.every((e,i)=>captureIndexes.includes(i)||!!e)&&new Set(chosen.filter((_,i)=>!captureIndexes.includes(i)).map(e=>e?.id)).size===chosen.length-captureIndexes.length&&
  new Set(captureIndexes.map(i=>groupDraft[i].reference.trim().toLowerCase())).size===captureIndexes.length&&prepNote.trim().length>=6&&groupConfirmed;
 function changeCapture(i:number,key:keyof CaptureFields,value:string){setGroupDraft(old=>({...old,[i]:{...old[i],[key]:value}}));setGroupConfirmed(false);}
 function toggleCapture(i:number,checked:boolean){
  setGroupDraft(old=>{const next={...old};if(checked)next[i]=blankCapture();else delete next[i];return next;});
  if(checked)setSources(old=>{const next={...old};delete next[i];return next;});setGroupConfirmed(false);
 }
 function captureGroup(){
  if(!plan||!canWrite||!groupReady)return;
  const c={planId:plan.id,planSha256:plan.sha256,evidence:chosen.flatMap((e,i)=>captureIndexes.includes(i)?[]:[{requirementIndex:i,evidenceId:e!.id,evidenceVersion:e!.version}]),
   captures:captureIndexes.map(i=>({requirementIndex:i,title:groupDraft[i].title.trim(),observed:groupDraft[i].observed,reference:groupDraft[i].reference.trim(),observation:groupDraft[i].observation.trim()})),
   note:prepNote.trim(),confirmedActualReferences:true as const};
  const id=remember(JSON.stringify(c));void run(async signal=>{
   let result:Prep|undefined;
   try{result=(await api('/capture-group-and-prepare',{signal,method:'POST',body:JSON.stringify({...c,requestId:id})})).preparation;}catch{/* Read the exact original saved preparation. */}
   const fresh=await read(signal);if(signal.aborted)return;
   const r=fresh.preparations.find(p=>exact(p,id)&&p.facts.planId===c.planId&&p.facts.planSha256===c.planSha256&&p.facts.note===c.note&&p.facts.evidence.length===c.evidence.length+c.captures.length&&
    c.evidence.every(e=>p.facts.evidence.some(x=>x.requirementIndex===e.requirementIndex&&x.source.id===e.evidenceId&&x.source.version===e.evidenceVersion))&&
    c.captures.every(e=>p.facts.evidence.some(x=>x.requirementIndex===e.requirementIndex&&x.source.title===e.title&&x.source.observed===e.observed&&x.source.reference===e.reference)));
   if(!r||(result&&r.id!==result.id))throw Error('Exact captured references and preparation not confirmed. Retry the unchanged request or reload.');
   setReport(fresh);setGroupOpen(false);setGroupDraft({});setGroupConfirmed(false);setPrepNote('');request.current=undefined;
   setNotice('Actual native field references recorded together and exact preparation submitted for independent review.');
  });
 }
 function decide(){if(!plan||!prep||!current?.canReview||!confirmed||!canWrite||decisionNote.trim().length<6)return;const c={planId:plan.id,preparationId:prep.id,preparationSha256:prep.sha256,decision,note:decisionNote.trim()};const id=remember(JSON.stringify(c));void run(async signal=>{let result:Decision|undefined;try{const data=await api('/decision',{signal,method:'POST',body:JSON.stringify({...c,requestId:id})});result=data.decision;}catch{/* Check exact retained review. */}
 const fresh=await read(signal);if(signal.aborted)return;const r=fresh.decisions.find(d=>exact(d,id)&&d.facts.planId===c.planId&&d.facts.preparationId===c.preparationId&&d.facts.preparationSha256===c.preparationSha256&&d.facts.decision===c.decision&&d.facts.note===c.note);if(!r||(result&&result.id!==r.id))throw Error('Independent review not confirmed. Retry exact request or reload.');setReport(fresh);setDecisionNote('');setConfirmed(false);request.current=undefined;setNotice(c.decision==='accept'?'Independent internal readiness accepted. No official result changed.':'Preparation returned. Create a reviewed successor with corrected evidence.');});}
 return <section aria-label="Scheduled inspection preparation" style={{display:'grid',gridTemplateColumns:'minmax(0,1fr)',gap:space.sm,minWidth:0,overflowWrap:'anywhere'}}>
 <button type="button" style={button} disabled={working} aria-expanded={open} onClick={()=>{setOpen(v=>!v);if(open){setReport(undefined);setWorking(false);}}}>{open?'Close scheduled preparation':'Prepare scheduled site inspection'}</button>
 {open&&<><p>Use a trade-specific internal checklist, exact evidence references, and independent manager review before a scheduled visit. No booking, authority result, original file verification or legal acceptance is inferred.</p>{working&&<p role="status">Checking exact inspection preparation.</p>}{notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}
 <button type="button" style={button} disabled={working} onClick={load}>Reload scheduled preparation</button>
 {report&&<><p>{report.head.title} · {report.head.scheduledDate} · {report.head.reason}</p>
 <label>Trade readiness template edition<select style={input} value={selected} disabled={working} onChange={e=>{setSelected(e.target.value);setRevise(false);}}><option value="">Select trade template</option>{report.templates.map(t=><option key={t.id+':'+t.version} value={t.id+':'+t.version}>{t.trade} · {t.title} · V{t.version}</option>)}</select></label>
 {template&&<ul>{template.requirements.map(r=><li key={r.label}>{r.label} · {labels[r.category]}</li>)}</ul>}
 {canWrite&&<details><summary>Create or revise trade preparation template</summary>{template&&<button type="button" style={button} disabled={working||report.templates.some(t=>t.id===template.id&&t.version>template.version)} onClick={()=>{setRevise(true);setTitle(template.title);setTrade(template.trade);setRequirements(template.requirements);}}>Draft successor edition</button>}
 <label>Trade <input style={input} value={trade} disabled={working||revise} maxLength={120} onChange={e=>setTrade(e.target.value)}/></label><label>Template title <input style={input} value={title} disabled={working||revise} maxLength={160} onChange={e=>setTitle(e.target.value)}/></label>
 {requirements.map((r,i)=><div key={i}><label>Requirement {i+1}<input style={input} value={r.label} maxLength={160} disabled={working} onChange={e=>setRequirements(old=>old.map((x,j)=>j===i?{...x,label:e.target.value}:x))}/></label><label>Evidence category {i+1}<select style={input} value={r.category} disabled={working} onChange={e=>setRequirements(old=>old.map((x,j)=>j===i?{...x,category:e.target.value}:x))}>{kinds.map(k=><option key={k} value={k}>{labels[k]}</option>)}</select></label>{requirements.length>1&&<button type="button" style={button} disabled={working} onClick={()=>setRequirements(old=>old.filter((_,j)=>j!==i))}>Remove requirement {i+1}</button>}</div>)}
 <button type="button" style={button} disabled={working||requirements.length>=12} onClick={()=>setRequirements(old=>[...old,{label:'',category:'report_reference'}])}>Add requirement</button><button type="button" style={button} disabled={working||!title.trim()||!trade.trim()||requirements.some(r=>!r.label.trim())} onClick={templateSave}>{revise?'Save successor template':'Save trade readiness template'}</button></details>}
 {canWrite&&template&&report.head.canPrepare&&<button type="button" style={button} disabled={working||groupOpen} onClick={savePlan}>Record reviewed scheduled readiness plan</button>}
 {plan&&<section aria-label="Exact scheduled inspection plan" style={{minWidth:0}}><h4>{plan.facts.template.trade} · {plan.facts.template.title} V{plan.facts.template.version}</h4><p>{current?.current?'Current exact plan':'Historical plan — native inspection or evidence changed.'}</p>
 {current?.current&&<ConstructionAssignedFieldWalk tenantId={tenantId} projectId={projectId} inspectionId={inspectionId} canWrite={canWrite}/>}
 {current?.canPrepare&&canWrite&&<>{plan.facts.template.requirements.map((r,i)=><label key={i}>{r.label} · {labels[r.category]}<select style={input} value={sources[i]??''} disabled={working||groupOpen&&captureIndexes.includes(i)} onChange={e=>setSources(old=>({...old,[i]:e.target.value}))}><option value="">Select recorded evidence</option>{report.evidence.filter(e=>e.category===r.category).map(e=><option key={e.id} value={e.id}>{e.title} · {e.reference} · {e.observed}</option>)}</select></label>)}<label>Preparation note<textarea style={input} value={prepNote} maxLength={750} disabled={working} onChange={e=>setPrepNote(e.target.value)}/></label><button type="button" style={buttonStyles.primary} disabled={working||!canSubmit||captureIndex!==null||groupOpen} onClick={prepare}>Submit exact preparation for review</button>
 <details><summary>Record an actual missing field reference and submit</summary>
  <p>Choose one missing checklist line and record its actual observation and reference. Choose saved native evidence above for every other line. This does not upload or verify original files.</p>
  <label>Missing checklist line<select aria-label="Missing checklist line" style={input} value={captureIndex??''} disabled={working||groupOpen} onChange={e=>{setCaptureIndex(e.target.value===''?null:Number(e.target.value));setCaptureConfirmed(false);}}><option value="">Choose one line</option>{plan.facts.template.requirements.map((r,i)=><option key={i} value={i}>{r.label}</option>)}</select></label>
  {captureIndex!==null&&<><label>Actual evidence title<input style={input} value={captured.title} maxLength={160} disabled={working} onChange={e=>{setCaptured(v=>({...v,title:e.target.value}));setCaptureConfirmed(false);}}/></label>
   <label>Actual observed date<input type="date" style={input} value={captured.observed} disabled={working} onChange={e=>{setCaptured(v=>({...v,observed:e.target.value}));setCaptureConfirmed(false);}}/></label>
   <label>Actual document or field reference<input style={input} value={captured.reference} maxLength={240} disabled={working} onChange={e=>{setCaptured(v=>({...v,reference:e.target.value}));setCaptureConfirmed(false);}}/></label>
   <label>Observed findings<textarea style={input} value={captured.observation} maxLength={750} disabled={working} onChange={e=>{setCaptured(v=>({...v,observation:e.target.value}));setCaptureConfirmed(false);}}/></label>
   <label><input type="checkbox" checked={captureConfirmed} disabled={working} onChange={e=>setCaptureConfirmed(e.target.checked)}/> I recorded a real observed reference; this does not certify files or an official inspection.</label>
   <button type="button" style={buttonStyles.primary} disabled={working||!captureReady||groupOpen} onClick={capturePrepare}>Record actual reference and submit preparation</button></>}
 </details>
 {plan.facts.template.requirements.length>=2&&<button type="button" style={button} disabled={working||captureIndex!==null} aria-expanded={groupOpen}
  onClick={()=>{setGroupOpen(v=>!v);setGroupDraft({});setGroupConfirmed(false);}}>{groupOpen?'Close multi-reference capture':'Record multiple actual missing references together'}</button>}
 {groupOpen&&<section aria-label="Multiple actual field references" style={{display:'grid',gap:space.sm,minWidth:0}}>
  <p>Choose two or more missing lines. Each needs a real recorded observation and distinct opaque reference; select saved native evidence above for the other lines.</p>
  {plan.facts.template.requirements.map((requirement,i)=><section key={i} aria-label={'New reference for requirement '+(i+1)} style={{display:'grid',gap:space.sm}}>
    <label><input type="checkbox" checked={captureIndexes.includes(i)} disabled={working} onChange={e=>toggleCapture(i,e.target.checked)}/> Capture line {i+1}: {requirement.label}</label>
    {groupDraft[i]&&<>
     <label>Line {i+1} actual evidence title<input style={input} maxLength={160} value={groupDraft[i].title} disabled={working} onChange={e=>changeCapture(i,'title',e.target.value)}/></label>
     <label>Line {i+1} actual observed date<input style={input} type="date" value={groupDraft[i].observed} disabled={working} onChange={e=>changeCapture(i,'observed',e.target.value)}/></label>
     <label>Line {i+1} actual document or field reference<input style={input} maxLength={240} value={groupDraft[i].reference} disabled={working} onChange={e=>changeCapture(i,'reference',e.target.value)}/></label>
     <label>Line {i+1} observed findings<textarea style={input} maxLength={750} value={groupDraft[i].observation} disabled={working} onChange={e=>changeCapture(i,'observation',e.target.value)}/></label>
    </>}
  </section>)}
  <label><input type="checkbox" checked={groupConfirmed} disabled={working} onChange={e=>setGroupConfirmed(e.target.checked)}/> I recorded these distinct actual observed references; this does not verify original files or official inspection results.</label>
  <button type="button" style={buttonStyles.primary} disabled={working||!groupReady} onClick={captureGroup}>Record actual references and submit preparation together</button>
 </section>}
 </>}
 {prep&&<><h5>Prepared native references</h5><ul>{prep.facts.evidence.map(e=><li key={e.requirementIndex}>{e.label} · {e.source.reference} · {e.source.observed}</li>)}</ul><p>{prep.facts.note}</p></>}
 {prep&&current?.current&&!current.decision&&!current.canReview&&<p>Another authorized manager who did not prepare or author this evidence must review.</p>}
 {prep&&current?.canReview&&canWrite&&<><label>Independent readiness decision<select style={input} value={decision} disabled={working} onChange={e=>{setDecision(e.target.value as 'accept'|'return');setConfirmed(false);}}><option value="accept">Accept internal preparation</option><option value="return">Return for corrected preparation</option></select></label><label>Independent review findings<textarea style={input} value={decisionNote} disabled={working} maxLength={750} onChange={e=>{setDecisionNote(e.target.value);setConfirmed(false);}}/></label><label><input type="checkbox" checked={confirmed} disabled={working} onChange={e=>setConfirmed(e.target.checked)}/> I independently reviewed each required reference and acknowledge this is not an authority inspection result.</label><button type="button" style={buttonStyles.primary} disabled={working||!confirmed||decisionNote.trim().length<6} onClick={decide}>Record independent preparation decision</button></>}
 {canWrite&&report.head.canPrepare&&prep&&current?.decision?.facts.decision==='return'&&<ConstructionReturnedPreparation key={current.decision.id} tenantId={tenantId} projectId={projectId} inspectionId={inspectionId} basis={{planId:plan.id,planSha256:plan.sha256,preparationId:prep.id,preparationSha256:prep.sha256,returnId:current.decision.id,returnSha256:current.decision.sha256}} requirements={plan.facts.template.requirements} evidence={report.evidence} previous={prep.facts.evidence} returnNote={current.decision.facts.note} onRefresh={load}/>}
 {current?.decision&&<p role="status">{current.decision.facts.decision==='accept'?'Internal preparation accepted':'Preparation returned'} · {current.decision.facts.note}{!current.current?' (historical evidence, not current readiness)':''}</p>}
 </section>}
 {report.plans.length>0&&<details><summary>Preparation history ({report.plans.length} plans)</summary><ul>{report.plans.map(p=>{const prep=report.preparations.find(r=>r.facts.planId===p.id);const d=prep&&report.decisions.find(x=>x.facts.preparationId===prep.id);return <li key={p.id}>{p.facts.template.title} · {p.facts.head.scheduledDate} · {d?.facts.decision??(prep?'prepared':'planned')}{d&&<> · {d.facts.note}</>}</li>;})}</ul></details>}
 </>}
 </>}
 </section>;
}
