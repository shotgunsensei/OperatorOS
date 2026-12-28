'use client';

import {useState} from 'react';
import {cardStyle,semantic} from '@/lib/design-tokens';

type Row=Record<string,any>;
const panel={...cardStyle,display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere' as const};
const field={width:'100%',minHeight:44,boxSizing:'border-box' as const,background:'#061117',color:semantic.text,border:'1px solid #39716d',borderRadius:8,padding:9};
const button={minHeight:44,background:'#102630',color:semantic.text,border:'1px solid #39716d',borderRadius:8,padding:'8px 12px',cursor:'pointer',whiteSpace:'normal' as const};
export function assignableLine(line:Row){return line.status!=='archived'&&line.lifecycleState!=='RELEASED'&&line.lifecycleState!=='RELEASE_PENDING'&&line.routingMode!=='msp';}
export function lineLabel(line:Row){return `${line.name??line.friendlyName??'Business number'} (${line.phoneMasked??'Number hidden'})`;}
export function assignedLines(lines:Row[],id:string,kind:'profile'|'flow'){
 return lines.filter(line=>line.status!=='archived'&&line.lifecycleState!=='RELEASED'&&String(line[kind==='profile'?'profileId':'activeFlowId']??'')===id);
}
export function RoutingAssignments({lines,profiles,flows,canAdmin,busy,onSave}:{lines:Row[];profiles:Row[];flows:Row[];canAdmin:boolean;busy:boolean;onSave:(line:Row,profileId:string,flowId:string)=>Promise<unknown>}){
 const eligible=lines.filter(assignableLine);
 const [selected,setSelected]=useState('');
 const line=eligible.find(x=>x.id===selected)??(eligible.length===1?eligible[0]:undefined);
 return <section aria-label="Current incoming call assignments" style={panel}>
  <h2 style={{margin:0}}>Current incoming call assignments</h2>
  <p style={{margin:0}}>Each phone number has its own receptionist and published workflow. The assignment saved on the number is its default; available configurations do not answer by themselves.</p>
  {!eligible.length?<p>No saved phone line is available to assign.</p>:<div style={{display:'grid',gap:6}}>{eligible.map(x=><div key={x.id} style={{border:'1px solid #315579',padding:10,borderRadius:8}}><strong>{lineLabel(x)}</strong><div>Receptionist: {profiles.find(p=>p.id===x.profileId)?.name??'Unassigned'}</div><div>Workflow: {flows.find(f=>f.id===x.activeFlowId)?.name??'Unassigned'}</div><small>Saved assignment, not confirmation of a successful conversation.</small></div>)}</div>}
  {eligible.length>0&&<label>Choose phone line to change<select style={field} disabled={!canAdmin||busy} value={line?.id??''} onChange={e=>setSelected(e.target.value)}><option value="">Select phone line</option>{eligible.map(x=><option key={x.id} value={x.id}>{lineLabel(x)}</option>)}</select></label>}
  {line&&<AssignmentEditor key={`${line.id}:${line.version}:${line.profileId}:${line.activeFlowId}`} line={line} profiles={profiles} flows={flows} canAdmin={canAdmin} busy={busy} onSave={onSave}/>}
 </section>;
}
function AssignmentEditor({line,profiles,flows,canAdmin,busy,onSave}:{line:Row;profiles:Row[];flows:Row[];canAdmin:boolean;busy:boolean;onSave:(line:Row,profileId:string,flowId:string)=>Promise<unknown>}){
 const availableProfiles=profiles.filter(x=>x.status==='active');
 const publishedFlows=flows.filter(x=>x.status==='active');
 const [profile,setProfile]=useState(String(line.profileId??'')),[flow,setFlow]=useState(String(line.activeFlowId??''));
 const changed=profile!==String(line.profileId??'')||flow!==String(line.activeFlowId??'');
 const valid=availableProfiles.some(x=>x.id===profile)&&publishedFlows.some(x=>x.id===flow)&&Number.isSafeInteger(line.version);
 return <div style={{display:'grid',gap:8}}>
  <label>Receptionist for this number<select style={field} disabled={!canAdmin||busy} value={availableProfiles.some(x=>x.id===profile)?profile:''} onChange={e=>setProfile(e.target.value)}><option value="">Choose an available receptionist</option>{availableProfiles.map(x=><option key={x.id} value={x.id}>{x.name}{x.id===line.profileId?' (current default)':''}</option>)}</select></label>
  <label>Workflow for this number<select style={field} disabled={!canAdmin||busy} value={publishedFlows.some(x=>x.id===flow)?flow:''} onChange={e=>setFlow(e.target.value)}><option value="">Choose a published workflow</option>{publishedFlows.map(x=><option key={x.id} value={x.id}>{x.name}{x.id===line.activeFlowId?' (current default)':''}</option>)}</select></label>
  <small>Saving changes the routing assignment for the next calls after any unfinished live call is reconciled. It does not buy a number, change provider configuration, activate live calling, or create a ticket.</small>
  {canAdmin?<button style={button} disabled={busy||!valid||!changed} onClick={()=>void onSave(line,profile,flow)}>Save selected phone line assignment</button>:<small>An organization administrator can change this assignment.</small>}
 </div>;
}
export function ArchiveRouteButton({kind,item,canAdmin,busy,bound,onArchive}:{kind:'receptionist'|'workflow';item:Row;canAdmin:boolean;busy:boolean;bound:boolean;onArchive:()=>Promise<unknown>}){
 const [confirm,setConfirm]=useState(false);
 if(!canAdmin)return null;
 if(bound)return <small>Reassign the linked number before archiving.</small>;
 return confirm?<div role="group" aria-label={`Confirm archive ${item.name}`} style={{display:'grid',gap:5}}><small>Remove from available configurations? Existing calls, revisions and tickets stay in history.</small><button style={button} disabled={busy} onClick={()=>void onArchive()}>Confirm archive {kind}</button><button style={button} disabled={busy} onClick={()=>setConfirm(false)}>Cancel</button></div>:<button style={button} aria-label={`Archive ${kind} ${item.name}`} disabled={busy} onClick={()=>setConfirm(true)}>Archive</button>;
}
