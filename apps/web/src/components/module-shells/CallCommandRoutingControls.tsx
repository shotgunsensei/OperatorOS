'use client';

import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {aiHistoryOutcome,carrierHistoryOutcome,safeRealtimeFailureReference} from './callcommand-live-history';
import {cardStyle,semantic} from '@/lib/design-tokens';

type Row=Record<string,any>;
const panel={...cardStyle,display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere' as const};
const field={width:'100%',minHeight:44,boxSizing:'border-box' as const,background:'#061117',color:semantic.text,border:'1px solid #39716d',borderRadius:8,padding:9};
const button={minHeight:44,background:'#102630',color:semantic.text,border:'1px solid #39716d',borderRadius:8,padding:'8px 12px',cursor:'pointer',whiteSpace:'normal' as const};
const savedTicketLabels:Record<string,string>={none:'Manual review',techdeck:'TechDeck support',tradeflowkit:'TradeFlowKit service',pulsedesk:'PulseDesk operations',email:'External intake email',webhook:'External signed HTTPS API'};
const savedCallerLabels:Record<string,string>={'not-configured':'Not configured',disabled:'Disabled',enabled:'Enabled — codes or guest','enabled-no-active-codes':'Enabled — no active codes','workflow-changed':'Workflow changed — caller review required','review-required':'Caller policy review required'};
export function lineRoutingSummary(line:Row|undefined,flow:Row|undefined){
 const exact=!!line&&!!flow&&flow.id===line.activeFlowId&&flow.status==='active'&&Number.isSafeInteger(flow.activeVersion)&&flow.activeVersion===line.routingFlowVersion;
 const state=line?.ticketPreferenceState,preference=line?.ticketPreference,caller=line?.callerConfirmationState;
 const destination=exact?(state==='unconfigured'?'No saved preference':state==='manual'&&preference==='none'?'Manual review':state==='saved-preference'&&typeof preference==='string'&&Object.hasOwn(savedTicketLabels,preference)&&preference!=='none'?savedTicketLabels[preference]:state==='review-required'?'Preference requires review':'Current preference not verified'):flow?'Refresh saved preference':'No published assignment';
 const callerStatus=exact&&typeof caller==='string'&&Object.hasOwn(savedCallerLabels,caller)?savedCallerLabels[caller]:flow?'Current caller policy not verified':'Select a published workflow first';
 return {destination,callerStatus,callerNeedsReview:exact&&['workflow-changed','review-required','enabled-no-active-codes'].includes(caller),destinationNeedsReview:exact&&['unconfigured','review-required'].includes(state)};
}
export function assignableLine(line:Row){return line.status!=='archived'&&line.lifecycleState!=='RELEASED'&&line.lifecycleState!=='RELEASE_PENDING'&&line.routingMode!=='msp';}
export function lineLabel(line:Row){return `${line.name??line.friendlyName??'Business number'} (${line.phoneMasked??'Number hidden'})`;}
export function assignedLines(lines:Row[],id:string,kind:'profile'|'flow'){
 return lines.filter(line=>line.status!=='archived'&&line.lifecycleState!=='RELEASED'&&String(line[kind==='profile'?'profileId':'activeFlowId']??'')===id);
}
export function RoutingAssignments({lines,profiles,flows,canAdmin,busy,onSave,onRefresh}:{lines:Row[];profiles:Row[];flows:Row[];canAdmin:boolean;busy:boolean;onSave:(line:Row,profileId:string,flowId:string)=>Promise<unknown>;onRefresh?:()=>Promise<unknown>}){
 const eligible=lines.filter(assignableLine);
 const [selected,setSelected]=useState('');
 const line=eligible.find(x=>x.id===selected)??(eligible.length===1?eligible[0]:undefined);
 return <section aria-label="Current incoming call assignments" style={panel}>
  <h2 style={{margin:0}}>Current incoming call assignments</h2>
  <p style={{margin:0}}>Each phone number has its own receptionist and published workflow. The assignment saved on the number is its default; available configurations do not answer by themselves.</p>
  {!eligible.length?<p>No saved phone line is available to assign.</p>:<div style={{display:'grid',gap:6}}>{eligible.map(x=><div key={x.id} style={{border:'1px solid #315579',padding:10,borderRadius:8}}><strong>{lineLabel(x)}</strong><div>Receptionist: {profiles.find(p=>p.id===x.profileId)?.name??'Unassigned'}</div><div>Workflow: {flows.find(f=>f.id===x.activeFlowId)?.name??'Unassigned'}</div><small>Saved assignment, not confirmation of a successful conversation.</small></div>)}</div>}
  {eligible.length>0&&<label>Choose phone line to change<select style={field} disabled={!canAdmin||busy} value={line?.id??''} onChange={e=>setSelected(e.target.value)}><option value="">Select phone line</option>{eligible.map(x=><option key={x.id} value={x.id}>{lineLabel(x)}</option>)}</select></label>}
  {line&&<AssignmentEditor key={`${line.id}:${line.version}:${line.profileId}:${line.activeFlowId}`} line={line} profiles={profiles} flows={flows} canAdmin={canAdmin} busy={busy} onSave={onSave} onRefresh={onRefresh}/>}
 </section>;
}
type PreservedAssignmentReview={lineId:string;lineName:string;lineVersion:number;oldFlowId:string;oldFlowName:string;oldFlowVersion:number;flowId:string;flowName:string;flowVersion:number;profileId:string;profileName:string;profileVersion:number;policyRevision:number;activeAssociations:number;eligible:boolean;reason:string|null;digest:string};
export function AssignmentEditor({line,profiles,flows,canAdmin,busy,onSave,onRefresh,requestedProfileId,requestedFlowId}:{line:Row;profiles:Row[];flows:Row[];canAdmin:boolean;busy:boolean;onSave:(line:Row,profileId:string,flowId:string)=>Promise<unknown>;onRefresh?:()=>Promise<unknown>;requestedProfileId?:string;requestedFlowId?:string}){
 const availableProfiles=profiles.filter(x=>x.status==='active');
 const publishedFlows=flows.filter(x=>x.status==='active'&&Number.isSafeInteger(x.activeVersion)&&x.activeVersion>0);
 const [profile,setProfile]=useState(availableProfiles.some(x=>x.id===requestedProfileId)?requestedProfileId!:String(line.profileId??'')),[flow,setFlow]=useState(publishedFlows.some(x=>x.id===requestedFlowId)?requestedFlowId!:String(line.activeFlowId??'')),[review,setReview]=useState<PreservedAssignmentReview|null>(null),[confirmed,setConfirmed]=useState(false),[checking,setChecking]=useState(false),[note,setNote]=useState('');
 const tenant=getActiveTenantId()??'',controller=useRef<AbortController|null>(null);useEffect(()=>()=>controller.current?.abort(),[tenant]);
 const changed=profile!==String(line.profileId??'')||flow!==String(line.activeFlowId??'');
 const valid=availableProfiles.some(x=>x.id===profile)&&publishedFlows.some(x=>x.id===flow)&&Number.isSafeInteger(line.version);
 const carry=line.callerConfirmationEnabled===true&&flow!==String(line.activeFlowId??'');
 const blocked=!canAdmin||busy||checking;
 function choose(k:'profile'|'flow',value:string){if(k==='profile')setProfile(value);else setFlow(value);setReview(null);setConfirmed(false);setNote('');}
 async function preserve(save=false){
  if(blocked||controller.current||!tenant||getActiveTenantId()!==tenant||!carry||!valid||save&&(!review?.eligible||!confirmed))return;
  const c=new AbortController();controller.current=c;setChecking(true);setNote('');
  const path='/api/modules/callcommand-ai/product/security-confirmation/lines/'+encodeURIComponent(String(line.id))+'/preserve-assignment';
  try{
   const r=await fetch(path+(save?'':'?'+new URLSearchParams({profileId:profile,flowId:flow})),{method:save?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenant,...(save?{'Content-Type':'application/json'}:{})},...(save?{body:JSON.stringify({profileId:profile,flowId:flow,digest:review!.digest,confirmed:true,keepCallerConfirmation:true})}:{})}),v=await r.json();
   if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store'))throw Error(typeof v.error==='string'?v.error:'Could not verify current caller policy and assignment.');
   if(save){
    if(!review||v.lineId!==line.id||v.lineVersion!==line.version+1||v.profileId!==profile||v.flowId!==flow||v.flowVersion!==review.flowVersion||v.policyRevision!==review.policyRevision+1||v.enabled!==true)throw Error('Exact saved assignment and caller policy unconfirmed. Refresh saved settings.');
    setReview(null);setConfirmed(false);setNote('Saved the new workflow and retained enabled caller confirmation on this number. Review its ticket destination separately.');
    try{await onRefresh?.();}catch{setNote('New assignment and retained caller confirmation were verified. Refresh the workspace to update its saved numbers.');}
   }else{
    if(v.lineId!==line.id||v.lineVersion!==line.version||v.profileId!==profile||v.flowId!==flow||v.oldFlowId!==line.activeFlowId||typeof v.profileName!=='string'||typeof v.oldFlowName!=='string'||typeof v.flowName!=='string'||![v.oldFlowVersion,v.flowVersion,v.profileVersion,v.policyRevision].every((n:unknown)=>Number.isSafeInteger(n)&&Number(n)>0)||!Number.isSafeInteger(v.activeAssociations)||v.activeAssociations<0||v.activeAssociations>500+1||typeof v.eligible!=='boolean'||!/^[a-f0-9]{64}$/.test(v.digest)||v.reason!==null&&typeof v.reason!=='string')throw Error('Exact assignment review could not be verified.');
    setReview(v);setConfirmed(false);
   }
  }catch(e){if(!c.signal.aborted){setReview(null);setConfirmed(false);setNote(e instanceof Error?e.message:'Exact change unconfirmed. Refresh saved line settings.');}}
  finally{if(controller.current===c){controller.current=null;setChecking(false);}}
 }
 return <div style={{display:'grid',gap:8}}>
  {(requestedProfileId||requestedFlowId)&&<p role="status" style={{margin:0}}>Requested selection is a draft only. The existing number still uses its saved default until you explicitly save this assignment.</p>}
  <label>Receptionist for this number<select style={field} disabled={blocked} value={availableProfiles.some(x=>x.id===profile)?profile:''} onChange={e=>choose('profile',e.target.value)}><option value="">Choose an available receptionist</option>{availableProfiles.map(x=><option key={x.id} value={x.id}>{x.name}{x.id===line.profileId?' (current default)':''}</option>)}</select></label>
  <label>Workflow for this number<select style={field} disabled={blocked} value={publishedFlows.some(x=>x.id===flow)?flow:''} onChange={e=>choose('flow',e.target.value)}><option value="">Choose a published workflow</option>{publishedFlows.map(x=><option key={x.id} value={x.id}>{x.name}{x.id===line.activeFlowId?' (current default)':''}</option>)}</select></label>
  <small>Saving changes the routing assignment for the next calls after any unfinished live call is reconciled. It does not buy a number, change provider configuration, activate live calling, or create a ticket.</small>
  {carry&&<div style={{...cardStyle,padding:9,display:'grid',gap:8}}><strong>Keep existing caller code matching on this number</strong><p style={{margin:0}}>Changing a published workflow normally requires a separate caller policy review. Review the exact current and new revision here to keep matching enabled without changing callers or codes. If the current policy is already stale, review its Security Confirmation settings in line setup before changing the workflow.</p>
    <button type="button" style={button} disabled={blocked||!valid||!changed} onClick={()=>void preserve()}>Review new workflow and existing caller confirmation</button>
    {review&&<><p>{review.oldFlowName} / revision {review.oldFlowVersion} → {review.flowName} / revision {review.flowVersion}. Receptionist: {review.profileName}. {review.activeAssociations} active caller associations, unchanged.</p>{review.reason&&<p role="status">{review.reason}</p>}
    {review.eligible&&<><label><input type="checkbox" checked={confirmed} disabled={blocked} onChange={e=>setConfirmed(e.target.checked)}/> Keep this number's existing caller confirmation enabled on the exact new published revision. No caller code changes.</label><button type="button" style={button} disabled={blocked||!confirmed} onClick={()=>void preserve(true)}>Save selected assignment and retain caller confirmation</button></>}</>}
  </div>}
  {canAdmin&&!carry?<button style={button} disabled={blocked||!valid||!changed} onClick={()=>void onSave(line,profile,flow)}>Save selected phone line assignment</button>:!canAdmin?<small>An organization administrator can change this assignment.</small>:null}
  {note&&<p role="status">{note}</p>}
 </div>;
}
type ConfigurationLabelView={kind:'line'|'workflow';id:string;name:string;version:number;activeVersion:number|null;affectedLines:{id:string;name:string;version:number}[];digest:string};
export function ConfigurationLabel({kind,item,disabled,onRefresh}:{kind:'line'|'workflow';item:Row;disabled:boolean;onRefresh?:()=>Promise<unknown>}){
 const tenant=getActiveTenantId()??'',active=useRef<AbortController|null>(null),[view,setView]=useState<ConfigurationLabelView|null>(null),[name,setName]=useState(''),[confirmed,setConfirmed]=useState(false),[loading,setLoading]=useState(false),[note,setNote]=useState('');
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setView(null);setName('');setConfirmed(false);setLoading(false);setNote('');};const hidden=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hidden);
 return()=>{active.current?.abort();window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hidden);};},[tenant,item.id,item.version,item.name]);
 const ready=!!view&&confirmed&&name.trim()!==view.name&&name.trim().length>0&&name.trim().length<=(kind==='line'?120:160);
 async function act(save=false){if(disabled||active.current||!tenant||getActiveTenantId()!==tenant||!navigator.onLine||document.visibilityState!=='visible'||save&&!ready)return;
  const c=new AbortController();active.current=c;setLoading(true);setConfirmed(false);setNote('');
  try{const r=await fetch('/api/modules/callcommand-ai/product/ticket-routing/configuration-label/'+kind+'/'+encodeURIComponent(String(item.id)),{method:save?'PATCH':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenant,...(save?{'Content-Type':'application/json'}:{})},...(save?{body:JSON.stringify({digest:view!.digest,name:name.trim(),confirmed:true})}:{})}),v=await r.json() as ConfigurationLabelView;
   if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||v.kind!==kind||v.id!==item.id||!Number.isSafeInteger(v.version)||typeof v.name!=='string'||v.name!==(save?name.trim():item.name)||v.version!==Number(item.version)+(save&&kind==='line'?1:0)||v.activeVersion!==(kind==='line'?null:item.activeVersion)||!Array.isArray(v.affectedLines)||v.affectedLines.length>100||v.affectedLines.some(l=>!l||!/^[a-f0-9-]{36}$/i.test(l.id)||typeof l.name!=='string'||!Number.isSafeInteger(l.version))||!/^[a-f0-9]{64}$/.test(v.digest))throw Error('Exact saved label unavailable or changed. Refresh before another request.');
   if(save){setView(null);setNote('Saved the recognizable label. No assignment, workflow revision or provider settings changed.');await onRefresh?.();}
   else {setView(v);setName(v.name);}
  }catch(e){if(!c.signal.aborted){setView(null);setNote(e instanceof Error?e.message:'Saved label unconfirmed.');}}
  finally{if(active.current===c){active.current=null;setLoading(false);}}
 }
 return <details style={{maxWidth:'100%'}}><summary>{kind==='line'?'Rename this business number label':'Rename published workflow label'}</summary><p>Only the OperatorOS display label changes. Existing assignments and history are retained.</p><button style={button} type="button" disabled={disabled||loading} onClick={()=>void act()}>Review current saved label</button>
 {view&&<div style={{display:'grid',gap:6}}><label>New saved label<input style={field} maxLength={kind==='line'?120:160} value={name} disabled={disabled||loading} onChange={e=>{setName(e.target.value);setConfirmed(false);}}/></label>
   <p>{view.affectedLines.length?view.affectedLines.map(l=>l.name).join(', '):'No saved number currently uses this workflow.'}</p><label><input type="checkbox" checked={confirmed} disabled={disabled||loading} onChange={e=>setConfirmed(e.target.checked)}/> Save this exact display label only.</label>
   <button style={button} type="button" disabled={disabled||loading||!ready} onClick={()=>void act(true)}>Save reviewed display label</button></div>}{note&&<p role="status">{note}</p>}</details>;
}
export function ArchiveRouteButton({kind,item,canAdmin,busy,bound,onArchive}:{kind:'receptionist'|'workflow';item:Row;canAdmin:boolean;busy:boolean;bound:boolean;onArchive:()=>Promise<unknown>}){
 const [confirm,setConfirm]=useState(false);
 if(!canAdmin)return null;
 if(bound)return <small>Reassign the linked number before archiving.</small>;
 return confirm?<div role="group" aria-label={`Confirm archive ${item.name}`} style={{display:'grid',gap:5}}><small>Remove from available configurations? Existing calls, revisions and tickets stay in history.</small><button style={button} disabled={busy} onClick={()=>void onArchive()}>Confirm archive {kind}</button><button style={button} disabled={busy} onClick={()=>setConfirm(false)}>Cancel</button></div>:<button style={button} aria-label={`Archive ${kind} ${item.name}`} disabled={busy} onClick={()=>setConfirm(true)}>Archive</button>;
}

