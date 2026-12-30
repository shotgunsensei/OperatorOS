'use client';

import Link from 'next/link';
import {churchRoleMaterialIds,churchRoleMaterialPack,exactChurchRoleMaterial,type ChurchRoleMaterialId,type ChurchRoleMaterial} from '@operatoros/sdk/church-role-material-packs';
import {exactLinkReview,linkActionAllowed,type LinkPair,type LinkReview} from './church-volunteer-link-review';
import { MySubstitutionOffers,MyReplacementRequest } from './ChurchSubstitutionOffer';
import ChurchSelfAvailability from './ChurchSelfAvailability';
import ChurchAdultSchedulingConsent from './ChurchAdultSchedulingConsent';
import ChurchVolunteerPrivateCalendar from './ChurchVolunteerPrivateCalendar';
import {confirmThenRefreshVolunteerResponse} from './church-volunteer-response-refresh';
import {readVolunteerResponseReference,saveVolunteerResponseReference,clearVolunteerResponseReference,volunteerResponseReceiptPath,exactVolunteerResponseReceipt,type VolunteerResponseCommand,readVolunteerBatchReference,saveVolunteerBatchReference,clearVolunteerBatchReference,exactVolunteerBatchReceipt,type VolunteerBatchCommand} from './church-volunteer-response-reference';
import {assignmentDates,assignmentMatches,exactReviewAssignment} from './church-volunteer-date-review';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { getActiveTenantId } from '@/lib/auth';
import type { IndustryRecord } from './useIndustryRecords';

const base='/api/modules/church-ops/industry-operations/volunteer-self';
type Assignment={coverageId:string;coverageVersion:number;serviceVersion:number;role:string;service:string;
  date:string;time:string;location:string;status:'assigned'|'confirmed'};
