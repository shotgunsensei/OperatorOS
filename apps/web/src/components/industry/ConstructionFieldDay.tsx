'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Kind='crew'|'punch'|'correction'|'scope';
export type FieldDayTask={kind:Kind;id:string;projectId:string;targetId:string;job:string;title:string;status:string;action:string;when:string|null;rank:number};
type WorkSource={kind:Kind;label:string;path:string;key:string;limit:number};
const sources:WorkSource[]=[
 {kind:'crew',label:'Crew appointments',path:'/my-crew-work',key:'assignments',limit:200},
 {kind:'punch',label:'Assigned punch repairs',path:'/punch-agenda',key:'rows',limit:200},
 {kind:'correction',label:'Inspection corrections',path:'/my-correction-work',key:'work',limit:100},
 {kind:'scope',label:'Subcontractor directions',path:'/my-subcontractor-work',key:'work',limit:100}
];
const base='/api/modules/permit-warranty',stack={display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
type SourceResult={source:WorkSource;rows:FieldDayTask[];truncated:boolean;unverified:number;failed:boolean};
type Packet=Record<string,unknown>;
const str=(r:Packet,key:string)=>typeof r[key]==='string'?String(r[key]):'';
const verifiedDate=(v:string)=>v&&Number.isFinite(Date.parse(v))?v:null;
const object=(r:unknown):r is Packet=>!!r&&typeof r==='object'&&!Array.isArray(r);
function task(source:WorkSource,r:Packet):FieldDayTask|null{
 const id=str(r,'id'),projectId=str(r,'projectId'),status=str(r,'status');
 if(!id||!projectId||!status||!Number.isSafeInteger(r.version))throw Error('Malformed current assignment');
 const row={kind:source.kind,id,projectId,targetId:id,job:str(r,'projectTitle')||str(r,'jobTitle'),title:str(r,'title'),status,action:'',when:null as string|null,rank:2};
 if(source.kind==='crew'){
  row.title=str(r,'milestoneTitle');row.targetId=str(r,'milestoneId');row.when=verifiedDate(str(r,'startsAt'));
  if(!row.targetId)throw Error('Missing native milestone');
  if(status==='field_blocked'){row.action='Check recorded blocker and manager follow-up';row.rank=1;}
  else if(r.canAcknowledge===true){row.action='Acknowledge scheduled visit';row.rank=0;}
  else if(r.canOpenHandoff===true){row.action='Report actual work or check completion handoff';row.rank=0;}
  else if(r.canReportBlocker===true){row.action='Open visit or report a blocker';row.rank=0;}
  else if(r.dependencyBlocked===true){row.action='Check prerequisite before starting';row.rank=1;}
  else {row.action='Check current visit';}
 }else if(source.kind==='punch'){
  // Existing manager-visible punch agenda can contain other workers. Never import them into the personal day.
  if(r.canSubmit!==true||!['open','rework'].includes(status))return null;
  row.action=status==='rework'?'Record corrected after-work proof':'Record actual after-work proof';row.rank=0;
 }else if(source.kind==='correction'){
  row.title=str(r,'findings');row.when=verifiedDate(str(r,'due'));
  if(status==='assigned'){row.action=Array.isArray(r.proof)&&r.proof.length>0?'Submit actual repair reference':'Record fresh repair evidence';row.rank=0;}
  else if(status==='submitted'){row.action='Check independent review';row.rank=2;}
  else return null;
 }else{
  row.when=verifiedDate(str(r,'due'));
  if(r.canRespond===true&&status==='issued'){row.action='Respond to the exact scope edition';row.rank=0;}
  else if(status==='acknowledged'){row.action='Check or report actual assigned scope completion';row.rank=1;}
  else if(status==='clarification_requested'){row.action='Check manager clarification';row.rank=2;}
  else if(status==='unable_to_accept'){row.action='Check returned direction status';row.rank=2;}
  else return null;
 }
 if(!row.job||!row.title)throw Error('Missing current job title');
 return row;
}
function displayDate(v:string|null){if(!v)return 'No verified date supplied';return /^\d{4}-\d{2}-\d{2}$/.test(v)?v:new Date(v).toLocaleString(undefined,{dateStyle:'short',timeStyle:'short'});}
export function ConstructionFieldDay({tenantId,open}:{tenantId:string;open:(task:FieldDayTask)=>void}){
 const [result,setResult]=useState<SourceResult[]>(),[busy,setBusy]=useState(false),[filter,setFilter]=useState('all');
 const controller=useRef<AbortController|null>(null);
 useEffect(()=>()=>controller.current?.abort(),[tenantId]);
 async function refresh(){
  if(controller.current||getActiveTenantId()!==tenantId)return;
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
 return <section aria-label="My field day" style={{...cardStyle,...stack,padding:space.md}}>
  <h3>My field day</h3><p>Work from your current assigned visits, repairs and issued scope. Dates are recorded by each native workflow; punch items have no verified date here. Open a task to make the actual update in its native controls.</p>
  <button type="button" style={buttonStyles.primary} disabled={busy} onClick={()=>void refresh()}>Load my field day</button>
  {busy&&<p role="status">Checking current personal assignments...</p>}
  {result&&<>
   <div style={stack}>{result.map(r=><p key={r.source.kind}><strong>{r.source.label}</strong>: {r.failed?'Unavailable - no assignment status inferred':r.rows.length+' current actionable or follow-up items'+(r.truncated?' (bounded results)':'')+(r.unverified?' / '+r.unverified+' unverified withheld':'')}</p>)}</div>
   {incomplete&&<p role="alert">This field day is incomplete. Refresh or open the original work desk before assuming nothing is due.</p>}
   <label>Field work type<select style={{width:'100%',minHeight:44}} value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">All current personal work</option>{sources.map(s=><option key={s.kind} value={s.kind}>{s.label}</option>)}</select></label>
   {rows.length===0&&<p>{incomplete?'No verified items shown for this view.':'No current actionable or follow-up items shown for this view.'}</p>}
   {rows.map(r=><article key={r.kind+':'+r.id} style={{...stack,borderTop:'1px solid currentColor',paddingBlock:space.sm}}>
    <strong>{r.job} / {r.title}</strong><span>{sources.find(s=>s.kind===r.kind)?.label} - {r.status.replaceAll('_',' ')}</span>
    <span>{displayDate(r.when)}</span><button type="button" style={r.rank===0?buttonStyles.primary:buttonStyles.secondary} onClick={()=>{if(getActiveTenantId()===tenantId)open(r);}}>{r.action}: {r.title}</button>
   </article>)}
  </>}
 </section>;
}