type BasicDraftReview={flowId:string;name:string;version:number;eligible:boolean;taskTitle:string|null;reasons:string[];reviewDigest:string};
export function PublishBasicDraft({item,disabled,onRefresh}:{item:Row;disabled:boolean;onRefresh:()=>Promise<unknown>}){
 const tenant=getActiveTenantId()??'',controller=useRef<AbortController|null>(null),[view,setView]=useState<BasicDraftReview|null>(null),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[pending,setPending]=useState(false),[note,setNote]=useState(''),[draftName,setDraftName]=useState(''),[taskTitle,setTaskTitle]=useState('');
 useEffect(()=>{const clear=()=>{controller.current?.abort();controller.current=null;setView(null);setConfirmed(false);setBusy(false);setPending(false);setNote('');setDraftName('');setTaskTitle('');};const hidden=()=>{if(document.visibilityState!=='visible')clear();};
  window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hidden);
  return()=>{controller.current?.abort();window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hidden);};},[tenant,item.id,item.version]);
 const path='/api/modules/callcommand-ai/product/ticket-routing/draft-workflows/'+encodeURIComponent(String(item.id))+'/publish';
 const changed=!!view&&(draftName!==view.name||taskTitle!==view.taskTitle);
 const validEdit=!!view?.eligible&&changed&&draftName.trim().length>0&&draftName.trim().length<=160&&taskTitle.trim().length>0&&taskTitle.trim().length<=160;
 async function saveEdit(){
  if(!validEdit||disabled||busy||pending||controller.current||!tenant||getActiveTenantId()!==tenant||!navigator.onLine||document.visibilityState!=='visible')return;
  const c=new AbortController();controller.current=c;setBusy(true);setPending(true);setConfirmed(false);setNote('');
  const name=draftName.trim(),title=taskTitle.trim();
  try{const r=await fetch(path.replace(/\/publish$/,'/basic-details'),{method:'PATCH',cache:'no-store',credentials:'same-origin',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenant,'Content-Type':'application/json'},body:JSON.stringify({reviewDigest:view!.reviewDigest,confirmed:true,name,taskTitle:title})}),data=await r.json();
   if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||data.flowId!==item.id||data.name!==name||data.taskTitle!==title||data.version!==view!.version+1||data.status!=='draft'||data.assigned!==false)throw Error('Exact draft edit unconfirmed.');
   setView(null);setPending(false);setNote('Saved a new unpublished revision of this same draft. Review the newly saved revision before publication.');await onRefresh();
  }catch{if(!c.signal.aborted){setView(null);setNote('Draft edit not confirmed. Refresh saved workflows before retrying.');}}
  finally{if(controller.current===c){controller.current=null;setBusy(false);}}
 }

 async function act(save=false){
  if(disabled||controller.current||!tenant||getActiveTenantId()!==tenant||!navigator.onLine||document.visibilityState!=='visible'||save&&(!view?.eligible||!confirmed||pending||changed))return;
  const c=new AbortController();controller.current=c;setBusy(true);setConfirmed(false);setNote('');if(save)setPending(true);
  try{const r=await fetch(path,{method:save?'POST':'GET',cache:'no-store',credentials:'same-origin',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenant,...(save?{'Content-Type':'application/json'}:{})},...(save?{body:JSON.stringify({reviewDigest:view!.reviewDigest,confirmed:true})}:{})}),data=await r.json();
   if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||data.flowId!==item.id||data.version!==item.version||data.name!==item.name)throw Error('Exact draft changed or unavailable. Refresh saved workflows before continuing.');
   if(save){if(data.status!=='active'||data.activeVersion!==view!.version||data.assigned!==false)throw Error('Exact draft publication unconfirmed.');
    setView(null);setPending(false);setNote('Published this existing draft. No number was assigned. Choose it separately in the saved number assignment when ready.');await onRefresh();}
   else{if(typeof data.eligible!=='boolean'||!Array.isArray(data.reasons)||data.reasons.some((x:unknown)=>typeof x!=='string')||!/^[a-f0-9]{64}$/.test(data.reviewDigest)||data.eligible&&(typeof data.taskTitle!=='string'||data.reasons.length))throw Error('Draft review unavailable.');
    setView(data);setDraftName(data.name);setTaskTitle(data.taskTitle??'');setPending(false);}
  }catch(e){if(!c.signal.aborted){setView(null);setNote(save?'Publication not confirmed. Refresh saved workflows before taking any further action.':e instanceof Error?e.message:'Draft review unavailable.');}}
  finally{if(controller.current===c){controller.current=null;setBusy(false);}}
 }
 return <details style={{flexBasis:'100%',minWidth:0}}><summary>Review and publish this existing draft</summary>
  <p>Make this exact internal follow-up workflow available for assignment. No incoming line, external destination or caller policy is changed.</p>
  <button type="button" style={button} disabled={disabled||busy||pending} onClick={()=>void act()}>Review saved basic draft</button>
  {pending&&<button style={button} type="button" disabled={busy||disabled} onClick={()=>void (async()=>{try{await onRefresh();if(getActiveTenantId()===tenant){setPending(false);setView(null);setNote('Saved workflows refreshed. If this draft is still unpublished, review it again.');}}catch{setNote('Saved workflows could not be refreshed; publication remains unconfirmed.');}})()}>Refresh saved workflows to verify publication</button>}
  {view&&<section aria-label="Exact existing draft publication review" style={{display:'grid',gap:8}}><strong>{view.name} - draft revision {view.version}</strong>
   {view.taskTitle&&<p>Internal follow-up task: {view.taskTitle}</p>}{view.reasons.map(reason=><p key={reason} role="status">{reason}</p>)}
   {view.eligible&&<><label>Draft workflow name<input style={field} maxLength={160} value={draftName} disabled={disabled||busy||pending} onChange={e=>{setDraftName(e.target.value);setConfirmed(false);}}/></label>
    <label>Internal task title<input style={field} maxLength={160} value={taskTitle} disabled={disabled||busy||pending} onChange={e=>{setTaskTitle(e.target.value);setConfirmed(false);}}/></label>
    <button type="button" style={button} disabled={disabled||busy||pending||!validEdit} onClick={()=>void saveEdit()}>Save reviewed draft changes</button>
    {changed&&<small>Save the edited draft, then review its new revision before publishing.</small>}
    <label><input type="checkbox" checked={confirmed} disabled={disabled||busy||changed} onChange={e=>setConfirmed(e.target.checked)}/> Publish this reviewed revision only. Assigning it to a business number is a separate action.</label>
    <button type="button" style={button} disabled={disabled||busy||!confirmed||pending||changed} onClick={()=>void act(true)}>Publish reviewed existing draft</button></>}
  </section>}{note&&<p role="status">{note}</p>}
 </details>;
}