type Response='accept'|'decline';
type Pending=VolunteerResponseCommand;
class Failure extends Error { constructor(readonly status:number,message:string){super(message);} }
async function request<T>(tenant:string,path:string,body?:unknown):Promise<T> {
  if(getActiveTenantId()!==tenant)throw new Error('Select this organization again.');
  const result=await fetch(base+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
    headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  if(getActiveTenantId()!==tenant)throw new Error('Organization changed. Reload before proceeding.');
  const payload=await result.json();
  if(getActiveTenantId()!==tenant)throw new Error('Organization changed. Reload before proceeding.');
  if(!result.ok)throw new Failure(result.status,typeof payload?.error==='string'?payload.error:'Could not verify this request.');
  return payload as T;
}
export function ChurchVolunteerAccountLinks({tenantId,roster,disabled}:{tenantId:string;roster:IndustryRecord[];disabled:boolean}) {
  const [message,setMessage]=useState(''),[working,setWorking]=useState(false);
  const [pair,setPair]=useState<LinkPair>({userId:'',volunteerId:''}),[review,setReview]=useState<LinkReview|null>(null);
  const busy=useRef(false);
  const [email,setEmail]=useState(''),[verified,setVerified]=useState<{userId:string;volunteerId:string;membershipId:string;rosterVersion:number;name:string}|null>(null);
  function edit(next:LinkPair){setPair(next);setReview(null);setVerified(null);setMessage('');}
  async function lookup(){
    const selected=roster.find(row=>row.id===pair.volunteerId&&row.tenantId===tenantId&&row.status==='active');
    if(disabled||busy.current||!selected||!email.trim()||getActiveTenantId()!==tenantId)return;
    busy.current=true;setWorking(true);setMessage('');setReview(null);setVerified(null);
    setPair({volunteerId:selected.id,userId:''});
    try{
      const result=await request<NonNullable<typeof verified>>(tenantId,'/link-lookup',{email:email.trim(),volunteerId:selected.id,rosterVersion:selected.version});
      if(result.volunteerId!==selected.id||result.rosterVersion!==selected.version||
        !/^[0-9a-f-]{36}$/i.test(result.userId)||!/^[0-9a-f-]{36}$/i.test(result.membershipId)||typeof result.name!=='string'||!result.name)
        throw Error('The exact existing account could not be verified.');
      const exact={userId:result.userId,volunteerId:selected.id};
      setVerified(result);setPair(exact);
      await load(exact);
      setMessage('Review the verified existing account and roster entry before linking. No link was created.');
    }catch(e){setPair({volunteerId:selected.id,userId:''});setVerified(null);setReview(null);setMessage(e instanceof Error?e.message:'Could not verify the account.');}
    finally{setEmail('');busy.current=false;setWorking(false);}
  }
  async function load(exact:LinkPair){
    const result=exactLinkReview(exact,await request<unknown>(tenantId,'/link?'+new URLSearchParams(exact)));
    if(!result)throw new Error('This review did not match the selected pair. Check again.');
    setReview(result);return result;
  }
  async function change(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(busy.current||disabled||!pair.userId.trim()||!pair.volunteerId)return;
    const action=(event.nativeEvent as SubmitEvent).submitter?.getAttribute('value');
    const exact={...pair,userId:pair.userId.trim()};
    if((action==='link'||action==='revoke')&&!linkActionAllowed(exact,review,action))return;
    busy.current=true;setWorking(true);setMessage('');setReview(null);
    try {
      if(action==='link'||action==='revoke'){
        try{await request(tenantId,'/link',{action,...exact,...(action==='link'&&verified&&verified.userId===exact.userId&&verified.volunteerId===exact.volunteerId?
          {verifiedPair:{membershipId:verified.membershipId,rosterVersion:verified.rosterVersion}}:{})});}
        catch(e){
          if(e instanceof Failure&&e.status===409&&verified){setVerified(null);setPair({volunteerId:exact.volunteerId,userId:''});
            throw Error(e.message);}
          /* Reopen exact pair even if response was lost. */
        }
      }
      const result=await load(exact);
      setMessage(result.state==='linked'?'This exact link is currently active. Assignment access also depends on active membership and roster status.':
        result.state==='available'?'This exact pair has no active link and is available to link.':
        result.state==='conflict'?'An active link conflicts with this pair. Review the original exact link.':
        'This exact pair is unavailable. Verify the roster and tenant membership.');
    } catch(error) {setMessage(error instanceof Error?error.message:'The link state could not be confirmed. Check the exact pair again.');}
    finally {busy.current=false;setWorking(false);}
  }
  const exact={...pair,userId:pair.userId.trim()};
  return <details>
    <summary>Link a volunteer to an existing account</summary>
    <p>Select an active roster entry and verify the existing organization account by its exact email, or use its member ID if known. Review the pair before linking or revoking. This does not create accounts, send invitations, or grant full Church Ops access.</p>
    <form onSubmit={change}>
      <fieldset disabled={disabled||working}>
      <label>Roster entry <select name="volunteerId" required value={pair.volunteerId} onChange={e=>edit({...pair,volunteerId:e.target.value})}>
        <option value="">Choose an exact roster entry</option>
        {roster.map(row=><option key={row.id} value={row.id}>{row.title} · {String(row.data.team)} · {row.status} · {row.id.slice(0,8)}</option>)}
      </select></label>
      <div style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
        <label>Exact existing account email <input type="email" maxLength={254} autoComplete="off" value={email} onChange={e=>{setEmail(e.target.value);setVerified(null);setReview(null);setPair(p=>({...p,userId:''}));}}/></label>
        <button type="button" disabled={!roster.some(row=>row.id===pair.volunteerId&&row.tenantId===tenantId&&row.status==='active')||!email.trim()} onClick={()=>void lookup()}>Find exact existing account</button>
        {verified&&<section aria-label="Verified roster account"><p>Verified account: <strong>{verified.name}</strong></p>
          <p>Selected roster: {roster.find(row=>row.id===verified.volunteerId)?.title}</p>
          <p>{review?.state==='available'?'Ready for explicit link review.':review?.state==='linked'?'This exact account is already linked.':review?.state==='conflict'?'Conflicting existing link. No change allowed.':'Pair unavailable.'}</p>
        </section>}
      </div>
      <label>Existing tenant member user ID <input name="userId" required maxLength={36} autoComplete="off" value={pair.userId} onChange={e=>edit({...pair,userId:e.target.value})}/></label>
      <button type="submit" value="check">Check exact pair</button>
      <button type="submit" value="link" disabled={!linkActionAllowed(exact,review,'link')||!!verified&&!roster.some(r=>r.id===verified.volunteerId&&r.version===verified.rosterVersion&&r.status==='active')}>Link exact account</button>
      <button type="submit" value="revoke" disabled={!linkActionAllowed(exact,review,'revoke')}>Revoke exact link</button>
      </fieldset>
    </form>
    <p role="status">{message}</p>
    <Link href="/church-volunteer">My Church assignments</Link>
  </details>;
}

const stepLabels={
  'check-in':'Check in with the service coordinator',
  'check-equipment':'Check assigned equipment before use',
  'review-cues':'Review the service cues before setup',
  'reset-station':'Reset your station before you leave',
} as const;
type Step=keyof typeof stepLabels;
type BriefAcknowledgment={id:string;recordedAt:string};
type ExactBrief=Pick<Assignment,'coverageId'|'coverageVersion'|'serviceVersion'>&{briefId:string;steps:Step[];acknowledgment:BriefAcknowledgment|null;materialPack?:ChurchRoleMaterial};
type Brief=Pick<Assignment,'coverageId'|'coverageVersion'|'serviceVersion'>&{briefId:string|null;basis:string|null;steps:Step[];acknowledgment?:BriefAcknowledgment|null;materialPack?:ChurchRoleMaterial;materialCurrent?:boolean};
function RoleMaterial({pack}:{pack:ChurchRoleMaterial}){
  return <section aria-label="Assigned operational role guide" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
    <h4>{pack.title}</h4><p>Version {pack.id}. Operational guidance only, not qualification or access approval.</p>
    {pack.sections.map(section=><div key={section.title}><h5>{section.title}</h5><ul>{section.items.map(item=><li key={item}>{item}</li>)}</ul></div>)}
  </section>;
}
type MaterialRequest={id:string;requestId:string;version:number;status:'requested'|'fulfilled'|'declined';step:Step;
  decisionId:string|null;fulfilledBriefId:string|null};
type MaterialDesk={coverageId:string;coverageVersion:number;serviceVersion:number;requests:MaterialRequest[];publishedSteps:Step[];mayRequest:boolean;mayDecide:boolean};
export function ChurchRoleMaterialRequest({tenantId,coverageId,coverageVersion,serviceVersion,managerView,disabled}:{
  tenantId:string;coverageId:string;coverageVersion:number;serviceVersion:number;managerView:boolean;disabled:boolean;
}){
  const [desk,setDesk]=useState<MaterialDesk|null>(null),[step,setStep]=useState<Step|''>(''),[working,setWorking]=useState(false),[error,setError]=useState('');
  const [message,setMessage]=useState(''),[confirmed,setConfirmed]=useState(false);
  const [pending,setPending]=useState<{requestId:string;step:Step}|{decisionId:string;materialRequestId:string;requestVersion:number;decision:'fulfill'|'decline'}|null>(null);
  const gate=useRef(false),epoch=useRef(0);
  const path=(managerView?'/role-material-request-admin/':'/role-material-request/')+coverageId,exact={coverageVersion,serviceVersion};
  useEffect(()=>{const clear=()=>{epoch.current++;setDesk(null);setStep('');setPending(null);setConfirmed(false);setMessage('');setError('');};
    clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hide);
    return()=>{epoch.current++;window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hide);};
  },[tenantId,coverageId,coverageVersion,serviceVersion]);
  async function run(work:(current:()=>boolean)=>Promise<void>){
    if(disabled||gate.current||!navigator.onLine||getActiveTenantId()!==tenantId)return;
    gate.current=true;setWorking(true);setError('');const captured=epoch.current,current=()=>captured===epoch.current&&getActiveTenantId()===tenantId;
    try{await work(current);}catch(e){if(current())setError(e instanceof Error?e.message:'Could not verify the material request.');}
    finally{gate.current=false;setWorking(false);}
  }
  async function load(current:()=>boolean){
    const next=await request<MaterialDesk>(tenantId,path+'?'+new URLSearchParams({coverageVersion:String(coverageVersion),serviceVersion:String(serviceVersion)}));
    if(next.coverageId!==coverageId||next.coverageVersion!==coverageVersion||next.serviceVersion!==serviceVersion||
      !Array.isArray(next.requests)||!Array.isArray(next.publishedSteps)||!next.requests.every(r=>Object.hasOwn(stepLabels,r.step)))throw Error('Exact role material request could not be reviewed.');
    if(current()){setDesk(next);setConfirmed(false);}
  }
  function submit(cmd:NonNullable<typeof pending>){
    setPending(cmd);void run(async current=>{
      const {request:result}=await request<{request:MaterialRequest}>(tenantId,path,{...exact,...cmd,confirmed:true});
      const matches=!!result?.id&&('requestId' in cmd?result.requestId===cmd.requestId&&result.step===cmd.step&&result.status==='requested':
        result.id===cmd.materialRequestId&&result.decisionId===cmd.decisionId&&result.version===cmd.requestVersion+1&&result.status===(cmd.decision==='fulfill'?'fulfilled':'declined'));
      if(!matches)throw Error('Request result not verified. Retry the same action.');
      if(current()){setPending(null);setStep('');setMessage('requestId' in cmd?'Internal instruction requested. No notice sent.':'Coordinator decision recorded.');await load(current);}
    });
  }
  const active=desk?.requests.find(r=>r.status==='requested');
  return <details><summary>{managerView?'Review volunteer instruction requests':'Request missing role instructions'}</summary>
    <p>Fixed operational checklist only. No contact information, private notes, messages or additional access.</p>
    <button type="button" disabled={working||disabled||!!pending} onClick={()=>void run(load)}>Load exact instruction requests</button>
    {desk&&<><p>Published steps: {desk.publishedSteps.length?desk.publishedSteps.map(s=>stepLabels[s]).join(', '):'None'}</p>
      {desk.requests.map(r=><p key={r.id}>{stepLabels[r.step]} · {r.status}{r.fulfilledBriefId?' · Published role brief '+r.fulfilledBriefId:''}</p>)}
      {!managerView&&desk.mayRequest&&<form aria-label="Request a missing operational step" onSubmit={e=>{
        e.preventDefault();if(step&&confirmed)submit({requestId:crypto.randomUUID(),step});
      }}>
        <label>Missing instruction <select value={step} disabled={working||disabled||!!pending} required onChange={e=>{setStep(e.target.value as Step|'');setConfirmed(false);}}>
          <option value="">Choose missing step</option>{(Object.keys(stepLabels) as Step[]).filter(s=>!desk.publishedSteps.includes(s)).map(s=><option key={s} value={s}>{stepLabels[s]}</option>)}</select></label>
        <label><input type="checkbox" checked={confirmed} disabled={working||disabled||!!pending} onChange={e=>setConfirmed(e.target.checked)}/> Request this exact missing internal instruction.</label>
        <button type="submit" disabled={working||disabled||!step||!confirmed||!!pending}>Create instruction request</button>
      </form>}
      {managerView&&desk.mayDecide&&active&&<section aria-label="Independent instruction request decision">
        <p>To fulfill this request, first publish a current role brief containing {stepLabels[active.step]} using the existing role brief editor above. Then reload this request.</p>
        <label><input type="checkbox" checked={confirmed} disabled={working||disabled||!!pending} onChange={e=>setConfirmed(e.target.checked)}/> Confirm my exact coordinator decision. No message is sent.</label>
        {(['fulfill','decline'] as const).map(decision=><button type="button" key={decision} disabled={working||disabled||!!pending||!confirmed||decision==='fulfill'&&!desk.publishedSteps.includes(active.step)}
          onClick={()=>submit({decisionId:crypto.randomUUID(),materialRequestId:active.id,requestVersion:active.version,decision})}>{decision==='fulfill'?'Verify published instruction':'Decline instruction request'}</button>)}
      </section>}
    </>}
    {pending&&<><button type="button" disabled={working||disabled} onClick={()=>submit(pending)}>Retry exact instruction action</button>
      <button type="button" disabled={working} onClick={()=>{setPending(null);setDesk(null);setConfirmed(false);}}>Close uncertain review</button></>}
    {message&&<p role="status">{message}</p>}{error&&<p role="alert">{error}</p>}
  </details>;
}
export function ChurchServiceRoleBriefs({tenantId,service,slots,disabled}:{tenantId:string;service:IndustryRecord;slots:IndustryRecord[];disabled:boolean}){
 const eligible=slots.filter(s=>s.tenantId===tenantId&&s.status==='confirmed'&&s.data.serviceId===service.id);
 const [selected,setSelected]=useState<string[]>([]),[steps,setSteps]=useState<Step[]>([]),[adult,setAdult]=useState(false),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 const [roleSteps,setRoleSteps]=useState<Record<string,Step[]>>({});
 const [guides,setGuides]=useState<Record<string,ChurchRoleMaterialId|''>>({});
 const [review,setReview]=useState<{digest:string;roles:{coverageId:string;coverageVersion:number;title:string;steps?:Step[];materialPackId?:ChurchRoleMaterialId}[]}|null>(null);
 const active=useRef(false);
 const plan={serviceId:service.id,serviceVersion:service.version,steps,roles:eligible.filter(r=>selected.includes(r.id)).map(r=>({coverageId:r.id,coverageVersion:r.version,...(Object.hasOwn(roleSteps,r.id)?{steps:roleSteps[r.id]}:{}),...(guides[r.id]?{materialPackId:guides[r.id]}:{})})),adultRoleAttested:true};
 const edit=()=>{setReview(null);setAdult(false);setNote('');};
 async function run(confirm=false){if(active.current||disabled||!adult||plan.roles.length<2||!steps.length||plan.roles.some(r=>r.steps&&!r.steps.length)||confirm&&!review)return;
  active.current=true;setBusy(true);setNote('');
  try{
   const r=await request<{serviceId:string;serviceVersion:number;roles:{coverageId:string;coverageVersion:number;title:string;briefId?:string;steps?:Step[];materialPackId?:ChurchRoleMaterialId;materialPack?:unknown}[];steps:Step[];digest?:string}>(tenantId,'/brief-batch/'+(confirm?'confirm':'review'),confirm?{plan,digest:review!.digest,confirmed:true}:plan);
   if(r.serviceId!==service.id||r.serviceVersion!==service.version||JSON.stringify(r.steps)!==JSON.stringify(steps)||r.roles.length!==plan.roles.length||plan.roles.some(x=>!r.roles.some(y=>y.coverageId===x.coverageId&&y.coverageVersion===x.coverageVersion&&y.materialPackId===x.materialPackId&&JSON.stringify(y.steps??steps)===JSON.stringify(x.steps??steps))))throw Error('Exact service role brief response unavailable.');
   if(!confirm){if(!r.digest||!/^[a-f0-9]{64}$/.test(r.digest)||r.roles.some(x=>x.materialPackId&&(!exactChurchRoleMaterial(x.materialPack)||x.materialPack.id!==x.materialPackId)))throw Error('Exact review unavailable.');setReview({digest:r.digest,roles:r.roles});return;}
   const checked=await Promise.all(r.roles.map(async role=>{
     const v=await request<Brief>(tenantId,'/brief-admin/'+encodeURIComponent(role.coverageId));
     return !!role.briefId&&v.briefId===role.briefId&&v.coverageId===role.coverageId&&v.coverageVersion===role.coverageVersion&&v.serviceVersion===service.version&&JSON.stringify(v.steps)===JSON.stringify(plan.roles.find(p=>p.coverageId===role.coverageId)?.steps??steps)&&(v.materialPack?.id??undefined)===role.materialPackId&&(!role.materialPackId||v.materialCurrent===true);
   }));
   if(checked.some(v=>!v))throw Error('Publication could not be verified. Load individual role briefs before acting.');
   setReview(null);setSelected([]);setSteps([]);setGuides({});setRoleSteps({});setAdult(false);setNote('Published and verified '+checked.length+' private role briefs. No message sent.');
  }catch(e){setReview(null);setNote(e instanceof Error?e.message:'Publication unconfirmed; load each individual role brief before retrying.');}
  finally{active.current=false;setBusy(false);}
 }
 if(eligible.length<2)return null;
 return <details style={{marginBlock:10}}><summary>Prepare several accepted volunteers together</summary>
 <p>Choose 2 to 12 confirmed roles on this exact service and share a common operational checklist or customize the fixed steps for each role, plus an optional separately chosen versioned guide. Each must have its own current signed adult acceptance. Existing published briefs are not overwritten. Nothing is sent.</p>
 <fieldset disabled={busy||disabled}><legend>Confirmed roles</legend>{eligible.map(row=><label key={row.id} style={{display:'block'}}><input type="checkbox" checked={selected.includes(row.id)} disabled={!selected.includes(row.id)&&selected.length>=12} onChange={e=>{setSelected(e.target.checked?[...selected,row.id]:selected.filter(id=>id!==row.id));edit();}}/>{row.title}</label>)}</fieldset>
 <fieldset disabled={busy||disabled}><legend>Shared operational checklist</legend>{(Object.entries(stepLabels) as [Step,string][]).map(([step,label])=><label key={step} style={{display:'block'}}><input type="checkbox" checked={steps.includes(step)} onChange={e=>{setSteps(e.target.checked?[...steps,step]:steps.filter(v=>v!==step));edit();}}/>{label}</label>)}</fieldset>
 {eligible.filter(r=>selected.includes(r.id)).map(r=><fieldset key={r.id} disabled={busy||disabled} style={{minWidth:0}}><legend>{r.title} optional guide</legend><label>Operational guide for {r.title}<select value={guides[r.id]??''} onChange={e=>{setGuides({...guides,[r.id]:e.target.value as ChurchRoleMaterialId|''});edit();}}><option value="">Checklist only</option>{churchRoleMaterialIds.map(id=><option key={id} value={id}>{churchRoleMaterialPack(id)?.title}</option>)}</select></label>{guides[r.id]&&churchRoleMaterialPack(guides[r.id])&&<RoleMaterial pack={churchRoleMaterialPack(guides[r.id])!}/>}
   <label><input type="checkbox" checked={Object.hasOwn(roleSteps,r.id)} onChange={e=>{const next={...roleSteps};if(e.target.checked)next[r.id]=[...steps];else delete next[r.id];setRoleSteps(next);edit();}}/> Customize checklist for {r.title}</label>
   {Object.hasOwn(roleSteps,r.id)&&<fieldset><legend>{r.title} exact checklist</legend>{(Object.entries(stepLabels) as [Step,string][]).map(([step,label])=><label key={step} style={{display:'block'}}><input type="checkbox" checked={roleSteps[r.id].includes(step)} onChange={e=>{setRoleSteps({...roleSteps,[r.id]:e.target.checked?[...roleSteps[r.id],step]:roleSteps[r.id].filter(x=>x!==step)});edit();}}/>{label}</label>)}</fieldset>}</fieldset>)}

 <label><input type="checkbox" checked={adult} disabled={busy||disabled} onChange={e=>{setAdult(e.target.checked);setReview(null);}}/> I verified every selected role is an adult operational assignment.</label>
 <button type="button" disabled={busy||disabled||!adult||plan.roles.length<2||!steps.length||plan.roles.some(r=>r.steps&&!r.steps.length)} onClick={()=>void run()}>Review selected role briefs</button>
 {review&&<section aria-label="Review exact selected role briefs"><strong>{service.title}</strong><ul>{review.roles.map(row=><li key={row.coverageId}>{row.title}: {row.materialPackId?churchRoleMaterialPack(row.materialPackId)?.title:'Checklist only'}<ul>{(row.steps??steps).map(step=><li key={step}>{stepLabels[step]}</li>)}</ul></li>)}</ul><button type="button" disabled={busy||disabled} onClick={()=>void run(true)}>Publish reviewed private role briefs</button></section>}
 {note&&<p role="status">{note}</p>}</details>;
}

