'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId,type IndustryRecord} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
const field={width:'100%',minHeight:44,boxSizing:'border-box' as const};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
type Line={title:string;quantity:number;unit:string;assignedTo:string;handoff:string};
type Draft=Omit<Line,'quantity'>&{quantity:string};
type Stop={id:string;version:number;title:string;date:string};
type Command={requestId:string;expectedActorId:string;confirmed:true;stops:{id:string;version:number}[];lines:Line[]};
type Marker={tenant:string;stops:Stop[];command:Command};
type Receipt={tenantId:string;actorId:string;requestId:string;recordedAt:string;stops:(Stop&{tasks:(Line&{id:string;version:1;status:'pending'})[]})[]};
const blank=():Draft=>({title:'',quantity:'',unit:'',assignedTo:'',handoff:''});
const validLine=(l:Line)=>typeof l.title==='string'&&l.title.trim()===l.title&&l.title.length>=2&&l.title.length<=160&&Number.isInteger(l.quantity)&&l.quantity>=1&&l.quantity<=1000000&&typeof l.unit==='string'&&l.unit.trim()===l.unit&&l.unit.length>=1&&l.unit.length<=32&&typeof l.assignedTo==='string'&&l.assignedTo.trim()===l.assignedTo&&l.assignedTo.length>=1&&l.assignedTo.length<=100&&typeof l.handoff==='string'&&l.handoff.trim()===l.handoff&&l.handoff.length<=700;
const sig=(l:Line)=>l.title.toLowerCase()+'\0'+l.unit.toLowerCase();
const same=(a:Line,b:Line)=>a.title===b.title&&a.quantity===b.quantity&&a.unit===b.unit&&a.assignedTo===b.assignedTo&&a.handoff===b.handoff;
function valid(m:Marker,tenant:string,actor:string){const c=m?.command;return m?.tenant===tenant&&!!c&&uuid(c.requestId)&&c.expectedActorId===actor&&c.confirmed===true&&Array.isArray(m.stops)&&Array.isArray(c.stops)&&m.stops.length===c.stops.length&&c.stops.length>=2&&c.stops.length<=8&&new Set(c.stops.map(s=>s.id)).size===c.stops.length&&m.stops.every((s,i)=>uuid(s.id)&&Number.isSafeInteger(s.version)&&s.version>=1&&s.id===c.stops[i].id&&s.version===c.stops[i].version)&&Array.isArray(c.lines)&&c.lines.length>=1&&c.lines.length<=6&&c.lines.every(validLine)&&new Set(c.lines.map(sig)).size===c.lines.length;}
export default function FoodTruckMultiStopPrep({tenant,stops,disabled,onSaved}:{tenant:string;stops:IndustryRecord[];disabled:boolean;onSaved:()=>void}){
 const {user,captureIdentity}=useAuth(),actor=user?.id,storage='food-multi-stop-prep-v1:'+tenant;
 const [selected,setSelected]=useState<string[]>([]),[draft,setDraft]=useState<Draft[]>([blank()]),[reviewed,setReviewed]=useState(false),[pending,setPending]=useState<Marker|null>(null),[receipt,setReceipt]=useState<Receipt|null>(null),[busy,setBusy]=useState(false),[blocked,setBlocked]=useState(false),[loaded,setLoaded]=useState(false),[message,setMessage]=useState('');
 const req=useRef<AbortController|null>(null),details=useRef<HTMLDetailsElement>(null);
 useEffect(()=>{setLoaded(false);setPending(null);setBlocked(false);try{const raw=sessionStorage.getItem(storage);if(raw){const m=JSON.parse(raw) as Marker;if(!actor||!valid(m,tenant,actor))throw Error();setPending(m);if(details.current)details.current.open=true;}}catch{setBlocked(true);}finally{setLoaded(true);}return()=>{req.current?.abort();req.current=null;};},[storage,tenant,actor]);
 const available=stops.filter(s=>['planned','prepping'].includes(s.status));
 const chosen=available.filter(s=>selected.includes(s.id));
 const lines=draft.map(l=>({...l,title:l.title.trim(),quantity:/^\d{1,7}$/.test(l.quantity)?Number(l.quantity):NaN,unit:l.unit.trim(),assignedTo:l.assignedTo.trim(),handoff:l.handoff.trim()}));
 const draftValid=chosen.length>=2&&chosen.length===selected.length&&chosen.length<=8&&lines.length>=1&&lines.length<=6&&lines.every(validLine)&&new Set(lines.map(sig)).size===lines.length;
 const unavailable=disabled||busy||blocked||!loaded||!actor;
 const selectionBasis=chosen.map(s=>s.id+':'+s.version).join(',');
 useEffect(()=>setReviewed(false),[selectionBasis]);
 function edit(i:number,k:keyof Draft,v:string){setDraft(old=>old.map((l,n)=>i===n?{...l,[k]:v}:l));setReviewed(false);}
 async function run(m:Marker,readOnly:boolean){
  if(unavailable||!user||req.current||!valid(m,tenant,user.id)||!navigator.onLine||getActiveTenantId()!==tenant||document.hidden)return;
  const ctrl=new AbortController(),identity=captureIdentity(user);req.current=ctrl;setBusy(true);setMessage('');
  try{
   if(sessionStorage.getItem(storage)!==JSON.stringify(m))throw Error('Original prep batch reference changed.');
   const base='/api/modules/food-truck-ops/industry-operations/multi-stop-prep';
   const r=await fetch(base+(readOnly?'/receipts/'+encodeURIComponent(m.command.requestId):''),{method:readOnly?'GET':'POST',cache:'no-store',redirect:'error',credentials:'same-origin',signal:ctrl.signal,headers:{'X-Tenant-Id':tenant,...(readOnly?{}:{'Content-Type':'application/json'})},...(readOnly?{}:{body:JSON.stringify(m.command)})});
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store'))throw Error('Exact multi-stop prep not confirmed. Check or retry only the original saved reference.');
   const value=await r.json() as Receipt;
   if(ctrl.signal.aborted||!identity()||getActiveTenantId()!==tenant)return;
   if(value.tenantId!==tenant||value.actorId!==actor||value.requestId!==m.command.requestId||!Number.isFinite(Date.parse(value.recordedAt))||!Array.isArray(value.stops)||value.stops.length!==m.stops.length||value.stops.some((s,i)=>s.id!==m.stops[i].id||s.version!==m.stops[i].version||s.title!==m.stops[i].title||s.date!==m.stops[i].date||!Array.isArray(s.tasks)||s.tasks.length!==m.command.lines.length||s.tasks.some((t,j)=>!uuid(t.id)||t.version!==1||t.status!=='pending'||!same(t,m.command.lines[j]))))throw Error('Wrong exact prep receipt.');
   const taskIds=value.stops.flatMap(s=>s.tasks.map(t=>t.id));if(new Set(taskIds).size!==taskIds.length||sessionStorage.getItem(storage)!==JSON.stringify(m))throw Error('Original prep reference changed.');
   sessionStorage.removeItem(storage);setPending(null);setReceipt(value);setReviewed(false);setDraft([blank()]);setSelected([]);setMessage('All selected stops received separate pending tasks. Nothing was packed, consumed or paid.');
  }catch(e){if(!ctrl.signal.aborted)setMessage(e instanceof Error?e.message:'Original prep batch not confirmed.');}
  finally{if(req.current===ctrl){req.current=null;setBusy(false);}}
 }
 function submit(){
  if(unavailable||!actor||!draftValid||!reviewed||pending)return;
  const source=chosen.map(s=>({id:s.id,version:s.version,title:s.title,date:String(s.data.date)}));
  const m:Marker={tenant,stops:source,command:{requestId:crypto.randomUUID(),expectedActorId:actor,confirmed:true,stops:source.map(({id,version})=>({id,version})),lines}};
  try{if(!valid(m,tenant,actor)||sessionStorage.getItem(storage)!==null)throw Error();sessionStorage.setItem(storage,JSON.stringify(m));setPending(m);setReceipt(null);void run(m,false);}catch{setBlocked(true);}
 }
 return <details ref={details}><summary>Plan prep across selected stops</summary><section aria-label="Plan prep across selected stops" style={{...cardStyle,display:'grid',gap:8,padding:12,minWidth:0,overflowWrap:'anywhere'}}>
  <p>Assign the same reviewed planned tasks to 2–8 stops in one operation. Each stop gets its own pending checklist, quantity and crew owner. No prior completion or stock is copied.</p>
  {message&&<p role="status">{message}</p>}{blocked&&<p role="alert">Original multi-stop prep reference unreadable or belongs to another manager.</p>}
  {pending?<><p>Original batch {pending.command.requestId}</p><button type="button" style={button} disabled={unavailable} onClick={()=>void run(pending,true)}>Check original multi-stop prep</button><button type="button" style={button} disabled={unavailable} onClick={()=>void run(pending,false)}>Retry exact multi-stop prep</button></>:<>
   <fieldset disabled={unavailable} style={{minWidth:0}}><legend>Planned stops ({selected.length}/8)</legend>{available.map(s=><label key={s.id} style={{display:'flex',gap:8,minHeight:44,alignItems:'center'}}><input type="checkbox" checked={selected.includes(s.id)} disabled={!selected.includes(s.id)&&selected.length>=8} onChange={e=>{setSelected(old=>e.target.checked?[...old,s.id]:old.filter(id=>id!==s.id));setReviewed(false);}}/> {s.title} · {String(s.data.date)}</label>)}</fieldset>
   {draft.map((l,i)=><fieldset key={i} style={{minWidth:0,display:'grid',gap:6}}><legend>New task {i+1}</legend>{(['title','quantity','unit','assignedTo','handoff'] as const).map(k=><label key={k}>{({title:'Task name',quantity:'Quantity for each stop',unit:'Unit',assignedTo:'Crew owner for each stop',handoff:'New handoff note'})[k]}<input style={field} value={l[k]} disabled={unavailable} inputMode={k==='quantity'?'numeric':undefined} onChange={e=>edit(i,k,e.target.value)}/></label>)}<button type="button" style={button} disabled={unavailable||draft.length<=1} onClick={()=>{setDraft(old=>old.filter((_,n)=>n!==i));setReviewed(false);}}>Remove new task {i+1}</button></fieldset>)}
   <button type="button" style={button} disabled={unavailable||draft.length>=6} onClick={()=>{setDraft(old=>[...old,blank()]);setReviewed(false);}}>Add new planned task</button>
   <p>{chosen.length} selected stops × {draft.length} tasks per stop = {chosen.length*draft.length} distinct planned tasks.</p>
   <label><input type="checkbox" checked={reviewed} disabled={unavailable||!draftValid} onChange={e=>setReviewed(e.target.checked)}/> I reviewed each selected stop and the new quantities and crew assignments.</label>
   <button type="button" style={button} disabled={unavailable||!draftValid||!reviewed} onClick={submit}>Create reviewed prep across stops</button>
  </>}
  {receipt&&<section aria-label="Original multi-stop prep receipt"><strong>{receipt.stops.length} separate checklists created</strong>{receipt.stops.map(s=><article key={s.id}><p>{s.title} · {s.date}</p><ul>{s.tasks.map(t=><li key={t.id}>{t.quantity} {t.unit} · {t.title} · {t.assignedTo}</li>)}</ul></article>)}<button type="button" style={button} onClick={onSaved}>Refresh native stop prep lists</button></section>}
 </section></details>;
}
