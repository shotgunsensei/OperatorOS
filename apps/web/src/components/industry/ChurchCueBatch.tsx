'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';

type Line={time:string;title:string;owner:string;instruction:string;durationMinutes?:number};
type Basis={tenantId:string;serviceId:string;serviceVersion:number;sheetSha256:string;cueCount:number;canAdd:boolean};
type Command={requestId:string;serviceVersion:number;sheetSha256:string;confirmed:true;lines:Line[]};
type Receipt={id:string;requestId:string;tenantId:string;serviceId:string;serviceVersion:number;sheetSha256:string;recordedAt:string;lines:(Line&{id:string;version:1;status:'waiting'})[]};
const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
const hash=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const validLine=(v:Line)=>typeof v.time==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v.time)&&
 typeof v.title==='string'&&v.title.trim().length>=2&&v.title.length<=160&&typeof v.owner==='string'&&!!v.owner.trim()&&v.owner.length<=120&&typeof v.instruction==='string'&&!!v.instruction.trim()&&v.instruction.length<=450&&(v.durationMinutes===undefined||Number.isInteger(v.durationMinutes)&&v.durationMinutes>=1&&v.durationMinutes<=180);
const signature=(v:Line)=>v.time+'\0'+v.title.toLowerCase();
const same=(a:Line,b:Line)=>a.time===b.time&&a.title===b.title&&a.owner===b.owner&&a.instruction===b.instruction&&a.durationMinutes===b.durationMinutes;
function parse(text:string){
 const rows=text.trim().split(/\r?\n/).filter(r=>r.trim()).map(r=>r.split('|').map(v=>v.trim()));
 if(rows.length<2||rows.length>12||rows.some(r=>r.length!==4&&r.length!==5))throw Error('Enter 2–12 complete lines. Use one pipe | between the four required fields and optional planned minutes.');
 const lines=rows.map(([time,title,owner,instruction,minutes])=>{
  if(minutes!==undefined&&minutes!==''&&!/^\d{1,3}$/.test(minutes))throw Error('Optional planned minutes must be a whole number from 1 to 180.');
  return {time,title,owner,instruction,...(minutes?{durationMinutes:Number(minutes)}:{})};
 });
 if(lines.some(v=>!validLine(v))||new Set(lines.map(signature)).size!==lines.length)throw Error('Check HH:mm local time, complete cue/lead/instruction, field length and duplicate time/title.');
 return lines;
}
const stack={display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const touch={...buttonStyles.secondary,minHeight:44,maxWidth:'100%',whiteSpace:'normal' as const};
export default function ChurchCueBatch({service,records=[],disabled,onSaved}:{service:IndustryRecord;records?:IndustryRecord[];disabled:boolean;onSaved:()=>void}){
 const {user,captureIdentity}=useAuth(),tenant=service.tenantId,path='/api/modules/church-ops/industry-operations/cue-batch/'+encodeURIComponent(service.id);
 const scope=JSON.stringify([tenant,service.id,service.version,user?.id]),latest=useRef(scope);latest.current=scope;
 const running=useRef<AbortController|null>(null);
 const [text,setText]=useState(''),[review,setReview]=useState<{basis:Basis;lines:Line[]}|null>(null),[checked,setChecked]=useState(false),[busy,setBusy]=useState(false);
 const [guided,setGuided]=useState<Line[]|null>(null),[sourceId,setSourceId]=useState(''),[selected,setSelected]=useState<string[]>([]);
 const [pending,setPending]=useState<Command|null>(null),[receipt,setReceipt]=useState<Receipt|null>(null),[requestId,setRequestId]=useState(''),[message,setMessage]=useState('');
 useEffect(()=>{setText('');setGuided(null);setSourceId('');setSelected([]);setReview(null);setChecked(false);setPending(null);setReceipt(null);setRequestId('');setMessage('');setBusy(false);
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
 const minute=(t:unknown)=>typeof t==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t)?Number(t.slice(0,2))*60+Number(t.slice(3,5)):NaN;
 const timeLabel=(n:number)=>String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');
 const sources=service.data.recurringCampusId&&service.data.recurringSeriesId&&Number.isFinite(minute(service.data.time))?records.filter(r=>r.tenantId===tenant&&r.kind==='service'&&r.status==='completed'&&r.data.recurringCampusId===service.data.recurringCampusId&&r.data.recurringSeriesId===service.data.recurringSeriesId&&String(r.data.date)<String(service.data.date)&&Number.isFinite(minute(r.data.time))).sort((a,b)=>String(b.data.date).localeCompare(String(a.data.date))):[];
 const source=sources.find(r=>r.id===sourceId),existing=new Set(records.filter(r=>r.tenantId===tenant&&r.kind==='service_cue'&&r.data.serviceId===service.id).map(r=>String(r.data.time)+'\0'+r.title.trim().toLowerCase()));
 const prior=source?records.filter(r=>r.tenantId===tenant&&r.kind==='service_cue'&&r.data.serviceId===source.id&&r.status==='done').flatMap(r=>{const next=minute(service.data.time)+minute(r.data.time)-minute(source.data.time),duration=Number(r.data.durationMinutes),title=r.title.trim(),owner=String(r.data.owner??'').trim();if(!Number.isInteger(next)||next<0||next>=1440||!title||!owner||title.length>160||owner.length>120)return [];
   const durationMinutes=Number.isInteger(duration)&&duration>=1&&duration<=180?duration:undefined;if(durationMinutes!==undefined&&next+durationMinutes>1440)return [];
   const time=timeLabel(next);return [{id:r.id,version:r.version,time,title,owner,instruction:'',...(durationMinutes!==undefined?{durationMinutes}:{}),alreadyExists:existing.has(time+'\0'+title.toLowerCase())}];}).sort((a,b)=>a.time.localeCompare(b.time)):[];
 const picked=prior.filter(r=>selected.includes(r.id+':'+r.version)&&!r.alreadyExists);
 function clearReview(){setReview(null);setChecked(false);setReceipt(null);setMessage('');}
 function chooseTemplate(){if(picked.length<2||picked.length!==selected.length||picked.length>12||getActiveTenantId()!==tenant)return;setGuided(picked.map(({time,title,owner,instruction,durationMinutes})=>({time,title,owner,instruction,...(durationMinutes!==undefined?{durationMinutes}:{})})));clearReview();setMessage('Drafted relative local times, cue titles, lead labels and planned minutes where recorded. Enter fresh instructions; no old instructions or execution evidence was copied.');}
 function edit(i:number,delta:Partial<Line>){setGuided(old=>old?.map((r,n)=>n===i?{...r,...delta}:r)??null);clearReview();}
 const blank=():Line=>({time:String(service.data.time??''),title:'',owner:'',instruction:''});
 async function preview(){
  let lines:Line[];try{lines=guided?guided.map(r=>({...r,title:r.title.trim(),owner:r.owner.trim(),instruction:r.instruction.trim()})):parse(text);if(lines.length<2||lines.length>12||lines.some(l=>!validLine(l))||new Set(lines.map(signature)).size!==lines.length)throw Error('Enter 2-12 exact cue rows with fresh instructions and valid optional planned minutes.');}catch(e){setMessage((e as Error).message);return;}
  setReview(null);setChecked(false);
  await guarded(async(signal,current)=>{const v=await api(signal) as Basis;if(!current())return;
   if(v.tenantId!==tenant||v.serviceId!==service.id||v.serviceVersion!==service.version||!hash(v.sheetSha256)||!Number.isInteger(v.cueCount)||v.cueCount<0||v.cueCount+lines.length>1000||v.canAdd!==true)throw Error('Refresh the exact planned run sheet. Bulk entry is unavailable after progress or producer reservation.');
   setReview({basis:v,lines});});
 }
 function verify(v:Receipt,key:string,original?:Command){
  return id(v?.id)&&v.tenantId===tenant&&v.serviceId===service.id&&v.requestId===key&&Number.isInteger(v.serviceVersion)&&hash(v.sheetSha256)&&
   typeof v.recordedAt==='string'&&!Number.isNaN(Date.parse(v.recordedAt))&&Array.isArray(v.lines)&&v.lines.length>=2&&v.lines.length<=12&&
   new Set(v.lines.map(l=>l.id)).size===v.lines.length&&v.lines.every(l=>id(l.id)&&l.status==='waiting'&&l.version===1&&validLine(l))&&
   (!original||(v.serviceVersion===original.serviceVersion&&v.sheetSha256===original.sheetSha256&&v.lines.length===original.lines.length&&v.lines.every((l,i)=>same(l,original.lines[i]))));
 }
 function accepted(v:Receipt,recent:boolean){setReceipt(v);setPending(null);setReview(null);setChecked(false);setText('');setGuided(null);setSelected([]);setRequestId(v.requestId);setMessage('Original batch saved. These are recorded waiting cues, not proof of current completion.');if(recent)onSaved();}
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
 return <section aria-label="Bulk run-sheet entry" style={{...cardStyle,...stack,padding:space.md,marginBlock:space.sm}}>
  <strong>Quick entry: add a full set of cues</strong>
  <small>Type or paste 2–12 lines. Format: local HH:mm | cue title | lead label | operational instruction | optional planned minutes. No private notes. This never assigns an account or starts a cue.</small>
  {message&&<p role="status">{message}</p>}
  {!pending&&service.status==='planned'&&<>
   <div style={{display:'flex',gap:8,flexWrap:'wrap'}}><button type="button" style={touch} disabled={busy||disabled||!!guided} onClick={()=>{setGuided([blank(),blank()]);clearReview();}}>Use guided cue rows</button><button type="button" style={touch} disabled={busy||disabled||!guided} onClick={()=>{setGuided(null);clearReview();}}>Use pasted cue lines</button></div>
   {!!sources.length&&<details><summary>Prepare from a previous service run sheet</summary><p>Reuse selected completed cue titles and lead labels at the same relative local start offset. Existing known planned minutes are optional. No running status, resources, attachments, acknowledgements or old instructions are copied.</p><label>Previous completed service<select style={{width:'100%',minHeight:44}} value={sourceId} disabled={busy||disabled} onChange={e=>{setSourceId(e.target.value);setSelected([]);}}><option value="">Choose previous service</option>{sources.map(r=><option key={r.id} value={r.id}>{String(r.data.date)} - {r.title}</option>)}</select></label>{prior.map(r=>{const key=r.id+':'+r.version;return <label key={key} style={{display:'block',minHeight:44}}><input type="checkbox" checked={selected.includes(key)} disabled={busy||disabled||r.alreadyExists||selected.length>=12&&!selected.includes(key)} onChange={e=>setSelected(prev=>e.target.checked?[...prev,key]:prev.filter(x=>x!==key))}/>{r.time} - {r.title} / {r.owner}{r.durationMinutes?' / '+r.durationMinutes+' minutes':''}{r.alreadyExists?' / Already on target sheet':''}</label>;})}<button type="button" style={touch} disabled={busy||disabled||picked.length<2||picked.length!==selected.length} onClick={chooseTemplate}>Draft selected recurring cues</button></details>}
   {guided?<div style={stack} aria-label="Guided cue rows">{guided.map((r,i)=><fieldset key={i} style={{display:'grid',gap:8,minWidth:0}}><legend>Cue {i+1}</legend><label>Local start<input type="time" value={r.time} disabled={busy||disabled} onChange={e=>edit(i,{time:e.target.value})}/></label><label>Cue title<input maxLength={160} value={r.title} disabled={busy||disabled} onChange={e=>edit(i,{title:e.target.value})}/></label><label>Lead label<input maxLength={120} value={r.owner} disabled={busy||disabled} onChange={e=>edit(i,{owner:e.target.value})}/></label><label>Planned minutes (optional)<input type="number" min={1} max={180} value={r.durationMinutes??''} disabled={busy||disabled} onChange={e=>edit(i,{durationMinutes:e.target.value?Number(e.target.value):undefined})}/></label><label>Fresh cue instruction<textarea aria-label="Fresh cue instruction" maxLength={450} value={r.instruction} disabled={busy||disabled} onChange={e=>edit(i,{instruction:e.target.value})}/></label><button type="button" style={touch} disabled={busy||disabled||guided.length<=2} onClick={()=>{setGuided(old=>old?.filter((_,n)=>n!==i)??null);clearReview();}}>Remove cue {i+1}</button></fieldset>)}<button type="button" style={touch} disabled={busy||disabled||guided.length>=12} onClick={()=>{setGuided(old=>[...(old??[]),blank()]);clearReview();}}>Add another cue</button></div>:<label>Run-sheet lines<textarea style={{width:'100%',minHeight:110,boxSizing:'border-box'}} maxLength={10000}
   value={text} onChange={e=>{setText(e.target.value);setReview(null);setChecked(false);setReceipt(null);}} placeholder={'09:00 | Welcome | Host team | Open the service\n09:05 | Music | Sound desk | Prepare the next cue'} disabled={busy||disabled}/></label>}
   <button type="button" style={touch} disabled={(!guided&&!text.trim())||busy||disabled} onClick={()=>void preview()}>Review current run sheet</button></>}
  {review&&!pending&&<div style={stack}><strong>Review {review.lines.length} new cues beside {review.basis.cueCount} existing cues</strong>
   <ol style={{paddingInlineStart:space.lg}}>{review.lines.map(l=><li key={signature(l)}><b>{l.time} · {l.title}</b><p>{l.owner} · {l.instruction}{l.durationMinutes?' / '+l.durationMinutes+' planned minutes':''}</p></li>)}</ol>
   <label><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/> I reviewed this exact service and all cue details.</label>
   <button type="button" style={touch} disabled={!checked||busy||disabled} onClick={()=>void commit()}>Add all reviewed waiting cues</button></div>}
  <details open={!!pending||undefined}><summary>Find original batch receipt</summary><div style={stack}>
   <label>Request ID<input style={{width:'100%',boxSizing:'border-box'}} value={pending?.requestId??requestId} onChange={e=>setRequestId(e.target.value)} disabled={!!pending||busy}/></label>
   <button type="button" style={touch} disabled={busy||disabled} onClick={()=>void recover()}>Check saved receipt only</button>
   {pending&&<small>Keep this request ID. A read may confirm the original save without another write. If no exact receipt is available, refresh the service and review with a coordinator.</small>}</div></details>
  {receipt&&<div style={stack}><strong>Recorded batch · {receipt.lines.length} waiting cues</strong><small>Request {receipt.requestId} · original service v{receipt.serviceVersion}</small>
   <ul style={{paddingInlineStart:space.lg}}>{receipt.lines.map(l=><li key={l.id}>{l.time} · {l.title}</li>)}</ul></div>}
 </section>;
}