type ServiceHelp={coverageId:string;coverageVersion:number;roleTitle:string;briefId:string;step:Step;previousId:string;recordedAt:string;mayAssist:boolean};
export function ChurchServicePrepWorkday({tenantId,service,disabled}:{tenantId:string;service:IndustryRecord;disabled:boolean}){
 const [desk,setDesk]=useState<{checked:number;unavailable:number;work:ServiceHelp[]}|null>(null),[selected,setSelected]=useState<ServiceHelp|null>(null),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 const active=useRef(false);
 const path='/service-preparation/'+encodeURIComponent(service.id)+'?serviceVersion='+service.version;
 async function load(){const v=await request<{serviceId:string;serviceVersion:number;checked:number;unavailable:number;work:ServiceHelp[]}>(tenantId,path);
   if(v.serviceId!==service.id||v.serviceVersion!==service.version||!Number.isSafeInteger(v.checked)||!Number.isSafeInteger(v.unavailable)||!Array.isArray(v.work)||v.work.length>400||v.work.some(r=>!Object.hasOwn(stepLabels,r.step)||typeof r.previousId!=='string'||typeof r.briefId!=='string'||!Number.isSafeInteger(r.coverageVersion)||typeof r.mayAssist!=='boolean'))throw Error('Exact service preparation work unavailable.');
   setDesk(v);setSelected(null);setConfirmed(false);
 }
 async function run(save=false){if(active.current||disabled||save&&(!selected||!confirmed||!selected.mayAssist))return;active.current=true;setBusy(true);setNote('');
   try{if(!save){await load();return;}
    const row=selected!,requestId=crypto.randomUUID();
    const v=await request<{progress:{id:string;requestId:string;previousId:string;state:string;step:Step}}>(tenantId,'/role-preparation-admin/'+encodeURIComponent(row.coverageId),{coverageVersion:row.coverageVersion,serviceVersion:service.version,briefId:row.briefId,step:row.step,previousId:row.previousId,requestId,state:'assistance-ready',confirmed:true});
    if(v.progress?.requestId!==requestId||v.progress.previousId!==row.previousId||v.progress.step!==row.step||v.progress.state!=='assistance-ready'||typeof v.progress.id!=='string')throw Error('Exact assistance response not verified. Reload workday before another action.');
    setSelected(null);setConfirmed(false);await load();setNote('Assistance offer recorded. The assigned adult must still confirm readiness.');
   }catch(e){setDesk(null);setSelected(null);setConfirmed(false);setNote(e instanceof Error?e.message:'Workday unavailable. Reload the exact service before acting.');}
   finally{active.current=false;setBusy(false);}
 }
 return <details style={{marginBlock:10}}><summary>Resolve volunteer preparation help for this service</summary>
  <p>Review real outstanding requests from currently linked adults who acknowledged their assigned brief. Confirm a resource or assistance is ready only after checking it. This is not volunteer readiness, safety clearance or a message.</p>
  <button type="button" disabled={busy||disabled} onClick={()=>void run()}>Load actual service preparation requests</button>
  {desk&&<><p>{desk.checked} verified preparation desks; {desk.unavailable} unavailable or not acknowledged. {desk.work.length} currently need help.</p>
  {desk.work.map(row=><article key={row.previousId} style={{paddingBlock:8,borderTop:'1px solid currentColor'}}><strong>{row.roleTitle}</strong><p>{stepLabels[row.step]}</p>
   <button type="button" disabled={busy||disabled||!row.mayAssist} onClick={()=>{setSelected(row);setConfirmed(false);}}>Review assistance for {row.roleTitle}: {stepLabels[row.step]}</button>
   {!row.mayAssist&&<small>Own assignment requires another coordinator to record assistance.</small>}</article>)}
  {selected&&<section aria-label="Review exact preparation assistance"><strong>{selected.roleTitle}: {stepLabels[selected.step]}</strong>
   <label><input type="checkbox" checked={confirmed} disabled={busy||disabled} onChange={e=>setConfirmed(e.target.checked)}/> I verified assistance is available for this exact step; the assigned adult still determines readiness.</label>
   <button type="button" disabled={busy||disabled||!confirmed} onClick={()=>void run(true)}>Record assistance ready</button><button type="button" disabled={busy||disabled} onClick={()=>{setSelected(null);setConfirmed(false);}}>Cancel review</button></section>}</>}
  {note&&<p role="status">{note}</p>}
 </details>;
}