type CleanupRow={id:string;kind:'profile'|'flow';name:string;status:string;version:number;activeVersion:number|null;legacyFallbackDefault:boolean;available:boolean;blocker:string|null;digest:string};
const cleanupReasons:Record<string,string>={CALLCOMMAND_ROUTE_ASSIGNED:'Assigned to a saved number',CALLCOMMAND_ROUTE_PENDING_SETUP:'Unfinished setup order',CALLCOMMAND_ROUTE_OPEN_CALL:'Unfinished call'};
export function UnusedRouteCleanup({canAdmin,disabled,onRefresh}:{canAdmin:boolean;disabled:boolean;onRefresh:()=>Promise<unknown>}){
 const tenant=getActiveTenantId()??'',path='/api/modules/callcommand-ai/product/route-cleanup';
 const [rows,setRows]=useState<CleanupRow[]|null>(null),[selected,setSelected]=useState<string[]>([]),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 const work=useRef<AbortController|null>(null);useEffect(()=>{setRows(null);setSelected([]);setConfirmed(false);return()=>work.current?.abort();},[tenant]);
 const key=(row:CleanupRow)=>row.kind+':'+row.id;
 const chosen=rows?.filter(r=>selected.includes(key(r))&&r.available)??[];
 async function run(save=false){if(!canAdmin||disabled||work.current||getActiveTenantId()!==tenant||save&&(!confirmed||chosen.length!==selected.length||!chosen.length))return;
   const c=new AbortController();work.current=c;setBusy(true);setNote('');setConfirmed(false);
   const selection=chosen.map(({id,kind,digest})=>({id,kind,digest}));
   try{const r=await fetch(path,{method:save?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenant,...(save?{'Content-Type':'application/json'}:{})},...(save?{body:JSON.stringify({confirmed:true,selection})}:{})});
     if(c.signal.aborted||getActiveTenantId()!==tenant)return;const v=await r.json();if(!r.ok||!r.headers.get('cache-control')?.includes('no-store'))throw Error(typeof v.error==='string'?v.error:'Could not verify current cleanup state.');
     if(save){if(!Array.isArray(v.archived)||v.archived.length!==selection.length||selection.some(x=>!v.archived.some((a:any)=>a.id===x.id&&a.kind===x.kind&&a.archived===true)))throw Error('Archive result unconfirmed. Reload saved configurations before another action.');
       setRows(prev=>prev?.map(row=>selection.some(x=>x.id===row.id&&x.kind===row.kind)?{...row,status:'archived',available:false}:row)??null);setSelected([]);setNote('Archived '+selection.length+' unused configurations. Existing call, ticket and workflow history remains.');
       try{await onRefresh();}catch{setNote('Archive was confirmed. Refresh the workspace to update its remaining configurations.');}
     }else{if(!Array.isArray(v.configurations)||v.configurations.length>300||v.configurations.some((row:CleanupRow)=>!row||!['profile','flow'].includes(row.kind)||typeof row.name!=='string'||!/^[0-9a-f-]{36}$/i.test(row.id)||!Number.isSafeInteger(row.version)||typeof row.available!=='boolean'||!['active','paused','draft','archived'].includes(row.status)||!/^([a-f0-9]{64})$/.test(row.digest))||new Set(v.configurations.map(key)).size!==v.configurations.length)throw Error('Could not verify current configuration list.');setRows(v.configurations);setSelected([]);}
   }catch(e){if(!c.signal.aborted){setRows(null);setSelected([]);setNote(e instanceof Error?e.message:'Cleanup unconfirmed. Reload before choosing again.');}}finally{if(work.current===c)work.current=null;if(!c.signal.aborted)setBusy(false);}}
 if(!canAdmin)return null;
 return <details style={panel}><summary>Clean up unused receptionists and workflows</summary><section aria-label="Unused configuration cleanup" style={{display:'grid',gap:9,minWidth:0}}><p style={{margin:0}}>Choose only verified unused settings. Archived entries are removed from answering choices, not deleted from past calls or tickets. Assigned lines, unfinished setup and unfinished calls remain protected.</p><button type="button" style={button} disabled={disabled||busy} onClick={()=>void run()}>Review saved configurations for cleanup</button>
 {rows&&<>{!rows.some(r=>r.status!=='archived')&&<p>No remaining configurations.</p>}{rows.filter(r=>r.status!=='archived').map(row=><label key={key(row)} style={{border:'1px solid #315579',padding:9,borderRadius:8,minHeight:44,overflowWrap:'anywhere'}}><input type="checkbox" checked={selected.includes(key(row))} disabled={disabled||busy||!row.available||selected.length>=20&&!selected.includes(key(row))} onChange={e=>{setSelected(prev=>e.target.checked?[...prev,key(row)]:prev.filter(k=>k!==key(row)));setConfirmed(false);}}/> <strong>{row.name}</strong><br/>{row.kind==='profile'?'Receptionist':'Workflow'} / {row.status}{row.kind==='flow'&&row.activeVersion?' / revision '+row.activeVersion:''}<br/><small>{row.available?'Available to archive':cleanupReasons[row.blocker??'']??'Unavailable'}{row.legacyFallbackDefault?' / Legacy provisioning default will be cleared if archived.':''}</small></label>)}
 <label><input type="checkbox" checked={confirmed} disabled={disabled||busy||!chosen.length} onChange={e=>setConfirmed(e.target.checked)}/> Archive only the {chosen.length} selected unused configurations. Do not delete their history.</label><button type="button" style={button} disabled={disabled||busy||!confirmed||!chosen.length} onClick={()=>void run(true)}>Archive selected unused configurations</button>
 {rows.some(r=>r.status==='archived')&&<details><summary>Archived history ({rows.filter(r=>r.status==='archived').length})</summary><ul>{rows.filter(r=>r.status==='archived').map(row=><li key={key(row)}>{row.name} - {row.kind==='profile'?'Receptionist':'Workflow'} (retained){row.kind==='flow'&&<ArchivedWorkflowDraftCopy key={tenant+':'+row.id} tenant={tenant} row={row} disabled={disabled||busy} onRefresh={onRefresh}/>}</li>)}</ul></details>}</>}{note&&<p role="status">{note}</p>}</section></details>;
}

