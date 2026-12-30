'use client';

import {useEffect,useRef,useState} from 'react';
import {Bot,GitBranch,PhoneCall,ShieldCheck,CheckCircle2,FileText} from 'lucide-react';
import {getActiveTenantId} from '@/lib/auth';
import {cardStyle,semantic} from '@/lib/design-tokens';
import {AssignmentEditor,ConfigurationLabel,IncomingLineEvidence,assignableLine,lineLabel,lineRoutingSummary} from './CallCommandRoutingControls';
import {TicketRouteEditor} from './CallCommandTicketRouting';
import {CallCommandSecurityConfirmation} from './CallCommandSecurityConfirmation';
import TransferTargetAvailability from './CallCommandTransferTargetAvailability';
import {parsePublicFaqPack} from './callcommand-public-faq-pack';
type Row=Record<string,any>;
type Stage='assignment'|'receptionist'|'destination'|'security'|'answering'|'evidence';
const button={minHeight:44,border:'1px solid #39716d',background:'#102630',color:semantic.text,borderRadius:8,padding:10,textAlign:'left' as const,whiteSpace:'normal' as const,cursor:'pointer'};
const field={width:'100%',minHeight:44,boxSizing:'border-box' as const,border:'1px solid #39716d',background:semantic.bg,color:semantic.text,padding:9,borderRadius:8};

/** Existing-number setup never provisions, activates, verifies against a provider, or sends a ticket.
 * Directly reuse the existing guarded saved assignment and published-revision ticket editors. */
export default function CallCommandExistingLine({lines,profiles,flows,numbers,canAdmin,disabled,runtimeConfigured,isSavedReady,onSave,hrefFor,onRefresh}:{
  lines:Row[];profiles:Row[];flows:Row[];numbers:Row[];canAdmin:boolean;disabled:boolean;runtimeConfigured:boolean;
  isSavedReady:(number:Row)=>boolean;onSave:(line:Row,profileId:string,flowId:string)=>Promise<unknown>;hrefFor:(path:string)=>string;onRefresh?:()=>Promise<unknown>;
}){
  const tenant=getActiveTenantId()??'',eligible=lines.filter(assignableLine);
  const [selection,setSelection]=useState(''),[stage,setStage]=useState<Stage|null>(null),[requestedCallId,setRequestedCallId]=useState<string|undefined>(undefined),[requestedAssignment,setRequestedAssignment]=useState<{kind:'profile'|'flow';id:string}|null>(null);
  useEffect(()=>{
    // Deep links select only an existing current line; they cannot change
    // routing, provision a number, or commit an action.
    const query=new URLSearchParams(window.location.search),lineId=query.get('line')??'',requested=query.get('stage'),call=query.get('call')??'',kind=query.get('assignment'),configuration=query.get('configuration')??'';
    const target:{kind:'profile'|'flow';id:string}|null=requested==='assignment'&&(kind==='profile'||kind==='flow')?{kind,id:configuration}:null;
    setRequestedAssignment(target);
    setSelection(/^[a-f0-9-]{36}$/i.test(lineId)?lineId:requested==='evidence'&&query.has('call')?'unavailable-original-line':'');
    setRequestedCallId(requested==='evidence'&&query.has('call')?(call||'invalid-call-reference'):undefined);
    setStage(target?'assignment':/^[a-f0-9-]{36}$/i.test(lineId)&&['assignment','receptionist','answering','destination','security','evidence'].includes(requested??'')?requested as Stage:null);
  },[tenant]);
  const requestedItem=requestedAssignment&&/^[a-f0-9-]{36}$/i.test(requestedAssignment.id)?(requestedAssignment.kind==='profile'?profiles.find(p=>p.id===requestedAssignment.id&&p.status==='active'):flows.find(f=>f.id===requestedAssignment.id&&f.status==='active'&&Number.isSafeInteger(f.activeVersion)&&f.activeVersion>0)):null;
  const line=eligible.find(l=>String(l.id)===selection)??(!selection&&eligible.length===1?eligible[0]:undefined);
  const profile=line&&profiles.find(p=>p.id===line.profileId&&p.status==='active');
  const flow=line&&flows.find(f=>f.id===line.activeFlowId&&f.status==='active'&&Number.isSafeInteger(f.activeVersion)&&f.activeVersion>0);
  const number=line&&numbers.find(n=>n.id===line.id&&n.profileId===line.profileId&&n.activeFlowId===line.activeFlowId);
  const savedReady=!!number&&isSavedReady(number),current=!!tenant&&!disabled&&getActiveTenantId()===tenant;
  const savedRouting=lineRoutingSummary(line,flow);
  const sharedProfileLines=profile?eligible.filter(l=>l.profileId===profile.id):[];
  const sharedWorkflowLines=flow?eligible.filter(l=>l.activeFlowId===flow.id):[];
  const canEdit=current&&canAdmin;
  if(!eligible.length)return null;
  return <section aria-label="Configure an existing business number" style={{...cardStyle,padding:14,display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'}}>
    <div style={{display:'flex',alignItems:'center',gap:10}}><span aria-hidden="true" style={{flexShrink:0,width:44,height:44,background:'center / contain no-repeat url(/app-brand/callcommand-ai-mark.svg)'}}/><div><small style={{color:'#99f6e4',fontWeight:800,letterSpacing:'.08em'}}>EXACT BUSINESS LINE SETUP</small><h2 style={{margin:0}}>Already have your number? Finish its setup here.</h2></div></div>
    <p style={{margin:0,color:semantic.textMuted}}>Choose the exact saved number, set its default receptionist and workflow, choose the ticket app and optional caller identity codes, then review actual inbound evidence. No additional number is needed.</p>
    <label>Existing business number<select style={field} value={line?.id??''} disabled={!current} onChange={e=>{setSelection(e.target.value);setStage(requestedAssignment?'assignment':null);setRequestedCallId(undefined);}}>
      <option value="">Choose a saved business number</option>{eligible.map(l=><option key={l.id} value={l.id}>{lineLabel(l)}</option>)}</select></label>
    {requestedAssignment&&<div style={{...cardStyle,padding:9,display:'grid',gap:6}}><strong>{requestedItem?'Assign requested '+(requestedAssignment.kind==='profile'?'receptionist: ':'workflow: ')+requestedItem.name:'Requested saved configuration is no longer available.'}</strong>
      <span>{requestedItem?'Choose the intended phone number, review its current assignments, and explicitly save the selected change. Nothing has changed yet.':'Choose a current active configuration instead; this shortcut cannot assign an unavailable or foreign item.'}</span>
      <button type="button" style={button} onClick={()=>setRequestedAssignment(null)}>Discard requested assignment</button></div>}
    {!line?<p>{requestedCallId?'The selected call’s original line is not available for current configuration. Choose a different number only for a separate review.':'Select a number before editing or reviewing its current settings.'}</p>:<>
      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,160px),1fr))',gap:8}}>
        <div style={{border:'1px solid #39716d',borderRadius:8,padding:10}}><Bot aria-hidden="true" size={18} color="#5eead4"/><strong style={{display:'block'}}>Current default receptionist</strong><div>{profile?.name??'No available assigned receptionist'}</div></div>
        <div style={{border:'1px solid #39716d',borderRadius:8,padding:10}}><GitBranch aria-hidden="true" size={18} color="#5eead4"/><strong style={{display:'block'}}>Current default workflow</strong><div>{flow?flow.name+' - revision '+flow.activeVersion:'No available published assignment'}</div></div>
        <div style={{border:'1px solid #39716d',borderRadius:8,padding:10}}><PhoneCall aria-hidden="true" size={18} color="#5eead4"/><strong style={{display:'block'}}>Saved connection checks</strong><div>{!current?'Refresh required':savedReady?'Saved number, routing and billing checks passed':'Saved number, routing or billing checks need attention'}</div><small>{runtimeConfigured?'Realtime configuration present':'Realtime configuration not confirmed'}. Not a live call result.</small></div>
      </div>
      <div style={{border:'1px solid #39716d',borderRadius:10,padding:12,display:'grid',gap:8}}>
        <strong>Next step for {lineLabel(line)}</strong>
        {!profile||!flow?<><span>Assign the receptionist and published workflow before choosing how calls are handled.</span><button type="button" style={{...button,background:'#126a58'}} disabled={!canEdit} onClick={()=>setStage('assignment')}>Start with missing answering defaults</button></>:<>
          <span>Both answering defaults are assigned. Review how this number answers, then choose where reviewed requests go.</span>
          <button type="button" style={{...button,background:'#126a58'}} disabled={!canEdit} onClick={()=>setStage('answering')}>Review this number's answering policy</button>
          {sharedProfileLines.length>1&&<small>The receptionist is shared with {sharedProfileLines.length-1} other saved business {sharedProfileLines.length===2?'number':'numbers'}. Review affected numbers before editing.</small>}
          {sharedWorkflowLines.length>1&&<small>The ticket preference is shared with {sharedWorkflowLines.length-1} other saved business {sharedWorkflowLines.length===2?'number':'numbers'} using the same workflow.</small>}
        </>}
        <small>Saved routing is not proof of a successful call, live activation, or external ticket delivery.</small>
      </div>
      <div role="group" aria-label="Saved number setup sections" style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,150px),1fr))',gap:8}}>
        {([{id:'assignment',label:'1. Set the answering defaults',ready:!!profile&&!!flow,icon:GitBranch},
          {id:'receptionist',label:'Review current receptionist behavior',ready:!!profile,icon:Bot},
          {id:'answering',label:'Set how this number answers and transfers',ready:!!profile&&!!flow,icon:PhoneCall},
          {id:'destination',label:'2. Choose the ticket destination',ready:!!flow,icon:FileText},
          {id:'security',label:'Optional: configure caller identity codes',ready:!!flow,icon:ShieldCheck},
          {id:'evidence',label:'3. Review actual calls and readiness',ready:true,icon:CheckCircle2}] as const).map(item=><button type="button" key={item.id}
          style={{...button,display:'flex',alignItems:'center',gap:9,minHeight:60,...(stage===item.id?{background:'#126a58',borderColor:'#5eead4'}:{})}} aria-pressed={stage===item.id}
          disabled={!current||!canAdmin||item.id!=='assignment'&&!item.ready} onClick={()=>setStage(item.id)}><item.icon aria-hidden="true" size={19} style={{flexShrink:0}}/><span>{item.label}</span></button>)}
      </div>
      {!canAdmin&&<p>An organization administrator must change these assignments and review exact line evidence.</p>}
      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,160px),1fr))',gap:8}}><div><small>Preferred ticket destination</small><div><strong>{savedRouting.destination}</strong></div></div><div><small>Caller identity matching</small><div><strong>{savedRouting.callerStatus}</strong></div></div></div>
      {stage==='assignment'&&canAdmin&&<div key={line.id+':'+line.version+':'+line.profileId+':'+line.activeFlowId+':'+(requestedAssignment?.id??'')} style={{display:'grid',gap:8}}>
        <p style={{margin:0}}>Changing the assigned workflow can require reviewing its existing Security Confirmation policy again before callers can reach the receptionist. After saving, review caller identity codes for this exact number; a prior enabled policy is never silently skipped.</p>
        <ConfigurationLabel key={tenant+':'+line.id+':'+line.version} kind="line" item={line} disabled={disabled||!current} onRefresh={onRefresh}/>
        <AssignmentEditor line={line} profiles={profiles} flows={flows} canAdmin={current&&canAdmin&&(!requestedAssignment||!!requestedItem)} busy={disabled} onSave={onSave} onRefresh={onRefresh} requestedProfileId={requestedItem&&requestedAssignment?.kind==='profile'?String(requestedItem.id):undefined} requestedFlowId={requestedItem&&requestedAssignment?.kind==='flow'?String(requestedItem.id):undefined}/>
        {(!line.profileId||!line.activeFlowId)&&<StarterDefaults key={tenant+':'+line.id+':'+line.version+':starter'} tenant={tenant} line={line} disabled={disabled} onRefresh={onRefresh}/>}

        {!profiles.some(p=>p.status==='active')&&<a href={hrefFor('/agents')}>Create a receptionist first</a>}
        {!flows.some(f=>f.status==='active'&&Number.isSafeInteger(f.activeVersion)&&f.activeVersion>0)&&<a href={hrefFor('/workflows')}>Create and publish a workflow first</a>}
      </div>}
      {stage==='receptionist'&&canAdmin&&profile&&current&&<ReceptionistBehavior key={tenant+':'+line.id+':'+line.version+':'+profile.id} tenant={tenant} line={line} profileId={String(profile.id)} disabled={disabled} onRefresh={onRefresh}/>}
      {stage==='receptionist'&&canAdmin&&profile&&current&&eligible.filter(l=>l.profileId===profile.id).length>1&&<DedicatedReceptionist key={tenant+':'+line.id+':'+line.version+':dedicated'} tenant={tenant} line={line} profileId={String(profile.id)} disabled={disabled} onRefresh={onRefresh}/>}
      {stage==='receptionist'&&canAdmin&&profile&&current&&<PublicFaqEditor key={tenant+':'+line.id+':'+line.version+':'+profile.id+':faq'} tenant={tenant} line={line} profileId={String(profile.id)} disabled={disabled} onRefresh={onRefresh}/>}
      {stage==='answering'&&canAdmin&&profile&&flow&&current&&<LineAnsweringPolicy key={tenant+':'+line.id+':'+line.version+':'+profile.id+':'+flow.activeVersion}
        tenant={tenant} line={line} profileId={String(profile.id)} flowId={String(flow.id)} flowVersion={flow.activeVersion}
        disabled={disabled} onRefresh={onRefresh} onHumanHelp={()=>setStage('receptionist')} otherLines={eligible.filter(l=>l.id!==line.id&&l.profileId&&l.activeFlowId).map(l=>({id:String(l.id),name:String(l.name??'Business number'),version:Number(l.version)}))}/>}
      {stage==='destination'&&canAdmin&&flow&&current&&<div key={tenant+':'+line.id+':'+flow.id+':'+flow.activeVersion} style={{display:'grid',gap:8}}>
        <p>Ticket destination for {flow.name}, published revision {flow.activeVersion}. Applies to every line sharing this workflow revision. No ticket is created by saving.</p>
        {sharedWorkflowLines.length>1&&<div style={{...cardStyle,padding:10}}>
          <strong>Review all affected saved business numbers</strong>
          <ul aria-label="Numbers sharing this workflow" style={{marginBlock:6,paddingInlineStart:20}}>{sharedWorkflowLines.map(l=><li key={l.id}>{lineLabel(l)}{l.id===line.id?' (selected number)':''}</li>)}</ul>
        </div>}
        {sharedWorkflowLines.length>1&&<DedicatedWorkflow key={tenant+':'+line.id+':'+line.version+':workflow-split'} tenant={tenant} line={line} flowId={String(flow.id)} flowVersion={flow.activeVersion} disabled={disabled} onRefresh={onRefresh}/>}
        <TicketRouteEditor tenant={tenant} lineId={String(line.id)} flowId={String(flow.id)} flowVersion={flow.activeVersion}
          onContinue={()=>setStage('evidence')}/>
        <CopyNativeTicketPreference key={tenant+':'+flow.id+':'+flow.activeVersion+':native-route-copy'} tenant={tenant} lineId={String(line.id)} flowId={String(flow.id)} flowVersion={flow.activeVersion} disabled={disabled}
          choices={flows.filter(f=>f.id!==flow.id&&f.status==='active'&&Number.isSafeInteger(f.activeVersion)&&f.activeVersion>0&&eligible.some(l=>l.activeFlowId===f.id)).map(f=>({id:String(f.id),version:Number(f.activeVersion),name:String(f.name??'Workflow'),lineId:String(eligible.find(l=>l.activeFlowId===f.id)!.id)}))}/>

      </div>}
      {stage==='answering'&&canAdmin&&profile&&flow&&current&&<button type="button" style={button} onClick={()=>setStage('destination')}>Continue to this workflow's ticket destination</button>}
      {stage==='security'&&canAdmin&&flow&&current&&<div key={tenant+':'+line.id+':'+flow.id+':'+flow.activeVersion} style={{display:'grid',gap:8}}>
        <CallCommandSecurityConfirmation canAdmin={current&&canAdmin} hrefFor={hrefFor} lineScope={{id:String(line.id),flowId:String(flow.id),flowVersion:flow.activeVersion}}/>
        <button type="button" style={button} onClick={()=>setStage('destination')}>Review the ticket destination for these callers</button>
      </div>}
      {stage==='evidence'&&canAdmin&&current&&<div style={{display:'grid',gap:8}}>
        <IncomingLineEvidence key={tenant+':'+line.id+':'+line.version} line={line} canAdmin={canAdmin} disabled={disabled} hrefFor={hrefFor} requestedCallId={requestedCallId} onReviewSecurity={()=>setStage('security')} onReviewAssignment={()=>setStage('assignment')} onReviewDestination={()=>setStage('destination')} onReviewAnswering={()=>setStage('answering')}/>
        {!savedReady&&<a href={hrefFor('/numbers')}>Review the saved number's connection checks</a>}
        {!runtimeConfigured&&<a href={hrefFor('/health')}>Review deployment and Realtime readiness</a>}
        <a href={hrefFor('/calls?line='+encodeURIComponent(String(line.id)))}>Open actual call history for this number</a>
      </div>}
    </>}
  </section>;
}