export function ChurchRoleBrief({tenantId,service,slot,disabled}:{tenantId:string;service:IndustryRecord;slot:IndustryRecord;disabled:boolean}) {
  const [review,setReview]=useState<Brief|null>(null),[steps,setSteps]=useState<Step[]>([]),[adult,setAdult]=useState(false);
  const [packId,setPackId]=useState<ChurchRoleMaterialId|''>('');
  const [replacing,setReplacing]=useState(false);
  const [working,setWorking]=useState(false),[message,setMessage]=useState('');
  const busy=useRef(false);
  const loadExact=async ()=>{
    const result=await request<Brief>(tenantId,'/brief-admin/'+encodeURIComponent(slot.id));
    const bound=result?.coverageId===slot.id&&result.coverageVersion===slot.version&&result.serviceVersion===service.version;
    if(!bound||!Array.isArray(result.steps)||result.steps.some(step=>!Object.hasOwn(stepLabels,step))||
      new Set(result.steps).size!==result.steps.length||
      (result.materialPack!==undefined&&(!result.briefId||!exactChurchRoleMaterial(result.materialPack)||typeof result.materialCurrent!=='boolean'))||
      (result.briefId===null?result.steps.length!==0:typeof result.briefId!=='string'||!result.briefId||result.basis!==result.briefId||!result.steps.length)){
      throw new Error('The role brief did not match this assignment. Refresh before reviewing it.');
    }
    return result;
  };
  function show(result:Brief){setReview(result);setSteps(result.steps);setPackId(result.materialPack?.id??'');setAdult(false);setReplacing(false);}
  const reload=async ()=>show(await loadExact());
  async function run(action:()=>Promise<void>){
    if(disabled||busy.current)return;
    busy.current=true;setWorking(true);setMessage('');
    try{await action();}catch(e){setReview(null);setMessage(e instanceof Error?e.message:'The role brief could not be confirmed.');}
    finally{busy.current=false;setWorking(false);}
  }
  async function change(action:'publish'|'withdraw'){
    if(!review)return;
    if(action==='publish'&&(!steps.length||review.briefId||!adult))return;
    if(action==='withdraw'&&!review.briefId)return;
    const result=await request<{briefId:string;published:boolean}>(tenantId,'/brief',{action,coverageId:slot.id,coverageVersion:slot.version,
      serviceVersion:service.version,...(action==='publish'?{steps,basis:review.basis,adultRoleAttested:true,...(packId?{materialPackId:packId}:{})}:{briefId:review.briefId})});
    const current=await loadExact();
    const matches=action==='publish'?result?.published===true&&!!current.briefId&&current.briefId===result.briefId&&
      current.steps.length===steps.length&&current.steps.every((step,index)=>step===steps[index])&&
      (current.materialPack?.id??'')===packId&&(!packId||current.materialCurrent===true):
      result?.published===false&&result.briefId===review.briefId&&current.briefId===null&&
        typeof current.basis==='string'&&current.basis!==review.basis;
    if(!matches)throw new Error('The exact role brief change could not be confirmed. Load the role brief again before acting.');
    show(current);
    setMessage(action==='publish'?'Role brief published privately. Nothing was sent.':'Role brief withdrawn. The previous record was kept.');
  }
  async function replace(){
    if(!review?.briefId||!steps.length||!adult||!packId||!replacing)return;
    const prior=review.briefId;
    const saved=await request<{briefId:string;previousBriefId:string;published:boolean}>(tenantId,'/brief-replacement',
      {coverageId:slot.id,coverageVersion:slot.version,serviceVersion:service.version,previousBriefId:prior,steps,materialPackId:packId,adultRoleAttested:true,confirmed:true,requestId:crypto.randomUUID()});
    const current=await loadExact();
    if(saved.published!==true||saved.previousBriefId!==prior||saved.briefId===prior||current.briefId!==saved.briefId||current.materialPack?.id!==packId||current.materialCurrent!==true||
      current.steps.length!==steps.length||current.steps.some((step,index)=>step!==steps[index]))throw Error('Exact replacement not confirmed. Reload the role brief before acting.');
    show(current);setMessage('Replacement published privately. Previous acknowledgment and preparation history retained; the assigned adult must review the new guide.');
  }
  return <details>
    <summary>Private role brief</summary>
    <p>Share a short operational checklist and optional versioned role guide only with the adult volunteer who signed their own current acceptance. Older acceptances may need to be refreshed. No message is sent.</p>
    <button type="button" disabled={working||disabled} onClick={()=>void run(reload)}>Load role brief</button>
    {review&&<fieldset disabled={working||disabled||!!review.briefId&&!replacing}>
      <legend>Operational steps</legend>
      {(Object.entries(stepLabels) as [Step,string][]).map(([step,label])=><label key={step} style={{display:'block'}}>
        <input type="checkbox" checked={steps.includes(step)} onChange={e=>setSteps(e.target.checked?[...steps,step]:steps.filter(value=>value!==step))}/>{label}
      </label>)}
      {(!review.briefId||replacing)&&<label style={{display:'block'}}><input type="checkbox" checked={adult}
        onChange={e=>setAdult(e.target.checked)}/>I verified this is an adult volunteer assignment</label>}
    </fieldset>}
    {review&&<><label>Optional operational role guide <select value={packId} disabled={working||disabled||!!review.briefId&&!replacing} onChange={e=>{setPackId(e.target.value as ChurchRoleMaterialId|'');setAdult(false);}}>
      <option value="">Checklist only</option>{churchRoleMaterialIds.map(id=><option key={id} value={id}>{churchRoleMaterialPack(id)?.title}</option>)}
    </select></label>{churchRoleMaterialPack(packId)&&<RoleMaterial pack={churchRoleMaterialPack(packId)!}/>}
    {review.materialCurrent===false&&<p>Published guide no longer matches current adult acceptance. Withdraw it before sharing a new guide.</p>}</>}
    {review?.briefId&&<p>{review.acknowledgment?'Reviewed by assigned adult · Receipt '+review.acknowledgment.id:'No current volunteer acknowledgment.'}</p>}
    {review?.briefId&&!replacing&&review.materialCurrent!==false&&<button type="button" disabled={working||disabled} onClick={()=>{setReplacing(true);setAdult(false);}}>Review replacing current role guide</button>}
    {review?.briefId&&replacing&&<div><p>Choose the revised checklist and a specific versioned guide. The old record and acknowledgment stay in history. Any unresolved preparation or help must be completed separately first.</p>
      <button type="button" disabled={working||disabled||!adult||!packId||!steps.length||(review.materialPack?.id===packId&&JSON.stringify(review.steps)===JSON.stringify(steps))} onClick={()=>void run(replace)}>Publish reviewed replacement guide</button>
      <button type="button" disabled={working} onClick={()=>show(review)}>Cancel guide replacement</button></div>}
    {review&&!replacing&&(review.briefId?
      <button type="button" disabled={working||disabled} onClick={()=>void run(()=>change('withdraw'))}>Withdraw published role brief</button>:
      <button type="button" disabled={working||disabled||!steps.length||!adult} onClick={()=>void run(()=>change('publish'))}>Publish checked steps</button>)}
    {review?.briefId&&review.acknowledgment&&<RolePreparationDesk key={tenantId+':'+review.briefId+':manager'} tenantId={tenantId} coverageId={slot.id} coverageVersion={slot.version} serviceVersion={service.version} briefId={review.briefId} managerView disabled={working||disabled}/>}
    <ChurchRoleMaterialRequest key={tenantId+':'+slot.id+':'+slot.version+':'+service.version} tenantId={tenantId} coverageId={slot.id}
      coverageVersion={slot.version} serviceVersion={service.version} managerView disabled={working||disabled}/>
    <p role="status">{message}</p>
  </details>;
}

