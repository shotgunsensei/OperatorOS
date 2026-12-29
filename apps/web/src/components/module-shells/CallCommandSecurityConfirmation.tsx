'use client';
import React,{useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {cardStyle,semantic} from '@/lib/design-tokens';
import {parseCallerRoster} from './callcommand-caller-roster';

const root='/api/modules/callcommand-ai/product/security-confirmation';
const field={width:'100%',boxSizing:'border-box' as const,minHeight:44,padding:9,borderRadius:7,border:'1px solid '+semantic.border,background:semantic.bg,color:semantic.text};
const button={minHeight:44,padding:'8px 12px',border:'1px solid #39716d',background:'#102630',color:'#d8f3ef',borderRadius:8,cursor:'pointer'};
type Association={id:string;revision:number;status:string;name:string;email:string;company:string};
type Line={id:string;name:string;phoneMasked:string;flowId:string;flowName:string;flowVersion:number;revision:number;enabled:boolean;policyChangeBlocked?:boolean;configurationState?:'not-configured'|'disabled'|'enabled'|'workflow-changed'};
type Data={name:string;associations:Association[];lines:Line[]};
type LineScope={id:string;flowId:string;flowVersion:number};
const empty={name:'',email:'',company:'',code:''};
function randomSupportCode(){
  // Uniform six digits including leading zero; never use Math.random or retain the code after saving.
  const limit=Math.floor(2**32/1_000_000)*1_000_000,raw=new Uint32Array(1);
  do{crypto.getRandomValues(raw);}while(raw[0]>=limit);
  return String(raw[0]%1_000_000).padStart(6,'0');
}
export function CallCommandSecurityConfirmation({canAdmin,lineScope,hrefFor}:{canAdmin:boolean;lineScope?:LineScope;hrefFor?:(path:string)=>string}){
  const tenant=getActiveTenantId()??'';return <section aria-label="Security Confirmation" style={{...cardStyle,display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'}}><h3 style={{margin:0}}>Security Confirmation</h3><p style={{margin:0}}>Identify callers for technician follow-up before the receptionist starts. A six-digit code matches a caller to the name, email and company you enter. Pound (#) or star (*) continues as a guest. This is a routing identity, not authorization for account access or security-sensitive actions.</p>{canAdmin&&tenant?<Editor key={tenant+':'+(lineScope?lineScope.id+':'+lineScope.flowId+':'+lineScope.flowVersion:'all')} tenant={tenant} lineScope={lineScope} hrefFor={hrefFor}/>:<p>Only your organization administrator can manage access codes or enable this workflow.</p>}</section>;
}
function Editor({tenant,lineScope,hrefFor}:{tenant:string;lineScope?:LineScope;hrefFor?:(path:string)=>string}){
  const [data,setData]=useState<Data|null>(null),[draft,setDraft]=useState(empty),[edit,setEdit]=useState<Association|null>(null),[busy,setBusy]=useState(false),[note,setNote]=useState('');const ctrl=useRef<AbortController|null>(null);
  const [visible,setVisible]=useState(false),[search,setSearch]=useState(''),[statusFilter,setStatusFilter]=useState<'all'|'active'|'revoked'>('all'),[revoke,setRevoke]=useState<Association|null>(null);
  const [lineReview,setLineReview]=useState<{line:Line;enabled:boolean}|null>(null);
  useEffect(()=>()=>ctrl.current?.abort(),[]);
  async function run(path='',method='GET',payload?:object){if(ctrl.current||getActiveTenantId()!==tenant)return;const c=new AbortController();ctrl.current=c;setBusy(true);setNote('');setLineReview(null);setVisible(false);setDraft(p=>({...p,code:''}));
    async function request(p:string,m:string,b?:object){const r=await fetch(root+p,{method:m,credentials:'same-origin',cache:'no-store',headers:{'X-Tenant-Id':tenant,'Content-Type':'application/json'},signal:c.signal,...(b?{body:JSON.stringify(b)}:{})});const v=await r.json();if(!r.ok)throw new Error(typeof v.error==='string'?v.error:'Security Confirmation unavailable.');return v;}
    try{const result=method!=='GET'?await request(path,method,payload):null;const current=await request('','GET');if(c.signal.aborted||getActiveTenantId()!==tenant)return;if(current.name!=='Security Confirmation'||!Array.isArray(current.associations)||!Array.isArray(current.lines))throw new Error('Could not verify configuration.');if(path.startsWith('/lines/')){
      const command=payload as {flowId?:string;flowVersion?:number;expectedRevision?:number;enabled?:boolean}|undefined;
      const target=decodeURIComponent(path.slice('/lines/'.length));
      const exact=current.lines.find((line:Line)=>line.id===target&&line.flowId===command?.flowId&&line.flowVersion===command?.flowVersion);
      if(!exact||!result||result.id!==target||result.revision!==exact.revision||result.enabled!==exact.enabled||
        !command||exact.revision!==Number(command.expectedRevision)+1||exact.enabled!==command.enabled)throw new Error('The exact selected line change could not be verified. Refresh before proceeding.');
    }
    setData(current);setRevoke(null);if(method!=='GET'){setDraft(empty);setEdit(null);setNote(path.includes('/associations')&&!path.endsWith('/revoke')?'Saved. The code is never displayed again.':'Saved and refreshed.');}}
    catch(error){if(!c.signal.aborted){setNote(error instanceof Error?error.message:'Unable to verify change. Refresh before retrying.');setDraft(p=>({...p,code:''}));if(lineScope)setData(null);}}
    finally{ctrl.current=null;if(!c.signal.aborted)setBusy(false);}}
  function select(a:Association){setVisible(false);setRevoke(null);setEdit(a);setDraft({name:a.name,email:a.email,company:a.company,code:''});setNote('Choose a new code, not the current code. Share it privately only after saving succeeds.');}
  const buttonDisabled=busy||!draft.name.trim()||!draft.company.trim()||!draft.email.includes('@')||!/^\d{6}$/.test(draft.code);
  const activeCount=data?.associations.filter(a=>a.status==='active').length??0;
  const scopedLines=data?.lines.filter(line=>!lineScope||(line.id===lineScope.id&&line.flowId===lineScope.flowId&&line.flowVersion===lineScope.flowVersion))??[];
  const filtered=data?.associations.filter(a=>(statusFilter==='all'||a.status===statusFilter)&&
    [a.name,a.email,a.company].some(v=>v.toLowerCase().includes(search.trim().toLowerCase())))??[];
  return <div style={{display:'grid',gap:10,minWidth:0}}><button style={button} type="button" disabled={busy} onClick={()=>void run()}>Load Security Confirmation settings</button>{data&&<><h4 style={{margin:0}}>Apply to a phone line</h4><small>A new published workflow revision must be reviewed and enabled again. An enabled but stale caller confirmation blocks new reception rather than silently skipping verification.</small>{scopedLines.map(line=><div style={{...cardStyle,display:'grid',gap:6}} key={line.id}><strong>{line.name} · {line.phoneMasked}</strong><span>{line.flowName} · revision {line.flowVersion} · {line.enabled?(activeCount?'Enabled':'Enabled - no active caller codes'):line.configurationState==='workflow-changed'?'Workflow changed - review and enable this revision':line.configurationState==='not-configured'?'Not configured':'Disabled'}</span><button style={button} type="button" disabled={busy||line.policyChangeBlocked||!line.enabled&&!data.associations.some(a=>a.status==='active')} onClick={()=>{
      if(lineScope||line.configurationState==='workflow-changed'){setLineReview({line,enabled:!line.enabled});setVisible(false);setDraft(p=>({...p,code:''}));}
      else void run('/lines/'+encodeURIComponent(line.id),'PUT',{enabled:!line.enabled,expectedRevision:line.revision,flowId:line.flowId,flowVersion:line.flowVersion});
    }}>{lineScope?(line.enabled?'Review disabling Security Confirmation':'Review enabling Security Confirmation'):(line.enabled?'Disable Security Confirmation':'Enable Security Confirmation')}</button>
    {line.policyChangeBlocked&&<p role="status">An inbound call or admission is unfinished. Wait for its recorded outcome, then load Security Confirmation settings again. Caller code revocation remains available.</p>}{line.configurationState==='workflow-changed'&&<><p role="status">Incoming reception is blocked until the current workflow's identity policy is reviewed. Keep caller matching enabled by reviewing the new revision; an active caller code is required.</p><button style={button} type="button" disabled={busy||line.policyChangeBlocked} onClick={()=>{setLineReview({line,enabled:false});setVisible(false);setDraft(p=>({...p,code:''}));}}>Review explicitly disabling caller confirmation</button></>}
    {lineReview?.line.id===line.id&&<div role="group" aria-label="Review exact selected number security setting" style={{display:'grid',gap:6}}>
      <p>{lineReview.enabled?'Enable caller code matching on':'Disable caller code matching on'} {line.name} ({line.phoneMasked}), {line.flowName} revision {line.flowVersion}? {lineReview.enabled?'Callers can enter a matching six-digit code or continue as a guest with pound or star.':'Calls will use the normal saved workflow without this code step. Callers will no longer be matched through Security Confirmation on this line.'} This does not place a call, send a ticket, or change any other line.</p>
      <button style={button} type="button" disabled={busy||line.policyChangeBlocked||lineReview.line.revision!==line.revision||lineReview.line.flowId!==line.flowId||lineReview.line.flowVersion!==line.flowVersion||lineReview.enabled&&!activeCount} onClick={()=>void run('/lines/'+encodeURIComponent(line.id),'PUT',{enabled:lineReview.enabled,expectedRevision:lineReview.line.revision,flowId:lineReview.line.flowId,flowVersion:lineReview.line.flowVersion})}>Confirm selected number security setting</button>
      <button style={button} type="button" disabled={busy} onClick={()=>setLineReview(null)}>Cancel selected number security review</button>
    </div>}</div>)}{!scopedLines.length&&<small>{lineScope?'The selected number or published workflow revision is no longer available. Refresh the saved number setup before changing it.':'Publish and assign a workflow to a number before enabling this step.'}</small>}{!lineScope&&<CallerPolicyBatch tenant={tenant} disabled={busy||!!lineReview||!!edit||!!revoke||!!draft.code} lines={data.lines} activeCount={activeCount} onSaved={()=>void run()}/>}<h4 style={{margin:0}}>Caller associations</h4>{lineScope&&<p style={{margin:0}}>Codes are organization-wide: replacing or revoking one affects every enabled line in this organization. Only the selected number's Security Confirmation setting can be changed here. Matched caller details are for reviewed technician follow-up; they do not choose a ticket destination or authorize access.</p>}<p style={{margin:0}}>One active code per association. Generate a random code or enter your own. Reveal it only while preparing it. Keep it in your approved private credential channel before saving, and distribute it privately only after the save succeeds. Existing codes cannot be retrieved. A rotation invalidates the current code.</p><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,175px),1fr))',gap:10}}>{(['name','email','company','code'] as const).map(key=><label key={key}>{key==='code'?'Six-digit code':key==='name'?'Caller name':key==='email'?'Email address':'Company'}<input style={field} type={key==='code'?(visible?'text':'password'):key==='email'?'email':'text'} inputMode={key==='code'?'numeric':undefined} autoComplete={key==='code'?'new-password':'off'} maxLength={key==='code'?6:key==='email'?254:160} value={draft[key]} disabled={busy} onChange={e=>setDraft({...draft,[key]:key==='code'?e.target.value.replace(/\D/g,'').slice(0,6):e.target.value})}/></label>)}</div><div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
    <button style={button} type="button" disabled={busy||!!revoke} onClick={()=>{setVisible(false);setDraft({...draft,code:randomSupportCode()});}}>Generate random six-digit code</button>
    <button style={button} type="button" disabled={busy||!draft.code} onClick={()=>setVisible(v=>!v)}>{visible?'Hide prepared code':'Reveal prepared code'}</button>
    </div>{edit&&<p role="status">Editing {edit.name} at {edit.company}. The current code will stop matching after a successful replacement; previously matched call identity may no longer resolve.</p>}<div style={{display:'flex',gap:8,flexWrap:'wrap'}}><button style={{...button,background:'#126a58'}} type="button" disabled={buttonDisabled||!!revoke} onClick={()=>void run('/associations'+(edit?'/'+encodeURIComponent(edit.id):''),edit?'PUT':'POST',{name:draft.name.trim(),email:draft.email.trim(),company:draft.company.trim(),code:draft.code,expectedRevision:edit?.revision??0})}>{edit?'Rotate code and update association':'Save caller association'}</button>{edit&&<button style={button} type="button" onClick={()=>{setEdit(null);setDraft(empty);setVisible(false);}}>Cancel edit</button>}</div>
    <CallerRetirementBatch tenant={tenant} disabled={busy||!!edit||!!revoke||!!lineReview||!!draft.code} onSaved={()=>void run()} existing={data.associations} lines={data.lines}/>
    <CallerEnrollmentBatch tenant={tenant} disabled={busy||!!edit||!!revoke||!!lineReview||!!draft.code} onSaved={()=>void run()} existing={data.associations}/>
    <CallerRotationBatch tenant={tenant} disabled={busy||!!edit||!!revoke||!!lineReview||!!draft.code} onSaved={()=>void run()} existing={data.associations}/>
    <div style={{display:'grid',gap:6}}><p style={{margin:0}}>{activeCount} active / {data.associations.length} total caller associations</p>
    <label>Find a caller by name, company or email<input style={field} type="search" value={search} onChange={e=>setSearch(e.target.value)}/></label>
    <label>Association status<select style={field} value={statusFilter} onChange={e=>setStatusFilter(e.target.value as typeof statusFilter)}><option value="all">All associations</option><option value="active">Active codes</option><option value="revoked">Revoked codes</option></select></label>
    </div>{filtered.map(a=><div key={a.id} style={{...cardStyle,display:'grid',gap:5,minWidth:0}}><strong>{a.name} · {a.company}</strong><span>{a.email} · {a.status==='active'?'Active':'Revoked'}</span>{hrefFor&&a.status==='active'&&<a style={button} href={hrefFor('/calls')+'?'+new URLSearchParams({association:a.id,associationRevision:String(a.revision),...(lineScope?{line:lineScope.id}:{})})}>Review calls matched to current code association</a>}<div style={{display:'flex',gap:8,flexWrap:'wrap'}}><button style={button} type="button" disabled={busy} onClick={()=>select(a)}>Replace code</button>{a.status==='active'&&<button style={button} type="button" disabled={busy} onClick={()=>{setEdit(null);setDraft(empty);setVisible(false);setRevoke(a);}}>Revoke code</button>}</div>
    {revoke?.id===a.id&&<div role="group" aria-label="Review exact caller code revocation" style={{display:'grid',gap:6}}>
      <p>Revoke the code for {a.name}, {a.company} ({a.email})? It will no longer match new calls; existing call history stays recorded. {activeCount===1?'This is the last active code. Enabled lines will have no matching caller codes.':''}</p>
      <button style={button} type="button" disabled={busy||revoke.revision!==a.revision||a.status!=='active'} onClick={()=>void run('/associations/'+encodeURIComponent(a.id)+'/revoke','POST',{expectedRevision:revoke.revision})}>Confirm code revocation</button>
      <button style={button} type="button" disabled={busy} onClick={()=>setRevoke(null)}>Keep code active</button>
    </div>}</div>)}{data.associations.length>0&&!filtered.length&&<p>No associations match this search.</p>}{data.associations.length===0&&<small>No caller associations yet.</small>}</>}{note&&<p role="status">{note}</p>}</div>;
}


type EnrollmentDraft={id:string;name:string;email:string;company:string;code:string};
type EnrollmentReceipt={requestId:string;associations:Association[]};
function CallerEnrollmentBatch({tenant,disabled,onSaved,existing}:{tenant:string;disabled:boolean;onSaved:()=>void;existing:Association[]}){
  const [open,setOpen]=useState(false),[company,setCompany]=useState(''),[rows,setRows]=useState<EnrollmentDraft[]>([]),[roster,setRoster]=useState('');
  const [visible,setVisible]=useState<string|null>(null),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[note,setNote]=useState('');
  const [pending,setPending]=useState<{id:string;identities:{name:string;email:string;company:string}[]}|null>(null);
  const inflight=useRef<AbortController|null>(null);
  function clearCodes(){setVisible(null);setConfirmed(false);setRows(v=>v.map(r=>({...r,code:''})));}
  useEffect(()=>{
    const hide=()=>{if(document.visibilityState!=='visible'){clearCodes();setRoster('');}};
    window.addEventListener('blur',clearCodes);document.addEventListener('visibilitychange',hide);
    return()=>{inflight.current?.abort();window.removeEventListener('blur',clearCodes);document.removeEventListener('visibilitychange',hide);};
  },[]);
  const blocked=disabled||busy||!!pending;
  function add(){if(rows.length>=12)return;setRows(v=>[...v,{id:crypto.randomUUID(),name:'',email:'',company:'',code:''}]);setConfirmed(false);}
  function update(id:string,patch:Partial<EnrollmentDraft>){setRows(v=>v.map(r=>r.id===id?{...r,...patch}:r));setConfirmed(false);}
  const codes=rows.map(r=>r.code),emails=rows.map(r=>r.email.trim().toLowerCase());
  const resolvedCompany=(r:EnrollmentDraft)=>(r.company.trim()||company.trim());
  const identityReady=rows.length>=2&&rows.every(r=>r.name.trim()&&r.email.includes('@')&&resolvedCompany(r))&&new Set(emails).size===emails.length&&!emails.some(email=>existing.some(a=>a.status==='active'&&a.email.toLowerCase()===email));
  const ready=identityReady&&rows.every(r=>/^\d{6}$/.test(r.code))&&new Set(codes).size===codes.length&&new Set(emails).size===emails.length&&!emails.some(email=>existing.some(a=>a.status==='active'&&a.email.toLowerCase()===email));
  function loadRoster(){
    if(blocked||!roster.trim())return;
    const parsed=parseCallerRoster(roster,[...emails,...existing.filter(a=>a.status==='active').map(a=>a.email)],12-rows.length);
    if(!parsed.ok){setNote(parsed.message);return;}
    clearCodes();setRows(v=>[...v.map(r=>({...r,code:''})),...parsed.contacts.map(identity=>({id:crypto.randomUUID(),...identity,code:''}))]);
    setRoster('');setNote('Loaded '+parsed.contacts.length+' identities as editable private drafts. Generate and retain codes separately before enrollment.');
  }
  function generateAllCodes(){
    if(blocked||!identityReady)return;
    const used=new Set<string>();setRows(rows.map(r=>{let code=randomSupportCode();while(used.has(code))code=randomSupportCode();used.add(code);return {...r,code};}));
    setVisible(null);setConfirmed(false);setNote('Generated a distinct code for each draft. Reveal one at a time and retain privately before saving.');
  }
  async function request(method:'POST'|'GET',basis:NonNullable<typeof pending>,body?:object){
    if(inflight.current||disabled||getActiveTenantId()!==tenant)return;
    const controller=new AbortController();inflight.current=controller;setBusy(true);setNote('');clearCodes();
    try{
      const r=await fetch(root+'/associations/enroll'+(method==='GET'?'/'+basis.id:''),{method,credentials:'same-origin',cache:'no-store',redirect:'error',signal:controller.signal,
        headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
      if(controller.signal.aborted||getActiveTenantId()!==tenant)return;
      const v=await r.json() as EnrollmentReceipt&{error?:string};
      if(!r.ok)throw Error(v.error??'Enrollment outcome unconfirmed.');
      if(v.requestId!==basis.id||!Array.isArray(v.associations)||v.associations.length!==basis.identities.length||new Set(v.associations.map(a=>a.id)).size!==basis.identities.length||
        basis.identities.some(i=>!v.associations.some(a=>a.id&&a.name===i.name&&a.email===i.email&&a.company===i.company&&a.status==='active'&&a.revision===1)))throw Error('Exact enrollment not verified.');
      setPending(null);setRows([]);setCompany('');setNote('Saved '+v.associations.length+' caller associations. Codes are never returned; distribute your privately retained codes only to the corresponding callers.');onSaved();
    }catch(e){if(!controller.signal.aborted)setNote('Original enrollment is unconfirmed. Check its receipt before sharing any code. '+(e instanceof Error?e.message:''));}
    finally{if(inflight.current===controller){inflight.current=null;if(!controller.signal.aborted)setBusy(false);}}
  }
  function submit(){
    if(blocked||!confirmed||!ready)return;
    const associations=rows.map(r=>({name:r.name.trim(),email:r.email.trim().toLowerCase(),company:resolvedCompany(r),code:r.code,expectedRevision:0}));
    const basis={id:crypto.randomUUID(),identities:associations.map(({name,email,company})=>({name,email,company}))};
    setPending(basis);void request('POST',basis,{requestId:basis.id,associations});
  }
  return <section aria-label="Enroll caller directory" style={{...cardStyle,display:'grid',gap:8}}>
    <button type="button" style={button} disabled={disabled||busy||!!pending} onClick={()=>{setOpen(v=>!v);clearCodes();}}>{open?'Close company enrollment':'Enroll several callers'}</button>
    {open&&<><p>Prepare 2 to 12 distinct callers across one or more companies. Enter one common company or each caller’s own company. Each has their own six-digit code. Save codes in your approved private credential channel before submitting. No message, account or permission is created.</p>
    {!pending&&<><label>Common company name (optional when entered per caller)<input style={field} value={company} maxLength={160} disabled={blocked} onChange={e=>{setCompany(e.target.value);setConfirmed(false);}}/></label>
      <details><summary>Paste spreadsheet caller identities</summary><p>Copy only the name, email and company columns, 3 tab-separated columns. Do not include any existing codes. Up to twelve callers in the reviewed batch; data stays here until you save.</p>
        <label>Caller roster (name, email, company)<textarea style={{...field,minHeight:96}} autoComplete="off" maxLength={6700} value={roster} disabled={blocked||rows.length>=12} onChange={e=>setRoster(e.target.value)}/></label>
        <button type="button" style={button} disabled={blocked||rows.length>=12||!roster.trim()} onClick={loadRoster}>Load pasted identities as drafts</button>
      </details>
      {rows.map((r,i)=><article key={r.id} style={{...cardStyle,display:'grid',gap:6}}>
        <strong>Caller {i+1}</strong><label>Caller name<input style={field} value={r.name} maxLength={120} disabled={blocked} onChange={e=>update(r.id,{name:e.target.value})}/></label>
        <label>Email address<input style={field} type="email" value={r.email} maxLength={254} disabled={blocked} onChange={e=>update(r.id,{email:e.target.value})}/></label>
        <label>Caller company (optional common company fallback)<input style={field} value={r.company} maxLength={160} disabled={blocked} onChange={e=>update(r.id,{company:e.target.value})}/></label>
        <label>Six-digit code<input style={field} type={visible===r.id?'text':'password'} autoComplete="new-password" inputMode="numeric" maxLength={6} value={r.code} disabled={blocked} onChange={e=>update(r.id,{code:e.target.value.replace(/\D/g,'').slice(0,6)})}/></label>
        <div style={{display:'flex',gap:6,flexWrap:'wrap'}}><button style={button} type="button" disabled={blocked} onClick={()=>{setVisible(null);update(r.id,{code:randomSupportCode()});}}>Generate code</button>
          <button style={button} type="button" disabled={blocked||!r.code} onClick={()=>setVisible(v=>v===r.id?null:r.id)}>{visible===r.id?'Hide this code':'Reveal this code'}</button>
          <button style={button} type="button" disabled={blocked} onClick={()=>{setRows(v=>v.filter(x=>x.id!==r.id));setVisible(null);setConfirmed(false);}}>Remove draft caller</button></div>
      </article>)}
      <button type="button" style={button} disabled={blocked||rows.length>=12} onClick={add}>Add another caller</button>
      <button type="button" style={button} disabled={blocked||!identityReady} onClick={generateAllCodes}>Generate unique codes for all drafted callers</button>
      {rows.length>=2&&!ready&&<small>Complete each row with a different email and code, not an existing active caller email.</small>}
      <label><input type="checkbox" checked={confirmed} disabled={blocked||!ready} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed every association and will share each code privately only after successful enrollment.</label>
      <button type="button" style={{...button,background:'#126a58'}} disabled={blocked||!ready||!confirmed} onClick={submit}>Save {rows.length} reviewed caller associations</button></>}
      {pending&&<><p>Enrollment reference: {pending.id}. No raw code is retained here. If receipt remains unavailable, inspect your refreshed caller directory before preparing new codes.</p>
        <button style={button} type="button" disabled={disabled||busy} onClick={()=>void request('GET',pending)}>Check original enrollment receipt</button>
        <button style={button} type="button" disabled={disabled||busy} onClick={()=>{setPending(null);setRows([]);setCompany('');setNote('Original result not assumed. Review the caller directory.');onSaved();}}>Clear unconfirmed drafts and refresh directory</button></>}
    </>}{note&&<p role="status">{note}</p>}
  </section>;
}


function CallerRotationBatch({tenant,disabled,onSaved,existing}:{tenant:string;disabled:boolean;onSaved:()=>void;existing:Association[]}){
 const [open,setOpen]=useState(false),[company,setCompany]=useState(''),[selected,setSelected]=useState<string[]>([]),[codes,setCodes]=useState<Record<string,string>>({}),[visible,setVisible]=useState<string|null>(null),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 const [pending,setPending]=useState<{id:string;identities:Association[]}|null>(null);
 const control=useRef<AbortController|null>(null);
 const clearCodes=()=>{setCodes({});setVisible(null);setConfirmed(false);};
 useEffect(()=>{const hide=()=>{if(document.visibilityState!=='visible')clearCodes();};window.addEventListener('blur',clearCodes);window.addEventListener('storage',clearCodes);document.addEventListener('visibilitychange',hide);return()=>{control.current?.abort();window.removeEventListener('blur',clearCodes);window.removeEventListener('storage',clearCodes);document.removeEventListener('visibilitychange',hide);};},[]);
 const active=existing.filter(a=>a.status==='active'),picked=active.filter(a=>selected.includes(a.id));
 const blocked=disabled||busy||!!pending;
 const ready=picked.length>=2&&picked.length===selected.length&&picked.length<=12&&picked.every(a=>/^\d{6}$/.test(codes[a.id]??''))&&new Set(picked.map(a=>codes[a.id])).size===picked.length;
 function change(id:string){setSelected(old=>old.includes(id)?old.filter(x=>x!==id):[...old,id]);clearCodes();}
 async function request(method:'POST'|'GET',basis:NonNullable<typeof pending>,body?:object){
  if(control.current||disabled||getActiveTenantId()!==tenant)return;
  const c=new AbortController();control.current=c;setBusy(true);clearCodes();setNote('');
  try{const r=await fetch(root+'/associations/rotate-batch'+(method==='GET'?'/'+basis.id:''),{method,credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
   if(c.signal.aborted||getActiveTenantId()!==tenant)return;const v=await r.json();
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||v.requestId!==basis.id||!Array.isArray(v.associations)||v.associations.length!==basis.identities.length||!basis.identities.every(a=>v.associations.some((saved:Association)=>saved.id===a.id&&saved.revision===a.revision+1&&saved.status==='active'&&saved.name===a.name&&saved.email===a.email&&saved.company===a.company)))throw Error(v.error??'Exact code rotation unconfirmed.');
   setPending(null);setSelected([]);setNote('Rotated '+v.associations.length+' codes; previous codes no longer match. Distribute your privately retained replacements only to the corresponding callers.');onSaved();
  }catch(e){if(!c.signal.aborted)setNote('Original rotation is unconfirmed. Check its exact receipt before sharing any replacement code. '+(e instanceof Error?e.message:''));}
  finally{if(control.current===c){control.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 function submit(){if(blocked||!ready||!confirmed)return;const basis={id:crypto.randomUUID(),identities:picked};const body={requestId:basis.id,confirmed:true,associations:picked.map(a=>({id:a.id,expectedRevision:a.revision,code:codes[a.id]}))};setPending(basis);void request('POST',basis,body);}
 if(active.length<2&&!pending)return null;
 return <section aria-label="Rotate caller verification codes" style={{...cardStyle,display:'grid',gap:8}}>
  <button type="button" style={button} disabled={blocked} onClick={()=>{setOpen(v=>!v);clearCodes();}}>{open?'Close caller code rotation':'Rotate multiple existing caller codes'}</button>
  {open&&<><p>Review two to twelve exact active caller associations. Replace only their codes, not their names, email addresses, company, line settings or permissions. Previous codes stop matching together; earlier verified-call identity may no longer resolve. Store replacements in your approved private channel before submission; no message is sent.</p>
  {!pending&&<><label>Filter active callers by company<input style={field} value={company} disabled={blocked} onChange={e=>setCompany(e.target.value)}/></label>
   {active.filter(a=>selected.includes(a.id)||a.company.toLowerCase().includes(company.trim().toLowerCase())).map(a=><label key={a.id}><input type="checkbox" checked={selected.includes(a.id)} disabled={blocked||!selected.includes(a.id)&&selected.length>=12} onChange={()=>change(a.id)}/> {a.name} · {a.company} · {a.email}</label>)}
   {picked.length>=2&&<button type="button" style={button} disabled={blocked} onClick={()=>{const next:Record<string,string>={};const used=new Set<string>();for(const a of picked){let code=randomSupportCode();while(used.has(code))code=randomSupportCode();used.add(code);next[a.id]=code;}setCodes(next);setVisible(null);setConfirmed(false);}}>Generate new unique codes for selected callers</button>}
   {picked.map(a=><div key={a.id} style={{display:'grid',gap:6}}><label>New code for {a.name}<input style={field} type={visible===a.id?'text':'password'} inputMode="numeric" autoComplete="new-password" maxLength={6} value={codes[a.id]??''} disabled={blocked} onChange={e=>{setCodes(old=>({...old,[a.id]:e.target.value.replace(/\D/g,'').slice(0,6)}));setConfirmed(false);}}/></label><button type="button" style={button} disabled={blocked||!codes[a.id]} onClick={()=>setVisible(v=>v===a.id?null:a.id)}>{visible===a.id?'Hide':'Reveal'} code for {a.name}</button></div>)}
   <label><input type="checkbox" checked={confirmed} disabled={blocked||!ready} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed every caller, privately retained their replacement codes, and understand the previous codes will stop matching.</label>
   <button type="button" style={button} disabled={blocked||!ready||!confirmed} onClick={submit}>Rotate {picked.length} reviewed caller codes</button></>}
  {pending&&<><p>Original rotation reference: {pending.id}. No code is retained here.</p><button type="button" style={button} disabled={disabled||busy} onClick={()=>void request('GET',pending)}>Check original rotation receipt</button><button type="button" style={button} disabled={disabled||busy} onClick={()=>{setPending(null);setSelected([]);clearCodes();setNote('Original result not assumed. Review the current directory before preparing replacements.');onSaved();}}>Clear uncertain review and refresh directory</button></>}
  </>}{note&&<p role="status">{note}</p>}</section>;
}

type RetirementCommand={requestId:string;expectedActiveCount:number;confirmed:true;selections:{id:string;expectedRevision:number}[]};
function CallerRetirementBatch({tenant,disabled,onSaved,existing,lines}:{tenant:string;disabled:boolean;onSaved:()=>void;existing:Association[];lines:Line[]}){
 const [open,setOpen]=useState(false),[company,setCompany]=useState(''),[selected,setSelected]=useState<Association[]>([]),[checked,setChecked]=useState(false);
 const [pending,setPending]=useState<RetirementCommand|null>(null),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 const controller=useRef<AbortController|null>(null);
 useEffect(()=>()=>controller.current?.abort(),[]);
 const active=existing.filter(a=>a.status==='active'),companies=[...new Set(active.map(a=>a.company))].sort((a,b)=>a.localeCompare(b));
 const blocked=disabled||busy||!!pending;
 useEffect(()=>setChecked(false),[active.length]);
 const selectedCurrent=selected.every(a=>active.some(c=>c.id===a.id&&c.revision===a.revision));
 const remaining=active.length-selected.length;
 const affectedLines=lines.filter(l=>l.enabled||l.configurationState==='workflow-changed').length;
 function changeCompany(value:string){setCompany(value);setSelected([]);setChecked(false);setNote('');}
 function choose(a:Association,checked:boolean){
   setSelected(v=>checked?[...v,a]:v.filter(r=>r.id!==a.id));setChecked(false);
 }
 async function save(command:RetirementCommand){
   if(controller.current||disabled||getActiveTenantId()!==tenant)return;
   const c=new AbortController();controller.current=c;setBusy(true);setNote('');
   try{
     const r=await fetch(root+'/associations/revoke-batch',{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,
       headers:{'X-Tenant-Id':tenant,'Content-Type':'application/json'},body:JSON.stringify(command)});
     const v=await r.json() as {requestId:string;associations:Association[];remainingAtCommit:number;error?:string};
     if(c.signal.aborted||getActiveTenantId()!==tenant)return;
     if(!r.ok)throw Error(v.error??'Original caller revocation unconfirmed.');
     if(v.requestId!==command.requestId||v.remainingAtCommit!==command.expectedActiveCount-command.selections.length||!Array.isArray(v.associations)||v.associations.length!==command.selections.length||
       command.selections.some(a=>!v.associations.some(b=>b.id===a.id&&b.revision===a.expectedRevision+1&&b.status==='revoked')))throw Error('Exact original caller revocation unconfirmed.');
     setPending(null);setSelected([]);setChecked(false);setCompany('');setNote('Revoked '+v.associations.length+' selected codes. '+v.remainingAtCommit+' codes remained active at the time of revocation. Prior call history remains recorded.');onSaved();
   }catch(e){if(!c.signal.aborted)setNote(e instanceof Error?e.message:'Original caller revocation unconfirmed.');}
   finally{if(controller.current===c){controller.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 function submit(){
   if(blocked||!checked||!selectedCurrent||selected.length<2||selected.length>12)return;
   const command:RetirementCommand={requestId:crypto.randomUUID(),expectedActiveCount:active.length,confirmed:true,
     selections:selected.map(a=>({id:a.id,expectedRevision:a.revision}))};
   setPending(command);void save(command);
 }
 return <section aria-label="Offboard selected caller codes" style={{...cardStyle,display:'grid',gap:8}}>
  <button type="button" style={button} disabled={disabled||busy||!!pending} onClick={()=>{setOpen(v=>!v);changeCompany('');}}>{open?'Close reviewed offboarding':'Revoke several selected company caller codes'}</button>
  {open&&<><p>Remove matching access codes when a customer contract or staff roster changes. Review each exact caller. This does not remove call history, accounts, tickets, or change line settings.</p>
    {!pending&&<><label>Company<select style={field} value={company} disabled={blocked} onChange={e=>changeCompany(e.target.value)}><option value="">Select company</option>{companies.map(c=><option key={c} value={c}>{c}</option>)}</select></label>
     {company&&active.filter(a=>a.company===company).map(a=><label key={a.id} style={{display:'block',minHeight:44}}><input type="checkbox" checked={selected.some(r=>r.id===a.id)} disabled={blocked||(!selected.some(r=>r.id===a.id)&&selected.length>=12)}
       onChange={e=>choose(a,e.target.checked)}/> {a.name} ({a.email})</label>)}
     {selected.length>0&&<p>{selected.length} selected; {remaining} active codes would remain. This applies across all organization lines, including {affectedLines} enabled or awaiting security review. {remaining===0?'No caller can match an active code after this change; guest handling stays as configured.':''}</p>}
     {!selectedCurrent&&<p role="alert">An exact caller revision changed. Reselect the current callers before proceeding.</p>}
     <label><input type="checkbox" checked={checked} disabled={blocked||selected.length<2||!selectedCurrent} onChange={e=>setChecked(e.target.checked)}/> I reviewed the selected callers and current organization-wide matching impact.</label>
     <button type="button" style={{...button,background:'#733d35'}} disabled={blocked||!checked||!selectedCurrent||selected.length<2} onClick={submit}>Revoke {selected.length} individually reviewed codes</button></>}
    {pending&&<><p>Original revocation request awaits verification. Do not submit a new batch.</p><button type="button" style={button} disabled={disabled||busy} onClick={()=>void save(pending)}>Check or retry original code revocations</button>
      <button type="button" style={button} disabled={disabled||busy} onClick={()=>{setPending(null);changeCompany('');onSaved();}}>Clear unconfirmed selection and refresh directory</button></>}
  </>}{note&&<p role="status">{note}</p>}
 </section>;
}


type LineEnableCommand={requestId:string;expectedActiveCount:number;confirmed:true;lines:{id:string;flowId:string;flowVersion:number;expectedRevision:number}[]};
function CallerPolicyBatch({tenant,disabled,lines,activeCount,onSaved}:{tenant:string;disabled:boolean;lines:Line[];activeCount:number;onSaved:()=>void}){
 const [open,setOpen]=useState(false),[selected,setSelected]=useState<Line[]>([]),[checked,setChecked]=useState(false);
 const [pending,setPending]=useState<LineEnableCommand|null>(null),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 const controller=useRef<AbortController|null>(null);useEffect(()=>()=>controller.current?.abort(),[]);
 const eligible=lines.filter(l=>!l.enabled&&!l.policyChangeBlocked),blocked=disabled||busy||!!pending;
 const current=selected.every(s=>eligible.some(l=>l.id===s.id&&l.revision===s.revision&&l.flowId===s.flowId&&l.flowVersion===s.flowVersion));
 useEffect(()=>setChecked(false),[activeCount]);
 async function save(cmd:LineEnableCommand){
  if(disabled||controller.current||getActiveTenantId()!==tenant)return;
  const c=new AbortController();controller.current=c;setBusy(true);setNote('');
  try{
   const response=await fetch(root+'/lines/enable-batch',{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenant,'Content-Type':'application/json'},body:JSON.stringify(cmd)});
   const v=await response.json();if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   if(!response.ok)throw Error(v.error??'Exact caller policy batch unconfirmed.');
   if(v.requestId!==cmd.requestId||!Array.isArray(v.lines)||v.lines.length!==cmd.lines.length||cmd.lines.some(l=>!v.lines.some((r:Line)=>r.id===l.id&&r.flowId===l.flowId&&r.flowVersion===l.flowVersion&&r.revision===l.expectedRevision+1&&r.enabled===true)))throw Error('Exact caller policy batch unconfirmed.');
   setPending(null);setSelected([]);setChecked(false);setNote('Saved caller confirmation for '+v.lines.length+' individually reviewed numbers. This changes local caller matching only; no carrier activation or call was performed.');onSaved();
  }catch(e){if(!c.signal.aborted)setNote(e instanceof Error?e.message:'Exact caller policy batch unconfirmed.');}
  finally{if(controller.current===c){controller.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 function confirm(){
  if(blocked||!checked||!current||activeCount<1||selected.length<2||selected.length>12)return;
  const cmd:LineEnableCommand={requestId:crypto.randomUUID(),expectedActiveCount:activeCount,confirmed:true,lines:selected.map(l=>({id:l.id,flowId:l.flowId,flowVersion:l.flowVersion,expectedRevision:l.revision}))};
  setPending(cmd);void save(cmd);
 }
 return <section aria-label="Review caller confirmation across existing business numbers" style={{...cardStyle,display:'grid',gap:8}}>
  <button type="button" style={button} disabled={disabled||busy||!!pending} onClick={()=>{setOpen(v=>!v);setSelected([]);setChecked(false);}}>{open?'Close multi-number caller setup':'Enable caller confirmation for several numbers'}</button>
  {open&&<><p>Use the same organization-wide caller directory across individually selected phone lines. Each published workflow revision is reviewed; currently enabled lines are not changed. Caller codes match routing identities only, never account authorization.</p>
   {!activeCount&&<p>Add at least one active caller code first.</p>}
   {!pending&&<>{eligible.length<2?<p>Fewer than two idle current numbers need caller confirmation. Use the individual line controls above.</p>:eligible.map(l=><label key={l.id} style={{...cardStyle,minHeight:44,display:'block'}}>
    <input type="checkbox" checked={selected.some(r=>r.id===l.id)} disabled={blocked||!activeCount||selected.length>=12&&!selected.some(r=>r.id===l.id)}
      onChange={e=>{setSelected(v=>e.target.checked?[...v,l]:v.filter(r=>r.id!==l.id));setChecked(false);}}/> {l.name} ({l.phoneMasked}) - {l.flowName} revision {l.flowVersion}. {l.configurationState==='workflow-changed'?'Review stale enabled policy':'Enable caller confirmation'}</label>)}
    {selected.length>0&&<p>{selected.length} selected numbers will use the current {activeCount} active caller associations. Pound or star remains the guest path.</p>}
    {!current&&<p role="alert">A reviewed number or workflow revision changed. Reselect current numbers.</p>}
    <label><input type="checkbox" checked={checked} disabled={blocked||!activeCount||!current||selected.length<2} onChange={e=>setChecked(e.target.checked)}/> I reviewed each selected number and its current published workflow.</label>
    <button type="button" style={{...button,background:'#126a58'}} disabled={blocked||!checked||!current||!activeCount||selected.length<2} onClick={confirm}>Enable caller matching on {selected.length} reviewed numbers</button></>}
   {pending&&<><p>Original reviewed configuration awaits verification.</p><button type="button" style={button} disabled={disabled||busy} onClick={()=>void save(pending)}>Check or retry original line policy batch</button><button type="button" style={button} disabled={busy} onClick={()=>{setPending(null);setSelected([]);setChecked(false);onSaved();}}>Clear uncertain request and refresh current numbers</button></>}
  </>}{note&&<p role="status">{note}</p>}
 </section>;
}
