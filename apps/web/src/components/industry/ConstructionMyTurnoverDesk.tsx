'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {ConstructionTurnoverFieldWork} from './ConstructionTurnoverFieldWork';
const stack={display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
type Work={projectId:string;projectTitle:string;itemId:string;title:string;due:string;sourceSha256:string;tailId:string;stage:'returned'|'ready'|'awaiting_review'|'needs_manager';canSubmit:boolean};
const stages={returned:'Returned for correction',ready:'Ready for actual preparation',awaiting_review:'Awaiting independent review',needs_manager:'Current assignment needs manager attention'};
const uuid=(v:unknown)=>typeof v==='string'&&/^[a-f0-9-]{36}$/i.test(v);
export function ConstructionMyTurnoverDesk({tenantId,canWrite}:{tenantId:string;canWrite:boolean}){
 const [opened,setOpened]=useState(false);return <section aria-label="My assigned turnover preparation" style={{...cardStyle,...stack,padding:space.sm}}><button type="button" style={buttonStyles.secondary} disabled={opened} onClick={()=>setOpened(true)}>{opened?'My assigned turnover tasks':'Open my assigned turnover tasks'}</button>{opened&&<Desk key={tenantId} tenantId={tenantId} canWrite={canWrite}/>}</section>;
}
function Desk({tenantId,canWrite}:{tenantId:string;canWrite:boolean}){
 const {user,captureIdentity}=useAuth(),[rows,setRows]=useState<Work[]>(),[selected,setSelected]=useState<Work>(),[pending,setPending]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[withheld,setWithheld]=useState(0),[truncated,setTruncated]=useState(false);
 const active=useRef<AbortController>(),key=JSON.stringify([tenantId,user?.id]),latest=useRef(key);latest.current=key;
 useEffect(()=>{active.current?.abort();active.current=undefined;setRows(undefined);setSelected(undefined);setPending(false);setBusy(false);setError('');setNotice('');setWithheld(0);setTruncated(false);return()=>active.current?.abort();},[key]);
 async function load(){
  if(active.current||selected||!user||getActiveTenantId()!==tenantId)return;const c=new AbortController(),identity=captureIdentity(user);active.current=c;setBusy(true);setRows(undefined);setError('');const still=()=>!c.signal.aborted&&identity()&&latest.current===key&&getActiveTenantId()===tenantId;
  try{const r=await fetch('/api/modules/permit-warranty/my-turnover-field-work',{signal:c.signal,cache:'no-store',credentials:'same-origin',redirect:'error',headers:{'X-Tenant-Id':tenantId}});if(!r.ok||!still()||!r.headers.get('cache-control')?.includes('no-store'))throw Error('Current assigned preparation work is unavailable.');
   const d=await r.json();if(!still()||!Array.isArray(d.work)||d.work.length>60||typeof d.truncated!=='boolean'||!Number.isSafeInteger(d.withheld)||d.withheld<0||d.work.some((w:Work)=>!uuid(w.projectId)||!uuid(w.itemId)||!uuid(w.tailId)||typeof w.projectTitle!=='string'||typeof w.title!=='string'||typeof w.due!=='string'||!Object.hasOwn(stages,w.stage)||typeof w.canSubmit!=='boolean'||w.canSubmit!==['ready','returned'].includes(w.stage)||!/^[a-f0-9]{64}$/.test(w.sourceSha256))||new Set(d.work.map((w:Work)=>w.projectId+':'+w.itemId)).size!==d.work.length)throw Error('The exact assigned preparation work could not be verified.');
   setRows(d.work);setWithheld(d.withheld);setTruncated(d.truncated);
  }catch(e){if(still())setError(e instanceof Error?e.message:'Current assigned preparation work is unavailable.');}finally{if(active.current===c){active.current=undefined;if(still())setBusy(false);}}
 }
 return <div style={stack}><p>Work from your actual assigned document or equipment preparation tasks across jobs. Open an exact current requirement, record real references and what you prepared, then send it for independent internal review. No owner handover or sign-off occurs.</p>
 <button type="button" style={buttonStyles.secondary} disabled={busy||!!selected} onClick={()=>void load()}>Load my exact turnover preparation</button>{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}{truncated&&<small>First 60 matching assignment records checked; this is a bounded desk.</small>}{withheld>0&&<small>Some prior assigned records are no longer current or verifiable.</small>}
 {rows?.length===0&&<p>No current assigned turnover preparation tasks.</p>}{!selected&&rows?.map(w=><article key={w.itemId} style={{...stack,borderTop:'1px solid currentColor'}}><strong>{w.projectTitle} / {w.title}</strong><small>Due {w.due} · {stages[w.stage]}</small><button type="button" style={w.canSubmit?buttonStyles.primary:buttonStyles.secondary} disabled={busy} onClick={()=>setSelected(w)}>{w.canSubmit?'Prepare this exact requirement':'Inspect this exact requirement'}</button></article>)}
 {selected&&<><strong>{selected.projectTitle} / {selected.title}</strong><button type="button" style={buttonStyles.secondary} disabled={pending} onClick={()=>{setSelected(undefined);setRows(undefined);}}>Close requirement and refresh desk</button><ConstructionTurnoverFieldWork key={selected.itemId+':'+selected.tailId} tenantId={tenantId} projectId={selected.projectId} itemId={selected.itemId} canWrite={canWrite&&selected.canSubmit} focus={{sourceSha256:selected.sourceSha256,tailId:selected.tailId}} onWorkPending={setPending} onSaved={()=>{}} onWorkerSubmitted={()=>{setSelected(undefined);setRows(undefined);setNotice('Exact actual preparation submitted for independent manager review. Reload your work to see its current state.');}}/></>}
 </div>;
}