export default function ChurchVolunteerSelf() {
  const [assignments,setAssignments]=useState<Assignment[]|null>(null);
  const [scope,setScope]=useState('');
  const [assignmentView,setAssignmentView]=useState<'all'|'assigned'|'confirmed'>('all');
  const [assignmentLocation,setAssignmentLocation]=useState('');
  const [assignmentDate,setAssignmentDate]=useState('');
  const [pending,setPending]=useState<Pending|null>(null);
  const [batchPending,setBatchPending]=useState<VolunteerBatchCommand|null>(null),[batchUnavailable,setBatchUnavailable]=useState(false),[batchNotVerified,setBatchNotVerified]=useState(false);
  const [batchChoices,setBatchChoices]=useState<Record<string,Response>>({}),[batchOpen,setBatchOpen]=useState(false),[batchReviewed,setBatchReviewed]=useState(false);
  function restoreBatch(tenant:string){try{const saved=readVolunteerBatchReference(tenant);setBatchPending(saved);setBatchUnavailable(false);return !!saved;}catch{setBatchUnavailable(true);return true;}}
  const [recovery,setRecovery]=useState<Pending|null>(null),[recoveryUnavailable,setRecoveryUnavailable]=useState(false),[notVerified,setNotVerified]=useState(false);
  const [reviewRow,setReviewRow]=useState<Assignment|null>(null);
  const reviewRef=useRef<HTMLElement>(null);
  const reviewTrigger=useRef<HTMLButtonElement|null>(null);
  const [working,setWorking]=useState(false),[result,setResult]=useState(''),[error,setError]=useState('');
  const [brief,setBrief]=useState<ExactBrief|null>(null);
  const [briefChecked,setBriefChecked]=useState(false);
  const busy=useRef(false);
  function restoreReference(tenant:string,resetStatus=true){
    if(resetStatus)setNotVerified(false);
    try{const saved=readVolunteerResponseReference(tenant);setRecovery(saved);setRecoveryUnavailable(false);return !!saved;}
    catch{setRecovery(null);setRecoveryUnavailable(true);return true;}
  }
  function resolveReference(tenant:string,command:Pending){
    try{clearVolunteerResponseReference(tenant,command);setRecovery(null);setRecoveryUnavailable(false);setNotVerified(false);return true;}
    catch{setRecovery(command);return false;}
  }
  useEffect(()=>{
    const tenant=getActiveTenantId();if(tenant){const original=restoreReference(tenant),batch=restoreBatch(tenant);if(original||batch)setScope(tenant);}
    const changed=(event:StorageEvent)=>{
      if(event.key!=='activeTenantId')return;
      setBrief(null);setAssignments(null);setScope('');setPending(null);setRecovery(null);setRecoveryUnavailable(false);setNotVerified(false);setResult('');setError('Organization changed. Load assignments again.');
      setAssignmentView('all');setAssignmentLocation('');setAssignmentDate('');setBatchPending(null);setBatchUnavailable(false);setBatchNotVerified(false);setBatchChoices({});setBatchReviewed(false);setBatchOpen(false);
    };
    window.addEventListener('storage',changed);
    return ()=>window.removeEventListener('storage',changed);
  },[]);
  useEffect(()=>{if(pending)reviewRef.current?.focus();else setReviewRow(null);},[pending]);
  async function run(action:()=>Promise<void>) {
    if(busy.current)return;
    busy.current=true;setWorking(true);setError('');
    try {await action();}
    catch(e){setError(e instanceof Error?e.message:'Could not verify the request.');}
    finally{busy.current=false;setWorking(false);}
  }
  async function reload() {
    setBrief(null);setAssignments(null);
    const tenant=getActiveTenantId();
    if(!tenant)throw new Error('Sign in and select your organization first.');
    if(scope&&scope!==tenant){setResult('');setPending(null);setAssignmentView('all');setAssignmentLocation('');setAssignmentDate('');}
    setScope(tenant);if(!pending||scope!==tenant)restoreReference(tenant,scope!==tenant||!recovery);restoreBatch(tenant);setBatchChoices({});setBatchReviewed(false);setBatchOpen(false);
    const result=await request<{assignments:Assignment[]}>(tenant,'');
    if(!Array.isArray(result.assignments))throw new Error('Could not verify the schedule.');
    setAssignments(result.assignments);
  }
  async function downloadCalendar(row:Assignment) {
    if(getActiveTenantId()!==scope)throw new Error('Select the same organization again.');
    const response=await fetch(base+'/calendar/'+encodeURIComponent(row.coverageId),{
      credentials:'same-origin',redirect:'error',cache:'no-store',headers:{'X-Tenant-Id':scope},
    });
    if(!response.ok){
      const payload=await response.json().catch(()=>null);
      throw new Error(typeof payload?.error==='string'?payload.error:'Could not verify this calendar file.');
    }
    if(!response.headers.get('content-type')?.toLowerCase().startsWith('text/calendar'))
      throw new Error('The attachment could not be verified as a calendar file.');
    const blob=await response.blob();
    if(getActiveTenantId()!==scope)throw new Error('Organization changed. Load assignments again.');
    const url=URL.createObjectURL(blob);
    const link=document.createElement('a');link.href=url;link.download='church-volunteer-service.ics';
    document.body.appendChild(link);link.click();link.remove();
    window.setTimeout(()=>URL.revokeObjectURL(url),30_000);
    setResult('Calendar file downloaded. It is a local copy and will not update automatically.');
  }
  async function openBrief(row:Assignment) {
    setBriefChecked(false);setBrief(null);
    try {
      const query=new URLSearchParams({coverageVersion:String(row.coverageVersion),serviceVersion:String(row.serviceVersion)});
      const data=await request<ExactBrief>(scope,'/brief/'+encodeURIComponent(row.coverageId)+'?'+query);
      if(getActiveTenantId()!==scope||data?.coverageId!==row.coverageId||data.coverageVersion!==row.coverageVersion||
        data.serviceVersion!==row.serviceVersion||typeof data.briefId!=='string'||!data.briefId||!Array.isArray(data.steps)||!data.steps.length||data.steps.length>4||
        new Set(data.steps).size!==data.steps.length||!data.steps.every(step=>Object.hasOwn(stepLabels,step))||
        (data.materialPack!==undefined&&!exactChurchRoleMaterial(data.materialPack))) {
        setAssignments(null);
        throw new Error('Could not verify the exact assignment. Load your assignments again.');
      }
      setBrief(data);
    } catch(e) {
      if(e instanceof Failure&&e.status===409) {
        setAssignments(null);
        throw new Error('The assignment changed. Load your assignments again.');
      }
      if(e instanceof Failure&&e.status===404)throw new Error('No current role brief is available for this assignment.');
      throw e;
    }
  }
  async function downloadRoleGuide(row:Assignment,original:ExactBrief){
    // Only canonical, account-scoped operational material: no roster, service
    // location, names, credentials, assignment/receipt IDs or contact details.
    if(!original.acknowledgment||!navigator.onLine||document.visibilityState!=='visible'||getActiveTenantId()!==scope)return;
    try{
      const query=new URLSearchParams({coverageVersion:String(row.coverageVersion),serviceVersion:String(row.serviceVersion)});
      const fresh=await request<ExactBrief>(scope,'/brief/'+encodeURIComponent(row.coverageId)+'?'+query);
      if(!navigator.onLine||document.visibilityState!=='visible'||getActiveTenantId()!==scope||fresh?.coverageId!==row.coverageId||
        fresh.coverageVersion!==row.coverageVersion||fresh.serviceVersion!==row.serviceVersion||fresh.briefId!==original.briefId||
        !fresh.acknowledgment||fresh.acknowledgment.id!==original.acknowledgment.id||fresh.acknowledgment.recordedAt!==original.acknowledgment.recordedAt||
        !Array.isArray(fresh.steps)||!fresh.steps.length||fresh.steps.length>4||new Set(fresh.steps).size!==fresh.steps.length||
        !fresh.steps.every(step=>Object.hasOwn(stepLabels,step))||JSON.stringify(fresh.steps)!==JSON.stringify(original.steps)||
        (fresh.materialPack!==undefined&&!exactChurchRoleMaterial(fresh.materialPack))||JSON.stringify(fresh.materialPack??null)!==JSON.stringify(original.materialPack??null)){
        setBrief(null);setBriefChecked(false);throw Error('The exact acknowledged role guide changed. Open the current brief before downloading.');
      }
      const htmlEntities:Record<string,string>={'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'};
      const escape=(value:string)=>value.replace(/[&<>"']/g,c=>htmlEntities[c]);
      const pack=fresh.materialPack;
      const sections=pack?pack.sections.map(section=>'<section><h2>'+escape(section.title)+'</h2><ul>'+section.items.map(item=>'<li>'+escape(item)+'</li>').join('')+'</ul></section>').join(''):'';
      const html='<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Printable operational role guide</title><style>body{font:16px/1.55 system-ui,sans-serif;margin:0 auto;max-width:760px;padding:24px;color:#183345;background:white}header{background:#173b4a;color:white;border-radius:12px;padding:24px}h1{font-size:28px;margin:4px 0}h2{font-size:20px;border-bottom:2px solid #b5dbd5}section{break-inside:avoid}li{padding:6px 0}aside{border:2px solid #b5dbd5;padding:16px;margin-top:20px}small{display:block}@media print{body{padding:0}header{background:white;color:#173b4a;border:2px solid #173b4a}section{break-inside:avoid}}</style><header><small>OPERATOROS / CHURCH OPS</small><h1>'+escape(pack?.title??'Service operational checklist')+'</h1><p>Offline reference · '+escape(pack?.id??'fixed-checklist')+'</p></header><section><h2>Reviewed checklist</h2><ul>'+fresh.steps.map(step=>'<li>☐ '+escape(stepLabels[step])+'</li>').join('')+'</ul></section>'+sections+'<aside><strong>Reference only</strong><p>This is a local copy, not current approval, qualification, admission or attendance proof. It cannot be remotely withdrawn or updated. Reopen your signed-in assignment for current directions before acting.</p></aside></html>';
      if(getActiveTenantId()!==scope||document.visibilityState!=='visible')throw Error('Organization or visible assignment changed. Reopen the guide.');
      const url=URL.createObjectURL(new Blob([html],{type:'text/html;charset=utf-8'}));try{const link=document.createElement('a');link.href=url;link.download='church-operational-role-guide.html';document.body.appendChild(link);link.click();link.remove();}finally{window.setTimeout(()=>URL.revokeObjectURL(url),30_000);}
      setResult('Printable generic role guide downloaded. Open the local HTML file and print if needed; it is not current authorization.');
    }catch(e){if(e instanceof Failure&&[400,403,404,409].includes(e.status)){setBrief(null);setBriefChecked(false);}throw e;}
  }
  async function acknowledgeBrief(current:ExactBrief){
    if(!briefChecked||getActiveTenantId()!==scope)return;
    try{
      const data=await request<{briefId:string;acknowledgment:BriefAcknowledgment}>(scope,
        '/brief/'+encodeURIComponent(current.coverageId)+'/acknowledge',{
          briefId:current.briefId,coverageVersion:current.coverageVersion,serviceVersion:current.serviceVersion,acknowledged:true,...(current.materialPack?{materialPackId:current.materialPack.id}:{}),
        });
      if(data.briefId!==current.briefId||!data.acknowledgment?.id)throw new Error('The brief acknowledgment receipt could not be verified.');
      setBrief(previous=>previous?.briefId===current.briefId?{...previous,acknowledgment:data.acknowledgment}:previous);
      setBriefChecked(false);
    }catch(e){
      if(e instanceof Failure&&[400,403,404,409].includes(e.status)){setBrief(null);setBriefChecked(false);}
      throw e;
    }
  }
  async function send() {
    setBrief(null);
    if(!pending)return;
    const command=pending,tenant=scope;
    function clearChangedOrganization(){
      setAssignments(null);setScope('');setPending(null);setRecovery(null);setRecoveryUnavailable(false);setNotVerified(false);setResult('');setAssignmentView('all');setAssignmentLocation('');setAssignmentDate('');
    }
    // Preserve the exact attempt before the first POST. Recovery after a
    // reload is GET-only; an unavailable local store must not send a write.
    try{saveVolunteerResponseReference(tenant,command);setRecovery(command);setNotVerified(false);}
    catch{setPending(null);restoreReference(tenant);setRecoveryUnavailable(true);throw new Error('The original response reference could not be preserved. No response was sent.');}
    let localCleared=false;
    try {
      const outcome=await confirmThenRefreshVolunteerResponse(command.response,
        ()=>request<{receiptId:string;response:Response}>(tenant,'/respond',command),
        receipt=>{
          if(getActiveTenantId()!==tenant)throw new Error('Organization changed.');
          setResult((receipt.response==='accept'?'Assignment accepted.':'Assignment declined. The role was released when this response was recorded.')+' Receipt: '+receipt.receiptId);
          setPending(null);localCleared=resolveReference(tenant,command);
        },
        async()=>{if(getActiveTenantId()!==tenant)throw new Error('Organization changed.');await reload();});
      if(getActiveTenantId()!==tenant){clearChangedOrganization();setError('Organization changed. Load assignments again.');return;}
      if(!localCleared){setError('Your response was saved, but the local reference could not be cleared. Check the original saved response before another action.');}
      else if(!outcome.scheduleRefreshed){
        setAssignments(null);
        setError('Your response was saved. The schedule could not be refreshed. Load my assignments to check the current schedule.');
      }
    } catch(e) {
      if(getActiveTenantId()!==tenant){clearChangedOrganization();throw new Error('Organization changed. Load assignments again.');}
      if(e instanceof Failure&&[400,403,404,409].includes(e.status)){setPending(null);setAssignments(null);setNotVerified(true);throw e;}
      throw new Error('The response could not be confirmed. Retry this same response before taking another action.');
    }
  }
  async function checkOriginalResponse(){
    const command=recovery,tenant=scope;
    if(!command||!tenant||getActiveTenantId()!==tenant)return;
    setBrief(null);setAssignments(null);setNotVerified(false);
    try{
      const data=await request<unknown>(tenant,volunteerResponseReceiptPath(command));
      const receipt=exactVolunteerResponseReceipt(data,command);
      if(!receipt)throw new Error('The exact recorded response could not be verified.');
      if(getActiveTenantId()!==tenant)throw new Error('Organization changed. Load assignments again.');
      const cleared=resolveReference(tenant,command);setPending(null);
      setResult((receipt.response==='accept'?'Original acceptance recorded.':'Original decline recorded.')+' Receipt: '+receipt.receiptId+
        ' · '+receipt.recordedAt+' · Historical response, not the current staffing status.');
      try{await reload();}
      catch{setAssignments(null);setError('The original response is verified, but the current schedule could not be refreshed. Load my assignments again.');}
      if(!cleared)setError('The original response is verified, but its local reference could not be cleared. Check it again before another action.');
    }catch(e){
      if(e instanceof Failure&&[403,404,409].includes(e.status)){
        setPending(null);setNotVerified(true);
        throw new Error('No exact saved response could be verified for this account. Load current assignments; do not assume the original response succeeded or failed.');
      }
      throw e;
    }
  }
  function discardLocalReference(){
    if(!scope||getActiveTenantId()!==scope||busy.current||!window.confirm('Have you reviewed the current assignment schedule? This clears only the local response reference; it does not release, accept or change any staffing role.'))return;
    try{clearVolunteerResponseReference(scope);setRecovery(null);setRecoveryUnavailable(false);setNotVerified(false);setPending(null);setResult('Local response reference cleared. No staffing record changed.');setError('');}
    catch{setRecoveryUnavailable(true);setError('Could not clear the local response reference.');}
  }
  function startReview(row:Assignment,response:Response,trigger:HTMLButtonElement){
    if(busy.current||pending||recovery||recoveryUnavailable||batchPending||batchUnavailable||batchOpen||getActiveTenantId()!==scope)return;
    setResult('');setError('');setBrief(null);setBriefChecked(false);
    reviewTrigger.current=trigger;setReviewRow(row);
    setPending({coverageId:row.coverageId,coverageVersion:row.coverageVersion,serviceVersion:row.serviceVersion,response,requestId:crypto.randomUUID()});
  }
  async function finishBatch(command:VolunteerBatchCommand,recoverOnly=false){
    if(getActiveTenantId()!==scope||!scope)return;
    if(!recoverOnly){try{saveVolunteerBatchReference(scope,command);setBatchPending(command);}catch{setBatchUnavailable(true);throw Error('Could not preserve the original batch reference. No response was sent.');}}
    let value:unknown;try{value=await request<unknown>(scope,recoverOnly?'/batch-response-receipts/'+encodeURIComponent(command.batchId):'/respond-batch',recoverOnly?undefined:command);}catch(e){if(e instanceof Failure&&[400,403,404,409].includes(e.status))setBatchNotVerified(true);throw e;}
    const verified=exactVolunteerBatchReceipt(value,command);if(!verified)throw Error('The exact batch could not be verified. Check its original saved result before acting again.');
    clearVolunteerBatchReference(scope,command);setBatchPending(null);setBatchNotVerified(false);setBatchOpen(false);setBatchChoices({});setBatchReviewed(false);
    setResult('Original batch recorded: '+command.responses.filter(r=>r.response==='accept').length+' accepted, '+command.responses.filter(r=>r.response==='decline').length+' declined. Historical response receipt '+verified.receiptId+'.');
    try{await reload();}catch{setAssignments(null);throw Error('The original batch was verified, but current assignments could not be refreshed.');}
  }
  function submitBatch(){if(!batchReviewed||batchPending||batchUnavailable||recovery||pending||!assignments)return;
    const responses=assignments.filter(r=>batchChoices[r.coverageId]).map(r=>({coverageId:r.coverageId,coverageVersion:r.coverageVersion,serviceVersion:r.serviceVersion,response:batchChoices[r.coverageId],requestId:crypto.randomUUID()}));
    if(responses.length<2||responses.length>12||responses.length!==Object.keys(batchChoices).length)return;
    void run(()=>finishBatch({batchId:crypto.randomUUID(),confirmed:true,responses}));}
  const responseLocked=!!pending||!!recovery||recoveryUnavailable||!!batchPending||batchUnavailable||batchOpen;
  const locations=[...new Set((assignments??[]).map(row=>row.location).filter(Boolean))].sort((a,b)=>a.localeCompare(b));
  const dates=assignmentDates(assignments??[]);
  const visibleAssignments=assignments?.filter(row=>assignmentMatches(row,assignmentView,assignmentLocation,assignmentDate));
  function changeAssignmentView(view:'all'|'assigned'|'confirmed',location:string,date:string) {
    if(busy.current||pending)return;
    setAssignmentView(view);setAssignmentLocation(location);setAssignmentDate(date);setBrief(null);setBriefChecked(false);
  }
  function cancelReview(){
    if(busy.current||error)return;
    const trigger=reviewTrigger.current;setPending(null);setReviewRow(null);
    requestAnimationFrame(()=>{if(getActiveTenantId()===scope)trigger?.focus();});
  }
  function responseReview(row:Assignment){
    if(!pending||!exactReviewAssignment(row,pending))return null;
    return <section ref={reviewRef} tabIndex={-1} aria-label="Review assignment response" style={{padding:12,border:'1px solid currentColor',marginBlock:8}}>
      <strong>{row.service}: {row.role}</strong>
      <p>{row.date} at {row.time} · {row.location}</p>
      <p>{pending.response==='accept'?'Confirm that you can serve.':'Declining reopens the role for another volunteer.'}</p>
      <button type="button" style={{minHeight:44}} disabled={working} onClick={()=>void run(send)}>{error?'Retry same response':pending.response==='accept'?'Confirm acceptance':'Confirm decline'}</button>
      {!error&&<button type="button" style={{minHeight:44}} disabled={working} onClick={cancelReview}>Go back</button>}
    </section>;
  }
  return <main style={{maxWidth:'42rem',margin:'auto',padding:'1rem'}}>
    <h1>My Church assignments</h1>
    <p>Sign in and choose the organization where your Church Ops manager linked your account to the volunteer roster.</p>
    <button type="button" disabled={working||!!pending} onClick={()=>void run(reload)}>Load my assignments</button>
    <ChurchSelfAvailability disabled={working||responseLocked}/>
    <ChurchAdultSchedulingConsent disabled={working||responseLocked}/>
    <ChurchVolunteerPrivateCalendar disabled={working||responseLocked}/>
    <MySubstitutionOffers disabled={working||responseLocked}/>
    {error&&<p role="alert">{error}</p>}
    {result&&<p role="status">{result}</p>}
    {(recovery||recoveryUnavailable)&&<section aria-label="Original response recovery" style={{padding:12,border:'1px solid currentColor',marginBlock:8,overflowWrap:'anywhere'}}>
      <h2>Original assignment response awaiting verification</h2>
      <p>Only the original response reference is retained in this browser tab. Check the saved status read-only, including after a reload. No response is automatically sent again.</p>
      {recovery&&<button type="button" style={{minHeight:44}} disabled={working} onClick={()=>void run(checkOriginalResponse)}>Check original saved response</button>}
      {recoveryUnavailable&&<p>The local reference could not be read or preserved. Check the current schedule before clearing it.</p>}
      {(notVerified||recoveryUnavailable)&&<button type="button" style={{minHeight:44}} disabled={working||!assignments} onClick={discardLocalReference}>Clear local response reference after checking schedule</button>}
    </section>}

    {(batchPending||batchUnavailable)&&<section aria-label="Original batch recovery" style={{padding:12,border:'1px solid currentColor',marginBlock:8}}><h2>Original response batch awaiting verification</h2><p>Check the original saved result only. No assignment response is automatically sent again.</p>{batchPending&&<button type="button" disabled={working} onClick={()=>void run(()=>finishBatch(batchPending,true))}>Check original saved batch</button>}{batchUnavailable&&<p>The local batch reference could not be read. Review your schedule and ask the coordinator to verify before taking another response action.</p>}{batchPending&&batchNotVerified&&<button type="button" disabled={working||!assignments} onClick={()=>{if(!scope||getActiveTenantId()!==scope||!window.confirm('Have you reloaded and reviewed the current assignments? This clears only the original local batch reference, not the saved staffing records.'))return;try{clearVolunteerBatchReference(scope,batchPending);setBatchPending(null);setBatchNotVerified(false);setBatchOpen(false);}catch{setBatchUnavailable(true);}}}>Clear local batch reference after reviewing schedule</button>}</section>}
    {assignments&&assignments.length>=2&&!pending&&!recovery&&!recoveryUnavailable&&!batchPending&&!batchUnavailable&&<section aria-label="Review multiple assignments" style={{padding:12,border:'1px solid currentColor',marginBlock:8}}><button type="button" disabled={working} onClick={()=>{setBatchOpen(!batchOpen);setBatchChoices({});setBatchReviewed(false);}}>{batchOpen?'Cancel multiple assignment review':'Review several assignments together'}</button>{batchOpen&&<><p>Choose a response separately for each exact assignment. Leave others unchanged. All selected responses commit together only if every current scheduling check passes.</p>{assignments.map(row=><fieldset key={row.coverageId} disabled={working} style={{minWidth:0}}><legend>{row.service}: {row.role}</legend><p>{row.date} at {row.time} / {row.location}</p><label>Response for {row.role}<select value={batchChoices[row.coverageId]??''} disabled={!batchChoices[row.coverageId]&&Object.keys(batchChoices).length>=12} onChange={e=>{const choice=e.target.value;setBatchChoices(prev=>{const next={...prev};if(choice==='accept'||choice==='decline')next[row.coverageId]=choice;else delete next[row.coverageId];return next;});setBatchReviewed(false);}}><option value="">Leave unchanged</option>{row.status==='assigned'&&<option value="accept">Accept</option>}<option value="decline">Decline and reopen role</option></select></label></fieldset>)}<label><input type="checkbox" checked={batchReviewed} disabled={working||Object.keys(batchChoices).length<2} onChange={e=>setBatchReviewed(e.target.checked)}/> I reviewed each selected assignment date, location and response. Declines release the selected roles.</label><button type="button" disabled={working||!batchReviewed||Object.keys(batchChoices).length<2} onClick={submitBatch}>Save selected assignment responses</button></>}</section>}
    {assignments?.length===0&&<p>No current assignments were found for this account.</p>}
    {assignments&&(assignments.length>1||assignmentView!=='all'||assignmentLocation||assignmentDate)&&<fieldset disabled={working||!!pending} style={{minWidth:0}}>
      <legend>Find my assignments</legend>
      <label style={{display:'block'}}>Assignment status <select value={assignmentView} onChange={e=>{
        const value=e.target.value;
        if(value==='all'||value==='assigned'||value==='confirmed')changeAssignmentView(value,assignmentLocation,assignmentDate);
      }}>
        <option value="all">All statuses</option><option value="assigned">Awaiting confirmation</option><option value="confirmed">Confirmed</option>
      </select></label>
      <label style={{display:'block'}}>Assignment location <select style={{maxWidth:'100%'}} value={assignmentLocation}
        onChange={e=>changeAssignmentView(assignmentView,e.target.value,assignmentDate)}>
        <option value="">All locations</option>
        {assignmentLocation&&!locations.includes(assignmentLocation)&&<option value={assignmentLocation} disabled>Previously selected location</option>}
        {locations.map(location=><option value={location} key={location}>{location}</option>)}
      </select></label>
      <label style={{display:'block'}}>Service date <select value={assignmentDate} onChange={e=>changeAssignmentView(assignmentView,assignmentLocation,e.target.value)}>
        <option value="">All service dates</option>
        {assignmentDate&&!dates.includes(assignmentDate)&&<option value={assignmentDate} disabled>Previously selected service date</option>}
        {dates.map(date=><option value={date} key={date}>{date}</option>)}
      </select></label>
      <p aria-live="polite">Showing {visibleAssignments?.length??0} of {assignments.length} assignments</p>
      {(assignmentView!=='all'||assignmentLocation||assignmentDate)&&<button type="button" onClick={()=>changeAssignmentView('all','','')}>Clear assignment filters</button>}
      {assignments.length>0&&visibleAssignments?.length===0&&<p>No assignments match these filters.</p>}
    </fieldset>}
    {visibleAssignments?.map(row=><article key={row.coverageId} style={{paddingBlock:'1rem',borderBottom:'1px solid currentColor'}}>
      <h2>{row.service}: {row.role}</h2>
      <p>{row.date} at {row.time} · {row.location} · {row.status==='confirmed'?'Confirmed':'Awaiting confirmation'}</p>
      {row.status==='assigned'&&<button type="button" disabled={working||responseLocked} style={{minHeight:44}} onClick={e=>startReview(row,'accept',e.currentTarget)}>Review acceptance</button>}
      {row.status==='confirmed'&&<button type="button" disabled={working||responseLocked}
        onClick={()=>void run(()=>downloadCalendar(row))}>Download service calendar file</button>}
      {row.status==='confirmed'&&<button type="button" disabled={working||responseLocked}
        onClick={()=>void run(()=>openBrief(row))}>Open my role brief</button>}
      {row.status==='confirmed'&&<ChurchRoleMaterialRequest key={scope+':'+row.coverageId+':'+row.coverageVersion+':'+row.serviceVersion}
        tenantId={scope} coverageId={row.coverageId} coverageVersion={row.coverageVersion} serviceVersion={row.serviceVersion}
        managerView={false} disabled={working||responseLocked}/>}
      {brief?.coverageId===row.coverageId&&brief.coverageVersion===row.coverageVersion&&brief.serviceVersion===row.serviceVersion&&
        row.status==='confirmed'&&<section aria-label="Current role brief">
        <ul>{brief.steps.map(step=><li key={step}>{stepLabels[step]}</li>)}</ul>
          {brief.materialPack&&<RoleMaterial pack={brief.materialPack}/>}
        {brief.acknowledgment?<p role="status">Role brief acknowledged. Receipt {brief.acknowledgment.id} · {brief.acknowledgment.recordedAt}</p>:<>
          <label><input type="checkbox" checked={briefChecked} disabled={working} onChange={e=>setBriefChecked(e.target.checked)}/> I reviewed these exact operational steps{brief.materialPack?' and the assigned role guide':''}.</label>
          <button type="button" disabled={working||!briefChecked||responseLocked} onClick={()=>void run(()=>acknowledgeBrief(brief))}>Acknowledge current role brief</button>
        </>}
        {brief.acknowledgment&&<button type="button" disabled={working||responseLocked} style={{minHeight:44}} onClick={()=>void run(()=>downloadRoleGuide(row,brief))}>Download printable operational role guide</button>}
        {brief.acknowledgment&&<RolePreparationDesk key={scope+':'+brief.briefId} tenantId={scope} coverageId={row.coverageId} coverageVersion={row.coverageVersion} serviceVersion={row.serviceVersion} briefId={brief.briefId} managerView={false} disabled={working||responseLocked}/>}
        <button type="button" disabled={working} onClick={()=>{setBrief(null);setBriefChecked(false);}}>Close role brief</button>
      </section>}
      <button type="button" disabled={working||responseLocked} style={{minHeight:44}} onClick={e=>startReview(row,'decline',e.currentTarget)}>Review decline</button>
      <MyReplacementRequest key={row.coverageId+":"+row.coverageVersion} assignment={row} disabled={working||responseLocked}/>
      {responseReview(row)}
    </article>)}
    {pending&&reviewRow&&!visibleAssignments?.some(row=>exactReviewAssignment(row,pending))&&responseReview(reviewRow)}
  </main>;
}

type PrepState='ready'|'needs-help'|'not-ready'|'assistance-ready';
const prepNames:Record<PrepState,string>={ready:'Prepared for this instruction','needs-help':'Needs coordinator help','not-ready':'Not ready yet','assistance-ready':'Coordinator reports help available'};
type PrepProgress={id:string;requestId:string;step:Step;state:PrepState;previousId:string|null;sequence:number;recordedAt:string};
type PrepDesk={coverageId:string;coverageVersion:number;serviceVersion:number;briefId:string;mayAssist:boolean;steps:{step:Step;current:PrepProgress|null}[]};
type PrepCommand={coverageVersion:number;serviceVersion:number;briefId:string;step:Step;previousId:string|null;requestId:string;state:PrepState;confirmed:true};
type PrepBatchCommand={coverageVersion:number;serviceVersion:number;briefId:string;batchId:string;confirmed:true;steps:Pick<PrepCommand,'step'|'previousId'|'requestId'|'state'>[]};
type PrepRequest=PrepCommand|PrepBatchCommand;
function RolePreparationDesk({tenantId,coverageId,coverageVersion,serviceVersion,briefId,managerView,disabled}:{tenantId:string;coverageId:string;coverageVersion:number;serviceVersion:number;briefId:string;managerView:boolean;disabled:boolean}){
 const [desk,setDesk]=useState<PrepDesk|null>(null),[pending,setPending]=useState<{command:PrepCommand;sequence:number}|null>(null);
 const [choice,setChoice]=useState<{step:Step;state:PrepState}|null>(null),[confirm,setConfirm]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const [batchMode,setBatchMode]=useState(false),[batchChoices,setBatchChoices]=useState<Partial<Record<Step,PrepState>>>({}),[batchPending,setBatchPending]=useState<{command:PrepBatchCommand;sequences:number[]}|null>(null);
 const inflight=useRef<AbortController|null>(null);
 const path=(managerView?'/role-preparation-admin/':'/role-preparation/')+coverageId,query='?'+new URLSearchParams({coverageVersion:String(coverageVersion),serviceVersion:String(serviceVersion)});
 useEffect(()=>{const wipe=()=>{inflight.current?.abort();inflight.current=null;setBusy(false);setDesk(null);setChoice(null);setBatchMode(false);setBatchChoices({});setConfirm(false);setMessage('');};const hide=()=>{if(document.visibilityState!=='visible')wipe();};
  window.addEventListener('offline',wipe);window.addEventListener('storage',wipe);document.addEventListener('visibilitychange',hide);
  return()=>{inflight.current?.abort();window.removeEventListener('offline',wipe);window.removeEventListener('storage',wipe);document.removeEventListener('visibilitychange',hide);};},[]);
 async function run(work:(read:<T>(suffix:string,body?:PrepRequest)=>Promise<T>)=>Promise<void>){
  if(disabled||inflight.current||getActiveTenantId()!==tenantId||!navigator.onLine||document.visibilityState!=='visible')return;
  const c=new AbortController();inflight.current=c;setBusy(true);setMessage('');
  async function read<T>(suffix:string,body?:PrepRequest):Promise<T>{
   const r=await fetch(base+path+suffix,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,
    headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
   if(c.signal.aborted||getActiveTenantId()!==tenantId||document.visibilityState!=='visible'||!r.headers.get('cache-control')?.includes('no-store'))throw Error('The exact preparation reply could not be verified.');
   const v=await r.json();if(!r.ok)throw new Failure(r.status,typeof v.error==='string'?v.error:'Preparation unavailable.');return v;
  }
  try{await work(read);}catch(e){if(!c.signal.aborted)setMessage(e instanceof Error?e.message:'Preparation could not be verified.');}
  finally{if(inflight.current===c){inflight.current=null;setBusy(false);}}
 }
 async function load(read:<T>(suffix:string,body?:PrepRequest)=>Promise<T>){
  setDesk(null);const result=await read<PrepDesk>(query);
  if(result.coverageId!==coverageId||result.coverageVersion!==coverageVersion||result.serviceVersion!==serviceVersion||result.briefId!==briefId||
    !Array.isArray(result.steps)||result.steps.length>4||new Set(result.steps.map(s=>s.step)).size!==result.steps.length||
    result.steps.some(s=>!Object.hasOwn(stepLabels,s.step)||s.current&&(s.current.step!==s.step||!s.current.id||!Object.hasOwn(prepNames,s.current.state)||!Number.isInteger(s.current.sequence))))throw Error('Wrong preparation scope.');
  setDesk(result);
 }
 function select(step:Step,state:PrepState){setChoice({step,state});setConfirm(false);setMessage('');}
 function save(){
  const prior=desk?.steps.find(s=>s.step===choice?.step);
  const work=pending??(choice&&confirm&&prior?{command:{coverageVersion,serviceVersion,briefId,step:choice.step,previousId:prior.current?.id??null,requestId:crypto.randomUUID(),state:choice.state,confirmed:true as const},sequence:(prior.current?.sequence??0)+1}:null);
  if(!work)return;setPending(work);void run(async read=>{
    const {progress}=await read<{progress:PrepProgress}>('',work.command);
    if(!progress.id||progress.requestId!==work.command.requestId||progress.previousId!==work.command.previousId||progress.step!==work.command.step||progress.state!==work.command.state||progress.sequence!==work.sequence)
      throw Error('Exact preparation action not confirmed. Retry only this request.');
    setPending(null);setChoice(null);setConfirm(false);setMessage(managerView?'Help availability recorded. The adult must verify their own preparation.':'Your exact preparation status recorded. Duty confirmation and qualification remain separate.');await load(read);
  });
 }
 const selectedBatch=desk?.steps.filter(row=>batchChoices[row.step]&&batchChoices[row.step]!==row.current?.state)??[];
 function saveBatch(){
  const work=batchPending??(batchMode&&confirm&&selectedBatch.length>=2?{command:{coverageVersion,serviceVersion,briefId,batchId:crypto.randomUUID(),confirmed:true as const,
    steps:selectedBatch.map(row=>({step:row.step,previousId:row.current?.id??null,requestId:crypto.randomUUID(),state:batchChoices[row.step]!}))},
    sequences:selectedBatch.map(row=>(row.current?.sequence??0)+1)}:null);
  if(!work)return;setBatchPending(work);void run(async read=>{
    const result=await read<{batchId:string;progresses:PrepProgress[]}>('',work.command);
    if(result.batchId!==work.command.batchId||!Array.isArray(result.progresses)||result.progresses.length!==work.command.steps.length||
      result.progresses.some((progress,index)=>{const expected=work.command.steps[index];return !progress?.id||progress.requestId!==expected.requestId||
        progress.previousId!==expected.previousId||progress.step!==expected.step||progress.state!==expected.state||progress.sequence!==work.sequences[index];}))
      throw Error('Exact preparation group not confirmed. Retry only these selected instructions.');
    setBatchPending(null);setBatchMode(false);setBatchChoices({});setConfirm(false);setMessage(managerView?'Reviewed help availability recorded together; the adult still verifies each instruction.':'Selected preparation instructions recorded together. Duty confirmation remains separate.');await load(read);
  });
 }
 return <details style={{minWidth:0,overflowWrap:'anywhere'}}><summary>{managerView?'Review volunteer preparation and help needs':'Prepare for my assigned role'}</summary><section aria-label="Exact role preparation">
  <p>{managerView?'See the assigned adult’s current preparation and mark only verified help availability.':'Privately review each published instruction, record whether you are prepared, or ask for coordinator help. This is not actual check-in, equipment operation, duty completion or certification.'}</p>
  <button type="button" disabled={disabled||busy||!!pending||!!batchPending||batchMode} onClick={()=>void run(load)}>Load exact role preparation</button>
  {desk&&!pending&&!batchPending&&!choice&&!batchMode&&desk.steps.filter(row=>!managerView||desk.mayAssist&&row.current?.state==='needs-help').length>=2&&
    <button type="button" disabled={disabled||busy} onClick={()=>{setBatchMode(true);setBatchChoices({});setConfirm(false);}}>Review several preparation instructions</button>}
  {desk?.steps.map(row=><article key={row.step} style={{marginBlock:10}}><strong>{stepLabels[row.step]}</strong><p>{row.current?prepNames[row.current.state]:'Not reviewed yet'}</p>
   {batchMode&&!batchPending&&(!managerView||desk.mayAssist&&row.current?.state==='needs-help')&&<label>Reviewed status for {stepLabels[row.step]} <select style={{width:'100%',minHeight:44}} disabled={disabled||busy} value={batchChoices[row.step]??''} onChange={e=>{const value=e.target.value;setBatchChoices(previous=>({...previous,[row.step]:value||undefined} as Partial<Record<Step,PrepState>>));setConfirm(false);}}><option value="">Leave unchanged</option>{(managerView?(['assistance-ready'] as const):(['ready','needs-help','not-ready'] as const)).filter(state=>state!==row.current?.state).map(state=><option key={state} value={state}>{prepNames[state]}</option>)}</select></label>}
   {!pending&&!choice&&!batchMode&&!batchPending&&(managerView?(desk.mayAssist&&row.current?.state==='needs-help'?<button type="button" disabled={disabled||busy} onClick={()=>select(row.step,'assistance-ready')}>Confirm help available for {stepLabels[row.step]}</button>:null):
    (['ready','needs-help','not-ready'] as const).filter(state=>state!==row.current?.state).map(state=><button key={state} type="button" disabled={disabled||busy} onClick={()=>select(row.step,state)}>{prepNames[state]}: {stepLabels[row.step]}</button>))}
  </article>)}
  {choice&&!pending&&<section aria-label="Review exact preparation step"><p>{stepLabels[choice.step]}: {prepNames[choice.state]}. {managerView?'Confirm actual available help, not that the volunteer has completed the instruction.':'Record your own honest preparation status for this instruction only.'}</p>
   <label><input type="checkbox" checked={confirm} disabled={disabled||busy} onChange={e=>setConfirm(e.target.checked)}/> I reviewed this exact instruction and status.</label>
   <button type="button" disabled={disabled||busy||!confirm} onClick={save}>Record exact preparation step</button><button type="button" disabled={busy} onClick={()=>setChoice(null)}>Cancel preparation review</button></section>}
  {pending&&<><button type="button" disabled={disabled||busy} onClick={save}>Retry exact preparation action</button><button type="button" disabled={busy} onClick={()=>{setPending(null);setChoice(null);setDesk(null);setConfirm(false);}}>Close uncertain review and reload</button></>}
  {batchMode&&!batchPending&&<section aria-label="Review selected preparation instructions"><p>Only independently selected changed instructions will be recorded. Unselected instructions retain their status.</p>
   <ul>{selectedBatch.map(row=><li key={row.step}>{stepLabels[row.step]}: {prepNames[batchChoices[row.step]!]}</li>)}</ul>
   <label><input type="checkbox" disabled={disabled||busy||selectedBatch.length<2} checked={confirm} onChange={e=>setConfirm(e.target.checked)}/> I reviewed each selected instruction and its recorded status individually.</label>
   <button type="button" disabled={disabled||busy||!confirm||selectedBatch.length<2} onClick={saveBatch}>Record selected preparation instructions</button>
   <button type="button" disabled={busy} onClick={()=>{setBatchMode(false);setBatchChoices({});setConfirm(false);}}>Cancel selected preparation review</button></section>}
  {batchPending&&<><button type="button" disabled={disabled||busy} onClick={saveBatch}>Retry exact selected preparation instructions</button><button type="button" disabled={busy} onClick={()=>{setBatchPending(null);setBatchMode(false);setBatchChoices({});setDesk(null);setConfirm(false);}}>Close uncertain group and reload</button></>}
  {message&&<p role="status">{message}</p>}
 </section></details>;
}
