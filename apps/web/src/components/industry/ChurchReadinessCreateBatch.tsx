'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';

type Line={due:string;title:string;owner:string;detail:string};
type Basis={tenantId:string;serviceId:string;serviceVersion:number;sheetSha256:string;blockerCount:number;canAdd:boolean;serviceDate:string};
type Command={requestId:string;serviceVersion:number;sheetSha256:string;confirmed:true;lines:Line[]};
type Receipt={id:string;requestId:string;tenantId:string;serviceId:string;serviceVersion:number;sheetSha256:string;recordedAt:string;lines:(Line&{id:string;version:1;status:'open'})[]};
const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
const hash=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const validLine=(v:Line)=>typeof v.due==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(v.due)&&Number.isFinite(Date.parse(v.due+'T00:00:00Z'))&&new Date(v.due+'T00:00:00Z').toISOString().slice(0,10)===v.due&&
 typeof v.title==='string'&&v.title.trim().length>=2&&v.title.length<=160&&typeof v.owner==='string'&&!!v.owner.trim()&&v.owner.length<=90&&typeof v.detail==='string'&&!!v.detail.trim()&&v.detail.length<=450;
const signature=(v:Line)=>v.owner.toLowerCase()+'\0'+v.title.toLowerCase();
const same=(a:Line,b:Line)=>a.due===b.due&&a.title===b.title&&a.owner===b.owner&&a.detail===b.detail;
function validateLines(lines:Line[]){
 if(lines.length<2||lines.length>12||lines.some(v=>!validLine(v))||new Set(lines.map(signature)).size!==lines.length)throw Error('Check 2-12 complete due dates, titles, responsible teams, operational details and duplicate team/title.');
 return lines;
}
function parse(text:string){
 const rows=text.trim().split(/\r?\n/).filter(r=>r.trim()).map(r=>r.split('|').map(v=>v.trim()));
 if(rows.length<2||rows.length>12||rows.some(r=>r.length!==4))throw Error('Enter 2–12 complete lines. Use one pipe | between each of four fields.');
 const lines=rows.map(([due,title,owner,detail])=>({due,title,owner,detail}));
 if(lines.some(v=>!validLine(v))||new Set(lines.map(signature)).size!==lines.length)throw Error('Check YYYY-MM-DD due date, complete title/team/detail, field length and duplicate team/title.');
 return lines;
}
const stack={display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const touch={...buttonStyles.secondary,minHeight:44,maxWidth:'100%',whiteSpace:'normal' as const};
export default function ChurchReadinessCreateBatch({service,records=[],disabled,onSaved}:{service:IndustryRecord;records?:IndustryRecord[];disabled:boolean;onSaved:()=>void}){
 const {user,captureIdentity}=useAuth(),tenant=service.tenantId,path='/api/modules/church-ops/industry-operations/readiness-batch/'+encodeURIComponent(service.id);
 const scope=JSON.stringify([tenant,service.id,service.version,user?.id]),latest=useRef(scope);latest.current=scope;
 const running=useRef<AbortController|null>(null);
 const [text,setText]=useState(''),[review,setReview]=useState<{basis:Basis;lines:Line[]}|null>(null),[checked,setChecked]=useState(false),[busy,setBusy]=useState(false);
 const [guided,setGuided]=useState<Line[]|null>(null),[sourceId,setSourceId]=useState(''),[selectedSource,setSelectedSource]=useState<string[]>([]);
 const [pending,setPending]=useState<Command|null>(null),[receipt,setReceipt]=useState<Receipt|null>(null),[requestId,setRequestId]=useState(''),[message,setMessage]=useState('');
 useEffect(()=>{setText('');setGuided(null);setSourceId('');setSelectedSource([]);setReview(null);setChecked(false);setPending(null);setReceipt(null);setRequestId('');setMessage('');setBusy(false);
  return()=>{running.current?.abort();running.current=null;};},[scope]);
 async function guarded(work:(signal:AbortSignal,current:()=>boolean)=>Promise<void>){
  if(!user||disabled||running.current||!navigator.onLine||getActiveTenantId()!==tenant)return;
  const controller=new AbortController(),identity=captureIdentity(user),current=()=>identity()&&latest.current===scope&&!controller.signal.aborted&&getActiveTenantId()===tenant;
  running.current=controller;setBusy(true);setMessage('');
  try{await work(controller.signal,current);}catch(e){if(current())setMessage(e instanceof Error?e.message:'The exact result could not be verified.');}
  finally{if(running.current===controller){running.current=null;setBusy(false);}}
 }
 async function api(signal:AbortSignal,suffix='',body?:Command){
  const response=await fetch(path+suffix,{method:body?'POST':'GET',credentials:'same-origin',redirect:'error',cache:'no-store',signal,headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  if(!response.ok||!response.headers.get('cache-control')?.includes('no-store'))throw Error('The exact result could not be verified. Check the original receipt before another write.');
  return response.json();
 }
 const blank=():Line=>({due:String(service.data.date??''),title:'',owner:'',detail:''});
 const exactDate=(value:unknown)=>typeof value==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
 const sources=service.data.recurringCampusId&&service.data.recurringSeriesId&&exactDate(service.data.date)?records.filter(r=>r.tenantId===tenant&&r.kind==='service'&&r.status==='completed'&&r.id!==service.id&&
   r.data.recurringCampusId===service.data.recurringCampusId&&r.data.recurringSeriesId===service.data.recurringSeriesId&&exactDate(r.data.date)&&String(r.data.date)<String(service.data.date)).sort((a,b)=>String(b.data.date).localeCompare(String(a.data.date))):[];
 const source=sources.find(r=>r.id===sourceId);
 const currentNames=new Set(records.filter(r=>r.tenantId===tenant&&r.kind==='service_blocker'&&r.data.serviceId===service.id).map(r=>signature({title:r.title,owner:String(r.data.owner??''),due:'',detail:''})));
 const sourceRows=source?records.filter(r=>r.tenantId===tenant&&r.kind==='service_blocker'&&r.data.serviceId===source.id&&['open','resolved','exception'].includes(r.status)&&exactDate(r.data.due)).flatMap(r=>{
   const offset=(Date.parse(String(source.data.date)+'T00:00:00Z')-Date.parse(String(r.data.due)+'T00:00:00Z'))/86400000;
   if(!Number.isInteger(offset)||offset<0||offset>30)return [];
   const due=new Date(Date.parse(String(service.data.date)+'T00:00:00Z')-offset*86400000).toISOString().slice(0,10),owner=String(r.data.owner??'').trim(),title=r.title.trim();
   if(!owner||owner.length>90||title.length<2||title.length>160||!exactDate(due))return [];
   return [{id:r.id,version:r.version,due,title,owner,detail:'',alreadyExists:currentNames.has(signature({due,title,owner,detail:''}))}];
 }):[];
 const selected=sourceRows.filter(r=>selectedSource.includes(r.id+':'+r.version)&&!r.alreadyExists);
 function clearReview(){setReview(null);setChecked(false);setReceipt(null);setMessage('');}
 function loadTemplate(){if(!source||selected.length<2||selected.length>12||selected.length!==selectedSource.length||getActiveTenantId()!==tenant)return;
   setGuided(selected.map(({due,title,owner,detail})=>({due,title,owner,detail})));clearReview();setMessage('Prior task titles, team labels and relative due dates are drafted. Enter a fresh operational detail for each. No old decisions or details were copied.');}
 function editRow(i:number,key:keyof Line,value:string){setGuided(prev=>prev?.map((r,n)=>n===i?{...r,[key]:value}:r)??null);clearReview();}
 async function preview(){
  let lines:Line[];try{lines=guided?validateLines(guided.map(r=>({due:r.due,title:r.title.trim(),owner:r.owner.trim(),detail:r.detail.trim()}))):parse(text);}catch(e){setMessage((e as Error).message);return;}
  setReview(null);setChecked(false);
  await guarded(async(signal,current)=>{const v=await api(signal) as Basis;if(!current())return;
   if(v.tenantId!==tenant||v.serviceId!==service.id||v.serviceVersion!==service.version||!hash(v.sheetSha256)||!Number.isInteger(v.blockerCount)||v.blockerCount<0||v.blockerCount+lines.length>1000||v.canAdd!==true||v.serviceDate!==service.data.date||lines.some(l=>l.due>v.serviceDate))throw Error('Review the exact planned readiness list and deadlines no later than the service date.');
   setReview({basis:v,lines});});
 }
 function verify(v:Receipt,key:string,original?:Command){
  return id(v?.id)&&v.tenantId===tenant&&v.serviceId===service.id&&v.requestId===key&&Number.isInteger(v.serviceVersion)&&hash(v.sheetSha256)&&
   typeof v.recordedAt==='string'&&!Number.isNaN(Date.parse(v.recordedAt))&&Array.isArray(v.lines)&&v.lines.length>=2&&v.lines.length<=12&&
   new Set(v.lines.map(l=>l.id)).size===v.lines.length&&v.lines.every(l=>id(l.id)&&l.status==='open'&&l.version===1&&validLine(l))&&
   (!original||(v.serviceVersion===original.serviceVersion&&v.sheetSha256===original.sheetSha256&&v.lines.length===original.lines.length&&v.lines.every((l,i)=>same(l,original.lines[i]))));
 }
 function accepted(v:Receipt,recent:boolean){setReceipt(v);setPending(null);setReview(null);setChecked(false);setText('');setGuided(null);setSelectedSource([]);setRequestId(v.requestId);setMessage('Original batch saved. These are recorded open blockers, not proof of current completion.');if(recent)onSaved();}
 async function commit(){
  if(!review||!checked||pending)return;
  const c:Command={requestId:crypto.randomUUID(),serviceVersion:review.basis.serviceVersion,sheetSha256:review.basis.sheetSha256,confirmed:true,lines:review.lines};
  await guarded(async(signal,current)=>{
   setPending(c);setRequestId(c.requestId);
   try{const v=await api(signal,'',c) as Receipt;if(!current())return;if(!verify(v,c.requestId,c))throw Error();
    accepted(v,true);
   }catch{if(current())setMessage('Save not confirmed. Check this exact receipt; do not resubmit the batch.');}
  });
 }
 async function recover(){
  const key=pending?.requestId??requestId.trim();if(!id(key)){setMessage('Enter the original request ID.');return;}
  await guarded(async(signal,current)=>{const v=await api(signal,'/receipts/'+encodeURIComponent(key)) as Receipt;if(!current())return;
   if(!verify(v,key,pending??undefined))throw Error('The saved receipt does not match the exact request.');
   accepted(v,!!pending);});
 }
 return <section aria-label="Bulk readiness-list entry" style={{...cardStyle,...stack,padding:space.md,marginBlock:space.sm}}>
  <strong>Quick entry: add a full set of blockers</strong>
  <small>Type or paste 2–12 lines. Format: due date YYYY-MM-DD | blocker title | responsible team | operational detail. No private notes. This creates open blockers, not assigned accounts or sign-offs.</small>
  {message&&<p role="status">{message}</p>}
  {!pending&&service.status==='planned'&&<>
   <div style={{display:'flex',gap:8,flexWrap:'wrap'}}><button type="button" style={touch} disabled={busy||disabled||!!guided} onClick={()=>{setGuided([blank(),blank()]);clearReview();}}>Use guided readiness rows</button><button type="button" style={touch} disabled={busy||disabled||!guided} onClick={()=>{setGuided(null);clearReview();}}>Use pasted readiness lines</button></div>
   {sources.length>0&&<details><summary>Prepare readiness from an earlier service</summary><p>Reuse selected titles, team labels and up to 30-day relative deadlines from an earlier completed service in this campus series. You must enter new operational details. Nothing is copied into saved records yet.</p>
    <label>Earlier completed service<select style={{width:'100%',minHeight:44}} value={sourceId} disabled={busy||disabled} onChange={e=>{setSourceId(e.target.value);setSelectedSource([]);}}><option value="">Choose earlier service</option>{sources.map(r=><option key={r.id} value={r.id}>{String(r.data.date)} - {r.title}</option>)}</select></label>
    {sourceRows.map(r=>{const key=r.id+':'+r.version;return <label key={key} style={{display:'block',minHeight:44}}><input type="checkbox" checked={selectedSource.includes(key)} disabled={busy||disabled||r.alreadyExists||selectedSource.length>=12&&!selectedSource.includes(key)} onChange={e=>setSelectedSource(prev=>e.target.checked?[...prev,key]:prev.filter(x=>x!==key))}/>{r.title} / {r.owner} / due {r.due}{r.alreadyExists?' - already on target list':''}</label>;})}
    <button type="button" style={touch} disabled={busy||disabled||selected.length<2||selected.length!==selectedSource.length} onClick={loadTemplate}>Draft selected recurring readiness tasks</button></details>}
   {guided?<div style={stack} aria-label="Guided readiness rows">{guided.map((r,i)=><fieldset key={i} style={{display:'grid',gap:8,minWidth:0}}><legend>Task {i+1}</legend><label>Due date<input type="date" value={r.due} max={String(service.data.date??'')} disabled={busy||disabled} onChange={e=>editRow(i,'due',e.target.value)}/></label><label>Blocker title<input maxLength={160} value={r.title} disabled={busy||disabled} onChange={e=>editRow(i,'title',e.target.value)}/></label><label>Responsible team<input maxLength={90} value={r.owner} disabled={busy||disabled} onChange={e=>editRow(i,'owner',e.target.value)}/></label><label>Fresh operational detail<textarea maxLength={450} value={r.detail} disabled={busy||disabled} onChange={e=>editRow(i,'detail',e.target.value)}/></label><button type="button" style={touch} disabled={busy||disabled||guided.length<=2} onClick={()=>{setGuided(prev=>prev?.filter((_,n)=>n!==i)??null);clearReview();}}>Remove task {i+1}</button></fieldset>)}<button type="button" style={touch} disabled={busy||disabled||guided.length>=12} onClick={()=>{setGuided(prev=>[...(prev??[]),{...blank(),owner:prev?.at(-1)?.owner??''}]);clearReview();}}>Add another readiness task</button></div>:<label>Readiness-list lines<textarea style={{width:'100%',minHeight:110,boxSizing:'border-box'}} maxLength={10000}
   value={text} onChange={e=>{setText(e.target.value);setReview(null);setChecked(false);setReceipt(null);}} placeholder={'2027-01-02 | Audio power | Sound team | Verify power at mixer\n2027-01-02 | Room setup | Hosts | Prepare seating'} disabled={busy||disabled}/></label>}
   <button type="button" style={touch} disabled={(!guided&&!text.trim())||busy||disabled} onClick={()=>void preview()}>Review current readiness list</button></>}
  {review&&!pending&&<div style={stack}><strong>Review {review.lines.length} new blockers beside {review.basis.blockerCount} existing blockers</strong>
   <ol style={{paddingInlineStart:space.lg}}>{review.lines.map(l=><li key={signature(l)}><b>{l.due} · {l.title}</b><p>{l.owner} · {l.detail}</p></li>)}</ol>
   <label><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/> I reviewed this exact service and every open readiness blocker.</label>
   <button type="button" style={touch} disabled={!checked||busy||disabled} onClick={()=>void commit()}>Create all reviewed readiness blockers</button></div>}
  <details open={!!pending||undefined}><summary>Find original batch receipt</summary><div style={stack}>
   <label>Request ID<input style={{width:'100%',boxSizing:'border-box'}} value={pending?.requestId??requestId} onChange={e=>setRequestId(e.target.value)} disabled={!!pending||busy}/></label>
   <button type="button" style={touch} disabled={busy||disabled} onClick={()=>void recover()}>Check saved receipt only</button>
   {pending&&<small>Keep this request ID. A read may confirm the original save without another write. If no exact receipt is available, refresh the service and review with a coordinator.</small>}</div></details>
  {receipt&&<div style={stack}><strong>Recorded batch · {receipt.lines.length} open blockers</strong><small>Request {receipt.requestId} · original service v{receipt.serviceVersion}</small>
   <ul style={{paddingInlineStart:space.lg}}>{receipt.lines.map(l=><li key={l.id}>{l.due} · {l.title}</li>)}</ul></div>}
 </section>;
}