type ArchivedDraftReview={sourceId:string;sourceName:string;sourceVersion:number;eligible:boolean;taskTitle:string|null;digest:string};
type ArchivedDraftCommand={name:string;digest:string;requestId:string;confirmed:true};
export function ArchivedWorkflowDraftCopy({tenant,row,disabled,onRefresh,published=false}:{tenant:string;row:Pick<CleanupRow,'id'>;disabled:boolean;onRefresh:()=>Promise<unknown>;published?:boolean}){
 const [review,setReview]=useState<ArchivedDraftReview|null>(null),[name,setName]=useState(''),[checked,setChecked]=useState(false);
 const [pending,setPending]=useState<ArchivedDraftCommand|null>(null),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 const controller=useRef<AbortController|null>(null);
 useEffect(()=>()=>controller.current?.abort(),[]);
 const path='/api/modules/callcommand-ai/product/ticket-routing/'+(published?'published-workflows/':'archived-workflows/')+encodeURIComponent(row.id)+'/copy-draft';
 async function run(command?:ArchivedDraftCommand){
   if(disabled||controller.current||getActiveTenantId()!==tenant)return;
   const c=new AbortController();controller.current=c;setBusy(true);setNote('');
   try{
    const r=await fetch(path,{method:command?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,
      headers:{'X-Tenant-Id':tenant,...(command?{'Content-Type':'application/json'}:{})},...(command?{body:JSON.stringify(command)}:{})});
    const v=await r.json();if(c.signal.aborted||getActiveTenantId()!==tenant)return;
    if(!r.ok||!r.headers.get('cache-control')?.includes('no-store'))throw Error(v.error??'Archived workflow review unavailable.');
    if(command){
      if(!review||v.sourceId!==row.id||v.sourceVersion!==review.sourceVersion||v.requestId!==command.requestId||
         typeof v.flow?.id!=='string'||v.flow.id===row.id||v.flow.name!==command.name||v.flow.status!=='draft'||v.flow.version!==1)throw Error('Original draft copy unconfirmed.');
      setPending(null);setReview(null);setChecked(false);setNote('Created separate draft '+v.flow.name+'. Open Workflows to review and publish it if appropriate; the original and its history are unchanged.');
      try{await onRefresh();}catch{/* the exact draft creation is already verified */}
    }else{
      if(v.sourceId!==row.id||typeof v.sourceName!=='string'||!Number.isSafeInteger(v.sourceVersion)||typeof v.eligible!=='boolean'||!/^[a-f0-9]{64}$/.test(v.digest)||
         v.eligible&&typeof v.taskTitle!=='string')throw Error('Exact archived workflow review unavailable.');
      setReview(v);setName((v.sourceName+(published?' - alternate draft':' - recovered draft')).slice(0,160));setChecked(false);
    }
   }catch(e){if(!c.signal.aborted)setNote(e instanceof Error?e.message:'Original draft copy unconfirmed.');}
   finally{if(controller.current===c){controller.current=null;setBusy(false);}}
 }
 return <details style={{...cardStyle,padding:8,minWidth:0,flexBasis:'100%'}}>
  <summary>{published?'Reuse as a separate draft':'Recover as a separate draft'}</summary>
  <p>Copy a basic internal follow-up workflow without changing the original or copying its ticket destination, number assignment, caller codes or automation.</p>
  <button type="button" style={button} disabled={disabled||busy||!!pending} onClick={()=>void run()}>{published?'Review published workflow for alternate draft':'Review archived workflow for new draft'}</button>
  {review&&<><p>{review.sourceName} - retained revision {review.sourceVersion}. {review.eligible?'Internal follow-up task: '+review.taskTitle:'Custom or unavailable workflow graph. Create and review a new workflow manually instead.'}</p>
   {review.eligible&&!pending&&<><label>New workflow draft name<input style={field} value={name} maxLength={160} disabled={disabled||busy} onChange={e=>{setName(e.target.value);setChecked(false);}}/></label>
    <label><input type="checkbox" checked={checked} disabled={disabled||busy} onChange={e=>setChecked(e.target.checked)}/> Create only a separate unpublished draft and retain the original history.</label>
    <button type="button" style={button} disabled={disabled||busy||!checked||!name.trim()} onClick={()=>{const command={name:name.trim(),digest:review.digest,requestId:crypto.randomUUID(),confirmed:true as const};setPending(command);void run(command);}}>{published?'Create alternate workflow draft':'Create recovered workflow draft'}</button></>}
  </>}
  {pending&&<><p>Original copy awaits exact verification. No new request is needed.</p><button type="button" style={button} disabled={disabled||busy} onClick={()=>void run(pending)}>Check or retry original draft copy</button><button type="button" style={button} disabled={busy} onClick={()=>{setPending(null);setReview(null);setChecked(false);void onRefresh();}}>Clear uncertain copy and refresh workflows</button></>}
  {note&&<p role="status">{note}</p>}
 </details>;
}

