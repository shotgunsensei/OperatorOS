'use client';
import React,{useCallback,useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {cardStyle,semantic} from '@/lib/design-tokens';
import {assignableLine,lineLabel} from './CallCommandRoutingControls';
const root='/api/modules/callcommand-ai/product/ticket-routing';
const options=[['none','Choose manually / no preferred destination'],['techdeck','TechDeck support ticket'],['tradeflowkit','TradeFlowKit service job'],['pulsedesk','PulseDesk operations request'],['email','External ticket intake by email'],['webhook','External ticket intake by signed HTTPS API']] as const;
export type TicketDestination=typeof options[number][0];
const validDestination=(v:unknown):v is TicketDestination=>options.some(x=>x[0]===v);
const field={padding:9,minHeight:44,width:'100%',boxSizing:'border-box' as const,background:semantic.bg,color:semantic.text,border:'1px solid '+semantic.border,borderRadius:7};
const panel={...cardStyle,display:'grid',gap:9,minWidth:0,overflowWrap:'anywhere' as const};
const button={minHeight:44,whiteSpace:'normal' as const,background:'#102630',color:'#d8f3ef',border:'1px solid #39716d',borderRadius:8,padding:'8px 12px',cursor:'pointer'};
const primary={...button,background:'#126a58',fontWeight:700};
type Config={revision:number;destination:TicketDestination;email:string|null;endpointId:string|null;endpointVersion:number|null};
type Flow={id:string;name?:string;status:string;activeVersion?:number};
type LineReview={reviewDigest:string;affectedLines:{id:string;name:string;version:number;lifecycleState:string}[]};
const exactLineReview=(v:LineReview|null|undefined,lineId:string):v is LineReview=>!!v&&/^[a-f0-9]{64}$/.test(v.reviewDigest)&&Array.isArray(v.affectedLines)&&v.affectedLines.length<=100&&new Set(v.affectedLines.map(l=>l.id)).size===v.affectedLines.length&&v.affectedLines.every(l=>typeof l.id==='string'&&typeof l.name==='string'&&Number.isSafeInteger(l.version)&&l.version>0&&typeof l.lifecycleState==='string')&&v.affectedLines.some(l=>l.id===lineId&&!['RELEASED','RELEASE_PENDING'].includes(l.lifecycleState));
type Endpoint={id:string;label:string;host:string;version:number};
type CallerIdentity={outcome:string;name:string|null;email:string|null;company:string|null};
const external=(v:unknown)=>v==='email'||v==='webhook';
async function request(tenant:string,path:string,method='GET',body?:object,signal?:AbortSignal){if(getActiveTenantId()!==tenant)throw new Error('Select this organization again.');const r=await fetch(root+path,{method,credentials:'same-origin',cache:'no-store',signal,headers:{'X-Tenant-Id':tenant,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});const value=await r.json();if(!r.ok)throw Object.assign(new Error(typeof value.error==='string'?value.error:'Ticket route unavailable.'),{status:r.status});return value;}
function configValid(c:Config){return !!c&&Number.isSafeInteger(c.revision)&&c.revision>=0&&validDestination(c.destination);}
export function TicketRoutingSettings({flows,lines,canAdmin}:{flows:Flow[];lines:Record<string,any>[];canAdmin:boolean}){
 const tenant=getActiveTenantId()??'',published=flows.filter(f=>f.status==='active'&&Number.isSafeInteger(f.activeVersion)&&Number(f.activeVersion)>0);
 const eligible=lines.filter(assignableLine);
 const [selection,setSelection]=useState(''),line=eligible.find(f=>f.id===selection)??(eligible.length===1?eligible[0]:undefined);
 const chosen=published.find(f=>f.id===line?.activeFlowId),key=chosen?chosen.id+'/'+chosen.activeVersion:'';
 return <section aria-label="Preferred ticket destination" style={panel}>
  <h3 style={{margin:0}}>Preferred ticket destination</h3>
  <p style={{margin:0}}>Choose the phone line first. The preference belongs to its exact published workflow revision and applies to all lines using that same revision. A technician still reviews the call before creating or sending work.</p>
  {!canAdmin?<p>An organization administrator can set this preference.</p>:<>
   <label>Phone line for ticket routing<select value={line?.id??''} style={field} onChange={e=>setSelection(e.target.value)}><option value="">Choose phone line</option>{eligible.map(l=><option key={l.id} value={l.id}>{lineLabel(l)} — {published.find(f=>f.id===l.activeFlowId)?.name??'No published assignment'}</option>)}</select></label>
   {line&&!chosen&&<p role="status">This phone line has no assigned published workflow. Save a workflow assignment first.</p>}
   {chosen&&key&&tenant&&<><p style={{margin:0}}><strong>Current workflow:</strong> {chosen.name??'Workflow'} · published revision {chosen.activeVersion}</p><TicketRouteEditor key={tenant+':'+line!.id+':'+key} tenant={tenant} lineId={String(line!.id)} flowId={chosen.id} flowVersion={chosen.activeVersion!}/></>}
  </>}
 </section>;
}
export function TicketRouteEditor({tenant,lineId,flowId,flowVersion,onContinue}:{tenant:string;lineId:string;flowId:string;flowVersion:number;onContinue?:()=>void}){
 const [config,setConfig]=useState<Config|null>(null),[saved,setSaved]=useState<Config|null>(null),[endpoints,setEndpoints]=useState<Endpoint[]>([]),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 const [lineReview,setLineReview]=useState<LineReview|null>(null),[sharedConfirmed,setSharedConfirmed]=useState(false);
 const [prior,setPrior]=useState<{flowVersion:number;configuration:Config}|null>(null);
 const ctl=useRef<AbortController|null>(null),path='/flows/'+encodeURIComponent(flowId)+'/'+flowVersion;
 const load=useCallback(async()=>{
  if(ctl.current)return;const c=new AbortController();ctl.current=c;setBusy(true);setConfig(null);setSaved(null);setPrior(null);setLineReview(null);setSharedConfirmed(false);setNote('');
  try{const data=await request(tenant,path,'GET',undefined,c.signal);
   if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   if(data.flowId!==flowId||data.flowVersion!==flowVersion||!configValid(data.configuration)||!exactLineReview(data.lineReview,lineId))throw new Error('Could not verify this workflow revision and selected number. Reload the line assignment.');
   setConfig(data.configuration);setSaved(data.configuration);setLineReview(data.lineReview);setEndpoints(Array.isArray(data.endpoints)?data.endpoints:[]);
  }catch(e){if(!c.signal.aborted)setNote(e instanceof Error?e.message:'Could not verify ticket route.');}
  finally{if(ctl.current===c)ctl.current=null;if(!c.signal.aborted)setBusy(false);}
 },[tenant,lineId,path,flowId,flowVersion]);
 useEffect(()=>{void load();return()=>{ctl.current?.abort();ctl.current=null;};},[load]);
 async function save(){if(ctl.current||!config||!lineReview||lineReview.affectedLines.length>1&&!sharedConfirmed)return;const c=new AbortController();ctl.current=c;setBusy(true);setNote('');
  try{const data=await request(tenant,path,'PUT',{expectedRevision:config.revision,destination:config.destination,email:config.destination==='email'?config.email:null,endpointId:config.destination==='webhook'?config.endpointId:null,endpointVersion:config.destination==='webhook'?config.endpointVersion:null,selectedLineId:lineId,lineReviewDigest:lineReview.reviewDigest},c.signal);
   if(c.signal.aborted||getActiveTenantId()!==tenant)return;if(data.flowId!==flowId||data.flowVersion!==flowVersion||!configValid(data.configuration)||data.configuration.destination!==config.destination||
      data.configuration.revision!==config.revision+1||!exactLineReview(data.lineReview,lineId)||data.lineReview.reviewDigest!==lineReview.reviewDigest||
      data.configuration.email!==(config.destination==='email'?config.email:null)||
      data.configuration.endpointId!==(config.destination==='webhook'?config.endpointId:null)||
      data.configuration.endpointVersion!==(config.destination==='webhook'?config.endpointVersion:null))throw new Error('Could not verify this saved ticket destination. Reload before changing or continuing.');
   setConfig(data.configuration);setSaved(data.configuration);setPrior(null);setLineReview(data.lineReview);setSharedConfirmed(false);setNote('Preferred destination saved. No ticket or message was created.');
  }catch(e){if(!c.signal.aborted){setConfig(null);setSaved(null);setLineReview(null);setSharedConfirmed(false);setNote(e instanceof Error?e.message:'Could not verify ticket route.');}}finally{if(ctl.current===c)ctl.current=null;if(!c.signal.aborted)setBusy(false);}}
 async function refreshEndpoints(){if(ctl.current||!config)return;const c=new AbortController();ctl.current=c;setBusy(true);setNote('');try{const data=await request(tenant,path,'GET',undefined,c.signal);if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   if(data.flowId!==flowId||data.flowVersion!==flowVersion||!configValid(data.configuration)||!Array.isArray(data.endpoints)||!exactLineReview(data.lineReview,lineId))throw Error('Could not verify refreshed endpoints and line assignments.');
   if(JSON.stringify(data.configuration)!==JSON.stringify(saved)){setSaved(data.configuration);setConfig(data.configuration);setNote('The saved route changed. Review this current configuration.');}else setNote('Endpoint list refreshed. Select the exact current endpoint and save the preference.');setEndpoints(data.endpoints);setLineReview(data.lineReview);setSharedConfirmed(false);
 }catch(e){if(!c.signal.aborted)setNote(e instanceof Error?e.message:'Could not verify endpoints.');}finally{if(ctl.current===c)ctl.current=null;if(!c.signal.aborted)setBusy(false);}}
 async function reviewPrior(){if(ctl.current||!saved||saved.revision!==0)return;const c=new AbortController();ctl.current=c;setBusy(true);setPrior(null);setNote('');
  try{const data=await request(tenant,path+'/prior-destination','GET',undefined,c.signal);if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   if(data.flowId!==flowId||data.flowVersion!==flowVersion)throw Error('Could not verify the prior routing configuration.');
   if(data.prior===null){setNote(data.reason==='already-configured'?'This workflow now has a saved destination. Reload it before editing.':data.reason==='prior-destination-unavailable'?'The previous destination is no longer eligible. Choose a current destination.':'No previously configured destination is available for this workflow.');return;}
   const p=data.prior;if(!p||!Number.isSafeInteger(p.flowVersion)||p.flowVersion<1||p.flowVersion>=flowVersion||!configValid(p.configuration)||p.configuration.revision!==0||p.configuration.destination==='none'||
     p.configuration.destination==='email'&&typeof p.configuration.email!=='string'||p.configuration.destination==='webhook'&&!endpoints.some(e=>e.id===p.configuration.endpointId&&e.version===p.configuration.endpointVersion))throw Error('The prior destination cannot be safely reviewed. Reload current settings.');
   setPrior(p);
  }catch(e){if(!c.signal.aborted)setNote(e instanceof Error?e.message:'Prior route unavailable.');}finally{if(ctl.current===c)ctl.current=null;if(!c.signal.aborted)setBusy(false);}
 }
 const label=(d:TicketDestination)=>options.find(x=>x[0]===d)?.[1];
 const changed=!!config&&!!saved&&JSON.stringify(config)!==JSON.stringify(saved);
 useEffect(()=>setSharedConfirmed(false),[config?.destination,config?.email,config?.endpointId,config?.endpointVersion,lineReview?.reviewDigest]);
 const select=(d:TicketDestination)=>{if(config)setConfig({...config,destination:d,email:d===saved?.destination?saved.email:null,endpointId:d===saved?.destination?saved.endpointId:null,endpointVersion:d===saved?.destination?saved.endpointVersion:null});};
 return <div style={{display:'grid',gap:8,minWidth:0}}>
  {saved?<div style={{...cardStyle,padding:10,overflowWrap:'anywhere'}}><strong>Current saved destination: {label(saved.destination)}</strong>{saved.destination==='email'&&<div>{saved.email}</div>}{saved.destination==='webhook'&&<div>{endpoints.find(e=>e.id===saved.endpointId&&e.version===saved.endpointVersion)?.label??'Saved endpoint is unavailable or changed'}</div>}</div>:busy?<p role="status">Loading current ticket destination…</p>:<button type="button" style={button} onClick={()=>void load()}>Reload destination settings</button>}
  {saved?.revision===0&&flowVersion>1&&!changed&&<><p style={{margin:0}}>This published revision does not inherit the previous destination automatically.</p><button type="button" style={button} disabled={busy} onClick={()=>void reviewPrior()}>Review previous workflow ticket destination</button>
   {prior&&<div role="group" aria-label="Review previous workflow destination" style={{...cardStyle,padding:10}}><strong>Revision {prior.flowVersion}: {label(prior.configuration.destination)}</strong>
    {prior.configuration.destination==='email'&&<p>{prior.configuration.email}</p>}{prior.configuration.destination==='webhook'&&<p>{endpoints.find(e=>e.id===prior.configuration.endpointId&&e.version===prior.configuration.endpointVersion)?.label}</p>}
    <p>Use these settings in this revision's unsaved form, then review before saving. The previous workflow and all ticket history remain unchanged.</p><button type="button" style={button} disabled={busy} onClick={()=>{setConfig(prior.configuration);setPrior(null);}}>Use previous destination in this draft</button><button type="button" style={button} disabled={busy} onClick={()=>setPrior(null)}>Keep current empty preference</button></div>}</>}
  {config&&<><label>Where should reviewed ticket requests go?<select style={field} value={config.destination} disabled={busy} onChange={e=>{if(validDestination(e.target.value))select(e.target.value);}}>{options.map(([id,text])=><option key={id} value={id}>{text}</option>)}</select></label>
   <small>{config.destination==='none'?'Choose a destination when reviewing a call.':external(config.destination)?'External delivery requires a separate review and confirmation.':'A native OperatorOS app; its existing access and review requirements still apply.'}</small>
   {config.destination==='email'&&<label>External ticket intake email<input type="email" style={field} disabled={busy} value={config.email??''} onChange={e=>setConfig({...config,email:e.target.value})}/></label>}
   {config.destination==='webhook'&&<><label>Approved signed API endpoint<select style={field} disabled={busy} value={endpoints.some(e=>e.id===config.endpointId&&e.version===config.endpointVersion)?config.endpointId??'':''} onChange={e=>{const ep=endpoints.find(x=>x.id===e.target.value);setConfig({...config,endpointId:ep?.id??null,endpointVersion:ep?.version??null});}}><option value="">Choose endpoint</option>{endpoints.map(e=><option key={e.id} value={e.id}>{e.label} ({e.host})</option>)}</select></label><small>Configure a tenant CallCommand signed HTTPS endpoint for event <code>callcommand.ticket.requested.v1</code> in the shared integration settings first. No arbitrary URL, API key or credentials here.</small><a href="/app?page=tenant-shared-services&setup=callcommand-ticket#webhook-management" target="_blank" rel="noopener noreferrer" style={{...button,display:'block',textAlign:'center'}}>Open signed API connection setup</a><button type="button" style={button} disabled={busy} onClick={()=>void refreshEndpoints()}>Refresh configured API endpoints</button></>}
   {lineReview&&<div style={{...cardStyle,padding:9}}><strong>{lineReview.affectedLines.length>1?'Shared workflow - exact affected business numbers':'Exact selected business number'}</strong>
    <ul aria-label="Current numbers affected by ticket routing" style={{paddingInlineStart:20}}>{lineReview.affectedLines.map(l=><li key={l.id}>{l.name}{l.id===lineId?' (selected)':''}</li>)}</ul>
    {changed&&lineReview.affectedLines.length>1&&<label><input type="checkbox" checked={sharedConfirmed} disabled={busy} onChange={e=>setSharedConfirmed(e.target.checked)}/> I reviewed this destination for all listed business numbers.</label>}</div>}
   <button type="button" style={primary} disabled={busy||!lineReview||lineReview.affectedLines.length>1&&!sharedConfirmed||!changed||(config.destination==='email'&&!config.email?.includes('@'))||(config.destination==='webhook'&&!endpoints.some(ep=>ep.id===config.endpointId&&ep.version===config.endpointVersion))} onClick={()=>void save()}>Save preferred ticket destination</button></>}
  {onContinue&&saved&&lineReview&&!changed&&!busy&&(saved.destination!=='webhook'||endpoints.some(ep=>ep.id===saved.endpointId&&ep.version===saved.endpointVersion))&&<button type="button" style={button} onClick={onContinue}>Continue with this saved destination to actual call readiness</button>}
  {note&&<p role="status">{note}</p>}
 </div>;
}
const nativeOutcomePaths={techdeck_ticket:['TechDeck support ticket','techdeck/tickets'],pulsedesk_request:['PulseDesk operations request','pulsedesk/tickets'],tradeflowkit_job:['TradeFlowKit service job','tradeflowkit/jobs'],tradeflowkit_lead:['TradeFlowKit sales lead','tradeflowkit/leads']} as const;
type NativeOutcome={kind:keyof typeof nativeOutcomePaths;state:'linked'|'unavailable'|'conflict';recordId:string|null;path:string|null};
function NativeTicketOutcomes({tenant,callId}:{tenant:string;callId:string}){
 const [rows,setRows]=useState<NativeOutcome[]|null>(null),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 const active=useRef<AbortController|null>(null);
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setRows(null);setBusy(false);setNote('');};const hide=()=>{if(document.visibilityState!=='visible')clear();};
   window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hide);
   return()=>{active.current?.abort();window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hide);};},[]);
 async function load(){if(active.current||getActiveTenantId()!==tenant||!navigator.onLine||document.visibilityState!=='visible')return;
   const c=new AbortController();active.current=c;setRows(null);setBusy(true);setNote('');
   try{const r=await request(tenant,'/calls/'+encodeURIComponent(callId)+'/native-outcomes','GET',undefined,c.signal);
     if(c.signal.aborted||getActiveTenantId()!==tenant||document.visibilityState!=='visible')return;
     if(r.callId!==callId||!Array.isArray(r.results)||r.results.length>4||new Set(r.results.map((x:NativeOutcome)=>x.kind)).size!==r.results.length||
       r.results.some((x:NativeOutcome)=>!Object.hasOwn(nativeOutcomePaths,x.kind)||!['linked','unavailable','conflict'].includes(x.state)||
         (x.state==='linked'?typeof x.recordId!=='string'||! /^[0-9a-f-]{36}$/.test(x.recordId)||x.path!=='/modules/'+nativeOutcomePaths[x.kind][1]+'/'+x.recordId:x.recordId!==null||x.path!==null)))throw Error('Exact native follow-up records unavailable.');
     setRows(r.results);
   }catch(e){if(!c.signal.aborted)setNote(e instanceof Error?e.message:'Original records unavailable.');}finally{if(active.current===c){active.current=null;setBusy(false);}}
 }
 return <section aria-label="Original native follow-up records" style={{...cardStyle,padding:10,display:'grid',gap:8}}>
   <strong>Open work already created from this call</strong><p style={{margin:0}}>Check original linked native records before creating more work. The preferred destination may have changed since the call; this check never creates another ticket.</p>
   <button type="button" style={button} disabled={busy} onClick={()=>void load()}>Find original native follow-up records</button>
   {rows&&(!rows.length?<p>No exact linked native outcome was verified in the destinations you currently manage. Other records or external delivery may exist.</p>:<ul style={{margin:0,paddingInlineStart:20}}>{rows.map(row=><li key={row.kind}>{row.state==='linked'&&row.path?<a href={row.path}>Open original {nativeOutcomePaths[row.kind][0]}</a>:<span>{nativeOutcomePaths[row.kind][0]}: {row.state==='conflict'?'Multiple or ambiguous links; review existing records.':'Previously linked record no longer available.'}</span>}</li>)}</ul>)}
   <NativeResolutionReview tenant={tenant} callId={callId}/>
   {note&&<p role="status">{note}</p>}
 </section>;
}
type NativeResolution=NativeOutcome&{currentStatus?:string;recordVersion?:number;reviewDigest?:string|null;reviewedAt?:string|null};
function NativeResolutionReview({tenant,callId}:{tenant:string;callId:string}){
 const controller=useRef<AbortController|null>(null),[rows,setRows]=useState<NativeResolution[]|null>(null),[selected,setSelected]=useState<string>(''),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 useEffect(()=>{const clear=()=>{controller.current?.abort();controller.current=null;setRows(null);setSelected('');setConfirmed(false);setBusy(false);setNote('');};const hide=()=>{if(document.visibilityState!=='visible')clear();};
  window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hide);
  return()=>{controller.current?.abort();window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hide);};},[tenant,callId]);
 const target=rows?.find(row=>row.kind===selected&&row.reviewDigest&&row.recordId);
 async function read(save=false){
  if(controller.current||!tenant||getActiveTenantId()!==tenant||!navigator.onLine||document.visibilityState!=='visible'||save&&(!target||!confirmed))return;
  const c=new AbortController();controller.current=c;setBusy(true);setNote('');setConfirmed(false);
  try{const v=await request(tenant,'/calls/'+encodeURIComponent(callId)+'/native-resolution',save?'POST':'GET',save?{kind:target!.kind,recordId:target!.recordId,reviewDigest:target!.reviewDigest,confirmed:true}:undefined,c.signal);
   if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   if(v.callId!==callId||!Array.isArray(v.results)||v.results.length>4||new Set(v.results.map((r:NativeResolution)=>r.kind)).size!==v.results.length||v.results.some((r:NativeResolution)=>!r||!Object.hasOwn(nativeOutcomePaths,r.kind)||!['linked','unavailable','conflict'].includes(r.state)||
     (r.state==='linked'?typeof r.recordId!=='string'||!/^[a-f0-9-]{36}$/i.test(r.recordId)||r.path!=='/modules/'+nativeOutcomePaths[r.kind][1]+'/'+r.recordId||typeof r.currentStatus!=='string'||!/^[a-z_]{1,40}$/.test(r.currentStatus)||!Number.isInteger(r.recordVersion)||Number(r.recordVersion)<1||
       r.reviewedAt!=null&&!Number.isFinite(Date.parse(r.reviewedAt))||r.reviewDigest!=null&&(!/^[a-f0-9]{64}$/.test(r.reviewDigest)||!!r.reviewedAt):r.recordId!==null||r.path!==null))||
     save&&!v.results.some((r:NativeResolution)=>r.kind===target!.kind&&r.recordId===target!.recordId&&r.recordVersion===target!.recordVersion&&r.currentStatus===target!.currentStatus&&r.reviewedAt&&r.reviewDigest===null))throw Error('Exact native resolution status unconfirmed.');
   setRows(v.results);setSelected('');if(save)setNote('Recorded review of the original native status. No ticket was edited and caller contact is not verified.');
  }catch(e){if(!c.signal.aborted){setRows(null);setSelected('');setNote(save?'Review unconfirmed. Reload exact native outcomes before further action.':e instanceof Error?e.message:'Native status unavailable.');}}
  finally{if(controller.current===c){controller.current=null;setBusy(false);}}
 }
 return <details><summary>Review actual native ticket status and closure</summary><div style={{display:'grid',gap:8}}>
  <p>Read the current saved status of the exact original ticket, request, job or lead in a destination you manage. Reviewing a terminal status preserves the original call link without changing the record, creating another ticket, or asserting a successful caller contact.</p>
  <button type="button" style={button} disabled={busy} onClick={()=>void read()}>Load current linked native outcomes</button>
  {rows&&(!rows.length?<p>No original native outcome currently accessible for review.</p>:rows.map(row=><article key={row.kind} style={{...cardStyle,padding:8,display:'grid',gap:6}}>
   <strong>{nativeOutcomePaths[row.kind][0]}</strong>
   {row.state==='linked'?<><a href={row.path!}>Open original record</a><p>Current saved status: {row.currentStatus?.replaceAll('_',' ')} · revision {row.recordVersion}</p>
    {row.reviewedAt?<p>Current status reviewed {new Date(row.reviewedAt).toLocaleString()}; no caller contact is verified.</p>:row.reviewDigest?<><label><input type="radio" name={'native-resolution-'+callId} checked={selected===row.kind} disabled={busy} onChange={()=>{setSelected(row.kind);setConfirmed(false);}}/> Review this exact terminal native status</label></>:<small>This current status does not qualify for closure review.</small>}</>:<p>{row.state==='conflict'?'Ambiguous original linked outcome.':'Original linked outcome no longer available under current scope.'}</p>}
  </article>))}
  {target&&<><label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed the exact current saved native outcome and understand this does not verify customer contact, resolution beyond that status, billing, or payment.</label>
   <button type="button" style={button} disabled={busy||!confirmed} onClick={()=>void read(true)}>Record reviewed native ticket status</button></>}
  {note&&<p role="status">{note}</p>}
 </div></details>;
}
export function TicketRouteChoice({callId,canWrite,canAdmin=false,summary,onChoice}:{callId:string;canWrite:boolean;canAdmin?:boolean;summary:string;onChoice:(value:TicketDestination|'lead'|'all')=>void}){
 const tenant=getActiveTenantId()??'',[preference,setPreference]=useState<{sourceVersion:string;destination:TicketDestination;canExternalReview:boolean;canCheckExternalReceipt?:boolean;callerIdentity?:CallerIdentity|null}|null>(null),[choice,setChoice]=useState<TicketDestination|'lead'|'all'>('all'),[message,setMessage]=useState('');
 const path='/calls/'+encodeURIComponent(callId),ref=useRef<AbortController|null>(null);
 useEffect(()=>{const ctl=new AbortController();ref.current=ctl;let active=true;request(tenant,path,'GET',undefined,ctl.signal).then(r=>{if(!active||ctl.signal.aborted||getActiveTenantId()!==tenant)return;if(r.callId!==callId||!validDestination(r.destination)||typeof r.sourceVersion!=='string')throw new Error('Unverified ticket preference');setPreference(r);const d=r.destination==='none'?'all':r.destination;setChoice(d);onChoice(d);}).catch(()=>{if(active&&!ctl.signal.aborted)setMessage('No verified preferred route. Review the native destinations directly.');});return()=>{active=false;ctl.abort();};},[callId,tenant,onChoice]);
 const select=(v:TicketDestination|'lead'|'all')=>{setChoice(v);onChoice(v);};
 return <section aria-label="Choose ticket destination" style={panel}><label>Ticket destination<select aria-label="Ticket destination" style={field} value={choice} onChange={e=>select(e.target.value as TicketDestination|'lead'|'all')} disabled={!canWrite}><option value="all">Show all native actions</option><option value="none">No follow-up ticket</option>{options.filter(([v])=>v!=='none'&&(!external(v)||preference?.destination===v)).map(([v,label])=><option key={v} value={v}>{label}</option>)}<option value="lead">TradeFlowKit sales lead</option></select></label>{preference&&<small>Saved workflow preference: {options.find(x=>x[0]===preference.destination)?.[1]}. Review before creating work.</small>}{preference?.callerIdentity&&<div style={{...cardStyle,padding:9}}><strong>Security Confirmation: {preference.callerIdentity.outcome==="code_matched"?"Code matched for routing":preference.callerIdentity.outcome==="guest"?"Guest / unverified":"Unverified"}</strong>{preference.callerIdentity.outcome==="code_matched"&&<p>{preference.callerIdentity.name} · {preference.callerIdentity.company} · {preference.callerIdentity.email}</p>}<small>Never use this match to authorize account access or password resets.</small></div>}{message&&<p role="status">{message}</p>}{canAdmin&&canWrite&&choice==='none'&&<NoTicketReview key={tenant+':'+callId+':no-ticket-review'} tenant={tenant} callId={callId}/>}{canAdmin&&<NativeTicketOutcomes key={tenant+':'+callId+':native-outcomes'} tenant={tenant} callId={callId}/>} {preference?.canCheckExternalReceipt&&canWrite&&<ExternalTicketDeliveryState key={tenant+':'+callId} tenant={tenant} path={path} callId={callId}/>} {external(choice)&&preference?.destination===choice&&<ExternalTicketReview key={callId+':'+choice} tenant={tenant} path={path} callId={callId} sourceVersion={preference.sourceVersion} canReview={canWrite&&preference.canExternalReview} summary={summary} callerIdentity={preference.callerIdentity??null}/>}</section>;
}
type NoTicketReviewView={callId:string;reviewDigest:string;destination:TicketDestination;createdAt:string;priority:string;lineName:string;lineRetired:boolean;recorded:{receiptId:string;reason:string;reviewedAt:string}|null};
const noTicketReasonLabels:Record<string,string>={'information-only':'Information-only call','handled-without-ticket':'Handled without creating a ticket','no-action-needed':'No further ticket action needed'};
const validReviewView=(v:NoTicketReviewView)=>!!v&&/^[a-f0-9-]{36}$/i.test(v.callId)&&/^[a-f0-9]{64}$/.test(v.reviewDigest)&&validDestination(v.destination)&&
 typeof v.lineName==='string'&&typeof v.lineRetired==='boolean'&&Number.isFinite(Date.parse(v.createdAt))&&['low','medium','high','urgent'].includes(v.priority)&&
 (v.recorded===null||!!v.recorded&&Object.hasOwn(noTicketReasonLabels,v.recorded.reason)&&Number.isFinite(Date.parse(v.recorded.reviewedAt))&&typeof v.recorded.receiptId==='string');
