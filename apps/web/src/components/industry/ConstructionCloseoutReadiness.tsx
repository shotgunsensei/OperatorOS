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
export function ConstructionCloseoutReadiness({tenantId,projectId,canWrite,recordsRevision,open}:{
  tenantId:string;projectId:string;canWrite:boolean;recordsRevision:string;open:(item:CloseoutRequirement)=>void;
}){
  const [check,setCheck]=useState<Checklist>(),[failure,setFailure]=useState(''),[revision,setRevision]=useState(0);
  useEffect(()=>{
    const ctrl=new AbortController();setCheck(undefined);setFailure('');
    void (async()=>{
      try{
        if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen this job.');
        const r=await fetch('/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/closeout-packets/readiness',
          {signal:ctrl.signal,credentials:'include',cache:'no-store',headers:{'X-Tenant-Id':tenantId}});
        const body=await r.json();
        if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen this job.');
        if(!r.ok)throw new Error(typeof body.error==='string'?body.error:'Readiness could not be checked.');
        if(!ctrl.signal.aborted)setCheck(body as Checklist);
      }catch(e){if(!ctrl.signal.aborted)setFailure(e instanceof Error?e.message:'Readiness could not be checked.');}
    })();
    return ()=>ctrl.abort();
  },[tenantId,projectId,recordsRevision,revision]);
  const show=(rows:CloseoutRequirement[])=><ul>{rows.map(r=><li key={r.kind+':'+(r.id??'missing')} style={{marginBlock:space.sm}}>
    <strong>{r.title}</strong> · {names[r.kind]}{r.version!==null?' · v'+r.version:''}
    {r.message&&<p>{r.message}</p>}
    {(r.id||canWrite)&&<button type="button" style={buttonStyles.secondary} onClick={()=>open(r)}>{r.id?'Open '+r.title:'Go to Add turnover requirement'}</button>}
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
