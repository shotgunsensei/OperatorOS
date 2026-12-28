'use client';

import {useEffect,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {cardStyle,semantic} from '@/lib/design-tokens';
import {AssignmentEditor,IncomingLineEvidence,assignableLine,lineLabel} from './CallCommandRoutingControls';
import {TicketRouteEditor} from './CallCommandTicketRouting';
type Row=Record<string,any>;
type Stage='assignment'|'destination'|'evidence';
const button={minHeight:44,border:'1px solid #39716d',background:'#102630',color:semantic.text,borderRadius:8,padding:10,textAlign:'left' as const,whiteSpace:'normal' as const,cursor:'pointer'};
const field={width:'100%',minHeight:44,boxSizing:'border-box' as const,border:'1px solid #39716d',background:semantic.bg,color:semantic.text,padding:9,borderRadius:8};

/** Existing-number setup never provisions, activates, verifies against a provider, or sends a ticket.
 * Directly reuse the existing guarded saved assignment and published-revision ticket editors. */
export default function CallCommandExistingLine({lines,profiles,flows,numbers,canAdmin,disabled,runtimeConfigured,isSavedReady,onSave,hrefFor}:{
  lines:Row[];profiles:Row[];flows:Row[];numbers:Row[];canAdmin:boolean;disabled:boolean;runtimeConfigured:boolean;
  isSavedReady:(number:Row)=>boolean;onSave:(line:Row,profileId:string,flowId:string)=>Promise<unknown>;hrefFor:(path:string)=>string;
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
    <p style={{margin:0,color:semantic.textMuted}}>Choose the exact saved number, set its default receptionist and workflow, choose the ticket app, then review actual inbound evidence. No additional number is needed.</p>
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
          {id:'destination',label:'2. Choose the ticket destination',ready:!!flow},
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
      {stage==='destination'&&canAdmin&&flow&&current&&<div key={tenant+':'+line.id+':'+flow.id+':'+flow.activeVersion} style={{display:'grid',gap:8}}>
        <p>Ticket destination for {flow.name}, published revision {flow.activeVersion}. Applies to every line sharing this workflow revision. No ticket is created by saving.</p>
        <TicketRouteEditor tenant={tenant} flowId={String(flow.id)} flowVersion={flow.activeVersion}/>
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