type StarterView={lineId:string;lineName:string;lineVersion:number;profile:{id:string;name:string;version:number}|null;profileFallback:string|null;workflow:{id:string;name:string;version:number}|null;liveBehavior:string;afterHoursBehavior:string;status:string;lifecycleState:string;recordingEnabled:boolean;recordingConsentRequired:boolean;digest:string};
type StarterCommand={digest:string;requestId:string;businessName:string;greeting:string;fallbackBehavior?:'callback'|'end_call';confirmed:true};
function StarterDefaults({tenant,line,disabled,onRefresh}:{tenant:string;line:Row;disabled:boolean;onRefresh?:()=>Promise<unknown>}){
 const [view,setView]=useState<StarterView|null>(null),[business,setBusiness]=useState(''),[greeting,setGreeting]=useState('Thank you for calling. How may I help you today?'),[fallback,setFallback]=useState<'callback'|'end_call'>('callback'),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<StarterCommand|null>(null),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 const active=useRef<AbortController|null>(null);useEffect(()=>()=>active.current?.abort(),[]);
 const path='/api/modules/callcommand-ai/product/ticket-routing/lines/'+encodeURIComponent(String(line.id))+'/starter';
 async function act(command?:StarterCommand){if(active.current||disabled||getActiveTenantId()!==tenant)return;
  const controller=new AbortController();active.current=controller;setBusy(true);setNote('');
  try{const response=await fetch(path,{method:command?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:controller.signal,headers:{'X-Tenant-Id':tenant,...(command?{'Content-Type':'application/json'}:{})},...(command?{body:JSON.stringify(command)}:{})});
   const data=await response.json();if(controller.signal.aborted||getActiveTenantId()!==tenant)return;
   if(!response.ok||!response.headers.get('cache-control')?.includes('no-store')){if([400,403,404,409].includes(response.status)){setPending(null);setView(null);setConfirmed(false);}throw Error(data.error??'Exact saved starter unavailable.');}
   const v=data as StarterView;
   if(v.lineId!==line.id||v.lineVersion!==Number(line.version)+(command?1:0)||!/^[0-9a-f]{64}$/.test(v.digest)||
     command&&(!view||!v.profile?.id||!v.workflow?.id||view.profile&&v.profile.id!==view.profile.id||view.workflow&&v.workflow.id!==view.workflow.id||
       v.status!==view.status||v.lifecycleState!==view.lifecycleState||v.liveBehavior!==view.liveBehavior||v.afterHoursBehavior!==view.afterHoursBehavior||v.recordingEnabled!==view.recordingEnabled||v.recordingConsentRequired!==view.recordingConsentRequired||v.profileFallback!==(view.profile?view.profileFallback:command.fallbackBehavior??'callback'))||
     !command&&((v.profile?.id??null)!==(line.profileId??null)||(v.workflow?.id??null)!==(line.activeFlowId??null)))throw Error('Exact saved assignment unconfirmed. Reload current defaults.');
   setView(v);setPending(null);setConfirmed(false);if(command){setNote('Saved missing defaults on this number. No number activation or provider change. Review the ticket destination next.');await onRefresh?.();}
  }catch(e){if(!controller.signal.aborted)setNote(e instanceof Error?e.message:'Starter save unconfirmed.');}
  finally{if(active.current===controller)active.current=null;if(!controller.signal.aborted)setBusy(false);}
 }
 return <section aria-label="Set up missing defaults on this saved number" style={{display:'grid',gap:8,minWidth:0,border:'1px solid #39716d',borderRadius:8,padding:10}}>
 <strong>Start with a simple business receptionist</strong><p style={{margin:0}}>Create only the missing assigned receptionist or published internal follow-up workflow. Existing assigned settings, call history, recording choices and provider configuration are retained.</p>
 <button type="button" style={button} disabled={busy||disabled||!!pending} onClick={()=>void act()}>Review missing saved defaults</button>
 {view&&!pending&&(!view.profile||!view.workflow)&&<><p>Receptionist: {view.profile?view.profile.name+' (keep)':'Create for this number'}. Workflow: {view.workflow?view.workflow.name+' (keep)':'Create basic internal follow-up'}. No external ticket route is assumed.{view.profile?' The saved receptionist behavior is retained.':''}</p>
 {!view.profile&&<><label>Your public business name<input style={field} maxLength={120} value={business} disabled={busy||disabled} onChange={e=>{setBusiness(e.target.value);setConfirmed(false);}}/></label>
 <label>Greeting for this new receptionist<input style={field} maxLength={1000} value={greeting} disabled={busy||disabled} onChange={e=>{setGreeting(e.target.value);setConfirmed(false);}}/></label>
 <label>When the receptionist cannot help<select aria-label="When the receptionist cannot help" style={field} value={fallback} disabled={busy||disabled} onChange={e=>{setFallback(e.target.value==='end_call'?'end_call':'callback');setConfirmed(false);}}><option value="callback">Offer caller-requested internal follow-up</option><option value="end_call">Politely end the call</option></select></label><small>No automatic callback, number transfer or recording is enabled by this starter. Other modes can be reviewed through the assigned receptionist settings.</small></>}
 <label><input type="checkbox" checked={confirmed} disabled={busy||disabled} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed this exact number and want to create and assign only these missing defaults.</label>
 <button type="button" style={button} disabled={busy||disabled||!confirmed||!view.profile&&(!business.trim()||!greeting.trim())} onClick={()=>{const c={digest:view.digest,requestId:crypto.randomUUID(),businessName:view.profile?'':business.trim(),greeting:view.profile?'':greeting.trim(),...(view.profile?{}:{fallbackBehavior:fallback}),confirmed:true as const};setPending(c);void act(c);}}>Create and assign missing defaults</button></>}
 {pending&&<><button type="button" style={button} disabled={busy||disabled} onClick={()=>void act(pending)}>Retry exact starter configuration</button><button type="button" style={button} disabled={busy} onClick={()=>{setPending(null);setView(null);void onRefresh?.();}}>Close uncertain save and refresh</button></>}
 {note&&<p role="status">{note}</p>}</section>;
}

