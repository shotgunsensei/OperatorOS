'use client';

import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {cardStyle,semantic} from '@/lib/design-tokens';
import {AssignmentEditor,IncomingLineEvidence,assignableLine,lineLabel} from './CallCommandRoutingControls';
import {TicketRouteEditor} from './CallCommandTicketRouting';
import {CallCommandSecurityConfirmation} from './CallCommandSecurityConfirmation';
type Row=Record<string,any>;
type Stage='assignment'|'receptionist'|'destination'|'security'|'evidence';
const button={minHeight:44,border:'1px solid #39716d',background:'#102630',color:semantic.text,borderRadius:8,padding:10,textAlign:'left' as const,whiteSpace:'normal' as const,cursor:'pointer'};
const field={width:'100%',minHeight:44,boxSizing:'border-box' as const,border:'1px solid #39716d',background:semantic.bg,color:semantic.text,padding:9,borderRadius:8};

/** Existing-number setup never provisions, activates, verifies against a provider, or sends a ticket.
 * Directly reuse the existing guarded saved assignment and published-revision ticket editors. */
export default function CallCommandExistingLine({lines,profiles,flows,numbers,canAdmin,disabled,runtimeConfigured,isSavedReady,onSave,hrefFor,onRefresh}:{
  lines:Row[];profiles:Row[];flows:Row[];numbers:Row[];canAdmin:boolean;disabled:boolean;runtimeConfigured:boolean;
  isSavedReady:(number:Row)=>boolean;onSave:(line:Row,profileId:string,flowId:string)=>Promise<unknown>;hrefFor:(path:string)=>string;onRefresh?:()=>Promise<unknown>;
}){
  const tenant=getActiveTenantId()??'',eligible=lines.filter(assignableLine);
  const [selection,setSelection]=useState(''),[stage,setStage]=useState<Stage|null>(null);
  useEffect(()=>{setSelection('');setStage(null);},[tenant]);
  const line=eligible.find(l=>String(l.id)===selection)??(!selection&&eligible.length===1?eligible[0]:undefined);
  const profile=line&&profiles.find(p=>p.id===line.profileId&&p.status==='active');
  const flow=line&&flows.find(f=>f.id===line.activeFlowId&&f.status==='active'&&Number.isSafeInteger(f.activeVersion)&&f.activeVersion>0);
  const number=line&&numbers.find(n=>n.id===line.id&&n.profileId===line.profileId&&n.activeFlowId===line.activeFlowId);
  const savedReady=!!number&&isSavedReady(number),current=!!tenant&&!disabled&&getActiveTenantId()===tenant;
  if(!eligible.length)return null;
  return <section aria-label="Configure an existing business number" style={{...cardStyle,padding:14,display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'}}>
    <h2 style={{margin:0}}>Already have your number? Finish its setup here.</h2>
    <p style={{margin:0,color:semantic.textMuted}}>Choose the exact saved number, set its default receptionist and workflow, choose the ticket app and optional caller identity codes, then review actual inbound evidence. No additional number is needed.</p>
    <label>Existing business number<select style={field} value={line?.id??''} disabled={!current} onChange={e=>{setSelection(e.target.value);setStage(null);}}>
      <option value="">Choose a saved business number</option>{eligible.map(l=><option key={l.id} value={l.id}>{lineLabel(l)}</option>)}</select></label>
    {!line?<p>Select a number before editing or reviewing its current settings.</p>:<>
      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,160px),1fr))',gap:8}}>
        <div style={{border:'1px solid #39716d',borderRadius:8,padding:10}}><strong>Current default receptionist</strong><div>{profile?.name??'No available assigned receptionist'}</div></div>
        <div style={{border:'1px solid #39716d',borderRadius:8,padding:10}}><strong>Current default workflow</strong><div>{flow?flow.name+' - revision '+flow.activeVersion:'No available published assignment'}</div></div>
        <div style={{border:'1px solid #39716d',borderRadius:8,padding:10}}><strong>Saved connection checks</strong><div>{!current?'Refresh required':savedReady?'Saved number, routing and billing checks passed':'Saved number, routing or billing checks need attention'}</div><small>{runtimeConfigured?'Realtime configuration present':'Realtime configuration not confirmed'}. Not a live call result.</small></div>
      </div>
      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,150px),1fr))',gap:8}}>
        {([{id:'assignment',label:'1. Set the answering defaults',ready:!!profile&&!!flow},
          {id:'receptionist',label:'Review current receptionist behavior',ready:!!profile},
          {id:'destination',label:'2. Choose the ticket destination',ready:!!flow},
          {id:'security',label:'Optional: configure caller identity codes',ready:!!flow},
          {id:'evidence',label:'3. Review actual calls and readiness',ready:true}] as const).map(item=><button type="button" key={item.id}
          style={{...button,...(stage===item.id?{background:'#126a58'}:{})}} aria-pressed={stage===item.id}
          disabled={!current||!canAdmin||item.id!=='assignment'&&!item.ready} onClick={()=>setStage(item.id)}>{item.label}</button>)}
      </div>
      {!canAdmin&&<p>An organization administrator must change these assignments and review exact line evidence.</p>}
      {stage==='assignment'&&canAdmin&&<div key={line.id+':'+line.version+':'+line.profileId+':'+line.activeFlowId} style={{display:'grid',gap:8}}>
        <AssignmentEditor line={line} profiles={profiles} flows={flows} canAdmin={current&&canAdmin} busy={disabled} onSave={onSave}/>
        {!profiles.some(p=>p.status==='active')&&<a href={hrefFor('/agents')}>Create a receptionist first</a>}
        {!flows.some(f=>f.status==='active'&&Number.isSafeInteger(f.activeVersion)&&f.activeVersion>0)&&<a href={hrefFor('/workflows')}>Create and publish a workflow first</a>}
      </div>}
      {stage==='receptionist'&&canAdmin&&profile&&current&&<ReceptionistBehavior key={tenant+':'+line.id+':'+line.version+':'+profile.id} tenant={tenant} line={line} profileId={String(profile.id)} disabled={disabled} onRefresh={onRefresh}/>}
      {stage==='destination'&&canAdmin&&flow&&current&&<div key={tenant+':'+line.id+':'+flow.id+':'+flow.activeVersion} style={{display:'grid',gap:8}}>
        <p>Ticket destination for {flow.name}, published revision {flow.activeVersion}. Applies to every line sharing this workflow revision. No ticket is created by saving.</p>
        <TicketRouteEditor tenant={tenant} flowId={String(flow.id)} flowVersion={flow.activeVersion}/>
      </div>}
      {stage==='security'&&canAdmin&&flow&&current&&<div key={tenant+':'+line.id+':'+flow.id+':'+flow.activeVersion} style={{display:'grid',gap:8}}>
        <CallCommandSecurityConfirmation canAdmin={current&&canAdmin} lineScope={{id:String(line.id),flowId:String(flow.id),flowVersion:flow.activeVersion}}/>
        <button type="button" style={button} onClick={()=>setStage('destination')}>Review the ticket destination for these callers</button>
      </div>}
      {stage==='evidence'&&canAdmin&&current&&<div style={{display:'grid',gap:8}}>
        <IncomingLineEvidence key={tenant+':'+line.id+':'+line.version} line={line} canAdmin={canAdmin} disabled={disabled} hrefFor={hrefFor}/>
        {!savedReady&&<a href={hrefFor('/numbers')}>Review the saved number's connection checks</a>}
        {!runtimeConfigured&&<a href={hrefFor('/health')}>Review deployment and Realtime readiness</a>}
        <a href={hrefFor('/calls')}>Open actual call history</a>
      </div>}
    </>}
  </section>;
}

