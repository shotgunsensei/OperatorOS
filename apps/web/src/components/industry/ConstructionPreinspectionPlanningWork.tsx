'use client';
import {useEffect,useRef,useState} from 'react';
import {ConstructionPreinspectionPreparationWork} from './ConstructionPreinspectionPreparationWork';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Work={projectId:string;projectTitle:string;inspectionId:string;title:string;scheduledDate:string;inspectionVersion:number;permitId:string;permitVersion:number;previousPlanId:string|null};
type Template={id:string;version:number;title:string;trade:string;sha256:string;requirements:{label:string;category:string}[]};
type Selection={projectId:string;inspectionId:string;command:{requestId:string;templateId:string;templateVersion:number;templateSha256:string;expectedInspectionVersion:number;expectedPermitVersion:number;previousPlanId:string|null}};
const path='/api/modules/permit-warranty/preinspection-planning-work',stack={display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
export function ConstructionPreinspectionPlanningWork({tenantId,canWrite,openJob}:{tenantId:string;canWrite:boolean;openJob:(job:string,inspection:string,permit:string)=>void}){
 const [rows,setRows]=useState<Work[]>(),[templates,setTemplates]=useState<Template[]>([]),[choices,setChoices]=useState<Record<string,string>>({}),[pending,setPending]=useState<Selection[]>(),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[truncated,setTruncated]=useState(false),[withheld,setWithheld]=useState(0);
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[tenantId]);
 async function request(signal:AbortSignal,body?:object){
  if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Reopen the current organization.');
  const response=await fetch(path,{signal,credentials:'same-origin',cache:'no-store',redirect:'error',method:body?'POST':'GET',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  const data=await response.json();if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('The selected organization changed.');
  if(!response.headers.get('cache-control')?.includes('no-store'))throw Error('Exact private response not verified.');
  if(!response.ok){if([400,401,403,404,409].includes(response.status)){setPending(undefined);setRows(undefined);setChoices({});setConfirmed(false);throw Error(data.error??'The native planning work changed. Refresh first.');}throw Error('Original native group unconfirmed. Recover only the original exact selections.');}
  return data;
 }
 async function run(action:(signal:AbortSignal)=>Promise<void>){
  if(active.current)return;const c=new AbortController();active.current=c;setBusy(true);setError('');setNotice('');
  try{await action(c.signal);}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Current planning work could not be verified.');}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 function refresh(){setRows(undefined);setChoices({});setConfirmed(false);void run(async signal=>{
  const data=await request(signal);
  if(!Array.isArray(data.work)||data.work.length>200||!Array.isArray(data.templates)||data.templates.length>200||typeof data.truncated!=='boolean'||!Number.isSafeInteger(data.withheld)||
   data.work.some((r:Work)=>!r.inspectionId||!r.projectId||!r.permitId||!Number.isSafeInteger(r.inspectionVersion)||!Number.isSafeInteger(r.permitVersion))||
   data.templates.some((t:Template)=>!t.id||!Number.isSafeInteger(t.version)||!/^[a-f0-9]{64}$/.test(t.sha256)||!Array.isArray(t.requirements)||t.requirements.length<1||t.requirements.length>12))throw Error('Current scheduled planning records not verified.');
  setRows(data.work);setTemplates(data.templates);setTruncated(data.truncated);setWithheld(data.withheld);
 });}
 const chosen=(rows??[]).flatMap(r=>{const t=templates.find(t=>t.id+':'+t.version===choices[r.inspectionId]);return t?[{r,t}]:[];});
 function prepare(){if(!canWrite||!confirmed||chosen.length<1||chosen.length>12||pending)return;setPending(chosen.map(({r,t})=>({projectId:r.projectId,inspectionId:r.inspectionId,command:{requestId:crypto.randomUUID(),templateId:t.id,templateVersion:t.version,templateSha256:t.sha256,expectedInspectionVersion:r.inspectionVersion,expectedPermitVersion:r.permitVersion,previousPlanId:r.previousPlanId}})));}
 function apply(){if(!pending||!canWrite)return;const original=pending;void run(async signal=>{
  const result=await request(signal,{selections:original,confirmedInternalOnly:true});
  if(!Array.isArray(result.plans)||result.plans.length!==original.length||new Set(result.plans.map((p:{id:string})=>p.id)).size!==original.length||original.some((r,i)=>{const p=result.plans[i],c=r.command;return !p?.id||p.requestId!==c.requestId||p.facts?.inspectionId!==r.inspectionId||p.facts.projectId!==r.projectId||p.facts.template?.id!==c.templateId||p.facts.template?.version!==c.templateVersion||p.facts.template?.sha256!==c.templateSha256||p.facts.head?.inspectionVersion!==c.expectedInspectionVersion||p.facts.head?.permitVersion!==c.expectedPermitVersion||p.facts.previousPlanId!==c.previousPlanId;}))throw Error('Original native plans unconfirmed. Recover only the same exact selections.');
  setPending(undefined);setRows(undefined);setChoices({});setConfirmed(false);setNotice('Confirmed '+result.plans.length+' native inspection plans. Evidence and independent review remain required; no authority result or booking was changed.');
 });}
 return <section aria-label="Scheduled inspection planning work" style={{...cardStyle,...stack,padding:space.md}}>
  <h3>Scheduled inspection planning work</h3>
  <ConstructionPreinspectionPreparationWork key={tenantId} tenantId={tenantId} canWrite={canWrite} openJob={openJob}/><p>Find scheduled inspections without a current readiness plan, choose exact trade checklist editions for one or more inspections and create their individual native plans together. Actual evidence and independent manager review are still separate.</p>
  <button type="button" style={buttonStyles.secondary} disabled={busy||!!pending} onClick={refresh}>Load inspections needing readiness plans</button>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}{rows&&<p>{rows.length} verified inspections need a plan.{truncated?' First 200 candidates checked.':''}{withheld?' '+withheld+' unverified withheld.':''}</p>}
  {rows?.length===0&&<p>No verified unplanned scheduled inspections.</p>}
  {rows&&rows.length>0&&templates.length===0&&<p>No existing checklist edition. Open any native inspection to create an actual trade template first.</p>}
  {rows?.map(r=><article key={r.inspectionId} style={{...stack,borderTop:'1px solid currentColor',paddingBlock:space.sm}}>
   <strong>{r.projectTitle} / {r.title}</strong><p>Scheduled {r.scheduledDate}. {r.previousPlanId?'Previous plan historical.':'No current plan.'}</p>
   <button type="button" style={buttonStyles.secondary} disabled={busy||!!pending} onClick={()=>{if(getActiveTenantId()===tenantId)openJob(r.projectId,r.inspectionId,r.permitId);}}>Open native inspection</button>
   {canWrite&&templates.length>0&&<label>Trade checklist for {r.title}<select style={{width:'100%',minHeight:44}} disabled={busy||!!pending} value={choices[r.inspectionId]??''} onChange={e=>{setChoices(old=>({...old,[r.inspectionId]:e.target.value}));setConfirmed(false);}}><option value="">Not selected</option>{templates.map(t=><option key={t.id+':'+t.version} value={t.id+':'+t.version}>{t.trade} / {t.title} v{t.version}</option>)}</select></label>}
   {chosen.find(x=>x.r.inspectionId===r.inspectionId)&&<ul>{chosen.find(x=>x.r.inspectionId===r.inspectionId)?.t.requirements.map((line,i)=><li key={i}>{line.label} - {line.category.replaceAll('_',' ')}</li>)}</ul>}
  </article>)}
  {chosen.length>0&&!pending&&<><label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed the actual scheduled inspection and exact checklist for every selection. These are internal plans only.</label><button type="button" style={buttonStyles.secondary} disabled={busy||!confirmed||chosen.length>12} onClick={prepare}>Review selected readiness plans</button></>}
  {pending&&<><strong>Confirm {pending.length} exact native readiness plans</strong>{pending.map(r=><p key={r.inspectionId}>{rows?.find(x=>x.inspectionId===r.inspectionId)?.title} / {templates.find(t=>t.id===r.command.templateId&&t.version===r.command.templateVersion)?.title}</p>)}<button style={buttonStyles.primary} type="button" disabled={busy} onClick={apply}>Create or recover exact readiness plans</button></>}
 </section>;
}