type DedicatedView={lineId:string;lineVersion:number;profileId:string;profileVersion:number;profileName:string;workflowId:string;workflowVersion:number;affectedLines:{id:string;name:string;version:number}[];faqCount:number;reasons:string[];eligible:boolean;digest:string};
type DedicatedCommand={name:string;requestId:string;digest:string;confirmed:true};
function DedicatedReceptionist({tenant,line,profileId,disabled,onRefresh}:{tenant:string;line:Row;profileId:string;disabled:boolean;onRefresh?:()=>Promise<unknown>}){
 const [view,setView]=useState<DedicatedView|null>(null),[name,setName]=useState(''),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<DedicatedCommand|null>(null),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 const running=useRef<AbortController|null>(null);useEffect(()=>()=>running.current?.abort(),[]);
 const path='/api/modules/callcommand-ai/product/ticket-routing/lines/'+encodeURIComponent(String(line.id))+'/dedicated-receptionist';
 async function act(command?:DedicatedCommand){if(disabled||running.current||getActiveTenantId()!==tenant)return;
  const c=new AbortController();running.current=c;setBusy(true);setNote('');
  try{const r=await fetch(path,{method:command?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenant,...(command?{'Content-Type':'application/json'}:{})},...(command?{body:JSON.stringify(command)}:{})});
   const v=await r.json();if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')){if([400,403,404,409].includes(r.status)){setView(null);setPending(null);setConfirmed(false);}throw Error(v.error??'Exact shared receptionist review unavailable.');}
   if(command){if(!view||v.lineId!==line.id||v.lineVersion!==line.version+1||!v.profile?.id||v.profile.id===profileId||v.profile.name!==command.name||v.workflow?.id!==view.workflowId||v.workflow.version!==view.workflowVersion)throw Error('Exact separate assignment unconfirmed. Refresh the saved line.');
     setPending(null);setView(null);setConfirmed(false);setNote('Separate receptionist assigned only to this number. The original receptionist and other numbers are unchanged.');await onRefresh?.();
   }else{if(v.lineId!==line.id||v.lineVersion!==line.version||v.profileId!==profileId||!Array.isArray(v.affectedLines)||v.affectedLines.length<1||!Array.isArray(v.reasons)||!Number.isSafeInteger(v.faqCount)||!/^[0-9a-f]{64}$/.test(v.digest))throw Error('Exact shared receptionist review unavailable.');
     setView(v);setName((String(line.name??'Business number')+' receptionist').slice(0,120));setConfirmed(false);}
  }catch(e){if(!c.signal.aborted)setNote(e instanceof Error?e.message:'Exact assignment unconfirmed.');}finally{if(running.current===c)running.current=null;if(!c.signal.aborted)setBusy(false);}
 }
 return <details><summary>Give this number its own receptionist</summary><p>Keep the current behavior and reviewed public FAQs, but separate future edits for this number. The workflow, caller verification, recording and other numbers remain unchanged. Advanced prompts and non-reviewed knowledge need separate review.</p>
 <button type="button" style={button} disabled={busy||disabled||!!pending} onClick={()=>void act()}>Review shared receptionist split</button>
 {view&&<section aria-label="Review separate receptionist"><strong>{view.profileName}</strong><p>{view.faqCount} enabled reviewed FAQ records. Current shared numbers:</p><ul>{view.affectedLines.map(l=><li key={l.id}>{l.name}{l.id===line.id?' (will change)':' (keeps original)'}</li>)}</ul>
 {view.reasons.map(r=><p key={r}>{r}</p>)}
 {view.eligible&&!pending&&<><label>Separate receptionist name<input style={field} maxLength={120} value={name} disabled={busy||disabled} onChange={e=>{setName(e.target.value);setConfirmed(false);}}/></label>
 <label><input type="checkbox" checked={confirmed} disabled={busy||disabled} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed the current shared receptionist and want a separate copy for only this number.</label>
 <button type="button" style={button} disabled={busy||disabled||!confirmed||!name.trim()} onClick={()=>{const c={name:name.trim(),digest:view.digest,requestId:crypto.randomUUID(),confirmed:true as const};setPending(c);void act(c);}}>Create separate assigned receptionist</button></>}</section>}
 {pending&&<><button type="button" style={button} disabled={busy||disabled} onClick={()=>void act(pending)}>Retry exact separate assignment</button><button type="button" style={button} disabled={busy} onClick={()=>{setPending(null);setView(null);void onRefresh?.();}}>Close uncertain save and refresh</button></>}
 {note&&<p role="status">{note}</p>}</details>;
}

type WorkflowSplitView={lineId:string;lineVersion:number;profileId:string;workflowId:string;workflowVersion:number;workflowName:string;previousDestination:string;affectedLines:{id:string;name:string;version:number}[];reasons:string[];eligible:boolean;digest:string};
function DedicatedWorkflow({tenant,line,flowId,flowVersion,disabled,onRefresh}:{tenant:string;line:Row;flowId:string;flowVersion:number;disabled:boolean;onRefresh?:()=>Promise<unknown>}){
 const [view,setView]=useState<WorkflowSplitView|null>(null),[name,setName]=useState(''),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<DedicatedCommand|null>(null),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 const running=useRef<AbortController|null>(null);useEffect(()=>()=>running.current?.abort(),[]);
 const path='/api/modules/callcommand-ai/product/ticket-routing/lines/'+encodeURIComponent(String(line.id))+'/dedicated-workflow';
 async function act(command?:DedicatedCommand){if(disabled||running.current||getActiveTenantId()!==tenant)return;
  const c=new AbortController();running.current=c;setBusy(true);setNote('');
  try{const r=await fetch(path,{method:command?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenant,...(command?{'Content-Type':'application/json'}:{})},...(command?{body:JSON.stringify(command)}:{})});
   const v=await r.json();if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')){if([400,403,404,409].includes(r.status)){setView(null);setPending(null);setConfirmed(false);}throw Error(v.error??'Exact shared workflow unavailable.');}
   if(command){if(!view||v.lineId!==line.id||v.lineVersion!==line.version+1||!v.workflow?.id||v.workflow.id===flowId||v.workflow.name!==command.name||v.workflow.version!==1||v.profile?.id!==view.profileId)throw Error('Exact separate workflow unconfirmed. Refresh the saved number.');
     setPending(null);setView(null);setConfirmed(false);setNote('Separate basic workflow assigned. The original ticket destination is unchanged. Choose a new preference for this number after refreshing.');await onRefresh?.();
   }else{if(v.lineId!==line.id||v.lineVersion!==line.version||v.profileId!==line.profileId||v.workflowId!==flowId||v.workflowVersion!==flowVersion||!Array.isArray(v.affectedLines)||!Array.isArray(v.reasons)||!/^[0-9a-f]{64}$/.test(v.digest))throw Error('Exact shared workflow review unavailable.');
     setView(v);setName((String(line.name??'Business number')+' follow-up').slice(0,120));setConfirmed(false);}
  }catch(e){if(!c.signal.aborted)setNote(e instanceof Error?e.message:'Exact workflow assignment unconfirmed.');}finally{if(running.current===c)running.current=null;if(!c.signal.aborted)setBusy(false);}
 }
 return <details><summary>Give this number its own basic ticket workflow</summary><div style={{display:'grid',gap:8}}>
 <p>Separate a basic internal follow-up workflow without copying its ticket destination. Other numbers keep the original. The new workflow requires its own reviewed destination. Existing caller confirmation or custom workflow behavior blocks this shortcut.</p>
 <button type="button" style={button} disabled={busy||disabled||!!pending} onClick={()=>void act()}>Review shared workflow separation</button>
 {view&&<section aria-label="Review separate basic workflow"><strong>{view.workflowName} - revision {view.workflowVersion}</strong><p>Previous preference: {view.previousDestination}. No destination will be copied.</p><ul>{view.affectedLines.map(l=><li key={l.id}>{l.name}{l.id===line.id?' (will change)':' (keeps original)'}</li>)}</ul>{view.reasons.map(reason=><p key={reason}>{reason}</p>)}
 {view.eligible&&!pending&&<><label>Separate workflow name<input style={field} maxLength={120} value={name} disabled={busy||disabled} onChange={e=>{setName(e.target.value);setConfirmed(false);}}/></label><label><input type="checkbox" checked={confirmed} disabled={busy||disabled} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed this exact number and want a separate basic follow-up workflow with no inherited ticket preference.</label>
 <button type="button" style={button} disabled={busy||disabled||!confirmed||!name.trim()} onClick={()=>{const command={name:name.trim(),digest:view.digest,requestId:crypto.randomUUID(),confirmed:true as const};setPending(command);void act(command);}}>Create separate assigned workflow</button></>}</section>}
 {pending&&<><button type="button" style={button} disabled={busy||disabled} onClick={()=>void act(pending)}>Retry exact workflow separation</button><button type="button" style={button} disabled={busy} onClick={()=>{setPending(null);setView(null);void onRefresh?.();}}>Close uncertain workflow save and refresh</button></>}
 {note&&<p role="status">{note}</p>}</div></details>;
}