const voices=['alloy','ash','ballad','coral','echo','sage','shimmer','verse','marin','cedar'];
const fallbacks=[['voicemail','Take voicemail'],['transfer','Transfer to configured route'],['callback','Request a callback'],['end_call','End politely']] as const;
type Behavior={greeting:string;voiceId:string;fallbackBehavior:string;afterHoursInstructions:string;voicemailGreeting:string};
type BehaviorView=Behavior&{lineId:string;lineVersion:number;profileId:string;profileVersion:number;profileName:string;digest:string;affectedLines:{id:string;version:number;name:string}[]};
const behaviorKeys=['greeting','voiceId','fallbackBehavior','afterHoursInstructions','voicemailGreeting'] as const;
const draft=(view:BehaviorView):Behavior=>({greeting:view.greeting,voiceId:view.voiceId,fallbackBehavior:view.fallbackBehavior,afterHoursInstructions:view.afterHoursInstructions,voicemailGreeting:view.voicemailGreeting});
function ReceptionistBehavior({tenant,line,profileId,disabled,onRefresh}:{tenant:string;line:Row;profileId:string;disabled:boolean;onRefresh?:()=>Promise<unknown>}){
 const [view,setView]=useState<BehaviorView|null>(null),[edit,setEdit]=useState<Behavior|null>(null),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 const work=useRef<AbortController|null>(null);useEffect(()=>()=>work.current?.abort(),[]);
 const path='/api/modules/callcommand-ai/product/ticket-routing/lines/'+encodeURIComponent(String(line.id))+'/receptionist';
 function valid(v:BehaviorView){return !!v&&v.lineId===line.id&&v.lineVersion===line.version&&v.profileId===profileId&&Number.isSafeInteger(v.profileVersion)&&/^[a-f0-9]{64}$/.test(v.digest)&&typeof v.profileName==='string'&&behaviorKeys.every(k=>typeof v[k]==='string')&&voices.includes(v.voiceId)&&fallbacks.some(f=>f[0]===v.fallbackBehavior)&&Array.isArray(v.affectedLines)&&v.affectedLines.some(l=>l.id===line.id&&l.version===line.version)&&v.affectedLines.every(l=>typeof l.id==='string'&&Number.isSafeInteger(l.version)&&typeof l.name==='string');}
 async function action(save=false){if(disabled||work.current||getActiveTenantId()!==tenant||save&&(!view||!edit||!confirmed))return;const c=new AbortController();work.current=c;setBusy(true);setNote('');const prior=view,change=edit&&Object.fromEntries(behaviorKeys.map(k=>[k,edit[k].trim()])) as Behavior|null;
   try{const r=await fetch(path,{method:save?'PATCH':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenant,...(save?{'Content-Type':'application/json'}:{})},...(save?{body:JSON.stringify({...change,digest:prior!.digest,confirmed:true})}:{})});
     if(c.signal.aborted||getActiveTenantId()!==tenant)return;const v=await r.json();if(!r.ok||!r.headers.get('cache-control')?.includes('no-store'))throw Error(typeof v.error==='string'?v.error:'Could not verify the saved receptionist.');
     if(!valid(v)||save&&(!prior||v.profileVersion!==prior.profileVersion+1||behaviorKeys.some(k=>v[k]!==change?.[k])))throw Error('Exact saved receptionist could not be verified. Reload before another change.');
     setView(v);setEdit(draft(v));setConfirmed(false);if(save){setNote('Saved receptionist behavior. No call or provider action was performed.');await onRefresh?.();}
   }catch(e){if(!c.signal.aborted){setView(null);setEdit(null);setConfirmed(false);setNote(e instanceof Error?e.message:'Receptionist change unconfirmed.');}}finally{if(work.current===c)work.current=null;if(!c.signal.aborted)setBusy(false);}}
 const change=(key:keyof Behavior,value:string)=>{if(edit){setEdit({...edit,[key]:value});setConfirmed(false);}};
 return <section aria-label="Current receptionist behavior" style={{display:'grid',gap:8,minWidth:0}}><strong>Current assigned receptionist settings</strong><p style={{margin:0}}>Edit the voice, greeting and fallback on the actual assigned receptionist. Shared receptionists affect all listed numbers. This does not activate calling or change recording policy.</p><button type="button" style={button} disabled={busy||disabled} onClick={()=>void action()}>Load current receptionist behavior</button>
 {view&&edit&&<><strong>{view.profileName} - revision {view.profileVersion}</strong><ul style={{margin:0,paddingInlineStart:20}} aria-label="Affected saved business lines">{view.affectedLines.map(l=><li key={l.id}>{l.name}{l.id===line.id?' (selected number)':''}</li>)}</ul><label>Greeting callers hear<textarea style={field} maxLength={1000} value={edit.greeting} disabled={busy||disabled} onChange={e=>change('greeting',e.target.value)}/></label>
 <label>Receptionist voice<select style={field} value={edit.voiceId} disabled={busy||disabled} onChange={e=>change('voiceId',e.target.value)}>{voices.map(v=><option key={v} value={v}>{v}</option>)}</select></label><label>Fallback when assistance is unavailable<select style={field} value={edit.fallbackBehavior} disabled={busy||disabled} onChange={e=>change('fallbackBehavior',e.target.value)}>{fallbacks.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
 <label>After-hours instructions<textarea style={field} maxLength={4000} value={edit.afterHoursInstructions} disabled={busy||disabled} onChange={e=>change('afterHoursInstructions',e.target.value)}/></label><label>Voicemail greeting<textarea style={field} maxLength={2000} value={edit.voicemailGreeting} disabled={busy||disabled} onChange={e=>change('voicemailGreeting',e.target.value)}/></label>
 <label><input type="checkbox" checked={confirmed} disabled={busy||disabled} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed the settings and all {view.affectedLines.length} affected saved business lines.</label><button type="button" style={button} disabled={busy||disabled||!confirmed||!edit.greeting.trim()||JSON.stringify(edit)===JSON.stringify(draft(view))} onClick={()=>void action(true)}>Save current receptionist behavior</button></>}{note&&<p role="status">{note}</p>}</section>;
}
