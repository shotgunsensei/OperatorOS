'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Row=Record<string,unknown>;
type Focus={id:string;projectId:string;version:number};
type Command={requestId:string;expectedVersion:number;observed:string;category:string;title:string;reference:string;observation:string;confirmedActualReference:true};
type BlockCommand={action:'report_blocker';expectedVersion:number;reason:string};
type Receipt={id:string;requestId:string;projectId:string;punchId:string;afterEvidenceId:string;reference:string;observed:string;version:number;status:string};
const object=(v:unknown):v is Row=>!!v&&typeof v==='object'&&!Array.isArray(v);
const str=(r:Row,k:string)=>typeof r[k]==='string'?String(r[k]):'';
const stack={display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const field={minHeight:44,width:'100%',boxSizing:'border-box' as const};
const base='/api/modules/permit-warranty';
class Rejected extends Error{constructor(readonly status:number,message:string){super(message);}}
function exactReceipt(r:unknown,focus:Focus,c:Command):r is Receipt{
 return object(r)&&typeof r.id==='string'&&!!r.id&&r.requestId===c.requestId&&r.projectId===focus.projectId&&r.punchId===focus.id&&
 typeof r.afterEvidenceId==='string'&&!!r.afterEvidenceId&&r.reference===c.reference&&r.observed===c.observed&&r.version===c.expectedVersion+1&&r.status==='ready';
}
export function ConstructionFieldPunch({tenantId,focus,canWrite,openOriginal,onWorkPending}:{tenantId:string;focus:Focus;canWrite:boolean;openOriginal:()=>void;onWorkPending?:(pending:boolean)=>void}){
 const [row,setRow]=useState<Row>(),[dirty,setDirty]=useState(false),[busy,setBusy]=useState(false),[pending,setPending]=useState<Command>(),[saved,setSaved]=useState<Receipt>(),[notice,setNotice]=useState(''),[error,setError]=useState('');
 const [blockOpen,setBlockOpen]=useState(false),[blockReason,setBlockReason]=useState(''),[blockPending,setBlockPending]=useState<BlockCommand>(),[blockSaved,setBlockSaved]=useState(false);
 const active=useRef<AbortController|null>(null),write=useRef(canWrite),form=useRef<HTMLFormElement>(null);write.current=canWrite;
 const path=base+'/projects/'+encodeURIComponent(focus.projectId)+'/punch-list/'+encodeURIComponent(focus.id);
 useEffect(()=>()=>active.current?.abort(),[]);
 useEffect(()=>{onWorkPending?.(dirty||busy||!!pending||blockOpen||!!blockPending);},[dirty,busy,pending,blockOpen,blockPending,onWorkPending]);
 useEffect(()=>()=>onWorkPending?.(false),[onWorkPending]);
 async function request(signal:AbortSignal,url:string,body?:Command|BlockCommand,method='POST'){
  if(signal.aborted||getActiveTenantId()!==tenantId||body&&!write.current)throw Error('Reopen the current organization and assigned punch item.');
  const res=await fetch(url,{method:body?method:'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  const packet:unknown=await res.json();
  if(signal.aborted||getActiveTenantId()!==tenantId||!object(packet))throw Error('Current organization or native response could not be verified.');
  if(!res.ok)throw new Rejected(res.status,str(packet,'error')||'The assigned punch request was refused.');
  if(!res.headers.get('cache-control')?.includes('no-store'))throw Error('The exact private punch response was not verified.');
  return packet;
 }
 async function current(signal:AbortSignal,expected:number){
  const packet=await request(signal,base+'/punch-agenda');
  if(!Array.isArray(packet.rows)||packet.rows.length>200||typeof packet.truncated!=='boolean')throw Error('The native work list is unavailable.');
  const selected=packet.rows.filter(r=>object(r)&&r.id===focus.id&&r.projectId===focus.projectId&&r.version===expected&&r.ownAssignment===true);
  if(selected.length!==1||!object(selected[0]))throw Error('The exact assignment changed or is not visible. Open the original job or refresh your field day.');
  return selected[0];
 }
 function run(fn:(signal:AbortSignal)=>Promise<void>){
  if(active.current)return;const c=new AbortController();active.current=c;setBusy(true);setError('');setNotice('');
  void fn(c.signal).catch(e=>{if(!c.signal.aborted&&getActiveTenantId()===tenantId)setError(e instanceof Error?e.message:'Assigned punch work unavailable.');}).finally(()=>{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}});
 }
 function load(){if(dirty||pending||saved||blockOpen||blockPending||blockSaved)return;setRow(undefined);run(async signal=>{const r=await current(signal,focus.version);if(!['open','rework','ready'].includes(str(r,'status')))throw Error('This work requires the original native job.');setRow(r);});}
 async function complete(signal:AbortSignal,cmd:Command,r:unknown){
  if(!exactReceipt(r,focus,cmd))throw Error('Original after-work receipt unconfirmed. Recheck or retry only this exact command.');
  setSaved(r);setPending(undefined);setDirty(false);form.current?.reset();setRow(undefined);
  setNotice('Exact actual after-work reference submitted for independent manager review. No official result or original file validation occurred.');
  try{const latest=await current(signal,r.version);if(latest.status!=='ready'||latest.afterReference!==r.reference)throw Error('Changed work');setRow(latest);}
  catch{if(!signal.aborted)setNotice('Exact original after-work receipt saved. Current review may have changed; refresh the original field day before further work.');}
 }
 function recheck(){if(!pending)return;const cmd=pending;run(async signal=>{const result=await request(signal,path+'/capture-receipts/'+encodeURIComponent(cmd.requestId));await complete(signal,cmd,result.receipt);});}
 function send(cmd:Command,retry:boolean){if(!write.current||active.current)return;setPending(cmd);
  run(async signal=>{
   if(!retry){try{const latest=await current(signal,cmd.expectedVersion);if(latest.canSubmit!==true||latest.openBlockerId)throw Error('The native assignment no longer accepts this proof.');}catch(e){setPending(undefined);throw e;}}
   try{const result=await request(signal,path+'/capture-after-work',cmd);await complete(signal,cmd,result.receipt);}
   catch(e){
    if(!retry&&e instanceof Rejected&&[400,401,403,404,409].includes(e.status)){setPending(undefined);throw e;}
    const original=await request(signal,path+'/capture-receipts/'+encodeURIComponent(cmd.requestId));await complete(signal,cmd,original.receipt);
   }
  });
 }
 async function verifyBlock(signal:AbortSignal,cmd:BlockCommand,original?:unknown){
  const latest=await current(signal,cmd.expectedVersion+1);
  if(!str(latest,'openBlockerId')||latest.blockerReason!==cmd.reason||!['open','rework'].includes(str(latest,'status'))||latest.canSubmit!==false)
   throw Error('Exact blocker outcome is unconfirmed. Check the original item; no repeat action will be sent.');
  const direct=object(original)&&original.id===focus.id&&original.version===cmd.expectedVersion+1&&original.status===latest.status&&object(original.data)&&original.data.projectId===focus.projectId&&original.data.openBlockerId===latest.openBlockerId&&original.data.blockerReason===cmd.reason;
  setRow(latest);setBlockSaved(true);setBlockPending(undefined);setBlockOpen(false);setBlockReason('');
  setNotice(direct?'Exact field blocker recorded. Independent manager resolution is required.':'Current saved blocker confirmed. Original submission identity is not inferred; no action was repeated.');
 }
 function reportBlock(e:FormEvent<HTMLFormElement>){e.preventDefault();
  if(!row||row.canSubmit!==true||!canWrite||busy||active.current||blockPending||blockReason.trim().length<4)return;
  const cmd:BlockCommand={action:'report_blocker',expectedVersion:focus.version,reason:blockReason.trim()};
  run(async signal=>{
   const latest=await current(signal,cmd.expectedVersion);if(latest.canSubmit!==true||latest.openBlockerId||!write.current)throw Error('This exact assignment no longer accepts a blocker.');
   setBlockPending(cmd);
   let receipt:unknown;
   try{const result=await request(signal,path,cmd,'PATCH');receipt=result.record;}catch{/* Read current exact saved state before any other action. */}
   await verifyBlock(signal,cmd,receipt);
  });
 }
 function submit(e:FormEvent<HTMLFormElement>){e.preventDefault();if(!row||row.canSubmit!==true||pending||saved||blockOpen||blockPending||blockSaved||!canWrite||active.current)return;const f=new FormData(e.currentTarget);
  const title=String(f.get('title')??'').trim(),reference=String(f.get('reference')??'').trim(),observation=String(f.get('observation')??'').trim(),observed=String(f.get('observed')??''),category=String(f.get('category')??'');
  if(title.length<2||reference.length<2||observation.length<6||!observed||!['correction','photo_reference','report_reference'].includes(category)||f.get('confirmed')!=='on')return;
  send({requestId:crypto.randomUUID(),expectedVersion:focus.version,title,reference,observation,observed,category,confirmedActualReference:true},false);
 }
 return <section aria-label="Exact assigned field punch repair" style={{...cardStyle,...stack,padding:space.sm}}>
  <strong>Exact assigned punch repair</strong><p>Record your actual later observation and opaque reference for this repair. The original proof and independent manager review remain in the native job.</p>
  <button type="button" style={buttonStyles.secondary} disabled={busy||dirty||!!pending||!!saved||blockOpen||!!blockPending||blockSaved} onClick={load}>Load exact assigned punch repair</button>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
  {row&&<div style={stack}><strong>{str(row,'jobTitle')} / {str(row,'title')}</strong><p>{str(row,'location')} / {str(row,'trade')} / {str(row,'status')}<br/>{str(row,'instructions')}</p><p>Before reference: {str(row,'beforeReference')}{!!str(row,'afterReference')&&<> / After reference: {str(row,'afterReference')}</>}</p>{!!str(row,'reviewNote')&&<p>Prior review: {str(row,'reviewNote')}</p>}{!!str(row,'openBlockerId')&&<p>Work blocked: {str(row,'blockerReason')||'Recorded blocker'}. Manager resolution is required before submitting completion.</p>}</div>}
  {row?.canSubmit===true&&canWrite&&!saved&&!pending&&!blockSaved&&<button type="button" style={buttonStyles.secondary} disabled={busy||dirty||!!blockPending} onClick={()=>setBlockOpen(v=>!v)}>{blockOpen?'Cancel blocker entry':'Report actual punch work blocker'}</button>}
  {blockOpen&&!blockPending&&<form onSubmit={reportBlock} style={stack}><label>Actual punch blocker observation<textarea required minLength={4} maxLength={750} style={field} value={blockReason} disabled={busy} onChange={e=>setBlockReason(e.target.value)}/></label><button type="submit" style={buttonStyles.primary} disabled={busy||blockReason.trim().length<4}>Record exact punch work blocker</button><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>{setBlockReason('');setBlockOpen(false);}}>Discard unsaved blocker</button></form>}
  {blockPending&&<div style={stack}><p>Original blocker response unconfirmed. No repeat action will be sent.</p><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>run(signal=>verifyBlock(signal,blockPending))}>Recheck original punch blocker</button><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={openOriginal}>Inspect original punch item without repeating blocker</button></div>}
  {row?.canSubmit===true&&canWrite&&!saved&&!blockOpen&&!blockPending&&!blockSaved&&<form ref={form} onSubmit={submit} onChange={()=>setDirty(true)} style={stack}>
   <fieldset disabled={busy||!!pending} style={{...stack,padding:0,border:0,margin:0}}>
    <label>Actual after-work title<input name="title" style={field} required maxLength={160}/></label>
    <label>Actual observed date<input name="observed" type="date" style={field} required/></label>
    <label>After-work evidence category<select name="category" required style={field}><option value="">Choose category</option><option value="correction">Correction reference</option><option value="photo_reference">Photo reference</option><option value="report_reference">Report reference</option></select></label>
    <label>Actual after-work reference<input name="reference" style={field} required maxLength={240}/></label>
    <label>Actual after-work findings<textarea name="observation" style={field} required maxLength={750}/></label>
    <label><input name="confirmed" type="checkbox" required/> I recorded my actual later observation and reference for this exact assigned punch repair.</label>
   </fieldset>
   {!pending&&<><button type="submit" style={buttonStyles.primary} disabled={busy}>Record actual punch proof and submit</button><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>{form.current?.reset();setDirty(false);}}>Discard unsaved punch draft</button></>}
  </form>}
  {pending&&<div style={stack}><strong>Original proof {pending.reference} awaiting exact confirmation</strong><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={recheck}>Recheck original punch capture receipt</button><button type="button" style={buttonStyles.secondary} disabled={busy||!canWrite} onClick={()=>send(pending,true)}>Retry same original punch capture</button><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={openOriginal}>Inspect original punch item without repeating proof</button></div>}
  {blockSaved&&row&&<p>Recorded blocker reference: {str(row,'openBlockerId')} / revision {String(row.version)}. Completion remains separate.</p>}
  {saved&&<p>Verified original receipt: {saved.reference} / {saved.observed} / revision {saved.version}. Independently reviewed acceptance is separate.</p>}
  {!pending&&!blockPending&&<button type="button" style={buttonStyles.secondary} disabled={busy||dirty||blockOpen} onClick={openOriginal}>Open original punch item and recorded references</button>}
 </section>;
}