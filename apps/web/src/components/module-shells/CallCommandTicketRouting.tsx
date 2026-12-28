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
   {chosen&&key&&tenant&&<><p style={{margin:0}}><strong>Current workflow:</strong> {chosen.name??'Workflow'} · published revision {chosen.activeVersion}</p><TicketRouteEditor key={tenant+':'+key} tenant={tenant} flowId={chosen.id} flowVersion={chosen.activeVersion!}/></>}
  </>}
 </section>;
}
export function TicketRouteEditor({tenant,flowId,flowVersion}:{tenant:string;flowId:string;flowVersion:number}){
 const [config,setConfig]=useState<Config|null>(null),[saved,setSaved]=useState<Config|null>(null),[endpoints,setEndpoints]=useState<Endpoint[]>([]),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 const ctl=useRef<AbortController|null>(null),path='/flows/'+encodeURIComponent(flowId)+'/'+flowVersion;
 const load=useCallback(async()=>{
  if(ctl.current)return;const c=new AbortController();ctl.current=c;setBusy(true);setConfig(null);setSaved(null);setNote('');
  try{const data=await request(tenant,path,'GET',undefined,c.signal);
   if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   if(data.flowId!==flowId||data.flowVersion!==flowVersion||!configValid(data.configuration))throw new Error('Could not verify this workflow revision.');
   setConfig(data.configuration);setSaved(data.configuration);setEndpoints(Array.isArray(data.endpoints)?data.endpoints:[]);
  }catch(e){if(!c.signal.aborted)setNote(e instanceof Error?e.message:'Could not verify ticket route.');}
  finally{if(ctl.current===c)ctl.current=null;if(!c.signal.aborted)setBusy(false);}
 },[tenant,path,flowId,flowVersion]);
 useEffect(()=>{void load();return()=>{ctl.current?.abort();ctl.current=null;};},[load]);
 async function save(){if(ctl.current||!config)return;const c=new AbortController();ctl.current=c;setBusy(true);setNote('');
  try{const data=await request(tenant,path,'PUT',{expectedRevision:config.revision,destination:config.destination,email:config.destination==='email'?config.email:null,endpointId:config.destination==='webhook'?config.endpointId:null,endpointVersion:config.destination==='webhook'?config.endpointVersion:null},c.signal);
   if(c.signal.aborted||getActiveTenantId()!==tenant)return;if(data.flowId!==flowId||data.flowVersion!==flowVersion||!configValid(data.configuration)||data.configuration.destination!==config.destination)throw new Error('Could not verify this saved ticket destination.');
   setConfig(data.configuration);setSaved(data.configuration);setNote('Preferred destination saved. No ticket or message was created.');
  }catch(e){if(!c.signal.aborted){setConfig(null);setSaved(null);setNote(e instanceof Error?e.message:'Could not verify ticket route.');}}finally{if(ctl.current===c)ctl.current=null;if(!c.signal.aborted)setBusy(false);}}
 const label=(d:TicketDestination)=>options.find(x=>x[0]===d)?.[1];
 const changed=!!config&&!!saved&&JSON.stringify(config)!==JSON.stringify(saved);
 const select=(d:TicketDestination)=>{if(config)setConfig({...config,destination:d,email:d===saved?.destination?saved.email:null,endpointId:d===saved?.destination?saved.endpointId:null,endpointVersion:d===saved?.destination?saved.endpointVersion:null});};
 return <div style={{display:'grid',gap:8,minWidth:0}}>
  {saved?<div style={{...cardStyle,padding:10,overflowWrap:'anywhere'}}><strong>Current saved destination: {label(saved.destination)}</strong>{saved.destination==='email'&&<div>{saved.email}</div>}{saved.destination==='webhook'&&<div>{endpoints.find(e=>e.id===saved.endpointId&&e.version===saved.endpointVersion)?.label??'Saved endpoint is unavailable or changed'}</div>}</div>:busy?<p role="status">Loading current ticket destination…</p>:<button type="button" style={button} onClick={()=>void load()}>Reload destination settings</button>}
  {config&&<><label>Where should reviewed ticket requests go?<select style={field} value={config.destination} disabled={busy} onChange={e=>{if(validDestination(e.target.value))select(e.target.value);}}>{options.map(([id,text])=><option key={id} value={id}>{text}</option>)}</select></label>
   <small>{config.destination==='none'?'Choose a destination when reviewing a call.':external(config.destination)?'External delivery requires a separate review and confirmation.':'A native OperatorOS app; its existing access and review requirements still apply.'}</small>
   {config.destination==='email'&&<label>External ticket intake email<input type="email" style={field} disabled={busy} value={config.email??''} onChange={e=>setConfig({...config,email:e.target.value})}/></label>}
   {config.destination==='webhook'&&<><label>Approved signed API endpoint<select style={field} disabled={busy} value={endpoints.some(e=>e.id===config.endpointId&&e.version===config.endpointVersion)?config.endpointId??'':''} onChange={e=>{const ep=endpoints.find(x=>x.id===e.target.value);setConfig({...config,endpointId:ep?.id??null,endpointVersion:ep?.version??null});}}><option value="">Choose endpoint</option>{endpoints.map(e=><option key={e.id} value={e.id}>{e.label} ({e.host})</option>)}</select></label><small>Configure a tenant CallCommand signed HTTPS endpoint for event <code>callcommand.ticket.requested.v1</code> in the shared integration settings first. No arbitrary URL, API key or credentials here.</small></>}
   <button type="button" style={primary} disabled={busy||!changed||(config.destination==='email'&&!config.email?.includes('@'))||(config.destination==='webhook'&&!endpoints.some(ep=>ep.id===config.endpointId&&ep.version===config.endpointVersion))} onClick={()=>void save()}>Save preferred ticket destination</button></>}
  {note&&<p role="status">{note}</p>}
 </div>;
}
export function TicketRouteChoice({callId,canWrite,summary,onChoice}:{callId:string;canWrite:boolean;summary:string;onChoice:(value:TicketDestination|'lead'|'all')=>void}){
 const tenant=getActiveTenantId()??'',[preference,setPreference]=useState<{sourceVersion:string;destination:TicketDestination;canExternalReview:boolean;callerIdentity?:CallerIdentity|null}|null>(null),[choice,setChoice]=useState<TicketDestination|'lead'|'all'>('all'),[message,setMessage]=useState('');
 const path='/calls/'+encodeURIComponent(callId),ref=useRef<AbortController|null>(null);
 useEffect(()=>{const ctl=new AbortController();ref.current=ctl;let active=true;request(tenant,path,'GET',undefined,ctl.signal).then(r=>{if(!active||ctl.signal.aborted||getActiveTenantId()!==tenant)return;if(r.callId!==callId||!validDestination(r.destination)||typeof r.sourceVersion!=='string')throw new Error('Unverified ticket preference');setPreference(r);const d=r.destination==='none'?'all':r.destination;setChoice(d);onChoice(d);}).catch(()=>{if(active&&!ctl.signal.aborted)setMessage('No verified preferred route. Review the native destinations directly.');});return()=>{active=false;ctl.abort();};},[callId,tenant,onChoice]);
 const select=(v:TicketDestination|'lead'|'all')=>{setChoice(v);onChoice(v);};
 return <section aria-label="Choose ticket destination" style={panel}><label>Ticket destination<select aria-label="Ticket destination" style={field} value={choice} onChange={e=>select(e.target.value as TicketDestination|'lead'|'all')} disabled={!canWrite}><option value="all">Show all native actions</option><option value="none">No follow-up ticket</option>{options.filter(([v])=>v!=='none'&&(!external(v)||preference?.destination===v)).map(([v,label])=><option key={v} value={v}>{label}</option>)}<option value="lead">TradeFlowKit sales lead</option></select></label>{preference&&<small>Saved workflow preference: {options.find(x=>x[0]===preference.destination)?.[1]}. Review before creating work.</small>}{preference?.callerIdentity&&<div style={{...cardStyle,padding:9}}><strong>Security Confirmation: {preference.callerIdentity.outcome==="code_matched"?"Code matched for routing":preference.callerIdentity.outcome==="guest"?"Guest / unverified":"Unverified"}</strong>{preference.callerIdentity.outcome==="code_matched"&&<p>{preference.callerIdentity.name} · {preference.callerIdentity.company} · {preference.callerIdentity.email}</p>}<small>Never use this match to authorize account access or password resets.</small></div>}{message&&<p role="status">{message}</p>}{external(choice)&&preference?.destination===choice&&<ExternalTicketReview key={callId+':'+choice} tenant={tenant} path={path} callId={callId} sourceVersion={preference.sourceVersion} canReview={canWrite&&preference.canExternalReview} summary={summary} callerIdentity={preference.callerIdentity??null}/>}</section>;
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