const evidenceApi='/api/modules/callcommand-ai/product/ticket-routing/lines/';
const destinationLabels:Record<string,string>={none:'Choose manually',techdeck:'TechDeck support ticket',tradeflowkit:'TradeFlowKit service job',pulsedesk:'PulseDesk operations request',email:'External ticket intake email',webhook:'External signed HTTPS API'};
const destinationStates:Record<string,string>={'manual':'No preferred follow-up destination; choose during call review.','review-required':'Current preference can be reviewed; this does not create or deliver a ticket.',
 'native-write-access-unavailable':'Current account lacks write access to the preferred native module. Review module access before creating work.',
 'configuration-incomplete':'Saved destination is unavailable or changed; open workflow ticket settings and review it.',
 'no-published-flow':'Assign an active published workflow before setting the destination.'};
const confirmationStates:Record<string,string>={'not-configured':'Not configured; callers use the normal workflow.',disabled:'Disabled by saved policy; callers use the normal workflow.',enabled:'Enabled for the current published workflow; matching codes or guest continuation.',
 'enabled-no-active-codes':'Enabled for the current revision, but no active caller codes exist. Guests can continue. Add codes or explicitly review the policy.',
 'workflow-changed':'Caller reception is blocked: an enabled identity policy refers to a different workflow revision. Review the current policy before calling.',ambiguous:'Multiple saved identity policies; current readiness is not verified.'};
