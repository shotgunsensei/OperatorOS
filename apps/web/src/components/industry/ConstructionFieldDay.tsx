'use client';
import {useEffect,useRef,useState} from 'react';
import {ConstructionCrewCompletionHandoff} from './ConstructionCrewCompletionHandoff';
import {ConstructionWorkOrderCompletion} from './ConstructionWorkOrderCompletion';
import {ConstructionWarrantyAssignedService} from './ConstructionWarrantyAssignedService';
import {ConstructionMyCorrectionWork} from './ConstructionMyCorrectionWork';
import {ConstructionFieldPunch} from './ConstructionFieldPunch';
import {ConstructionPersonalCrewWork} from './ConstructionPersonalCrewWork';
import {ConstructionMyWorkOrders} from './ConstructionMyWorkOrders';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles} from '@/lib/design-tokens';
import {HardHat, CalendarDays, ClipboardList, Clock3} from 'lucide-react';
import workflow from './permit-warranty-workflow.module.css';
type Kind='crew'|'punch'|'correction'|'scope'|'warranty';
export type FieldDayTask={kind:Kind;id:string;projectId:string;targetId:string;job:string;title:string;status:string;action:string;when:string|null;rank:number;claimVersion?:number;claimStatus?:string;workNote?:string;version?:number;milestoneVersion?:number;editionSha256?:string;inlineCompletion?:boolean;inlineCrewVisit?:boolean;inlineScopeResponse?:boolean};
type WorkSource={kind:Kind;label:string;path:string;key:string;limit:number};
const sources:WorkSource[]=[
 {kind:'crew',label:'Crew appointments',path:'/my-crew-work',key:'assignments',limit:200},
 {kind:'punch',label:'Assigned punch repairs',path:'/punch-agenda',key:'rows',limit:200},
 {kind:'correction',label:'Inspection corrections',path:'/my-correction-work',key:'work',limit:100},
 {kind:'scope',label:'Subcontractor directions',path:'/my-subcontractor-work',key:'work',limit:100},
 {kind:'warranty',label:'Assigned warranty visits',path:'/my-warranty-service',key:'work',limit:100}
];
const base='/api/modules/permit-warranty';
type SourceResult={source:WorkSource;rows:FieldDayTask[];truncated:boolean;unverified:number;failed:boolean};
type Packet=Record<string,unknown>;
const str=(r:Packet,key:string)=>typeof r[key]==='string'?String(r[key]):'';
const verifiedDate=(v:string)=>v&&Number.isFinite(Date.parse(v))?v:null;
const object=(r:unknown):r is Packet=>!!r&&typeof r==='object'&&!Array.isArray(r);
function task(source:WorkSource,r:Packet):FieldDayTask|null{
 const id=str(r,source.kind==='warranty'?'visitId':'id'),projectId=str(r,'projectId'),status=str(r,'status');
 if(!id||!projectId||!status||!Number.isSafeInteger(source.kind==='warranty'?r.visitVersion:r.version))throw Error('Malformed current assignment');
 const row:FieldDayTask={kind:source.kind,id,projectId,targetId:id,job:str(r,'projectTitle')||str(r,'jobTitle'),title:str(r,'title'),status,action:'',when:null as string|null,rank:2};
 if(source.kind==='crew'){
  row.title=str(r,'milestoneTitle');row.targetId=str(r,'milestoneId');row.when=verifiedDate(str(r,'startsAt'));
  if(!row.targetId)throw Error('Missing native milestone');
  if(status==='field_blocked'){row.action='Check recorded blocker and manager follow-up';row.rank=1;}
  else if(r.canAcknowledge===true){row.action='Acknowledge scheduled visit';row.rank=0;}
  else if(r.canOpenHandoff===true){row.action='Report actual work or check completion handoff';row.rank=0;if(Number.isSafeInteger(r.milestoneVersion)&&Number(r.milestoneVersion)>0){row.inlineCompletion=true;row.version=Number(r.version);row.milestoneVersion=Number(r.milestoneVersion);}}
  else if(r.canReportBlocker===true){row.action='Open visit or report a blocker';row.rank=0;}
  else if(r.dependencyBlocked===true){row.action='Check prerequisite before starting';row.rank=1;}
  else {row.action='Check current visit';}
  if(!row.inlineCompletion&&(status==='field_blocked'||r.canAcknowledge===true||r.canReportBlocker===true||r.dependencyBlocked===true)&&Number.isSafeInteger(r.milestoneVersion)&&Number(r.milestoneVersion)>0){row.inlineCrewVisit=true;row.inlineCompletion=true;row.version=Number(r.version);row.milestoneVersion=Number(r.milestoneVersion);}
 }else if(source.kind==='punch'){
  // Existing manager-visible punch agenda can contain other workers. Never import them into the personal day.
  if(r.ownAssignment!==true&&r.canSubmit!==true)return null;
  if(r.openBlockerId&&['open','rework'].includes(status)){row.action='Check my reported work blocker';row.rank=1;row.inlineCompletion=true;row.version=Number(r.version);}
  else if(status==='ready'){row.action='Check independent punch review';row.rank=2;row.inlineCompletion=true;row.version=Number(r.version);}
  else if(r.canSubmit===true&&['open','rework'].includes(status)){row.action=status==='rework'?'Record corrected after-work proof':'Record actual after-work proof';row.rank=0;row.inlineCompletion=true;row.version=Number(r.version);}
  else return null;
 }else if(source.kind==='correction'){
  row.title=str(r,'findings');row.when=verifiedDate(str(r,'due'));
  if(status==='assigned'){row.action=Array.isArray(r.proof)&&r.proof.length>0?'Submit actual repair reference':'Record fresh repair evidence';row.rank=0;row.inlineCompletion=true;row.version=Number(r.version);}
  else if(status==='submitted'){row.action='Check independent review';row.rank=2;row.inlineCompletion=true;row.version=Number(r.version);}
  else return null;
 }else if(source.kind==='warranty'){
  row.targetId=str(r,'claimId');row.title=str(r,'claimTitle');row.when=verifiedDate(str(r,'startsAt'));
  if(!row.targetId||!row.when||!Number.isSafeInteger(r.claimVersion)||!['reported','scheduled'].includes(str(r,'claimStatus'))||
   !['assigned','arrived','proof_submitted','handed_back'].includes(status)||!(Date.parse(str(r,'startsAt'))<Date.parse(str(r,'endsAt'))))throw Error('Malformed exact warranty visit');
  row.claimVersion=Number(r.claimVersion);row.claimStatus=str(r,'claimStatus');row.workNote=str(r,'workNote');
  if(r.canSubmit===true){row.action='Record actual repair proof';row.rank=0;}
  else if(r.canReportMissedWindow===true){row.action='Review missed visit or actual arrival';row.rank=0;}
  else if(r.canAcknowledgeDispatch===true){row.action='Acknowledge actual warranty dispatch';row.rank=0;}
  else if(r.canArrive===true){row.action='Record actual arrival or handback';row.rank=0;}
  else if(r.canHandBack===true){row.action='Review planned visit or handback';row.rank=1;}
  else{row.action=status==='proof_submitted'?'Check independent warranty review':'Check manager follow-up';row.rank=2;}
 }else{
  row.when=verifiedDate(str(r,'due'));
  if(r.canRespond===true&&status==='issued'){row.action='Respond to the exact scope edition';row.rank=0;if(/^[a-f0-9]{64}$/.test(str(r,'editionSha256'))){row.inlineCompletion=true;row.inlineScopeResponse=true;row.version=Number(r.version);row.editionSha256=str(r,'editionSha256');}}
  else if(status==='acknowledged'){row.action='Check or report actual assigned scope completion';row.rank=1;if(/^[a-f0-9]{64}$/.test(str(r,'editionSha256'))){row.inlineCompletion=true;row.version=Number(r.version);row.editionSha256=str(r,'editionSha256');}}
  else if(status==='clarification_requested'){row.action='Check manager clarification';row.rank=2;}
  else if(status==='unable_to_accept'){row.action='Check returned direction status';row.rank=2;}
  else return null;
 }
 if(!row.job||!row.title)throw Error('Missing current job title');
 return row;
}
function displayDate(v:string|null){if(!v)return 'No verified date supplied';return /^\d{4}-\d{2}-\d{2}$/.test(v)?v:new Date(v).toLocaleString(undefined,{dateStyle:'short',timeStyle:'short'});}
export function ConstructionFieldDay({tenantId,open,canWrite=false,onWorkPending}:{tenantId:string;canWrite?:boolean;open:(task:FieldDayTask)=>void;onWorkPending?:(pending:boolean)=>void}){
 const [result,setResult]=useState<SourceResult[]>(),[busy,setBusy]=useState(false),[filter,setFilter]=useState('all'),[activeNative,setActiveNative]=useState<string>(),[nativePending,setNativePending]=useState(false);
 useEffect(()=>{onWorkPending?.(nativePending);},[nativePending,onWorkPending]);
 useEffect(()=>()=>onWorkPending?.(false),[onWorkPending]);
 const controller=useRef<AbortController|null>(null);
 useEffect(()=>()=>controller.current?.abort(),[tenantId]);
 async function refresh(){
  if(controller.current||activeNative||getActiveTenantId()!==tenantId)return;
  const c=new AbortController();controller.current=c;setBusy(true);setResult(undefined);
  try{
   const results=await Promise.all(sources.map(async source=>{
    try{
     const response=await fetch(base+source.path,{cache:'no-store',credentials:'same-origin',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenantId}});
     const packet:unknown=await response.json();
     if(!response.ok||!response.headers.get('cache-control')?.includes('no-store')||!object(packet)||typeof packet.truncated!=='boolean')throw Error('Unverified current source');
     const raw=packet[source.key];if(!Array.isArray(raw)||raw.length>source.limit)throw Error('Unverified source size');
     const rows=raw.flatMap(r=>{if(!object(r))throw Error('Invalid row');const t=task(source,r);return t?[t]:[];});
     const unverified=Number.isSafeInteger(packet.unverified)&&Number(packet.unverified)>=0?Number(packet.unverified):0;
     return {source,rows,truncated:packet.truncated,unverified,failed:false};
    }catch{return {source,rows:[],truncated:false,unverified:0,failed:true};}
   }));
   if(!c.signal.aborted&&getActiveTenantId()===tenantId)setResult(results);
  }finally{if(controller.current===c){controller.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 const rows=(result??[]).flatMap(r=>r.rows).filter(r=>filter==='all'||r.kind===filter).sort((a,b)=>a.rank-b.rank||((a.when??'9999').localeCompare(b.when??'9999'))||a.job.localeCompare(b.job)||a.id.localeCompare(b.id));
 const incomplete=result?.some(r=>r.failed||r.truncated||r.unverified>0);
 return <section aria-label="My field day" className={workflow.dayDesk}>
  <div className={workflow.groupHeader}><span className={workflow.groupIcon}><HardHat size={22} aria-hidden="true"/></span><div><span className={workflow.kicker}>Personal workday</span><h3>My field day</h3><p>Current assigned visits, repairs and issued scope. Open each task to update its original native record.</p></div></div>
  <button type="button" style={buttonStyles.primary} className={workflow.dayLoad} disabled={busy||!!activeNative} onClick={()=>void refresh()}><CalendarDays size={17} aria-hidden="true"/>Load my field day</button>
  <small>Dates come from the native workflows; punch items have no verified date here.</small>
  {activeNative&&<p>Finish or recheck the exact native work before closing it. Refresh your field day afterward.</p>}
  {busy&&<p role="status">Checking current personal assignments...</p>}
  {result&&<>
   <div className={workflow.daySourceCounts} aria-label="Current assignment source check">{result.map(r=><article key={r.source.kind} className={workflow.daySourceCard} data-unverified={r.failed||r.truncated||r.unverified>0}><strong>{r.failed?'—':r.rows.length}</strong><span>{r.source.label}</span><small>{r.failed?'Unavailable - no assignment status inferred':'Current actionable or follow-up items'+(r.truncated?' (bounded results)':'')+(r.unverified?' / '+r.unverified+' unverified withheld':'')}</small></article>)}</div>
   {incomplete&&<p role="alert">This field day is incomplete. Refresh or open the original work desk before assuming nothing is due.</p>}
   <label>Field work type<select style={{width:'100%',minHeight:44}} disabled={!!activeNative} value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">All current personal work</option>{sources.map(s=><option key={s.kind} value={s.kind}>{s.label}</option>)}</select></label>
   {rows.length===0&&<p>{incomplete?'No verified items shown for this view.':'No current actionable or follow-up items shown for this view.'}</p>}
   {rows.map(r=><article key={r.kind+':'+r.id} className={workflow.dayTask} data-rank={r.rank} data-active={activeNative===r.kind+':'+r.id}>
    <div className={workflow.taskHeader}><span className={workflow.taskBadge} data-rank={r.rank}><ClipboardList size={13} aria-hidden="true"/>{r.rank===0?'Action available':r.rank===1?'Check follow-up':'Review status'}</span><small>{sources.find(s=>s.kind===r.kind)?.label}</small></div>
    <strong>{r.job} / {r.title}</strong><span>Recorded status: {r.status.replaceAll('_',' ')}</span>
    <span className={workflow.taskDate}><Clock3 size={15} aria-hidden="true"/>{displayDate(r.when)}</span>
    {r.kind==='warranty'&&r.workNote&&<p>{r.workNote}</p>}
    {r.kind==='warranty'?<>
      <button type="button" style={r.rank===0?buttonStyles.primary:buttonStyles.secondary} disabled={nativePending||!!activeNative&&activeNative!==r.kind+':'+r.id}
       aria-expanded={activeNative===r.kind+':'+r.id} onClick={()=>{if(getActiveTenantId()===tenantId)setActiveNative(old=>old===r.kind+':'+r.id?undefined:r.kind+':'+r.id);}}>{activeNative===r.kind+':'+r.id?'Close exact warranty visit':r.action+': '+r.title}</button>
      {activeNative===r.kind+':'+r.id&&<ConstructionWarrantyAssignedService key={r.id} tenantId={tenantId} projectId={r.projectId} claimId={r.targetId} claimVersion={r.claimVersion} claimStatus={r.claimStatus} canManage={false} canWrite={canWrite} focusVisitId={r.id} onWorkPending={setNativePending}/>}
      <button type="button" style={buttonStyles.secondary} disabled={!!activeNative} onClick={()=>{if(getActiveTenantId()===tenantId)open(r);}}>Open original warranty callback: {r.title}</button>
    </>:r.inlineCompletion&&r.version!==undefined?<>
      <button type="button" style={buttonStyles.primary} disabled={nativePending||!!activeNative&&activeNative!==r.kind+':'+r.id} aria-expanded={activeNative===r.kind+':'+r.id} onClick={()=>{if(getActiveTenantId()===tenantId)setActiveNative(old=>old===r.kind+':'+r.id?undefined:r.kind+':'+r.id);}}>{activeNative===r.kind+':'+r.id?'Close exact completion work':r.action+': '+r.title}</button>
      {activeNative===r.kind+':'+r.id&&r.kind==='crew'&&!r.inlineCrewVisit&&r.milestoneVersion!==undefined&&<ConstructionCrewCompletionHandoff tenantId={tenantId} path={base+'/projects/'+encodeURIComponent(r.projectId)+'/crew-dispatch/'+encodeURIComponent(r.id)+'/completion-handoff'} appointmentId={r.id} appointmentVersion={r.version} milestoneVersion={r.milestoneVersion} milestoneId={r.targetId} disabled={!canWrite} onWorkPending={setNativePending}/>}
      {activeNative===r.kind+':'+r.id&&r.kind==='crew'&&r.inlineCrewVisit&&r.milestoneVersion!==undefined&&<ConstructionPersonalCrewWork key={r.id} tenantId={tenantId} canWrite={canWrite} focus={{id:r.id,projectId:r.projectId,milestoneId:r.targetId,version:r.version,milestoneVersion:r.milestoneVersion}} openJob={()=>{if(getActiveTenantId()===tenantId)open(r);}} onWorkPending={setNativePending}/>}
      {activeNative===r.kind+':'+r.id&&r.kind==='scope'&&!r.inlineScopeResponse&&r.editionSha256&&<ConstructionWorkOrderCompletion tenantId={tenantId} projectId={r.projectId} orderId={r.id} orderVersion={r.version} editionSha256={r.editionSha256} canWrite={canWrite} onWorkPending={setNativePending}/>}
      {activeNative===r.kind+':'+r.id&&r.kind==='scope'&&r.inlineScopeResponse&&r.editionSha256&&<ConstructionMyWorkOrders key={r.id} tenantId={tenantId} canWrite={canWrite} focus={{id:r.id,projectId:r.projectId,version:r.version,editionSha256:r.editionSha256}} openJob={()=>{if(getActiveTenantId()===tenantId)open(r);}} onWorkPending={setNativePending}/>}
      {activeNative===r.kind+':'+r.id&&r.kind==='correction'&&<ConstructionMyCorrectionWork key={r.id} tenantId={tenantId} canWrite={canWrite} focus={{id:r.id,projectId:r.projectId,version:r.version}} openJob={()=>{if(getActiveTenantId()===tenantId)open(r);}} onWorkPending={setNativePending}/>}
      {activeNative===r.kind+':'+r.id&&r.kind==='punch'&&<ConstructionFieldPunch key={r.id} tenantId={tenantId} canWrite={canWrite} focus={{id:r.id,projectId:r.projectId,version:r.version}} openOriginal={()=>{if(getActiveTenantId()===tenantId)open(r);}} onWorkPending={setNativePending}/>}
      <button type="button" style={buttonStyles.secondary} disabled={!!activeNative} onClick={()=>{if(getActiveTenantId()===tenantId)open(r);}}>Open original work: {r.title}</button>
    </>:<button type="button" style={r.rank===0?buttonStyles.primary:buttonStyles.secondary} disabled={!!activeNative} onClick={()=>{if(getActiveTenantId()===tenantId)open(r);}}>{r.action}: {r.title}</button>}
   </article>)}
  </>}
 </section>;
}
