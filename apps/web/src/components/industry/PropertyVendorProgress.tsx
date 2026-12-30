'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {cardStyle,buttonStyles,space} from '@/lib/design-tokens';
type Stage='working'|'parts_pending'|'site_blocked'|'verification_pending';
const labels:Record<Stage,string>={working:'Work underway',parts_pending:'Parts pending',site_blocked:'Site blocker',verification_pending:'Verification pending'};
type Command={basis:string;requestId:string;previousDigest:string|null;stage:Stage;note:string;observedConfirmed:true};
type Event=Omit<Command,'observedConfirmed'>&{jobId:string;sequence:number;recordedAt:string;digest:string};
type View={jobId:string;basis:string;history:Event[];canRecord:boolean};
const hash=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
export default function PropertyVendorProgress({tenantId,jobId,mode,disabled,revoked,onObserved}:{tenantId:string;jobId:string;mode:'manager'|'vendor';disabled:boolean;revoked?:boolean;onObserved?:()=>void}){
 const [view,setView]=useState<View|null>(null),[pending,setPending]=useState<Command|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[]);
 const exact=(e:Event,basis:string)=>e&&e.jobId===jobId&&e.basis===basis&&hash(e.digest)&&typeof e.note==='string'&&Object.hasOwn(labels,e.stage)&&Number.isFinite(Date.parse(e.recordedAt));
 async function run(command?:Command,recover=false){
  if(disabled||active.current||getActiveTenantId()!==tenantId||mode==='vendor'&&revoked)return;const ctl=new AbortController();active.current=ctl;setBusy(true);setMessage('');if(command)setPending(command);
  async function request(body?:Command){
   const response=await fetch('/api/modules/hoa-property-management/vendor-work/'+encodeURIComponent(jobId)+'/progress'+(body&&recover?'/recover':''),{method:body?(recover?'POST':'PUT'):'GET',cache:'no-store',credentials:'same-origin',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
   if(ctl.signal.aborted||getActiveTenantId()!==tenantId)throw Error();
   if(!response.ok){if([401,403,404].includes(response.status)){setView(null);setPending(null);}else if(body&&!pending&&!recover&&[400,409].includes(response.status)){setView(null);setPending(null);}throw Error();}
   return response.json();
  }
  try{
   let saved:Event|undefined;if(command){saved=await request(command);if(!saved||!exact(saved,command.basis)||saved.requestId!==command.requestId||saved.previousDigest!==command.previousDigest||saved.stage!==command.stage||saved.note!==command.note)throw Error();}
   const d:View=await request();if(d.jobId!==jobId||!hash(d.basis)||typeof d.canRecord!=='boolean'||!Array.isArray(d.history)||d.history.length>20||!d.history.every((e,i)=>exact(e,d.basis)&&e.sequence===i+1&&e.previousDigest===(d.history[i-1]?.digest??null))||saved&&!d.history.some(e=>e.digest===saved!.digest))throw Error();
   setView(d);setPending(null);if(d.history.length)onObserved?.();if(saved)setMessage('Actual operational checkpoint confirmed. Assignment and final completion proof remain separate.');
  }catch{if(!ctl.signal.aborted){setView(null);setMessage('The exact checkpoint or current access could not be confirmed. Check the original before retrying.');}}
  finally{if(active.current===ctl){active.current=null;if(!ctl.signal.aborted)setBusy(false);}}
 }
 function submit(e:FormEvent<HTMLFormElement>){e.preventDefault();if(!view?.canRecord||mode!=='vendor'||pending)return;const f=new FormData(e.currentTarget);if(f.get('confirm')==='on')void run({basis:view.basis,requestId:crypto.randomUUID(),previousDigest:view.history.at(-1)?.digest??null,stage:String(f.get('stage')) as Stage,note:String(f.get('note')).trim(),observedConfirmed:true});}
 return <details style={{...cardStyle,padding:space.md,minWidth:0,overflowWrap:'anywhere'}}><summary>Actual vendor work checkpoints</summary>
 <p>Record observed work or a blocker before separate completion proof. No resident information, access codes, entry permission, booking or notice. A checkpoint is not proof of completed work.</p>
 <button type="button" disabled={busy||disabled||!!pending} style={buttonStyles.secondary} onClick={()=>void run()}>Load exact work checkpoints</button>
 {message&&<p role="status">{message}</p>}{pending&&<><button type="button" disabled={busy||disabled} style={buttonStyles.primary} onClick={()=>void run(pending,true)}>Check original checkpoint</button><button type="button" disabled={busy||disabled} style={buttonStyles.secondary} onClick={()=>void run(pending)}>Retry exact checkpoint</button></>}
 {view&&<><ol>{view.history.map(e=><li key={e.digest}><strong>{labels[e.stage]}</strong> · {e.recordedAt.slice(0,10)}<p>{e.note}</p></li>)}</ol>{!view.history.length&&<p>No recorded checkpoints.</p>}
 {mode==='vendor'&&view.canRecord&&!pending&&!revoked&&<form onSubmit={submit} style={{display:'grid',gap:space.sm}}><label>Observed stage<select name="stage">{Object.entries(labels).map(([v,t])=><option key={v} value={v}>{t}</option>)}</select></label><label>Actual operational observation<textarea name="note" minLength={5} maxLength={600} rows={3} required disabled={busy||disabled}/></label><label><input name="confirm" type="checkbox" required disabled={busy||disabled}/> I confirm this exact work update is an actual observation only.</label><button style={buttonStyles.primary} disabled={busy||disabled}>Record work checkpoint</button></form>}</>}
 </details>;
}