type InboundEvidence=Record<string,unknown>&{callId:string;createdAt:string|null;profileMatch:string;workflowTrace:string};
type LocalAdmissionCapacity={checkedAt:string;admittedLanes:number;occupiedLanes:number;unresolvedExpired:number;locallyExpirable:number;availableWithoutExpiry:number;availableAfterLocalExpiry:number;overflowPolicy:string};
const admissionReasons:Record<string,string>={CAPACITY_NO_ACTIVE_CAPACITY:'No active admitted call capacity was available.',CAPACITY_CAPACITY_EXHAUSTED:'All admitted call lanes were occupied.',CAPACITY_CALLCOMMAND_RECONCILIATION_REQUIRED:'An expired call still required terminal reconciliation.',CAPACITY_CALL_ALREADY_RELEASED:'The original call was already released.',CAPACITY_REFUSED:'Admission was refused.'};
const localCapacityValid=(c:LocalAdmissionCapacity)=>!!c&&Number.isFinite(Date.parse(c.checkedAt))&&
 [c.admittedLanes,c.occupiedLanes,c.unresolvedExpired,c.locallyExpirable,c.availableWithoutExpiry,c.availableAfterLocalExpiry].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=200)&&
 c.occupiedLanes<=c.admittedLanes&&c.unresolvedExpired+c.locallyExpirable<=c.occupiedLanes&&c.availableWithoutExpiry===c.admittedLanes-c.occupiedLanes&&
 c.availableAfterLocalExpiry===c.availableWithoutExpiry+c.locallyExpirable&&['refuse','voicemail','forward','queue'].includes(c.overflowPolicy);
type Evidence={callerConfirmationState?:string;lineId:string;lineVersion:number;profileId:string|null;profileReady:boolean;profileVersion:number|null;flowId:string|null;flowVersion:number|null;flowReady:boolean;
 ticketDestination:string|null;ticketRouteRevision:number|null;ticketDestinationState:string;checkedAt:string;
 lastInbound:InboundEvidence|null;recentInbound?:InboundEvidence[];capacity?:LocalAdmissionCapacity|null;reviewedCallId?:string};