function NoTicketReview({tenant,callId}:{tenant:string;callId:string}){
 const active=useRef<AbortController|null>(null),[view,setView]=useState<NoTicketReviewView|null>(null),[reason,setReason]=useState(''),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setView(null);setReason('');setConfirmed(false);setNotice('');setBusy(false);};
  const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hide);
  return()=>{active.current?.abort();window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hide);};},[tenant,callId]);
 async function act(save=false){if(active.current||getActiveTenantId()!==tenant||!navigator.onLine||document.visibilityState!=='visible'||save&&(!view||!confirmed||!Object.hasOwn(noTicketReasonLabels,reason)))return;
  const c=new AbortController();active.current=c;setBusy(true);setNotice('');
  try{const r=await fetch(root+'/calls/'+encodeURIComponent(callId)+'/no-ticket-review',{method:save?'POST':'GET',credentials:'same-origin',redirect:'error',cache:'no-store',signal:c.signal,
    headers:{'X-Tenant-Id':tenant,...(save?{'Content-Type':'application/json'}:{})},...(save?{body:JSON.stringify({reviewDigest:view!.reviewDigest,reason,confirmed:true})}:{})}),v=await r.json();
   if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!validReviewView(v)||v.callId!==callId||save&&v.recorded?.reason!==reason)throw Error(v.error??'Exact call review unavailable.');
   setView(v);setConfirmed(false);if(save)setNotice('Recorded that no new ticket was needed for this exact review. No ticket or contact was created.');
  }catch(e){if(!c.signal.aborted){setView(null);setConfirmed(false);setNotice(e instanceof Error?e.message:'Call review unconfirmed. Reload.');}}
  finally{if(active.current===c){active.current=null;setBusy(false);}}
 }
 return <section aria-label="Record no new ticket decision" style={{...cardStyle,padding:10,display:'grid',gap:8}}>
  <strong>No new ticket needed for this analyzed call</strong><p style={{margin:0}}>Unlike simply hiding ticket actions, a reviewed decision removes this exact analysis and route revision from the ticket review workday. Existing tickets are not changed, and a future analysis may need review again.</p>
  <button type="button" style={button} disabled={busy} onClick={()=>void act()}>Review exact no-ticket decision</button>
  {view?.recorded?<p role="status">Recorded: {noTicketReasonLabels[view.recorded.reason]} ({new Date(view.recorded.reviewedAt).toLocaleString()}).</p>:view&&<>
   <p style={{margin:0}}>Current saved destination: {options.find(x=>x[0]===view.destination)?.[1]}.</p>
   <label>Reason no new ticket is needed<select style={field} value={reason} disabled={busy} onChange={e=>{setReason(e.target.value);setConfirmed(false);}}><option value="">Choose reviewed reason</option>{Object.entries(noTicketReasonLabels).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
   <label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed the actual call and its saved destination. I confirm no new ticket is needed for this review.</label>
   <button type="button" style={primary} disabled={busy||!confirmed||!Object.hasOwn(noTicketReasonLabels,reason)} onClick={()=>void act(true)}>Record reviewed no-ticket decision</button></>}
  {notice&&<p role="status">{notice}</p>}
 </section>;
}
type ManualIntakeQueueItem={callId:string;lineName:string;createdAt:string;destination:'techdeck'|'tradeflowkit'|'pulsedesk'|null};
export function CallTicketReviewWorkday({disabled,hrefFor}:{disabled:boolean;hrefFor:(path:string)=>string}){
 const tenant=getActiveTenantId()??'',active=useRef<AbortController|null>(null),[views,setViews]=useState<NoTicketReviewView[]|null>(null),[busy,setBusy]=useState(false),[truncated,setTruncated]=useState(false),[note,setNote]=useState(''),[manual,setManual]=useState<ManualIntakeQueueItem[]|null>(null),[manualTruncated,setManualTruncated]=useState(false);
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setViews(null);setManual(null);setManualTruncated(false);setBusy(false);setNote('');setTruncated(false);};const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);
  return()=>{active.current?.abort();window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};},[tenant]);
 async function load(){if(active.current||disabled||!tenant||getActiveTenantId()!==tenant||!navigator.onLine||document.visibilityState!=='visible')return;
  const c=new AbortController();active.current=c;setBusy(true);setNote('');setViews(null);setManual(null);setTruncated(false);setManualTruncated(false);
  const issues:string[]=[];
  try{
   // Preserve serial reads because the server protects tenant routing with
   // a nonblocking lock, but let each queue succeed independently.
   try{const r=await fetch(root+'/review-workday',{credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenant}}),data=await r.json();
    if(c.signal.aborted||getActiveTenantId()!==tenant)return;
    if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!Array.isArray(data.items)||data.items.length>100||typeof data.truncated!=='boolean'||data.items.some((v:NoTicketReviewView)=>!validReviewView(v)||v.recorded!==null)||new Set(data.items.map((v:NoTicketReviewView)=>v.callId)).size!==data.items.length)throw Error('Current analyzed ticket review queue unavailable.');
    setViews(data.items);setTruncated(data.truncated);
   }catch{issues.push('Analyzed ticket review queue unavailable.');}
   if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   try{const exact=await fetch('/api/modules/callcommand-ai/product/failure-followup/manual-intake-workday',{credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenant}}),missing=await exact.json();
   if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   if(!exact.ok||!exact.headers.get('cache-control')?.includes('no-store')||!Array.isArray(missing.items)||missing.items.length>25||typeof missing.truncated!=='boolean'||
      missing.items.some((v:ManualIntakeQueueItem)=>!v||!/^[a-f0-9-]{36}$/i.test(v.callId)||typeof v.lineName!=='string'||!Number.isFinite(Date.parse(v.createdAt))||v.destination!==null&&!['techdeck','tradeflowkit','pulsedesk'].includes(v.destination))||
      new Set(missing.items.map((v:ManualIntakeQueueItem)=>v.callId)).size!==missing.items.length)throw Error('Current operator-reviewed intake candidates unavailable. Analyzed calls remain visible.');
    setManual(missing.items);setManualTruncated(missing.truncated);
   }catch{issues.push('Operator-reviewed intake queue unavailable.');}
   if(!c.signal.aborted&&getActiveTenantId()===tenant&&issues.length)setNote(issues.join(' ')+' Refresh to retry unavailable queues.');
  }
  finally{if(active.current===c){active.current=null;setBusy(false);}}
 }
 return <section aria-label="Analyzed calls waiting for ticket review" style={{...panel,padding:12}}>
  <h3 style={{margin:0}}>Calls waiting for ticket review</h3><p style={{margin:0}}>Open completed calls with no existing routed work or current no-ticket decision. Calls without analysis may need a human review and a chosen native app. Review the call before creating a request. No automatic ticket is created.</p>
  <button type="button" style={button} disabled={disabled||busy} onClick={()=>void load()}>Load actual ticket review workday</button>
  {views&&<><h4 style={{margin:0}}>Analyzed calls</h4><p>{views.length} displayed {truncated?'(more may remain)':''}.</p>{views.map(v=><article key={v.callId} style={{...cardStyle,padding:9,display:'grid',gap:5}}>
   <strong>{v.lineName}{v.lineRetired?' (historical retired line)':''}</strong><span>{v.priority} / {new Date(v.createdAt).toLocaleString()}</span><span>{options.find(x=>x[0]===v.destination)?.[1]}</span><a style={button} href={hrefFor('/calls/'+encodeURIComponent(v.callId))}>Review original call and ticket destination</a>
  </article>)}</>}{manual&&<><h4 style={{margin:0}}>Completed carrier calls without AI analysis</h4>
   <p style={{margin:0}}>{manual.length} eligible for human native intake {manualTruncated?'(earlier calls may remain)':''}. Review the original call and supply your own redacted note; no AI analysis, identity or caller follow-up request is inferred.</p>
   {manual.map(v=><article key={'manual:'+v.callId} style={{...cardStyle,padding:9,display:'grid',gap:5}}><strong>{v.lineName}</strong><span>{new Date(v.createdAt).toLocaleString()} · {v.destination===null?'Choose a native destination for this call':options.find(x=>x[0]===v.destination)?.[1]}</span><a style={button} href={hrefFor('/calls/'+encodeURIComponent(v.callId))}>{v.destination===null?'Review call and choose destination':'Open original call for operator-reviewed native intake'}</a></article>)}</>}{note&&<p role="status">{note}</p>}
 </section>;
}
type NativeResolutionWorkdayItem={callId:string;lineName:string;createdAt:string;kind:string;recordId:string;currentStatus:string;recordVersion:number;reviewDigest:string;operatorReviewedOnly?:boolean};
const nativeReviewKinds:Record<string,string>={techdeck_ticket:'TechDeck support ticket',pulsedesk_request:'PulseDesk operations request',tradeflowkit_job:'TradeFlowKit service job',tradeflowkit_lead:'TradeFlowKit sales lead'};
const nativeTerminalStatus:Record<string,string[]>={techdeck_ticket:['resolved','closed'],pulsedesk_request:['resolved','closed'],tradeflowkit_job:['done','invoiced','paid','canceled'],tradeflowkit_lead:['converted','lost']};
const nativeReviewKey=(v:NativeResolutionWorkdayItem)=>v.callId+':'+v.kind+':'+v.recordId;
export function NativeTicketResolutionWorkday({disabled,hrefFor}:{disabled:boolean;hrefFor:(path:string)=>string}){
 const tenant=getActiveTenantId()??'',controller=useRef<AbortController|null>(null),[items,setItems]=useState<NativeResolutionWorkdayItem[]|null>(null),[busy,setBusy]=useState(false),[truncated,setTruncated]=useState(false),[note,setNote]=useState(''),[selected,setSelected]=useState('');
 useEffect(()=>{const clear=()=>{controller.current?.abort();controller.current=null;setItems(null);setSelected('');setBusy(false);setTruncated(false);setNote('');};const hide=()=>{if(document.visibilityState!=='visible')clear();};
  window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hide);
  return()=>{controller.current?.abort();window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hide);};},[tenant]);
 async function run(row?:NativeResolutionWorkdayItem){
  if(disabled||controller.current||!tenant||getActiveTenantId()!==tenant||!navigator.onLine||document.visibilityState!=='visible'||row&&selected!==nativeReviewKey(row))return;
  const c=new AbortController();controller.current=c;setBusy(true);setNote('');setSelected('');if(!row)setItems(null);
  try{
   const r=await fetch(root+(row?'/calls/'+encodeURIComponent(row.callId)+'/native-resolution':'/native-resolution-workday'),{method:row?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenant,...(row?{'Content-Type':'application/json'}:{})},...(row?{body:JSON.stringify({kind:row.kind,recordId:row.recordId,reviewDigest:row.reviewDigest,confirmed:true})}:{})}),v=await r.json();
   if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store'))throw Error(typeof v.error==='string'?v.error:'Could not verify original native ticket outcome.');
   if(row){
    if(v.callId!==row.callId||!Array.isArray(v.results)||!v.results.some((x:any)=>x.kind===row.kind&&x.recordId===row.recordId&&x.currentStatus===row.currentStatus&&x.recordVersion===row.recordVersion&&x.reviewDigest===null&&typeof x.reviewedAt==='string'&&Number.isFinite(Date.parse(x.reviewedAt))))throw Error('Exact review unconfirmed. Reload saved native outcomes.');
    setItems(old=>old?.filter(x=>nativeReviewKey(x)!==nativeReviewKey(row))??null);
    setNote('Reviewed the exact native status. The destination ticket and caller contact status were not changed.');
   }else{
    if(!Array.isArray(v.items)||v.items.length>100||typeof v.truncated!=='boolean'||v.items.some((x:NativeResolutionWorkdayItem)=>!x||!/^[a-f0-9-]{36}$/i.test(x.callId)||!/^[a-f0-9-]{36}$/i.test(x.recordId)||!Object.hasOwn(nativeTerminalStatus,x.kind)||!nativeTerminalStatus[x.kind].includes(x.currentStatus)||typeof x.lineName!=='string'||!Number.isFinite(Date.parse(x.createdAt))||!Number.isSafeInteger(x.recordVersion)||x.recordVersion<1||!/^[a-f0-9]{64}$/.test(x.reviewDigest))||new Set(v.items.map(nativeReviewKey)).size!==v.items.length)throw Error('Could not verify original native resolution workday.');
    setItems(v.items);setTruncated(v.truncated);
   }
  }catch(e){if(!c.signal.aborted){setItems(null);setNote(e instanceof Error?e.message:'Review unconfirmed; reload original outcomes.');}}
  finally{if(controller.current===c){controller.current=null;setBusy(false);}}
 }
 return <section aria-label="Native ticket status awaiting review" style={panel}>
  <h3 style={{margin:0}}>Native ticket resolution review</h3><p>Review completed statuses from the latest 25 original linked or operator-reviewed calls, under your current destination manager access. This does not close tickets or verify caller notification.</p>
  <button style={button} type="button" disabled={disabled||busy} onClick={()=>void run()}>Load actual native resolution workday</button>
  {items&&<><p>{items.length} unreviewed terminal outcomes shown{truncated?' (earlier calls may remain)':''}.</p>{items.map(row=><article key={nativeReviewKey(row)} style={{...cardStyle,padding:9,display:'grid',gap:6,minWidth:0}}>
   <strong>{row.lineName} · {nativeReviewKinds[row.kind]}{row.operatorReviewedOnly?' · Operator-reviewed intake':''}</strong><span>{row.currentStatus.replaceAll('_',' ')} / revision {row.recordVersion} · {new Date(row.createdAt).toLocaleString()}</span>
   <a style={button} href={hrefFor('/calls/'+encodeURIComponent(row.callId))}>Open exact original call and linked ticket</a>
   <label><input type="radio" name="native-resolution-workday" checked={selected===nativeReviewKey(row)} disabled={disabled||busy} onChange={()=>setSelected(nativeReviewKey(row))}/> Record review of this exact current native status only.</label>
   <button style={primary} type="button" disabled={disabled||busy||selected!==nativeReviewKey(row)} onClick={()=>void run(row)}>Record reviewed native status</button>
  </article>)}</>}{note&&<p role="status">{note}</p>}
 </section>;
}
const transportDescriptions:Record<string,string>={pending:'Waiting in the transport queue.',processing:'A transport worker is processing the request.',retry:'Transport is waiting for its next recorded attempt.',delivered:'Transport reports acceptance. This is not confirmation that the other system created a ticket.',recorded:'Recorded in test mode; nothing was delivered externally.',disabled:'Transport was disabled; no delivery confirmation.',dead_letter:'Transport failed or stopped. Review the connection and verify with the receiving system before taking further action.',cancelled:'Request cancelled or suppressed; no transport acceptance confirmed.',unverified:'The original transport evidence could not be verified.'};
type ExternalDeliveryWorkdayItem={callId:string;receiptId:string;destination:'email'|'webhook';originalOutcome:'queued'|'suppressed';transportStatus:string;attempts:number|null;maxAttempts:number|null;updatedAt:string|null;transportAcceptedAt:string|null;independentReviewAvailable:boolean;remoteTicketConfirmed:false;createdAt:string;lineName:string};
export function ExternalTicketDeliveryWorkday({disabled,hrefFor}:{disabled:boolean;hrefFor:(path:string)=>string}){
 const tenant=getActiveTenantId()??'',controller=useRef<AbortController|null>(null),[items,setItems]=useState<ExternalDeliveryWorkdayItem[]|null>(null),[busy,setBusy]=useState(false),[truncated,setTruncated]=useState(false),[note,setNote]=useState('');
 useEffect(()=>{const clear=()=>{controller.current?.abort();controller.current=null;setItems(null);setBusy(false);setTruncated(false);setNote('');};const hide=()=>{if(document.visibilityState!=='visible')clear();};
  window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hide);
  return()=>{controller.current?.abort();window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hide);};},[tenant]);
 async function load(){
  if(disabled||controller.current||!tenant||getActiveTenantId()!==tenant||!navigator.onLine||document.visibilityState!=='visible')return;
  const c=new AbortController();controller.current=c;setBusy(true);setItems(null);setNote('');
  try{
   const r=await fetch(root+'/external-delivery-workday',{credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenant}}),v=await r.json();
   if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!Array.isArray(v.items)||v.items.length>50||typeof v.truncated!=='boolean'||v.items.some((x:ExternalDeliveryWorkdayItem)=>!x||
     !/^[a-f0-9-]{36}$/i.test(x.callId)||!/^[a-f0-9-]{36}$/i.test(x.receiptId)||!external(x.destination)||!['queued','suppressed'].includes(x.originalOutcome)||
     !Object.hasOwn(transportDescriptions,x.transportStatus)||x.remoteTicketConfirmed!==false||typeof x.independentReviewAvailable!=='boolean'||x.independentReviewAvailable&&!['dead_letter','delivered'].includes(x.transportStatus)||
     typeof x.lineName!=='string'||!Number.isFinite(Date.parse(x.createdAt))||x.updatedAt!==null&&!Number.isFinite(Date.parse(x.updatedAt)))||
     new Set(v.items.map((x:ExternalDeliveryWorkdayItem)=>x.callId)).size!==v.items.length)throw Error('Could not verify original external requests. Refresh before relying on this workday.');
   setItems(v.items);setTruncated(v.truncated);
  }catch(e){if(!c.signal.aborted)setNote(e instanceof Error?e.message:'Original external delivery workday unavailable.');}
  finally{if(controller.current===c){controller.current=null;setBusy(false);}}
 }
 return <section aria-label="Original external requests awaiting review" style={{...panel,padding:12,minWidth:0,overflowWrap:'anywhere'}}>
  <h3 style={{margin:0}}>External ticket delivery follow-up</h3><p>Review your original email/API requests that have no independent external ticket report. Failed transport and accepted-but-unverified requests appear first in the latest results. No request is resent and another system is never contacted here.</p>
  <button type="button" style={button} disabled={disabled||busy} onClick={()=>void load()}>Load original external delivery workday</button>
  {items&&<><p>{items.length} original requests shown{truncated?' (latest 50; use original call history for earlier requests)':''}.</p>
   {!items.length&&<p>No original external requests are waiting for your review.</p>}
   {items.map(item=><article key={item.receiptId} style={{...cardStyle,padding:9,display:'grid',gap:6,minWidth:0}}>
    <strong>{item.lineName} - {item.destination==='email'?'Email intake':'Signed HTTPS API'}</strong><span>{item.transportStatus.replaceAll('_',' ')} · {new Date(item.createdAt).toLocaleString()}</span>
    <p style={{margin:0}}>{transportDescriptions[item.transportStatus]}</p>{item.attempts!==null&&<small>Recorded attempts: {item.attempts} / {item.maxAttempts}</small>}
    <a style={button} href={hrefFor('/calls/'+encodeURIComponent(item.callId))}>{item.independentReviewAvailable?'Open original call to review delivery or independently found ticket':'Open original call and delivery evidence'}</a>
   </article>)}</>}{note&&<p role="status">{note}</p>}
 </section>;
}
type OperatorReportedTicket={receiptId:string;reference:string;reportedAt:string;assurance:'operator-reported-only'};
type DeliveryState={receiptId:string;deliveryId:string;destination:string;transportStatus:string;attempts:number|null;maxAttempts:number|null;updatedAt:string|null;transportAcceptedAt:string|null;reviewDigest?:string|null;operatorReportedTicket?:OperatorReportedTicket|null};
const validRemoteReference=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z][A-Za-z0-9_-]{2,39}$/.test(v);
function ExternalTicketDeliveryState({tenant,path,callId}:{tenant:string;path:string;callId:string}){
 const [state,setState]=useState<DeliveryState|null>(null),[busy,setBusy]=useState(false),[note,setNote]=useState(''),[reference,setReference]=useState(''),[confirmed,setConfirmed]=useState(false);
 const active=useRef<AbortController|null>(null);
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setBusy(false);setState(null);setReference('');setConfirmed(false);setNote('');};
  const hidden=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hidden);
  return()=>{active.current?.abort();window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hidden);};},[tenant,callId]);
 async function check(save=false){if(active.current||getActiveTenantId()!==tenant||!navigator.onLine||document.visibilityState!=='visible'||save&&(!state?.reviewDigest||!confirmed||!validRemoteReference(reference)))return;
   const c=new AbortController();active.current=c;setBusy(true);setNote('');if(!save){setState(null);setReference('');setConfirmed(false);}
   try{const r=await request(tenant,path+'/delivery-state'+(save?'/operator-confirmation':''),save?'POST':'GET',save?{reviewDigest:state!.reviewDigest,remoteReference:reference,confirmed:true}:undefined,c.signal);
     if(c.signal.aborted||getActiveTenantId()!==tenant||document.visibilityState!=='visible')return;
     const report=r.operatorReportedTicket;
     if(r.callId!==callId||typeof r.receiptId!=='string'||typeof r.deliveryId!=='string'||!external(r.destination)||!Object.hasOwn(transportDescriptions,r.transportStatus)||r.remoteTicketConfirmed!==false||
       r.reviewDigest!=null&&(!/^[a-f0-9]{64}$/.test(r.reviewDigest)||!['delivered','dead_letter'].includes(r.transportStatus)||!!report)||
       report!=null&&(report.assurance!=='operator-reported-only'||!validRemoteReference(report.reference)||typeof report.receiptId!=='string'||!Number.isFinite(Date.parse(report.reportedAt)))||
       save&&(r.receiptId!==state!.receiptId||r.deliveryId!==state!.deliveryId||report?.reference!==reference))throw Error('Could not verify original delivery state.');
     setState(r);setReference('');setConfirmed(false);if(save)setNote('Recorded your independent ticket confirmation. No delivery or retry was requested.');
   }catch(e){if(!c.signal.aborted){setState(null);setConfirmed(false);setReference('');setNote(save?'Confirmation is unconfirmed. Reload the original delivery; do not send another request.':e instanceof Error?e.message:'Could not verify original delivery state.');}}
   finally{if(active.current===c){active.current=null;setBusy(false);}}
 }
 return <details><summary>Original external ticket delivery</summary><div style={{display:'grid',gap:8}}>
  <p style={{margin:0}}>Check the recorded transport for the original reviewed request, even if the preferred route has changed. This does not send or retry anything.</p>
  <button type="button" style={button} disabled={busy} onClick={()=>void check()}>Check actual external delivery status</button>
  {state&&<div style={{...cardStyle,padding:9,display:'grid',gap:8}}><strong>{state.destination==='email'?'Email intake':'Signed HTTPS API'}: {state.transportStatus.replaceAll('_',' ')}</strong>
   <p>{transportDescriptions[state.transportStatus]}</p>{state.attempts!==null&&<p>Recorded attempts: {state.attempts} / {state.maxAttempts}</p>}{state.updatedAt&&<p>Updated: {new Date(state.updatedAt).toLocaleString()}</p>}{state.transportAcceptedAt&&<p>Transport accepted: {new Date(state.transportAcceptedAt).toLocaleString()}</p>}
   {state.operatorReportedTicket?<section aria-label="Operator reported external ticket"><strong>Operator-reported ticket: {state.operatorReportedTicket.reference}</strong><p>Recorded {new Date(state.operatorReportedTicket.reportedAt).toLocaleString()} after an independent check by the original requesting administrator. This is not an API-verified remote ticket or proof the caller was contacted.</p></section>:<><small>Remote ticket creation is not verified.</small>
   {state.reviewDigest&&<section aria-label="Record external ticket confirmation" style={{display:'grid',gap:8}}>
    <strong>Already found the ticket in the receiving system?</strong><p style={{margin:0}}>If you independently matched an actual external ticket to this call's original request, record its opaque ticket reference. No names, phone numbers, clinical information, URLs, or credentials. This does not create, edit or resend a ticket.</p>
    <label>External ticket reference<input style={field} maxLength={40} value={reference} disabled={busy} placeholder="TKT-12345" onChange={e=>{setReference(e.target.value);setConfirmed(false);}}/></label>
    <label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> I independently checked the receiving system and matched this exact ticket to the original call request. I understand this is a retained operator report, not automatic verification.</label>
    <button type="button" style={primary} disabled={busy||!confirmed||!validRemoteReference(reference)} onClick={()=>void check(true)}>Record reviewed external ticket reference</button>
   </section>}</>}
  </div>}{note&&<p role="status">{note}</p>}</div></details>;
}
function ExternalTicketReview({tenant,path,callId,sourceVersion,canReview,summary,callerIdentity}:{tenant:string;path:string;callId:string;sourceVersion:string;canReview:boolean;summary:string;callerIdentity:CallerIdentity|null}){
 const [includeIdentity,setIncludeIdentity]=useState(false);
 const [text,setText]=useState(summary.slice(0,500).trim()),[preview,setPreview]=useState<{previewDigest:string;delivery:any}|null>(null),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[pending,setPending]=useState(false),[receipt,setReceipt]=useState(false);
 const ctl=useRef<AbortController|null>(null);useEffect(()=>()=>ctl.current?.abort(),[]);
 async function run(mode:'preview'|'queue'|'receipt'){
  if(!canReview||ctl.current||mode==='queue'&&(!preview||!confirmed||pending||receipt))return;const c=new AbortController();ctl.current=c;setBusy(true);setMessage('');if(mode==='preview'){setPreview(null);setConfirmed(false);}if(mode==='queue')setPending(true);
  try{const value=await request(tenant,path+'/'+mode,mode==='receipt'?'GET':'POST',mode==='receipt'?undefined:mode==='preview'?{text:text.trim(),sourceVersion,...(includeIdentity?{includeIdentity:true}:{})}:{text:text.trim(),sourceVersion,previewDigest:preview!.previewDigest,confirmed:true,...(includeIdentity?{includeIdentity:true}:{})},c.signal);if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   if(value.callId!==callId)throw new Error('Mismatched original call.');if(mode==='preview'){if(!/^[a-f0-9]{64}$/.test(value.previewDigest)||!['email','webhook'].includes(value.delivery?.channel))throw new Error('Unverified preview.');setPreview(value);}
   else{if(typeof value.receiptId!=='string'||typeof value.deliveryId!=='string'||!['queued','suppressed'].includes(value.outcome)||preview&&value.previewDigest!==preview.previewDigest)throw new Error('Unverified receipt.');setReceipt(true);setPending(false);setConfirmed(false);setMessage(value.outcome==='queued'?'Original ticket request was queued. Delivery and remote ticket creation are not confirmed.':'The original request was suppressed; no delivery was queued.');}
  }catch(e){if(!c.signal.aborted){setMessage(mode==='queue'?'The request is unconfirmed. Check the original receipt; do not send again.':e instanceof Error?e.message:'Could not verify request.');if(mode==='queue'&&e&&typeof e==='object'&&'status' in e&&[400,401,403,409].includes(Number(e.status))){setPending(false);setPreview(null);setConfirmed(false);}}}finally{ctl.current=null;if(!c.signal.aborted)setBusy(false);}
 }
 return <div style={{display:'grid',gap:8,minWidth:0}}><strong>External ticket request</strong>{!canReview?<p>An organization administrator and completed, analyzed live call are required.</p>:<><p>Only the text below will leave OperatorOS with an opaque call reference and priority. Remove private, clinical and credential information. No transcript or raw keypad input is attached.</p>{callerIdentity?.outcome==="code_matched"&&<label><input type="checkbox" checked={includeIdentity} disabled={busy||pending||receipt} onChange={e=>{setIncludeIdentity(e.target.checked);setPreview(null);setConfirmed(false);}}/> Include the matched business contact ({callerIdentity.name}, {callerIdentity.company}, {callerIdentity.email}) in the reviewed external ticket request.</label>}<label>Reviewed redacted summary<textarea style={{...field,minHeight:98}} value={text} maxLength={500} disabled={busy||pending||receipt} onChange={e=>{setText(e.target.value);setPreview(null);setConfirmed(false);}}/></label><button type="button" style={button} disabled={busy||pending||receipt||text.trim().length<3} onClick={()=>void run('preview')}>Preview exact external request</button>{preview&&!receipt&&<><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{JSON.stringify(preview.delivery,null,2)}</pre><label><input type="checkbox" checked={confirmed} disabled={busy||pending} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed the exact destination and payload, removed unrelated personal, patient, clinical and credential data, and reviewed any explicitly included business contact information, and authorize this external request.</label><button type="button" style={primary} disabled={!confirmed||busy||pending} onClick={()=>void run('queue')}>Queue reviewed external ticket request</button></>}<button type="button" style={button} disabled={busy} onClick={()=>void run('receipt')}>Check original ticket request receipt</button></>}{message&&<p role="status">{message}</p>}</div>;
}