const voices=['alloy','ash','ballad','coral','echo','sage','shimmer','verse','marin','cedar'];
const fallbacks=[['voicemail','Take voicemail'],['transfer','Transfer to configured route'],['callback','Request a callback'],['end_call','End politely']] as const;
type Behavior={greeting:string;voiceId:string;fallbackBehavior:string;afterHoursInstructions:string;voicemailGreeting:string};
type BusinessContext={businessName:string;department:string;purpose:string;description:string};
const contextKeys=['businessName','department','purpose','description'] as const;
const contextLimits={businessName:160,department:120,purpose:1500,description:2000};
type BehaviorView=Behavior&{callGuidance?:string;businessContext:BusinessContext;lineId:string;lineVersion:number;profileId:string;profileVersion:number;profileName:string;digest:string;affectedLines:{id:string;version:number;name:string}[]};
const guidanceTemplates=[
 ['Customer service','Ask one concise question at a time. Find out what the caller needs, give only reviewed public business information, and offer an available configured handoff if the request cannot be answered. Summarize the request and accurately explain the next step.'],
 ['IT service desk','Ask for a short non-sensitive description of the issue, whether the caller is unable to work, and whether other users are affected. Do not request passwords, codes, patient data or secrets. Explain the available support handoff and accurately summarize the problem and urgency. Never represent a claimed identity as verified.'],
 ['Service or appointment inquiry','Ask what service the caller needs and their preferred time window. Explain only published business hours and available booking instructions. Do not promise a reservation, price, appointment or callback unless the server confirms it.'],
] as const;
const behaviorKeys=['greeting','voiceId','fallbackBehavior','afterHoursInstructions','voicemailGreeting'] as const;
const draft=(view:BehaviorView):Behavior=>({greeting:view.greeting,voiceId:view.voiceId,fallbackBehavior:view.fallbackBehavior,afterHoursInstructions:view.afterHoursInstructions,voicemailGreeting:view.voicemailGreeting});
function ReceptionistBehavior({tenant,line,profileId,disabled,onRefresh}:{tenant:string;line:Row;profileId:string;disabled:boolean;onRefresh?:()=>Promise<unknown>}){
 const [view,setView]=useState<BehaviorView|null>(null),[edit,setEdit]=useState<Behavior|null>(null),[context,setContext]=useState<BusinessContext|null>(null),[guidance,setGuidance]=useState<string|null>(null),[profileName,setProfileName]=useState(''),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 const work=useRef<AbortController|null>(null);useEffect(()=>()=>work.current?.abort(),[]);
 const path='/api/modules/callcommand-ai/product/ticket-routing/lines/'+encodeURIComponent(String(line.id))+'/receptionist';
 const nameChanged=!!view&&profileName.trim()!==view.profileName,nameFits=!!profileName.trim()&&profileName.trim().length<=120&&!/[\x00-\x1f\x7f]/.test(profileName);
 const contextChanged=!!view&&!!context&&contextKeys.some(k=>context[k]!==view.businessContext[k]);
 const guidanceChanged=!!view&&guidance!==null&&guidance!==view.callGuidance;
 const guidanceFits=guidance===null||guidance.trim().length<=4000;
 const contextFits=!!context&&contextKeys.every(k=>context[k].trim().length<=contextLimits[k]);
 function valid(v:BehaviorView){return !!v&&v.lineId===line.id&&v.lineVersion===line.version&&v.profileId===profileId&&Number.isSafeInteger(v.profileVersion)&&/^[a-f0-9]{64}$/.test(v.digest)&&typeof v.profileName==='string'&&behaviorKeys.every(k=>typeof v[k]==='string')&&!!v.businessContext&&contextKeys.every(k=>typeof v.businessContext[k]==='string')&&voices.includes(v.voiceId)&&fallbacks.some(f=>f[0]===v.fallbackBehavior)&&Array.isArray(v.affectedLines)&&v.affectedLines.some(l=>l.id===line.id&&l.version===line.version)&&v.affectedLines.every(l=>typeof l.id==='string'&&Number.isSafeInteger(l.version)&&typeof l.name==='string');}
 async function action(save=false){if(disabled||work.current||getActiveTenantId()!==tenant||save&&(!view||!edit||!confirmed||nameChanged&&!nameFits||(contextChanged&&!contextFits||guidanceChanged&&!guidanceFits)))return;const c=new AbortController();work.current=c;setBusy(true);setNote('');const prior=view,change=edit&&Object.fromEntries(behaviorKeys.map(k=>[k,edit[k].trim()])) as Behavior|null;
   const businessContext=contextChanged&&context?Object.fromEntries(contextKeys.map(k=>[k,context[k].trim()])) as BusinessContext:undefined;
   const callGuidance=guidanceChanged&&guidance!==null?guidance.trim():undefined;
   try{const r=await fetch(path,{method:save?'PATCH':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenant,...(save?{'Content-Type':'application/json'}:{})},...(save?{body:JSON.stringify({...change,...(nameChanged?{profileName:profileName.trim()}:{}),...(businessContext?{businessContext}:{}),...(callGuidance!==undefined?{callGuidance}:{}),digest:prior!.digest,confirmed:true})}:{})});
     if(c.signal.aborted||getActiveTenantId()!==tenant)return;const v=await r.json();if(!r.ok||!r.headers.get('cache-control')?.includes('no-store'))throw Error(typeof v.error==='string'?v.error:'Could not verify the saved receptionist.');
     if(!valid(v)||save&&(!prior||v.profileVersion!==prior.profileVersion+1||v.profileName!==(nameChanged?profileName.trim():prior.profileName)||behaviorKeys.some(k=>v[k]!==change?.[k])||v.callGuidance!==(callGuidance??prior.callGuidance)||contextKeys.some(k=>v.businessContext[k]!== (businessContext??prior.businessContext)[k])))throw Error('Exact saved receptionist could not be verified. Reload before another change.');
     setView(v);setEdit(draft(v));setProfileName(v.profileName);setContext(v.businessContext);setGuidance(typeof v.callGuidance==='string'?v.callGuidance:null);setConfirmed(false);if(save){setNote('Saved receptionist behavior. No call or provider action was performed.');await onRefresh?.();}
   }catch(e){if(!c.signal.aborted){setView(null);setEdit(null);setProfileName('');setContext(null);setGuidance(null);setConfirmed(false);setNote(e instanceof Error?e.message:'Receptionist change unconfirmed.');}}finally{if(work.current===c)work.current=null;if(!c.signal.aborted)setBusy(false);}}
 const change=(key:keyof Behavior,value:string)=>{if(edit){setEdit({...edit,[key]:value});setConfirmed(false);}};
 return <section aria-label="Current receptionist behavior" style={{display:'grid',gap:8,minWidth:0}}><strong>Current assigned receptionist settings</strong><p style={{margin:0}}>Name the actual assigned receptionist so you can identify it instantly. Tell it who your business is, what calls it should handle, and how it should answer. Shared receptionists affect all listed numbers. This does not activate calling or change recording policy.</p><button type="button" style={button} disabled={busy||disabled} onClick={()=>void action()}>Load current receptionist behavior</button>
 {view&&edit&&<><strong>{view.profileName} - revision {view.profileVersion}</strong><ul style={{margin:0,paddingInlineStart:20}} aria-label="Affected saved business lines">{view.affectedLines.map(l=><li key={l.id}>{l.name}{l.id===line.id?' (selected number)':''}</li>)}</ul><label>Receptionist configuration name<input style={field} value={profileName} maxLength={120} disabled={busy||disabled} onChange={e=>{setProfileName(e.target.value);setConfirmed(false);}}/></label><small>Use a recognizable label like Main support or After-hours desk. This renames the saved configuration for all listed numbers; it does not change the greeting unless you edit it below.</small>{nameChanged&&!nameFits&&<p role="status">Enter a short valid configuration name.</p>}{context&&<fieldset style={{display:'grid',gap:8,minWidth:0}}><legend>Public business and call purpose</legend>
 <p style={{margin:0}}>Use only public details. Do not include caller records, credentials, patient or private account information. This context guides future AI calls; it does not grant tools or override routing, identity checks or policy.</p>
 {contextKeys.map(k=><label key={k}>{({businessName:'Business name',department:'Department or team',purpose:'What should the receptionist help callers with?',description:'Public business description and services'})[k]}{k==='businessName'||k==='department'?<input style={field} maxLength={contextLimits[k]} value={context[k]} disabled={busy||disabled} onChange={e=>{setContext({...context,[k]:e.target.value});setConfirmed(false);}}/>:<textarea style={field} maxLength={contextLimits[k]} value={context[k]} disabled={busy||disabled} onChange={e=>{setContext({...context,[k]:e.target.value});setConfirmed(false);}}/>}</label>)}
 {!contextFits&&<p role="status">Existing text exceeds the live context limit. Shorten it to edit business context; unchanged business context is preserved when saving other settings.</p>}</fieldset>}{guidance!==null&&<fieldset style={{display:'grid',gap:8,minWidth:0}}><legend>How to handle a business call</legend><p style={{margin:0}}>Use a reviewed starting point or write concise call guidance. This is the actual saved script used by the receptionist instruction compiler, not a test call. It cannot change verified identity, tool authority or ticket routing. Keep private records, passwords and payment details out.</p><div style={{display:'flex',flexWrap:'wrap',gap:6}}>{guidanceTemplates.map(([label,value])=><button key={label} type="button" style={button} disabled={busy||disabled} onClick={()=>{setGuidance(value);setConfirmed(false);}}>Use {label} starting point</button>)}</div><label>Call handling guidance<textarea style={field} value={guidance} maxLength={4000} disabled={busy||disabled} onChange={e=>{setGuidance(e.target.value);setConfirmed(false);}}/></label><p style={{margin:0}}>Starting points replace the unsaved draft, not the saved script. Review the draft and affected numbers before saving.</p>{!guidanceFits&&<p role="status">Existing guidance exceeds the runtime limit. Shorten it before saving a change.</p>}</fieldset>}<label>Greeting callers hear<textarea style={field} maxLength={1000} value={edit.greeting} disabled={busy||disabled} onChange={e=>change('greeting',e.target.value)}/></label>
 <label>Receptionist voice<select style={field} value={edit.voiceId} disabled={busy||disabled} onChange={e=>change('voiceId',e.target.value)}>{voices.map(v=><option key={v} value={v}>{v}</option>)}</select></label><label>Fallback when assistance is unavailable<select style={field} value={edit.fallbackBehavior} disabled={busy||disabled} onChange={e=>change('fallbackBehavior',e.target.value)}>{fallbacks.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>{edit.fallbackBehavior==='callback'&&<p style={{margin:0}}>If the automated assistant fails before connecting, a human transfer fails, or all assistants are busy with the organization's refusal policy, callers can explicitly request internal human follow-up. No callback is automatically placed or promised.</p>}
 <label>After-hours instructions<textarea style={field} maxLength={4000} value={edit.afterHoursInstructions} disabled={busy||disabled} onChange={e=>change('afterHoursInstructions',e.target.value)}/></label><label>Voicemail greeting<textarea style={field} maxLength={2000} value={edit.voicemailGreeting} disabled={busy||disabled} onChange={e=>change('voicemailGreeting',e.target.value)}/></label>
 <label><input type="checkbox" checked={confirmed} disabled={busy||disabled} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed the settings and all {view.affectedLines.length} affected saved business lines.</label><button type="button" style={button} disabled={busy||disabled||!confirmed||!edit.greeting.trim()||nameChanged&&!nameFits||contextChanged&&!contextFits||guidanceChanged&&!guidanceFits||(!nameChanged&&!contextChanged&&!guidanceChanged&&JSON.stringify(edit)===JSON.stringify(draft(view)))} onClick={()=>void action(true)}>Save current receptionist behavior</button></>}{note&&<p role="status">{note}</p>}</section>;
}


type PublicFaq={id:string;version:number;question:string;answer:string;enabled:boolean;priority:number};
type PublicFaqView={lineId:string;lineVersion:number;profileId:string;profileVersion:number;profileName:string;affectedLines:{id:string;name:string;version:number}[];faqs:PublicFaq[];knowledgeCount:number;enabledKnowledgeCount:number;digest:string};
const faqStarterQuestions=['What services does your business provide?','What are your normal business hours?','How can customers schedule an appointment or request service?','Where are you located and where should visitors park?','What should customers prepare before their visit or service?','What public payment or booking policies should customers know?'];
type FaqStarterCommand={digest:string;requestId:string;faqs:{question:string;answer:string}[];confirmed:true};
function PublicFaqStarterPack({tenant,view,disabled,onSaved,onReload}:{tenant:string;view:PublicFaqView;disabled:boolean;onSaved:(v:PublicFaqView,count:number)=>void;onReload:()=>void}){
 const canonical=(s:string)=>s.normalize('NFKC').trim().toLowerCase();
 const [draft,setDraft]=useState(()=>faqStarterQuestions.filter(q=>!view.faqs.some(f=>f.enabled&&canonical(f.question)===canonical(q))).map(question=>({question,answer:''})));
 const [paste,setPaste]=useState(''),[replaceDraft,setReplaceDraft]=useState(false);
 const active=useRef<AbortController|null>(null),[busy,setBusy]=useState(false),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<FaqStarterCommand|null>(null),[note,setNote]=useState('');
 useEffect(()=>{const cancel=()=>{active.current?.abort();active.current=null;setBusy(false);setConfirmed(false);setPending(null);setDraft([]);setPaste('');setReplaceDraft(false);setNote('');};
  window.addEventListener('storage',cancel);const hidden=()=>{if(document.visibilityState!=='visible')cancel();};document.addEventListener('visibilitychange',hidden);
  return()=>{active.current?.abort();window.removeEventListener('storage',cancel);document.removeEventListener('visibilitychange',hidden);};},[tenant,view.digest]);
 const capacity=Math.max(0,Math.min(8,100-view.knowledgeCount,50-view.enabledKnowledgeCount));
 function loadPasted(){if(disabled||busy||pending||getActiveTenantId()!==tenant||!paste.trim()||draft.some(r=>r.answer.trim())&&!replaceDraft)return;
  const next=parsePublicFaqPack(paste,view.faqs.filter(f=>f.enabled).map(f=>f.question),capacity);
  if(!next.rows){setNote(next.error);return;}setDraft(next.rows);setConfirmed(false);setReplaceDraft(false);setPaste('');setNote('Loaded '+next.rows.length+' public references as editable drafts. Review before saving; no data has been sent.');
 }
 const populated=draft.filter(r=>r.answer.trim()).map(r=>({question:r.question.trim(),answer:r.answer.trim()}));
 const valid=confirmed&&populated.length>=2&&populated.length<=8&&view.knowledgeCount+populated.length<=100&&view.enabledKnowledgeCount+populated.length<=50&&
  populated.every(r=>r.question.length>=3&&r.question.length<=160&&r.answer.length>=3&&r.answer.length<=500&&!/[\x00-\x1f\x7f]/.test(r.question+r.answer))&&new Set(populated.map(r=>canonical(r.question))).size===populated.length&&
  !populated.some(r=>view.faqs.some(f=>f.enabled&&canonical(f.question)===canonical(r.question)));
 async function save(command:FaqStarterCommand){
  if(active.current||disabled||getActiveTenantId()!==tenant||!navigator.onLine||document.visibilityState!=='visible')return;
  setPending(command);const c=new AbortController();active.current=c;setBusy(true);setNote('');
  try{const r=await fetch('/api/modules/callcommand-ai/product/ticket-routing/lines/'+encodeURIComponent(view.lineId)+'/public-faq/batch',{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,
    headers:{'X-Tenant-Id':tenant,'Content-Type':'application/json'},body:JSON.stringify(command)}),data=await r.json();if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')){if([400,403,404,409].includes(r.status)){setPending(null);setConfirmed(false);onReload();}throw Error(data.error??'Exact setup references unavailable.');}
   const v:PublicFaqView=data.view;
   if(!v||v.lineId!==view.lineId||v.lineVersion!==view.lineVersion||v.profileId!==view.profileId||v.profileVersion!==view.profileVersion+1||!Array.isArray(v.faqs)||!Array.isArray(data.faqIds)||data.faqIds.length!==command.faqs.length||
     new Set(data.faqIds).size!==data.faqIds.length||!data.faqIds.every((id:string,i:number)=>v.faqs.some(f=>f.id===id&&f.enabled&&f.question===command.faqs[i].question&&f.answer===command.faqs[i].answer)))throw Error('Exact saved public references unconfirmed. Reload before another save.');
   setPending(null);setConfirmed(false);onSaved(v,command.faqs.length);
  }catch(e){if(!c.signal.aborted)setNote(e instanceof Error?e.message:'Public reference setup unconfirmed. Retry only the exact saved request or reload.');}
  finally{if(active.current===c){active.current=null;setBusy(false);}}
 }
 return <details><summary>Build your receptionist's public answers in one pass</summary><section aria-label="Guided public business FAQ setup" style={{display:'grid',gap:8,padding:10,border:'1px solid currentColor',borderRadius:8,minWidth:0}}>
  <p style={{margin:0}}>Answer the questions your business actually receives. Blank answers are not saved. Edit the questions or skip irrelevant ones; never include private customer, patient, credential or account data. No answer is generated for you.</p>
  <fieldset style={{display:'grid',gap:6,minWidth:0}}><legend>Already have public FAQ answers?</legend><p style={{margin:0}}>Copy two columns from a spreadsheet or text document (question, answer), up to {capacity} rows. Existing public answers are not replaced. This is local preparation only, not an upload.</p>
   <label>Paste two-column public FAQ rows<textarea style={{...field,minHeight:76}} value={paste} maxLength={16000} disabled={busy||disabled||!!pending||capacity<2} onChange={e=>{setPaste(e.target.value);setReplaceDraft(false);setConfirmed(false);}} placeholder={'Question\tAnswer\nWhere are you located?\tYour actual public answer'}/></label>
   {!!draft.some(r=>r.answer.trim())&&!!paste.trim()&&<label><input type="checkbox" checked={replaceDraft} disabled={busy||disabled||!!pending} onChange={e=>setReplaceDraft(e.target.checked)}/> Replace only my unsaved answer-pack draft with these pasted rows.</label>}
   <button type="button" style={button} disabled={busy||disabled||!!pending||capacity<2||!paste.trim()||draft.some(r=>r.answer.trim())&&!replaceDraft} onClick={loadPasted}>Load pasted public answers as drafts</button>
  </fieldset>
  {draft.map((row,i)=><div key={i} style={{display:'grid',gap:5,borderTop:'1px solid currentColor',paddingBlock:6}}>
    <label>Public question {i+1}<input style={field} maxLength={160} value={row.question} disabled={busy||disabled||!!pending} onChange={e=>{setDraft(d=>d.map((x,j)=>j===i?{...x,question:e.target.value}:x));setConfirmed(false);}}/></label>
    <label>Your actual public answer (optional)<textarea style={{...field,minHeight:70}} maxLength={500} value={row.answer} disabled={busy||disabled||!!pending} onChange={e=>{setDraft(d=>d.map((x,j)=>j===i?{...x,answer:e.target.value}:x));setConfirmed(false);}}/></label>
  </div>)}
  {draft.length<8&&!pending&&<button type="button" style={button} disabled={busy||disabled} onClick={()=>{setDraft(d=>[...d,{question:'',answer:''}]);setConfirmed(false);}}>Add your own public question</button>}
  <p>{populated.length} filled answers. Applies to all {view.affectedLines.length} listed saved numbers sharing this receptionist. Existing enabled answers are not overwritten.</p>
  {!pending&&<><label><input type="checkbox" checked={confirmed} disabled={busy||disabled} onChange={e=>setConfirmed(e.target.checked)}/> I verified these actual public answers and reviewed every affected number.</label>
    <button type="button" style={button} disabled={busy||disabled||!valid} onClick={()=>void save({digest:view.digest,requestId:crypto.randomUUID(),faqs:populated,confirmed:true})}>Save reviewed public business answer pack</button></>}
  {pending&&<><button type="button" style={button} disabled={busy||disabled} onClick={()=>void save(pending)}>Retry exact public answer pack</button><button type="button" style={button} disabled={busy} onClick={()=>{setPending(null);onReload();}}>Reload exact existing references</button></>}
  {note&&<p role="status">{note}</p>}
 </section></details>;
}
function PublicFaqEditor({tenant,line,profileId,disabled,onRefresh}:{tenant:string;line:Row;profileId:string;disabled:boolean;onRefresh?:()=>Promise<unknown>}){
 const [view,setView]=useState<PublicFaqView|null>(null),[question,setQuestion]=useState(''),[answer,setAnswer]=useState(''),[retire,setRetire]=useState<PublicFaq|null>(null),[replace,setReplace]=useState<PublicFaq|null>(null),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 const request=useRef<AbortController|null>(null);useEffect(()=>()=>request.current?.abort(),[]);
 const path='/api/modules/callcommand-ai/product/ticket-routing/lines/'+encodeURIComponent(String(line.id))+'/public-faq';
 const valid=(v:PublicFaqView)=>v&&v.lineId===line.id&&v.lineVersion===line.version&&v.profileId===profileId&&Number.isSafeInteger(v.profileVersion)&&/^[a-f0-9]{64}$/.test(v.digest)&&Array.isArray(v.affectedLines)&&v.affectedLines.some(r=>r.id===line.id&&r.version===line.version)&&Array.isArray(v.faqs)&&v.faqs.length<=100&&v.faqs.every(r=>typeof r.id==='string'&&Number.isSafeInteger(r.version)&&typeof r.question==='string'&&typeof r.answer==='string'&&typeof r.enabled==='boolean');
 async function act(mode:'load'|'create'|'disable'|'replace'){
  if(request.current||disabled||getActiveTenantId()!==tenant||mode!=='load'&&(!view||!confirmed||mode==='disable'&&!retire||mode==='replace'&&!replace))return;
  const c=new AbortController();request.current=c;setBusy(true);setNote('');const prior=view;
  try{
   const body=mode==='load'?undefined:mode==='create'||mode==='replace'?{digest:prior!.digest,action:mode,question:question.trim(),answer:answer.trim(),confirmed:true,...(replace?{faqId:replace.id,faqVersion:replace.version}:{})}:{digest:prior!.digest,action:mode,faqId:retire!.id,faqVersion:retire!.version,confirmed:true};
   const r=await fetch(path,{method:body?'POST':'GET',credentials:'same-origin',redirect:'error',cache:'no-store',signal:c.signal,headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
   const result=await r.json();if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store'))throw Error(result.error??'Exact receptionist FAQ unavailable.');
   const v:PublicFaqView=body?result.view:result;
   if(!valid(v)||body&&(v.profileVersion!==prior!.profileVersion+1||!v.faqs.some(f=>f.id===result.faqId&&(mode==='create'||mode==='replace'?f.enabled&&f.question===question.trim()&&f.answer===answer.trim():!f.enabled&&f.id===retire!.id&&f.version===retire!.version+1)))||mode==='replace'&&(!replace||result.previousId!==replace.id||!v.faqs.some(f=>f.id===replace.id&&!f.enabled&&f.version===replace.version+1)))throw Error('Exact saved FAQ could not be confirmed. Reload before acting.');
   setView(v);setRetire(null);setReplace(null);setConfirmed(false);setQuestion('');setAnswer('');
   if(body){setNote(mode==='create'?'Saved public FAQ reference. Live AI answer is not verified.':mode==='replace'?'Replaced public FAQ; prior answer retained disabled.':'FAQ disabled; original record retained.');await onRefresh?.();}
  }catch(e){if(!c.signal.aborted){setView(null);setConfirmed(false);setRetire(null);setReplace(null);setNote(e instanceof Error?e.message:'FAQ change unconfirmed. Reload before trying again.');}}
  finally{if(request.current===c)request.current=null;if(!c.signal.aborted)setBusy(false);}
 }
 return <details><summary>Public business questions and answers</summary><section aria-label="Assigned receptionist public FAQs" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <p>Give the selected receptionist short, public facts such as services, parking or booking policy. Never enter customer, patient, credential or private account information. The saved reference may be used by future AI calls; an answer is not guaranteed.</p>
  <button type="button" style={button} disabled={busy||disabled} onClick={()=>void act('load')}>Load shared receptionist FAQs</button>
  {view&&<><strong>{view.profileName} - revision {view.profileVersion}</strong><p>Affects all listed numbers.</p><ul style={{margin:0,paddingInlineStart:20}}>{view.affectedLines.map(r=><li key={r.id}>{r.name}{r.id===line.id?' (selected number)':''}</li>)}</ul>
  <PublicFaqStarterPack key={view.digest} tenant={tenant} view={view} disabled={busy||disabled||!!replace||!!retire} onSaved={(next,count)=>{setView(next);setConfirmed(false);setNote('Saved '+count+' reviewed public references. Live AI answer is not verified.');void onRefresh?.();}} onReload={()=>void act('load')}/>
  {view.faqs.map(f=><article key={f.id} style={{borderTop:'1px solid currentColor',paddingBlock:8}}><strong>{f.question}</strong><p>{f.answer}</p><small>{f.enabled?'Enabled reference':'Disabled, retained'}</small>{f.enabled&&<><button type="button" style={button} disabled={busy||disabled} onClick={()=>{setReplace(f);setRetire(null);setQuestion(f.question);setAnswer(f.answer);setConfirmed(false);}}>Review updating FAQ: {f.question}</button><button type="button" style={button} disabled={busy||disabled} onClick={()=>{setRetire(f);setReplace(null);setConfirmed(false);}}>Review disabling FAQ: {f.question}</button></>}</article>)}
  {retire?<div><strong>Disable: {retire.question}</strong><p>The original record is retained. Future live AI sessions no longer receive this enabled FAQ.</p><button type="button" style={button} onClick={()=>{setRetire(null);setConfirmed(false);}}>Keep FAQ enabled</button></div>:<>
  {replace&&<><p>Replacing: {replace.question}. The old reference is retained disabled.</p><button type="button" style={button} onClick={()=>{setReplace(null);setQuestion('');setAnswer('');setConfirmed(false);}}>Cancel FAQ edit</button></>}
  <label>Public question<input style={field} maxLength={160} value={question} disabled={busy||disabled} onChange={e=>{setQuestion(e.target.value);setConfirmed(false);}}/></label>
  <label>Public answer<input style={field} maxLength={500} value={answer} disabled={busy||disabled} onChange={e=>{setAnswer(e.target.value);setConfirmed(false);}}/></label>
  {(!replace&&view.enabledKnowledgeCount>=50||view.knowledgeCount>=100)&&<p>Enabled reference limit reached. Review existing records before adding.</p>}</>}
  <label><input type="checkbox" checked={confirmed} disabled={busy||disabled} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed this exact shared receptionist and {retire?'the FAQ retirement':'public business information for all affected numbers'}.</label>
  <button type="button" style={button} disabled={busy||disabled||!confirmed||!retire&&((!replace&&view.enabledKnowledgeCount>=50||view.knowledgeCount>=100)||question.trim().length<3||answer.trim().length<3)} onClick={()=>void act(retire?'disable':replace?'replace':'create')}>{retire?'Disable reviewed FAQ':replace?'Replace reviewed public FAQ':'Save reviewed public FAQ'}</button></>}
  {note&&<p role="status">{note}</p>}
 </section></details>;
}

const scheduleDays=[["mon","Monday"],["tue","Tuesday"],["wed","Wednesday"],["thu","Thursday"],["fri","Friday"],["sat","Saturday"],["sun","Sunday"]] as const;
type WeeklySchedule={always:boolean;timezone:string;weekly:Record<string,{open:string;close:string}[]>};
const blankSchedule=(timezone:string):WeeklySchedule=>({always:false,timezone,weekly:Object.fromEntries(scheduleDays.map(([day])=>[day,[]]))});
type AnsweringView={lineId:string;lineVersion:number;profileId:string;profileVersion:number;flowId:string;flowVersion:number;timezone:string;
 liveBehavior:string;afterHoursBehavior:string;fallbackBehavior:string;digest:string;alwaysOpen:boolean;businessHoursOpen:boolean;
 schedule?:WeeklySchedule|null;directForward?:{configured:boolean;usedBy:string[];canClear:boolean;targetLabel:string|null;verifiedMatch:boolean;targetId?:string|null};directForwardSetupAvailable?:boolean;voicemailSetupState?:'ready'|'line-recording-disabled'|'profile-permission-unavailable'|'processing-policy-unavailable'|'explicit-consent-required';recordingEnabled:boolean;recordingConsentRequired:boolean;checkedAt?:string;verifiedTargets:{id:string;label:string;verifiedAt:string;updatedAt:string;scheduleOpen?:boolean;directEligible?:boolean}[]};
const liveChoices=[['ai_receptionist','AI receptionist answers'],['ai_screen_then_transfer','AI screens and can transfer to verified human help'],['forward_only','Forward directly to verified human help']] as const;
const afterChoices=[['voicemail','Take voicemail'],['ai_intake','Use saved after-hours intake'],['hangup','End after the greeting'],['forward','Forward directly to verified human help']] as const;
type NativeRouteReview={flowId:string;flowVersion:number;configuration:{revision:number;destination:string};lineReview:{reviewDigest:string;affectedLines:{id:string;name:string;lifecycleState:string}[]}};
function CopyNativeTicketPreference({tenant,lineId,flowId,flowVersion,choices,disabled}:{tenant:string;lineId:string;flowId:string;flowVersion:number;choices:{id:string;version:number;name:string;lineId:string}[];disabled:boolean}){
 const [source,setSource]=useState<NativeRouteReview|null>(null),[selected,setSelected]=useState<string[]>([]),[reviewed,setReviewed]=useState<NativeRouteReview[]>([]),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 const control=useRef<AbortController|null>(null);useEffect(()=>()=>control.current?.abort(),[]);
 const native=['techdeck','tradeflowkit','pulsedesk'];
 const names:Record<string,string>={techdeck:'TechDeck',tradeflowkit:'TradeFlowKit',pulsedesk:'PulseDesk'};
 const path=(id:string,v:number)=>'/api/modules/callcommand-ai/product/ticket-routing/flows/'+encodeURIComponent(id)+'/'+v;
 const valid=(v:NativeRouteReview,id:string,revision:number,expectedLine:string)=>v.flowId===id&&v.flowVersion===revision&&Number.isSafeInteger(v.configuration?.revision)&&typeof v.configuration.destination==='string'&&/^[a-f0-9]{64}$/.test(v.lineReview?.reviewDigest??'')&&Array.isArray(v.lineReview.affectedLines)&&v.lineReview.affectedLines.some(l=>l.id===expectedLine);
 const copyable=(v:NativeRouteReview)=>v.configuration.revision===0&&v.configuration.destination==='none'&&v.lineReview.affectedLines.every(l=>!['RELEASE_PENDING','RELEASED'].includes(l.lifecycleState));
 async function action(stage:'source'|'review'|'save'){
  if(control.current||disabled||getActiveTenantId()!==tenant||stage==='save'&&(!source||!confirmed||!native.includes(source.configuration.destination)||reviewed.length!==selected.length||!reviewed.every(copyable)))return;
  const c=new AbortController();control.current=c;setBusy(true);setNote('');
  const response=async(id:string,v:number,expectedLine:string)=>{const r=await fetch(path(id,v),{credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenant}});const data=await r.json();if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!valid(data,id,v,expectedLine))throw Error('Exact published workflow or affected numbers changed. Reload and review.');return data as NativeRouteReview;};
  try{
   if(stage==='source'){
    const current=await response(flowId,flowVersion,lineId);if(c.signal.aborted||getActiveTenantId()!==tenant)return;setSource(current);setSelected([]);setReviewed([]);setConfirmed(false);
   }else if(stage==='review'){
    if(!source||!selected.length||selected.length>12)return;
    // Exact workflow reads share the tenant's nonblocking routing lock.
    // Review serially; parallel requests race each other and fail closed.
    const rows:NativeRouteReview[]=[];
    for(const id of selected){
     if(c.signal.aborted||getActiveTenantId()!==tenant)return;
     const target=choices.find(x=>x.id===id);if(!target)throw Error('A selected workflow changed.');
     rows.push(await response(target.id,target.version,target.lineId));
    }
    if(c.signal.aborted||getActiveTenantId()!==tenant)return;setReviewed(rows);setConfirmed(false);
   }else{
    const r=await fetch(path(flowId,flowVersion)+'/copy-native-destination',{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenant,'Content-Type':'application/json'},body:JSON.stringify({sourceLineId:lineId,sourceLineReviewDigest:source!.lineReview.reviewDigest,sourceRevision:source!.configuration.revision,destination:source!.configuration.destination,targets:reviewed.map(v=>({flowId:v.flowId,flowVersion:v.flowVersion,lineId:choices.find(x=>x.id===v.flowId)!.lineId,reviewDigest:v.lineReview.reviewDigest})),confirmed:true})});
    const data=await r.json();if(c.signal.aborted||getActiveTenantId()!==tenant)return;
    if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||data.flowId!==flowId||data.flowVersion!==flowVersion||data.destination!==source!.configuration.destination||!Array.isArray(data.targets)||data.targets.length!==reviewed.length||!reviewed.every(old=>data.targets.some((v:NativeRouteReview)=>v.flowId===old.flowId&&v.flowVersion===old.flowVersion&&v.configuration.revision===1&&v.configuration.destination===source!.configuration.destination&&v.lineReview.reviewDigest===old.lineReview.reviewDigest)))throw Error(data.error??'Native destination copy unconfirmed. Reload affected workflows, do not repeat an uncertain request.');
    setNote('Saved '+names[data.destination]+' as the reviewed native destination for '+reviewed.length+' previously unconfigured workflow(s). No ticket or external message was created.');setSelected([]);setReviewed([]);setConfirmed(false);
   }
  }catch(e){if(!c.signal.aborted){setReviewed([]);setConfirmed(false);setNote(e instanceof Error?e.message:'Native destination review unconfirmed.');}}
  finally{if(control.current===c)control.current=null;if(!c.signal.aborted)setBusy(false);}
 }
 if(!choices.length)return null;
 return <details style={{...cardStyle,padding:10,minWidth:0}}><summary>Use this native ticket destination on other unconfigured workflows</summary><p>Copy only this exact saved native application preference to other published workflows. Existing preferences (including explicit no-ticket or external routes) are never overwritten.</p>
 <button type="button" style={button} disabled={busy||disabled} onClick={()=>void action('source')}>Load exact native destination to copy</button>
 {source&&(!native.includes(source.configuration.destination)||source.configuration.revision<1?<p>The selected workflow has no eligible saved native application preference. Choose TechDeck, TradeFlowKit or PulseDesk in its ticket destination first.</p>:<>
  <strong>Saved preference: {names[source.configuration.destination]}</strong>
  {choices.map(x=><label key={x.id} style={{display:'block'}}><input type="checkbox" checked={selected.includes(x.id)} disabled={busy||disabled||!selected.includes(x.id)&&selected.length>=12} onChange={e=>{setSelected(old=>e.target.checked?[...old,x.id]:old.filter(id=>id!==x.id));setReviewed([]);setConfirmed(false);}}/> {x.name} (published revision {x.version})</label>)}
  <button type="button" style={button} disabled={busy||disabled||!selected.length} onClick={()=>void action('review')}>Review destination workflows and affected numbers</button>
  {reviewed.length>0&&<><ul>{reviewed.map(v=><li key={v.flowId}><strong>{choices.find(x=>x.id===v.flowId)?.name}</strong>: {copyable(v)?'No saved preference; eligible for review':'Existing preference or unavailable number; remove from selection'}<ul>{v.lineReview.affectedLines.map(l=><li key={l.id}>{l.name}</li>)}</ul></li>)}</ul>
  <label><input type="checkbox" checked={confirmed} disabled={busy||disabled||!reviewed.every(copyable)} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed all affected numbers and want this same native application preference.</label>
  <button type="button" style={button} disabled={busy||disabled||!confirmed||!reviewed.every(copyable)} onClick={()=>void action('save')}>Copy reviewed native ticket destination</button></>}
 </>)}{note&&<p role="status">{note}</p>}</details>;
}
function CopySavedBusinessHours({tenant,source,lines,disabled,onSaved}:{tenant:string;source:AnsweringView;lines:{id:string;name:string;version:number}[];disabled:boolean;onSaved:()=>Promise<unknown>}){
 const [selected,setSelected]=useState<string[]>([]),[reviewed,setReviewed]=useState<AnsweringView[]>([]),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 const work=useRef<AbortController|null>(null);
 useEffect(()=>()=>work.current?.abort(),[]);
 const endpoint=(id:string,action:string)=>'/api/modules/callcommand-ai/product/ticket-routing/lines/'+encodeURIComponent(id)+'/'+action;
 const scheduleLabel=(v:WeeklySchedule|null|undefined)=>!v?'Unconfirmed':v.always?'Always open':scheduleDays.map(([day,label])=>label+': '+(v.weekly[day]?.map(r=>r.open+' - '+r.close).join(', ')||'Closed')).join(' / ');
 const validTarget=(v:AnsweringView,id:string)=>v.lineId===id&&v.lineVersion===lines.find(l=>l.id===id)?.version&&/^[a-f0-9]{64}$/.test(v.digest)&&typeof v.liveBehavior==='string'&&typeof v.afterHoursBehavior==='string';
 const copyable=(v:AnsweringView)=>!!source.schedule&&JSON.stringify(v.schedule)!==JSON.stringify(source.schedule)&&
    (source.schedule.always||v.afterHoursBehavior!=='voicemail'||v.voicemailSetupState==='ready')&&(source.schedule.always||v.afterHoursBehavior!=='forward'||v.directForward?.configured===true);
 async function review(save=false){
  if(work.current||disabled||getActiveTenantId()!==tenant||!source.schedule||save&&(!confirmed||reviewed.length!==selected.length||!reviewed.every(copyable)))return;
  const c=new AbortController();work.current=c;setBusy(true);setNote('');
  try{if(save){
   const r=await fetch(endpoint(source.lineId,'copy-business-hours'),{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenant,'Content-Type':'application/json'},body:JSON.stringify({sourceDigest:source.digest,targets:reviewed.map(v=>({id:v.lineId,digest:v.digest})),confirmed:true})});
   const v=await r.json();if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||v.sourceLineId!==source.lineId||v.sourceLineVersion!==source.lineVersion||!Array.isArray(v.targets)||v.targets.length!==reviewed.length||
    !reviewed.every(old=>v.targets.some((item:AnsweringView)=>item.lineId===old.lineId&&item.lineVersion===old.lineVersion+1&&JSON.stringify(item.schedule)===JSON.stringify(source.schedule)&&item.profileId===old.profileId&&item.profileVersion===old.profileVersion&&item.flowId===old.flowId&&item.flowVersion===old.flowVersion&&item.liveBehavior===old.liveBehavior&&item.afterHoursBehavior===old.afterHoursBehavior&&item.recordingEnabled===old.recordingEnabled&&item.recordingConsentRequired===old.recordingConsentRequired)))throw Error(v.error??'Exact copied schedule unconfirmed. Reload the saved numbers before any new request.');
   setNote('Saved the reviewed weekly schedule for '+reviewed.length+' other number(s). Their receptionist, workflow, recording and answering choices remain unchanged.');setSelected([]);setReviewed([]);setConfirmed(false);await onSaved();
  }else{
   if(!selected.length||selected.length>12)throw Error('Select one to twelve exact saved numbers.');
   // Exact answering-policy reads take the same tenant routing lock, so
   // concurrent requests from this review would conflict with one another.
   const result:AnsweringView[]=[];
   for(const id of selected){
    if(c.signal.aborted||getActiveTenantId()!==tenant)return;
    const r=await fetch(endpoint(id,'answering-policy'),{credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenant}});
    const v=await r.json();
    if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!validTarget(v,id))throw Error('A selected number changed or is unavailable. Refresh the saved numbers.');
    result.push(v as AnsweringView);
   }
   if(c.signal.aborted||getActiveTenantId()!==tenant)return;setReviewed(result);setConfirmed(false);
  }}catch(e){if(!c.signal.aborted){setReviewed([]);setConfirmed(false);setNote(e instanceof Error?e.message:'Exact copy unconfirmed; reload before another request.');}}
  finally{if(work.current===c)work.current=null;if(!c.signal.aborted)setBusy(false);}
 }
 return <details style={{...cardStyle,padding:10,minWidth:0}}><summary>Copy these saved weekly hours to other numbers</summary><p>Copy the exact saved schedule and timezone only; each destination retains its own receptionist, workflow and ticket routing. Review its current answering behavior first. No number is activated and no call is placed.</p>
 <p>{scheduleLabel(source.schedule)} ({source.schedule?.timezone})</p>
 {lines.map(l=><label key={l.id} style={{display:'block'}}><input type="checkbox" checked={selected.includes(l.id)} disabled={busy||disabled||!selected.includes(l.id)&&selected.length>=12} onChange={e=>{setSelected(old=>e.target.checked?[...old,l.id]:old.filter(id=>id!==l.id));setReviewed([]);setConfirmed(false);}}/> {l.name}</label>)}
 <button type="button" style={button} disabled={busy||disabled||!selected.length} onClick={()=>void review()}>Review selected destination hours</button>
 {reviewed.length>0&&<><ul>{reviewed.map(v=><li key={v.lineId}><strong>{lines.find(l=>l.id===v.lineId)?.name}</strong>: {scheduleLabel(v.schedule)} ({v.schedule?.timezone??v.timezone}); outside hours: {v.afterHoursBehavior.replaceAll('_',' ')}. {!copyable(v)&&'Already matches or its closed-hours route needs review first.'}</li>)}</ul>
 <label><input type="checkbox" checked={confirmed} disabled={busy||disabled||!reviewed.every(copyable)} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed every destination and understand this replaces its current weekly schedule.</label>
 <button type="button" style={button} disabled={busy||disabled||!confirmed||!reviewed.every(copyable)} onClick={()=>void review(true)}>Copy reviewed weekly schedule</button></>}{note&&<p role="status">{note}</p>}</details>;
}
function LineAnsweringPolicy({tenant,line,profileId,flowId,flowVersion,disabled,onRefresh,onHumanHelp,otherLines}:{
 tenant:string;line:Row;profileId:string;flowId:string;flowVersion:number;disabled:boolean;onRefresh?:()=>Promise<unknown>;onHumanHelp:()=>void;otherLines:{id:string;name:string;version:number}[];
}){
 const [view,setView]=useState<AnsweringView|null>(null),[live,setLive]=useState(''),[after,setAfter]=useState(''),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 const [hours,setHours]=useState<WeeklySchedule|null>(null),[hoursReviewed,setHoursReviewed]=useState(false);
 const [forwardReviewed,setForwardReviewed]=useState(false),[directTarget,setDirectTarget]=useState('');
 const direct=live==='forward_only'||after==='forward';
 const active=useRef<AbortController|null>(null);useEffect(()=>()=>active.current?.abort(),[]);
 const path='/api/modules/callcommand-ai/product/ticket-routing/lines/'+encodeURIComponent(String(line.id))+'/answering-policy';
 function valid(v:AnsweringView,expected:number){return !!v&&v.lineId===line.id&&v.lineVersion===expected&&v.profileId===profileId&&v.flowId===flowId&&v.flowVersion===flowVersion&&Number.isSafeInteger(v.profileVersion)&&
  /^[a-f0-9]{64}$/.test(v.digest)&&typeof v.timezone==='string'&&typeof v.liveBehavior==='string'&&typeof v.afterHoursBehavior==='string'&&typeof v.fallbackBehavior==='string'&&
  typeof v.alwaysOpen==='boolean'&&typeof v.businessHoursOpen==='boolean'&&typeof v.recordingEnabled==='boolean'&&typeof v.recordingConsentRequired==='boolean'&&
  Array.isArray(v.verifiedTargets)&&v.verifiedTargets.length<=20&&v.verifiedTargets.every(t=>typeof t.id==='string'&&typeof t.label==='string'&&Number.isFinite(Date.parse(t.verifiedAt))&&Number.isFinite(Date.parse(t.updatedAt)));}
 async function act(save=false,saveHours=false){
  if(active.current||disabled||getActiveTenantId()!==tenant||save&&(!view||(!saveHours&&!confirmed)||(saveHours&&(!hours||!hoursReviewed))))return;
  const c=new AbortController();active.current=c;setBusy(true);setNote('');const prior=view;
  try{
   const r=await fetch(saveHours?path.replace(/answering-policy$/,'business-hours'):path,{method:save?'PATCH':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenant,...(save?{'Content-Type':'application/json'}:{})},
     ...(save?{body:JSON.stringify(saveHours?{digest:prior!.digest,schedule:hours,confirmed:true}:{digest:prior!.digest,liveBehavior:live,afterHoursBehavior:after,confirmed:true,...(direct?{directTargetId:directTarget}:{})})}:{})});
   if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   const v=await r.json();
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store'))throw Error(typeof v.error==='string'?v.error:'Exact saved answering policy unavailable.');
   if(!valid(v,save?prior!.lineVersion+1:Number(line.version))||save&&((saveHours?(JSON.stringify(v.schedule)!==JSON.stringify(hours)||v.liveBehavior!==prior!.liveBehavior||v.afterHoursBehavior!==prior!.afterHoursBehavior):(v.liveBehavior!==live||v.afterHoursBehavior!==after||direct&&v.directForward?.targetId!==directTarget))||v.profileVersion!==prior!.profileVersion||
      v.recordingEnabled!==prior!.recordingEnabled||v.recordingConsentRequired!==prior!.recordingConsentRequired))throw Error('Exact saved line change could not be verified. Refresh before another change.');
   setView(v);setLive(v.liveBehavior);setAfter(v.afterHoursBehavior);setDirectTarget(v.directForward?.targetId??'');setConfirmed(false);setHours(null);setHoursReviewed(false);setForwardReviewed(false);
   if(save){setNote(saveHours?'Saved exact weekly business hours. No call, activation, or message was performed.':'Saved exact answering policy. No call, activation, or message was performed.');await onRefresh?.();}
  }catch(e){if(!c.signal.aborted){setView(null);setConfirmed(false);setNote(e instanceof Error?e.message:'Answering policy unconfirmed.');}}
  finally{if(active.current===c)active.current=null;if(!c.signal.aborted)setBusy(false);}
 }
 async function clearUnusedForward(){
  if(active.current||disabled||getActiveTenantId()!==tenant||!view?.directForward?.canClear||!forwardReviewed)return;
  const prior=view,c=new AbortController();active.current=c;setBusy(true);setNote('');
  try{
    const r=await fetch(path.replace(/answering-policy$/,'unused-forward-destination'),{method:'PATCH',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenant,'Content-Type':'application/json'},body:JSON.stringify({digest:prior.digest,confirmed:true})});
    if(c.signal.aborted||getActiveTenantId()!==tenant)return;
    const v=await r.json();if(!r.ok||!r.headers.get('cache-control')?.includes('no-store'))throw Error(v.error??'Unused forwarding binding cleanup unconfirmed.');
    if(!valid(v,prior.lineVersion+1)||v.directForward?.configured!==false||v.liveBehavior!==prior.liveBehavior||v.afterHoursBehavior!==prior.afterHoursBehavior||v.profileVersion!==prior.profileVersion||v.recordingEnabled!==prior.recordingEnabled||v.recordingConsentRequired!==prior.recordingConsentRequired||JSON.stringify(v.schedule)!==JSON.stringify(prior.schedule))throw Error('Exact saved line cleanup unconfirmed; refresh before another change.');
    setView(v);setLive(v.liveBehavior);setAfter(v.afterHoursBehavior);setDirectTarget(v.directForward?.targetId??'');setConfirmed(false);setHours(null);setHoursReviewed(false);setForwardReviewed(false);
    setNote('Cleared the unused saved direct-forwarding binding. All answering, recording and ticket policies remain unchanged.');await onRefresh?.();
  }catch(e){if(!c.signal.aborted){setView(null);setForwardReviewed(false);setNote(e instanceof Error?e.message:'Unused forwarding binding cleanup unconfirmed.');}}
  finally{if(active.current===c)active.current=null;if(!c.signal.aborted)setBusy(false);}
 }
 const updateHours=(next:WeeklySchedule)=>{setHours(next);setHoursReviewed(false);};
 const validHours=!!hours&&!!hours.timezone.trim()&&scheduleDays.every(([day])=>hours.weekly[day].every((r,i,list)=>/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(r.open)&&/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(r.close)&&r.open<r.close&&(!i||list[i-1].close<=r.open)));
 const voicemailReady=view?.voicemailSetupState==='ready';
 const voicemailChangeBlocked=!!view&&after==='voicemail'&&view.afterHoursBehavior!=='voicemail'&&!voicemailReady;
 const voicemailReason=({ready:'Saved recording and processing settings permit this voicemail path; it is not a legal or live-provider verification.','line-recording-disabled':'Recording is disabled for this number.','profile-permission-unavailable':'The assigned receptionist does not have recognized recording permission.','processing-policy-unavailable':'The saved processing policy does not support the existing voicemail callback.','explicit-consent-required':'The saved policy requires explicit caller consent; the closed-hours voicemail path does not yet provide that consent step.'})[view?.voicemailSetupState??'profile-permission-unavailable'];
 const displayedVoicemailReason=view?.voicemailSetupState?voicemailReason:'Current voicemail readiness is unconfirmed. Refresh the exact settings before relying on voicemail.';
 const eligible=!!view&&liveChoices.some(([id])=>id===live)&&afterChoices.some(([id])=>id===after)&&(live!=='ai_screen_then_transfer'||view.verifiedTargets.length>0)&&!voicemailChangeBlocked&&(!direct||view.directForwardSetupAvailable===true&&view.verifiedTargets.some(t=>t.id===directTarget&&t.directEligible===true));
 return <section aria-label="Selected number answering policy" style={{display:'grid',gap:8,minWidth:0}}>
  <p style={{margin:0}}>Configure what the selected number does during and outside its saved business hours. This does not activate the line or change recording, consent or any provider settings. Weekly business hours have a separate reviewed save.</p>
  <button type="button" style={button} disabled={disabled||busy} onClick={()=>void act()}>Load exact answering policy</button>
  {view&&<>
   <div style={{display:'flex',gap:10,alignItems:'center',minWidth:0}}><PhoneCall size={22} color="#5eead4" aria-hidden="true"/><div><small style={{color:'#99f6e4',fontWeight:700}}>CURRENT SAVED HANDLING</small><strong style={{display:'block'}}>Saved line v{view.lineVersion} / workflow revision {view.flowVersion}</strong></div></div>
   <div aria-label="Current saved handling, before edits" style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,190px),1fr))',gap:8}}>
    <div style={{border:'1px solid #39716d',borderRadius:10,padding:10,minWidth:0}}><small>During business hours</small><strong style={{display:'block'}}>{liveChoices.find(([id])=>id===view.liveBehavior)?.[1]??view.liveBehavior.replaceAll('_',' ')}</strong>{view.liveBehavior==='forward_only'&&<span >{view.directForward?.targetId?view.directForward.targetLabel:'No unique verified destination confirmed'}</span>}</div>
    <div style={{border:'1px solid #39716d',borderRadius:10,padding:10,minWidth:0}}><small>Outside business hours</small><strong style={{display:'block'}}>{afterChoices.find(([id])=>id===view.afterHoursBehavior)?.[1]??view.afterHoursBehavior.replaceAll('_',' ')}</strong>{view.afterHoursBehavior==='forward'&&<span >{view.directForward?.targetId?view.directForward.targetLabel:'No unique verified destination confirmed'}</span>}</div>
   </div>
   <p>{view.alwaysOpen?'Always-open schedule':'Business hours '+(view.businessHoursOpen?'open':'closed')+' at last check'} ({view.schedule?.timezone??view.timezone}). Existing receptionist fallback: {view.fallbackBehavior.replaceAll('_',' ')}.</p>
   <p>Recording {view.recordingEnabled?'enabled':'disabled'}; recording consent {view.recordingConsentRequired?'required':'not required'} (unchanged). Security Confirmation is a separate optional caller-routing step, not account authentication.</p>
   <strong>Make a reviewed change</strong><p style={{margin:0,color:semantic.textMuted}}>Set the two answering modes first. Detailed destination availability and weekly hours are below.</p>
   <label>During business hours<select style={field} value={live} disabled={busy||disabled} onChange={e=>{setLive(e.target.value);setConfirmed(false);}}>
    {!liveChoices.some(([id])=>id===live)&&<option value={live}>Current saved mode: {live.replaceAll('_',' ')}</option>}
    {liveChoices.map(([id,label])=><option key={id} value={id} disabled={id==='forward_only'&&view.directForwardSetupAvailable!==true&&view.liveBehavior!==id}>{label}</option>)}
   </select></label>
   <label>Outside business hours<select style={field} value={after} disabled={busy||disabled} onChange={e=>{setAfter(e.target.value);setConfirmed(false);}}>
    {!afterChoices.some(([id])=>id===after)&&<option value={after}>Current saved mode: {after.replaceAll('_',' ')}</option>}
    {afterChoices.map(([id,label])=><option key={id} value={id} disabled={id==='voicemail'&&!voicemailReady&&view.afterHoursBehavior!=='voicemail'||id==='forward'&&view.directForwardSetupAvailable!==true&&view.afterHoursBehavior!==id}>{label}{id==='voicemail'&&!voicemailReady?' (currently unavailable)':''}</option>)}
   </select></label>
   {direct&&<fieldset style={{display:'grid',gap:8,minWidth:0}}><legend>Direct forwarding destination</legend>
     <p>Choose one currently verified external human-help destination for both selected direct-forward periods. The AI receptionist is not used in those periods; any enabled caller Security Confirmation still applies. The saved destination's availability is checked at call time. This save never places a call or activates a number.</p>
     {view.directForwardSetupAvailable!==true?<p role="status">A new direct-forwarding policy is available only when recording is already disabled. This form never changes recording or consent settings. Choose another answering mode or separately review recording policy.</p>:<label>Verified direct forwarding destination<select style={field} value={directTarget} disabled={busy||disabled} onChange={e=>{setDirectTarget(e.target.value);setConfirmed(false);}}><option value="">Choose destination</option>{view.verifiedTargets.filter(t=>t.directEligible===true).map(t=><option key={t.id} value={t.id}>{t.label} ({t.scheduleOpen===true?'scheduled open':t.scheduleOpen===false?'outside scheduled hours':'hours unconfirmed'})</option>)}</select></label>}
     {!view.verifiedTargets.some(t=>t.directEligible===true)&&<p>No unique verified external destination is available. Review human-help verification first; saved business lines cannot forward to themselves or one another here.</p>}
   </fieldset>}
   <div style={{border:"1px solid #39716d",borderRadius:10,padding:12,display:"grid",gap:8,minWidth:0}}>
   <label><input type="checkbox" checked={confirmed} disabled={busy||disabled} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed this exact line's answering and after-hours behavior. This changes saved future call handling only.</label>
   <button type="button" style={button} disabled={busy||disabled||!confirmed||!eligible||live===view.liveBehavior&&after===view.afterHoursBehavior&&(!direct||directTarget===view.directForward?.targetId)} onClick={()=>void act(true)}>Save reviewed answering policy</button>
   </div>
   <div style={{...cardStyle,padding:10}} aria-label="After-hours voicemail readiness"><strong>{voicemailReady?'Voicemail settings available':view.voicemailSetupState?'Voicemail is not available with the saved settings':'Voicemail readiness unconfirmed'}</strong><p>{displayedVoicemailReason}</p>
    {!voicemailReady&&<><p>Choose a supported closed-hours path instead. If voicemail remains saved, callers receive an honest unavailable message and no recording. No recording or consent permissions are altered here.</p>
    <div style={{display:'flex',flexWrap:'wrap',gap:6}}><button type="button" style={button} disabled={busy||disabled} onClick={()=>{setAfter('ai_intake');setConfirmed(false);}}>Use after-hours AI intake</button><button type="button" style={button} disabled={busy||disabled} onClick={()=>{setAfter('hangup');setConfirmed(false);}}>End after closed-hours greeting</button></div></>}
   </div>
   <p>{view.verifiedTargets.length?view.verifiedTargets.length+' saved verified tenant transfer destinations. Scheduled availability is checked when an AI transfer is offered and attempted. These are not exclusive assignments to this line and do not prove live availability.':'No currently verified external human-help destination. Transfer mode cannot be saved.'}</p>
   {view.verifiedTargets.length>0&&<section aria-label="Saved verified tenant transfer destinations" style={{display:'grid',gap:6,minWidth:0}}>
    {view.checkedAt&&Number.isFinite(Date.parse(view.checkedAt))&&<p style={{margin:0}}>Hours checked {new Date(view.checkedAt).toLocaleString()} (line timezone {view.timezone}). A scheduled-open destination is not confirmation a person will answer.</p>}
    {view.verifiedTargets.every(t=>t.scheduleOpen===false)&&<p role="status">Every listed verified destination is outside its scheduled hours. Review available hours or the receptionist's fallback before relying on transfer.</p>}
    {view.verifiedTargets.map(target=><div key={target.id} style={{...cardStyle,padding:8,minWidth:0}}><strong>{target.label}</strong> <span>{target.scheduleOpen===true?'Scheduled open':target.scheduleOpen===false?'Outside scheduled hours':'Current scheduled status unconfirmed'}</span>
      <TransferTargetAvailability target={target} disabled={busy||disabled} onRefresh={async()=>{await act();await onRefresh?.();}}/>
    </div>)}</section>}

   {view.directForward?.configured&&<details style={{...cardStyle,padding:10,minWidth:0}}><summary>Saved direct forwarding binding</summary>
    <p>{view.directForward.targetLabel??'Previously saved destination (exact verified match unconfirmed)'}. {view.directForward.usedBy.length?'Used for '+view.directForward.usedBy.join(' and ')+' direct forwarding; it cannot be cleared while these modes are saved.':'Unused by the current business-hours or after-hours policy.'}</p>
    {view.directForward.canClear&&<><p>Clearing this unused binding can release a destination retirement blocker. It does not retire the destination, change any active routing, place a call, or alter recording policy.</p>
     <label><input type="checkbox" checked={forwardReviewed} disabled={busy||disabled} onChange={e=>setForwardReviewed(e.target.checked)}/> I reviewed this number's saved answering modes and no longer need this unused forwarding binding.</label>
     <button type="button" style={button} disabled={busy||disabled||!forwardReviewed} onClick={()=>void clearUnusedForward()}>Clear unused direct forwarding binding</button></>}
   </details>}
   {view.schedule!==undefined&&<fieldset style={{display:'grid',gap:8,minWidth:0}}><legend>Weekly business hours for this number</legend>
    {view.schedule&&!view.schedule.always&&<ul style={{margin:0,paddingInlineStart:20}}>{scheduleDays.map(([day,label])=><li key={day}>{label}: {view.schedule!.weekly[day].map(r=>r.open+' - '+r.close).join(', ')||'Closed'}</li>)}</ul>}
    {view.schedule===null&&<p>Existing schedule cannot be edited in place. Review and explicitly replace it instead.</p>}
    <button type="button" style={button} disabled={busy||disabled} onClick={()=>updateHours(view.schedule?JSON.parse(JSON.stringify(view.schedule)) as WeeklySchedule:blankSchedule(view.timezone))}>{view.schedule===null?'Review replacement business hours':'Edit weekly business hours'}</button>
    {hours&&<>
    <label>Schedule timezone (IANA name)<input style={field} value={hours.timezone} onChange={e=>updateHours({...hours,timezone:e.target.value})} disabled={busy||disabled} placeholder="America/New_York"/></label>
    <label><input type="checkbox" checked={hours.always} disabled={busy||disabled} onChange={e=>updateHours({...blankSchedule(hours.timezone),always:e.target.checked})}/> Open 24 hours every day (clears weekly intervals)</label>
    {!hours.always&&<><p>Enter up to four separate same-day shifts per day, in time order. Empty days are closed; overnight intervals cannot be entered here.</p>
    {scheduleDays.map(([day,label])=><section key={day} style={{display:'grid',gap:4}}><strong>{label}</strong>{hours.weekly[day].map((interval,i)=><div key={i} style={{display:'grid',gridTemplateColumns:'repeat(2,minmax(0,1fr))',gap:4}}>
     {(['open','close'] as const).map(type=><label key={type}>{label} {type} {i+1}<input type="time" style={field} value={interval[type]} disabled={busy||disabled} onChange={e=>updateHours({...hours,weekly:{...hours.weekly,[day]:hours.weekly[day].map((r,j)=>j===i?{...r,[type]:e.target.value}:r)}})}/></label>)}
     <button type="button" style={button} disabled={busy||disabled} onClick={()=>updateHours({...hours,weekly:{...hours.weekly,[day]:hours.weekly[day].filter((_,j)=>j!==i)}})}>Remove {label} shift {i+1}</button></div>)}
     <button type="button" style={button} disabled={busy||disabled||hours.weekly[day].length>=4} onClick={()=>updateHours({...hours,weekly:{...hours.weekly,[day]:[...hours.weekly[day],{open:'09:00',close:'17:00'}]}})}>Add {label} shift</button></section>)}</>}
    <label><input type="checkbox" checked={hoursReviewed} disabled={busy||disabled} onChange={e=>setHoursReviewed(e.target.checked)}/> I reviewed all days and the timezone for this selected number. Outside these hours its saved after-hours policy applies.</label>
    <button type="button" style={button} disabled={busy||disabled||!hoursReviewed||!validHours||JSON.stringify(hours)===JSON.stringify(view.schedule)} onClick={()=>void act(true,true)}>Save reviewed weekly business hours</button>
    <button type="button" style={button} disabled={busy||disabled} onClick={()=>{setHours(null);setHoursReviewed(false);}}>Cancel schedule edit</button>
    </>}
   </fieldset>}
   {view.schedule&&otherLines.length>0&&<CopySavedBusinessHours key={view.digest} tenant={tenant} source={view} lines={otherLines} disabled={busy||disabled||!!hours} onSaved={async()=>{await act();await onRefresh?.();}}/>}
   <p>Human-help verification is managed under Advanced setup, human help and alerts. An AI receptionist may still offer human help if its separate fallback is set to transfer.</p>
   <button type="button" style={button} disabled={busy||disabled} onClick={onHumanHelp}>Review receptionist fallback behavior</button>
  </>}{note&&<p role="status">{note}</p>}
 </section>;
}