const inboundEvidenceValid=(c:InboundEvidence)=>!!c&&/^[a-f0-9-]{36}$/.test(c.callId)&&['matches-id','different-id','unconfirmed'].includes(c.profileMatch)&&['matches-revision','different-revision','unconfirmed'].includes(c.workflowTrace);
export function IncomingLineEvidence({line,canAdmin,disabled,hrefFor,onReviewSecurity,onReviewAssignment,onReviewDestination,onReviewAnswering,requestedCallId}:{line:Row;canAdmin:boolean;disabled:boolean;hrefFor:(path:string)=>string;onReviewSecurity?:()=>void;onReviewAssignment?:()=>void;onReviewDestination?:()=>void;onReviewAnswering?:()=>void;requestedCallId?:string}){
 const tenant=getActiveTenantId()??'',lineId=String(line.id??''),[value,setValue]=useState<Evidence|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const controller=useRef<AbortController|null>(null);
 useEffect(()=>{const clear=()=>{controller.current?.abort();controller.current=null;setBusy(false);setValue(null);setMessage('');};
  clear();const hidden=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hidden);
  return()=>{controller.current?.abort();window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hidden);};},[tenant,lineId,line.profileId,line.activeFlowId,line.version,requestedCallId]);
 async function load(){
  if(!canAdmin||disabled||controller.current||!tenant||getActiveTenantId()!==tenant||!navigator.onLine||document.visibilityState!=='visible')return;
  const c=new AbortController();controller.current=c;setBusy(true);setValue(null);setMessage('');
  try{
   const r=await fetch(evidenceApi+encodeURIComponent(lineId)+'/evidence'+(requestedCallId?'?callId='+encodeURIComponent(requestedCallId):''),{credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenant}});
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store'))throw Error('Exact line evidence unavailable. Refresh the current phone line and try again.');
   const data=await r.json() as Evidence;
   if(c.signal.aborted||getActiveTenantId()!==tenant||document.visibilityState!=='visible')return;
   if(data.lineId!==lineId||requestedCallId!==undefined&&(data.reviewedCallId!==requestedCallId||data.lastInbound?.callId!==requestedCallId||data.recentInbound?.length!==1)||!Number.isSafeInteger(data.lineVersion)||Number.isSafeInteger(line.version)&&line.version!==data.lineVersion||
     data.profileId!==(line.profileId??null)||data.flowId!==(line.activeFlowId??null)||typeof data.profileReady!=='boolean'||typeof data.flowReady!=='boolean'||
     data.callerConfirmationState!==undefined&&!Object.hasOwn(confirmationStates,data.callerConfirmationState)||!Object.hasOwn(destinationStates,data.ticketDestinationState)||data.ticketDestination!==null&&!Object.hasOwn(destinationLabels,data.ticketDestination)||
     !Number.isFinite(Date.parse(data.checkedAt))||data.capacity!==undefined&&data.capacity!==null&&!localCapacityValid(data.capacity)||data.lastInbound&&!inboundEvidenceValid(data.lastInbound)||
     data.recentInbound!==undefined&&(!Array.isArray(data.recentInbound)||data.recentInbound.length>5||!data.recentInbound.every(inboundEvidenceValid)||
      new Set(data.recentInbound.map(c=>c.callId)).size!==data.recentInbound.length||data.recentInbound[0]?.callId!==(data.lastInbound?.callId??undefined)))
    throw Error('The phone line assignment changed or the response could not be verified. Refresh phone numbers before relying on this review.');
   setValue(data);
  }catch(e){if(!c.signal.aborted)setMessage(e instanceof Error?e.message:'Could not verify exact phone line history.');}
  finally{if(controller.current===c){controller.current=null;setBusy(false);}}
 }
 if(!canAdmin)return null;
 const call=value?.lastInbound,reference=safeRealtimeFailureReference(call?.realtimeErrorCode);
 const earlier=(value?.recentInbound??[]).slice(1);
 const capacity=value?.capacity;
 const admissionBlock=typeof call?.admissionBlock==='string'&&Object.hasOwn(admissionReasons,call.admissionBlock)?call.admissionBlock:null;

 const next=value?(!value.profileReady||!value.flowReady?'assignment':
   ['workflow-changed','ambiguous','enabled-no-active-codes'].includes(value.callerConfirmationState??'')?'security':
   admissionBlock||capacity&&capacity.availableAfterLocalExpiry===0?'capacity':
   ['configuration-incomplete','native-write-access-unavailable'].includes(value.ticketDestinationState)?'destination':
   call?.realtimeStatus==='failed'||call?.status==='blocked'?'health':
   call?.providerOutcome==='failed'||call?.providerOutcome==='busy'||call?.providerOutcome==='no_answer'?'answering':
   !call?'handset':'history'):null;

 return <details open={requestedCallId?true:undefined} style={{minWidth:0,overflowWrap:'anywhere',marginTop:10}}><summary>{requestedCallId?'Compare selected failed or completed call with current line':"Verify this number's route and last inbound call"}</summary><section aria-label="Exact phone line acceptance evidence" style={{display:'grid',gap:8,padding:10,border:'1px solid #315579',borderRadius:8,minWidth:0}}>
  <p style={{margin:0}}>{requestedCallId?'Compare this exact earlier recorded inbound call against current saved line assignments and preferred ticket app. Current capacity and route settings may differ from those at the time of the call.':'Review the saved route, preferred ticket app, and last actual inbound call for this exact number.'} No call or provider check is started.</p>
  <button type="button" style={button} disabled={disabled||busy} onClick={()=>void load()}>{busy?'Checking saved evidence...':requestedCallId?'Check exact selected call and current route':'Check saved route and inbound history'}</button>
  {message&&<p role="alert">{message}</p>}{value&&<>
   <div aria-label="Next action from saved evidence" style={{...cardStyle,display:'grid',gap:7,padding:10,border:'1px solid #39716d'}}>
    <strong>Recommended next step from these saved records</strong>
    {next==='assignment'?<><span>One answering default is missing or no longer available.</span>{onReviewAssignment?<button type="button" style={button} onClick={onReviewAssignment}>Open this number's answering defaults</button>:<a href={hrefFor('/setup?line='+lineId+'&stage=assignment')}>Open this number's answering defaults</a>}</>:
      next==='security'?<><span>Review the saved caller matching policy before another acceptance call.</span>{onReviewSecurity?<button type="button" style={button} onClick={onReviewSecurity}>Open this number's caller confirmation</button>:<a href={hrefFor('/setup?line='+lineId+'&stage=security')}>Open this number's caller confirmation</a>}</>:
      next==='destination'?<><span>The ticket destination cannot currently be used as saved.</span>{onReviewDestination?<button type="button" style={button} onClick={onReviewDestination}>Open this number's ticket destination</button>:<a href={hrefFor('/setup?line='+lineId+'&stage=destination')}>Open this number's ticket destination</a>}</>:
      next==='capacity'?<><span>{capacity&&capacity.unresolvedExpired>0&&capacity.availableAfterLocalExpiry===0?'A saved expired lane still awaits carrier outcome reconciliation. Do not release it merely because the timer elapsed.':capacity&&capacity.availableWithoutExpiry>0?'Current local evidence shows a free admitted lane; the earlier refusal is historical. It is not proof the next call will connect.':capacity&&capacity.admittedLanes===0?'No active admitted capacity in the saved entitlement. Review the existing organization configuration.':'Review the recorded occupancy and original admission failure before another call.'}</span>
      <a href={hrefFor('/usage')}>Review current call capacity</a>{call&&<a href={hrefFor('/calls/'+encodeURIComponent(call.callId))}>Review original admission record</a>}</>:
      next==='health'?<><span>The last actual call recorded an AI or admission problem. Review diagnostic evidence before retrying yourself.</span><a href={hrefFor('/health')}>Open Realtime and call connection health</a></>:
      next==='answering'?<><span>The last carrier outcome was not a completed call. Review how this number handles unanswered calls or transfers.</span>{onReviewAnswering?<button type="button" style={button} onClick={onReviewAnswering}>Review this number's answering and fallback policy</button>:<a href={hrefFor('/setup?line='+lineId+'&stage=answering')}>Review this number's answering and fallback policy</a>}</>:
      next==='handset'?<span>No recorded inbound call. After you verify live activation, place your own short acceptance call and refresh this evidence.</span>:
      <span>Open the actual call record; do not infer a current successful AI call from a historical result.</span>}
   </div>
   <strong>Current saved assignment</strong><p style={{margin:0}}>Receptionist {value.profileReady?'available and assigned':'unassigned or unavailable'}{value.profileVersion?' (current revision '+value.profileVersion+')':''}<br/>Workflow {value.flowReady?'published revision '+value.flowVersion:'unassigned or unavailable'}</p>
   <p style={{margin:0}}><strong>Preferred ticket destination:</strong> {value.ticketDestination?destinationLabels[value.ticketDestination]:'Unavailable'}<br/>{destinationStates[value.ticketDestinationState]}</p>
   <a href={hrefFor('/workflows')}>Review assigned workflow and preferred ticket destination</a>
   <div><strong>Current caller confirmation:</strong> {value.callerConfirmationState?confirmationStates[value.callerConfirmationState]:'Not verified by this server response.'}
     {onReviewSecurity&&value.flowReady&&<button type="button" style={button} onClick={onReviewSecurity}>Review this number's current caller confirmation</button>}</div>
   {(capacity!==undefined||admissionBlock)&&<section aria-label="Current local call admission evidence" style={{...cardStyle,padding:10,display:'grid',gap:5}}>
    <strong>When callers hear “all assistants are busy”</strong>
    {admissionBlock&&<p style={{margin:0}}>Last recorded admission refusal: {admissionReasons[admissionBlock]}</p>}
    {capacity?<><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,120px),1fr))',gap:5}}>
      <div><strong>{capacity.admittedLanes}</strong><br/><small>Admitted lanes</small></div><div><strong>{capacity.occupiedLanes}</strong><br/><small>Occupied in admission scope</small></div>
      <div><strong>{capacity.availableWithoutExpiry}</strong><br/><small>Free without expiry processing</small></div></div>
      {capacity.unresolvedExpired>0&&<p>{capacity.unresolvedExpired} expired {capacity.unresolvedExpired===1?'lane requires':'lanes require'} verified terminal reconciliation. No lease was released by this check.</p>}
      {capacity.locallyExpirable>0&&<p>{capacity.locallyExpirable} expired {capacity.locallyExpirable===1?'lane is':'lanes are'} locally expirable during the next admission. No expiry was performed here.</p>}
      <p style={{margin:0}}>Current organization busy policy: {capacity.overflowPolicy==='refuse'?'Ask caller to try later':capacity.overflowPolicy==='forward'?'Reviewed forward target':capacity.overflowPolicy==='queue'?'Overflow queue':'Voicemail'}.</p>
      <small>Local snapshot {new Date(capacity.checkedAt).toLocaleString()}; no carrier probe, call, charge, or runtime change.</small></>:<p>Current local admission capacity could not be verified. Refresh saved evidence before deciding.</p>}
   </section>}
   <strong>{requestedCallId?'Selected recorded inbound call for this number':'Last actual inbound call for this number'}</strong>
   {call?<><p style={{margin:0}}>{call.createdAt?new Date(call.createdAt).toLocaleString():'Call time unavailable'}<br/>{carrierHistoryOutcome(call)}<br/>{aiHistoryOutcome(call)}</p>
     {reference&&<div>Diagnostic reference: <code>{reference}</code></div>}
     {call.setupBlockReason==='security-confirmation-review-required'&&<p role="status">Caller verification was not bypassed. At the time of this historical call, the enabled Security Confirmation referred to a different workflow revision. Review the current policy above before another test call. The local call admission was released; carrier completion is not confirmed.</p>}
     <p style={{margin:0}}>Receptionist evidence: {call.profileMatch==='matches-id'?'Recorded profile ID matches the current assignment; historical profile revisions are not captured.':call.profileMatch==='different-id'?'This historical call recorded a different receptionist.':'No exact current receptionist match verified.'}<br/>
      Workflow evidence: {call.workflowTrace==='matches-revision'?'Stored workflow trace matches the current published revision; this is post-call evidence, not proof of the AI conversation.':call.workflowTrace==='different-revision'?'Stored workflow trace references a different revision.':'No matching stored workflow trace verified.'}</p>
     <a href={hrefFor('/calls/'+encodeURIComponent(call.callId))}>Open this exact inbound call in history</a>
   </>:<p>No real inbound provider call has been recorded for this exact number. If you already enabled it, make a short call yourself and refresh this history.</p>}
   {earlier.length>0&&<details><summary>Compare {earlier.length} preceding actual inbound {earlier.length===1?'call':'calls'} on this number</summary><div style={{display:'grid',gap:8}}>
     {earlier.map((item,i)=><article key={item.callId} style={{...cardStyle,padding:8,display:'grid',gap:4}}>
      <strong>{item.createdAt?new Date(item.createdAt).toLocaleString():'Call time unavailable'}</strong>
      <span>{carrierHistoryOutcome(item)}</span><span>{aiHistoryOutcome(item)}</span>{typeof item.admissionBlock==='string'&&Object.hasOwn(admissionReasons,item.admissionBlock)&&<span>{admissionReasons[item.admissionBlock]}</span>}
      <small>{item.profileMatch==='matches-id'?'Current receptionist ID':item.profileMatch==='different-id'?'Different receptionist ID':'Receptionist not confirmed'}; {item.workflowTrace==='matches-revision'?'Current published workflow trace':item.workflowTrace==='different-revision'?'Different workflow revision':'Workflow not confirmed'}</small>
      <a href={hrefFor('/calls/'+encodeURIComponent(item.callId))}>Open preceding call {i+1}</a>
     </article>)}
    </div></details>}
   <small>Checked saved records {new Date(value.checkedAt).toLocaleString()}. A historical outcome is never a live connection guarantee.</small>
  </>}
 </section></details>;
}
