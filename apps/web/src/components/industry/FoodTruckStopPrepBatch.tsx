'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';

type Line={title:string;quantity:number;unit:string;assignedTo:string;handoff:string};
type Draft=Omit<Line,'quantity'>&{quantity:string};
type Basis={tenantId:string;serviceId:string;serviceVersion:number;sheetSha256:string;taskCount:number;canAdd:boolean;serviceDate:string};
type Cmd={requestId:string;serviceVersion:number;sheetSha256:string;confirmed:true;lines:Line[]};
type Receipt={id:string;tenantId:string;serviceId:string;requestId:string;serviceVersion:number;sheetSha256:string;recordedAt:string;lines:(Line&{id:string;version:1;status:'pending'})[]};
const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
const hash=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const signature=(v:Line)=>v.title.toLowerCase()+'\0'+v.unit.toLowerCase();
const valid=(v:Line)=>v&&typeof v.title==='string'&&v.title.trim()===v.title&&v.title.length>=2&&v.title.length<=160&&Number.isInteger(v.quantity)&&v.quantity>=1&&v.quantity<=1000000&&typeof v.unit==='string'&&v.unit.trim()===v.unit&&v.unit.length>=1&&v.unit.length<=32&&typeof v.assignedTo==='string'&&v.assignedTo.trim()===v.assignedTo&&v.assignedTo.length>=1&&v.assignedTo.length<=100&&typeof v.handoff==='string'&&v.handoff.trim()===v.handoff&&v.handoff.length<=700;
const same=(a:Line,b:Line)=>a.title===b.title&&a.quantity===b.quantity&&a.unit===b.unit&&a.assignedTo===b.assignedTo&&a.handoff===b.handoff;
const blank=():Draft=>({title:'',quantity:'',unit:'',assignedTo:'',handoff:''});
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
const field={width:'100%',boxSizing:'border-box' as const,minHeight:44,fontSize:16};
export default function FoodTruckStopPrepBatch({stop,disabled,onSaved}:{stop:IndustryRecord;disabled:boolean;onSaved:()=>void}){
 const {user,captureIdentity}=useAuth(),tenant=stop.tenantId,actor=user?.id,path='/api/modules/food-truck-ops/industry-operations/prep-item-batch/'+encodeURIComponent(stop.id);
 const storage='operatoros-food-stop-prep-batch-v1:'+tenant+':'+stop.id;
 const scope=JSON.stringify([tenant,stop.id,stop.version,actor]),latest=useRef(scope);latest.current=scope;
 const running=useRef<AbortController|null>(null);
 const [draft,setDraft]=useState<Draft[]>([blank(),blank()]),[review,setReview]=useState<{basis:Basis;lines:Line[]}|null>(null),[checked,setChecked]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const [pending,setPending]=useState<Cmd|null>(null),[blocked,setBlocked]=useState(false),[loaded,setLoaded]=useState(false),[receipt,setReceipt]=useState<Receipt|null>(null);
 useEffect(()=>{setPending(null);setBlocked(false);setLoaded(false);setDraft([blank(),blank()]);setReview(null);setChecked(false);setReceipt(null);setMessage('');setBusy(false);
  try{const raw=sessionStorage.getItem(storage);if(raw){const saved=JSON.parse(raw) as {actor:string;cmd:Cmd};if(!actor||saved.actor!==actor||!saved.cmd||!id(saved.cmd.requestId)||!Number.isInteger(saved.cmd.serviceVersion)||!hash(saved.cmd.sheetSha256)||saved.cmd.confirmed!==true||!Array.isArray(saved.cmd.lines)||saved.cmd.lines.length<2||saved.cmd.lines.length>12||!saved.cmd.lines.every(valid)||new Set(saved.cmd.lines.map(signature)).size!==saved.cmd.lines.length)throw Error();setPending(saved.cmd);}}catch{setBlocked(true);}finally{setLoaded(true);}
  return()=>{running.current?.abort();running.current=null;};},[scope,storage,actor]);
 const unavailable=disabled||busy||blocked||!loaded||!actor;
 function edit(i:number,key:keyof Draft,value:string){setDraft(rows=>rows.map((r,n)=>n===i?{...r,[key]:value}:r));setReview(null);setChecked(false);setReceipt(null);}
 async function guarded(work:(signal:AbortSignal,current:()=>boolean)=>Promise<void>){
  if(!user||unavailable||running.current||!navigator.onLine||getActiveTenantId()!==tenant)return;
  const ctrl=new AbortController(),identity=captureIdentity(user),current=()=>identity()&&latest.current===scope&&!ctrl.signal.aborted&&getActiveTenantId()===tenant;
  running.current=ctrl;setBusy(true);setMessage('');try{await work(ctrl.signal,current);}catch(e){if(current())setMessage(e instanceof Error?e.message:'Exact prep batch not verified.');}finally{if(running.current===ctrl){running.current=null;setBusy(false);}}
 }
 async function request(signal:AbortSignal,suffix='',body?:Cmd){const r=await fetch(path+suffix,{method:body?'POST':'GET',credentials:'same-origin',redirect:'error',cache:'no-store',signal,headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  if(!r.ok||!r.headers.get('cache-control')?.includes('no-store'))throw Error('Exact prep batch not confirmed. Check the original saved reference before another write.');return r.json();}
 async function preview(){const lines=draft.map(r=>({title:r.title.trim(),quantity:/^\d{1,7}$/.test(r.quantity)?Number(r.quantity):NaN,unit:r.unit.trim(),assignedTo:r.assignedTo.trim(),handoff:r.handoff.trim()}));
  if(lines.length<2||lines.length>12||!lines.every(valid)||new Set(lines.map(signature)).size!==lines.length){setMessage('Enter 2–12 complete, distinct task names and units, whole quantities and crew owners.');return;}
  setReview(null);setChecked(false);await guarded(async(signal,current)=>{const b=await request(signal) as Basis;if(!current())return;
   if(b.tenantId!==tenant||b.serviceId!==stop.id||b.serviceVersion!==stop.version||b.serviceDate!==stop.data.date||!hash(b.sheetSha256)||b.canAdd!==true||!Number.isInteger(b.taskCount)||b.taskCount<0||b.taskCount+lines.length>1000)throw Error('Prep list changed or service is already open. Refresh the stop before reviewing.');setReview({basis:b,lines});});}
 function verify(r:Receipt,c:Cmd){return id(r?.id)&&r.tenantId===tenant&&r.serviceId===stop.id&&r.requestId===c.requestId&&r.serviceVersion===c.serviceVersion&&r.sheetSha256===c.sheetSha256&&Number.isFinite(Date.parse(r.recordedAt))&&Array.isArray(r.lines)&&r.lines.length===c.lines.length&&new Set(r.lines.map(l=>l.id)).size===r.lines.length&&r.lines.every((l,i)=>id(l.id)&&l.version===1&&l.status==='pending'&&valid(l)&&same(l,c.lines[i]));}
 async function finish(r:Receipt,c:Cmd,current:()=>boolean){if(!current()||!verify(r,c)||sessionStorage.getItem(storage)!==JSON.stringify({actor,cmd:c}))throw Error('Original prep batch not verified.');sessionStorage.removeItem(storage);setPending(null);setReview(null);setChecked(false);setReceipt(r);setDraft([blank(),blank()]);setMessage('Exact original tasks created as pending. No stock, tender or readiness changed. Refresh the stop to see all new tasks.');}
 async function commit(){if(!review||!checked||pending)return;const c:Cmd={requestId:crypto.randomUUID(),serviceVersion:review.basis.serviceVersion,sheetSha256:review.basis.sheetSha256,confirmed:true,lines:review.lines};await guarded(async(signal,current)=>{if(sessionStorage.getItem(storage)!==null)throw Error('Original prep reference already exists.');sessionStorage.setItem(storage,JSON.stringify({actor,cmd:c}));setPending(c);await finish(await request(signal,'',c),c,current);});}
 async function recover(retry:boolean){if(!pending)return;const c=pending;await guarded(async(signal,current)=>{if(sessionStorage.getItem(storage)!==JSON.stringify({actor,cmd:c}))throw Error('Original prep reference changed.');await finish(await request(signal,retry?'':'/receipts/'+encodeURIComponent(c.requestId),retry?c:undefined),c,current);});}
 return <details open={pending?true:undefined}><summary>Plan multiple prep tasks</summary><section aria-label="Plan multiple prep tasks" style={{...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <p>Add 2–12 planned tasks together with actual quantities and crew owners. They enter the existing stop prep list as pending; nothing is packed, consumed or paid.</p>{message&&<p role="status">{message}</p>}{blocked&&<p role="alert">The original prep batch belongs to another operator or is unreadable. Resolve that reference before another batch.</p>}
  {pending?<><p>Original reference: {pending.requestId}</p><button type="button" style={button} disabled={unavailable} onClick={()=>void recover(false)}>Check original prep batch</button><button type="button" style={button} disabled={unavailable} onClick={()=>void recover(true)}>Retry exactly the original prep batch</button></>:['planned','prepping'].includes(stop.status)&&<>
   {draft.map((r,i)=><fieldset key={i} style={{display:'grid',gap:6,minWidth:0}}><legend>Prep task {i+1}</legend>{(['title','quantity','unit','assignedTo','handoff'] as const).map(key=><label key={key}>{({title:'Task name',quantity:'Planned quantity',unit:'Unit',assignedTo:'Crew owner',handoff:'Handoff note (optional)'})[key]}<input style={field} inputMode={key==='quantity'?'numeric':undefined} maxLength={({title:160,quantity:7,unit:32,assignedTo:100,handoff:700})[key]} value={r[key]} disabled={unavailable} onChange={e=>edit(i,key,e.target.value)}/></label>)}<button type="button" style={button} disabled={unavailable||draft.length<=2} onClick={()=>{setDraft(v=>v.filter((_,n)=>n!==i));setReview(null);setChecked(false);}}>Remove task {i+1}</button></fieldset>)}
   <button type="button" style={button} disabled={unavailable||draft.length>=12} onClick={()=>{setDraft(v=>[...v,blank()]);setReview(null);setChecked(false);}}>Add another prep task</button><button type="button" style={button} disabled={unavailable} onClick={()=>void preview()}>Review exact prep task batch</button>
   {review&&<section aria-label="Reviewed prep tasks"><p>{review.lines.length} new pending tasks beside {review.basis.taskCount} existing tasks.</p><ol>{review.lines.map(l=><li key={signature(l)}>{l.title}: {l.quantity} {l.unit} · {l.assignedTo} {l.handoff}</li>)}</ol><label><input type="checkbox" checked={checked} disabled={unavailable} onChange={e=>setChecked(e.target.checked)}/> I review this exact stop and every planned task.</label><button type="button" style={button} disabled={unavailable||!checked} onClick={()=>void commit()}>Create all reviewed prep tasks</button></section>}
  </>}
  {receipt&&<section aria-label="Original prep batch receipt"><strong>{receipt.lines.length} distinct pending tasks created</strong><p>Reference {receipt.requestId}</p><ul>{receipt.lines.map(l=><li key={l.id}>{l.title} · {l.quantity} {l.unit}</li>)}</ul><button type="button" style={button} onClick={onSaved}>Refresh stop prep list</button></section>}
 </section></details>;
}
