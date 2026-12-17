'use client';

import {useEffect,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Kind='permit'|'inspection'|'assigned_correction'|'field_punch'|'crew_milestone'|'closeout';
export type CloseoutRequirement={id:string|null;kind:Kind;title:string;version:number|null;state:'ready'|'blocked';code:string|null;message:string|null};
type Checklist={projectId:string;projectVersion:number;requirements:CloseoutRequirement[];counts:{ready:number;blocked:number};
  unreferencedPassingVisits?:{id:string;title:string;version:number;inspectionId:string}[];
  packetReady:boolean;packetIssue:string|null;sourceSha256:string|null;externalAuthorityVerified:false;originalFilesIncluded:0};
const names:Record<Kind,string>={permit:'Permit record',inspection:'Inspection result',assigned_correction:'Assigned correction',
  field_punch:'Punch item',crew_milestone:'Crew proof',closeout:'Turnover sign-off'};
const readinessIssue='Could not verify readiness for this exact job revision. Refresh the job before reopening a requirement.';
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const version=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0;
const key=(value:unknown):value is string=>typeof value==='string'&&value.length>0&&value.length<=128;
const text=(value:unknown):value is string=>typeof value==='string'&&!!value.trim();
function exactChecklist(value:unknown,projectId:string,projectVersion:number):value is Checklist{
  if(!object(value)||value.projectId!==projectId||value.projectVersion!==projectVersion||!version(value.projectVersion)||
    value.externalAuthorityVerified!==false||value.originalFilesIncluded!==0||!Array.isArray(value.requirements)||
    !object(value.counts)||typeof value.packetReady!=='boolean')return false;
  const ids=new Set<string>(),eligibleInspections=new Set<string>();
  let ready=0,blocked=0,placeholder=false;
  for(const row of value.requirements){
    if(!object(row)||typeof row.kind!=='string'||!Object.hasOwn(names,row.kind)||!text(row.title))return false;
    if(row.id===null){
      if(placeholder||row.kind!=='closeout'||row.version!==null||row.state!=='blocked'||row.code!=='signoff_required')return false;
      placeholder=true;
    }else{
      if(!key(row.id)||ids.has(row.id)||!version(row.version))return false;
      ids.add(row.id);
      if(row.kind==='inspection'&&row.state==='ready')eligibleInspections.add(row.id);
    }
    if(row.state==='blocked'){
      if(!key(row.code)||!text(row.message))return false;
      blocked++;
    }else if(row.state==='ready'){
      if(row.code!==null||row.message!==null)return false;
      ready++;
    }else return false;
  }
  if(!value.requirements.length||value.counts.ready!==ready||value.counts.blocked!==blocked||
    (value.packetIssue!==null&&!text(value.packetIssue))||
    value.packetReady!==(blocked===0&&value.packetIssue===null)||
    (value.packetReady?(typeof value.sourceSha256!=='string'||!/^([a-f0-9]{64})$/.test(value.sourceSha256)):value.sourceSha256!==null))return false;
  const visitIds=new Set<string>(),inspections=new Set<string>();
  if(value.unreferencedPassingVisits!==undefined){
    if(!Array.isArray(value.unreferencedPassingVisits))return false;
    for(const visit of value.unreferencedPassingVisits){
      if(!object(visit)||!key(visit.id)||visitIds.has(visit.id)||ids.has(visit.id)||!version(visit.version)||!text(visit.title)||
        !key(visit.inspectionId)||!eligibleInspections.has(visit.inspectionId)||inspections.has(visit.inspectionId))return false;
      visitIds.add(visit.id);inspections.add(visit.inspectionId);
    }
  }
  return true;
}

export function ConstructionCloseoutReadiness({tenantId,projectId,projectVersion,canWrite,recordsRevision,open}:{
  tenantId:string;projectId:string;projectVersion:number;canWrite:boolean;recordsRevision:string;open:(item:CloseoutRequirement)=>void;
}){
  const [evidence,setCheck]=useState<{basis:string;checklist:Checklist}>(),[failure,setFailure]=useState(''),[revision,setRevision]=useState(0);
  const basis=JSON.stringify([tenantId,projectId,projectVersion,recordsRevision,revision]);
  useEffect(()=>{
    const ctrl=new AbortController();setCheck(undefined);setFailure('');
    void (async()=>{
      try{
        if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen this job.');
        const r=await fetch('/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/closeout-packets/readiness',
          {signal:ctrl.signal,credentials:'include',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId}});
        const body=await r.json();
        if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen this job.');
        if(!r.ok)throw new Error(typeof body.error==='string'?body.error:'Readiness could not be checked.');
        if(!exactChecklist(body,projectId,projectVersion))throw new Error(readinessIssue);
        if(!ctrl.signal.aborted)setCheck({basis,checklist:body});
      }catch(e){if(!ctrl.signal.aborted)setFailure(e instanceof Error?e.message:'Readiness could not be checked.');}
    })();
    return ()=>ctrl.abort();
  },[tenantId,projectId,projectVersion,basis]);
  const check=evidence?.basis===basis&&getActiveTenantId()===tenantId?evidence.checklist:undefined;
  const show=(rows:CloseoutRequirement[])=><ul>{rows.map(r=><li key={r.kind+':'+(r.id??'missing')} style={{marginBlock:space.sm}}>
    <strong>{r.title}</strong> · {names[r.kind]}{r.version!==null?' · v'+r.version:''}
    {r.message&&<p>{r.message}</p>}
    {(r.id||canWrite)&&<button type="button" style={buttonStyles.secondary} onClick={()=>{if(check&&getActiveTenantId()===tenantId)open(r);}}>{r.id?'Open '+r.title:'Go to Add turnover requirement'}</button>}
  </li>)}</ul>;
  return <section aria-label="Internal closeout readiness" style={{...cardStyle,padding:space.md,overflowWrap:'anywhere'}}>
    <h3>Internal closeout readiness</h3>
    <p>One job’s actual requirements that must pass before the internal packet can be attested. This view does not include files or certify an authority decision.</p>
    <button type="button" style={buttonStyles.secondary} onClick={()=>setRevision(n=>n+1)}>Refresh closeout readiness</button>
    {failure&&<p role="alert">{failure}</p>}
    {!check&&!failure&&<p>Checking all job requirements…</p>}
    {check&&<>
      <p><strong>{check.counts.blocked} blocked · {check.counts.ready} ready</strong> · Project record v{check.projectVersion}</p>
      {!!check.unreferencedPassingVisits?.length&&<aside aria-label="Recorded passes without authority references">
        <p><strong>Authority reference missing from the recorded pass</strong></p>
        <ul>{check.unreferencedPassingVisits.map(visit=><li key={visit.id}>{visit.title} · v{visit.version}</li>)}</ul>
        <p>Follow up for the original authority record before sharing the packet. The stored visit is unchanged. Do not record a second visit unless one actually occurred.</p>
      </aside>}
      {check.packetIssue&&<p role="alert">{check.packetIssue}</p>}
      {check.packetReady?<p>The exact source is ready for a manager to review and attest below. No sign-off or external approval was added by this check.</p>:
        show(check.requirements.filter(r=>r.state==='blocked'))}
      {check.counts.ready>0&&<details><summary>Ready internal requirements</summary>{show(check.requirements.filter(r=>r.state==='ready'))}</details>}
    </>}
  </section>;
}
