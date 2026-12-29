'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {useAuth} from '@/components/AuthProvider';
type Component={id:string;name:string;description:string|null;status:string;version:number};
type Incident={id:string;title:string;description:string;severity:string;status:string;version:number};
type Detail={page:{id:string;title:string;public:boolean;public_slug:string;version:number};components:Component[];incidents:Incident[];truncated:boolean};
const choices=['operational','degraded','partial_outage','major_outage','maintenance'];
const severity=['maintenance','minor','major','critical'];
const label=(v:string)=>v.replaceAll('_',' ');
const base='/api/modules/techdeck/status';
export default function TechDeckStatusWork({tenantKey,pageId,onSaved}:{tenantKey:string;pageId:string;onSaved:()=>void}){
 const {user,captureIdentity}=useAuth();
 const [detail,setDetail]=useState<Detail>(),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [pending,setPending]=useState<{id:string;expectedVersion:number;status:string}>();
 const [creationUnconfirmed,setCreationUnconfirmed]=useState(false);
 const controller=useRef<AbortController|null>(null);
 useEffect(()=>()=>controller.current?.abort(),[tenantKey,pageId,user]);
 const field={display:'grid',gap:6,minWidth:0,overflowWrap:'anywhere' as const};
 const path='/pages/'+encodeURIComponent(pageId)+'/work';
 async function request(signal:AbortSignal,suffix:string,method='GET',payload?:object){
  if(signal.aborted||getActiveTenantId()!==tenantKey)throw Error('The active organization changed.');
  const response=await fetch(base+suffix,{signal,method,credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantKey,'Content-Type':'application/json'},...(payload?{body:JSON.stringify(payload)}:{})});
  const data=await response.json();
  if(signal.aborted||getActiveTenantId()!==tenantKey)throw Error('The active organization changed.');
  if(!response.ok)throw Error('The current native status record could not be confirmed.');
  if(method==='GET'&&!response.headers.get('cache-control')?.includes('no-store'))throw Error('The exact private details could not be verified.');
  return data;
 }
 async function read(signal:AbortSignal):Promise<Detail>{
  const d=await request(signal,path) as Detail;
  if(d?.page?.id!==pageId||typeof d.page.public!=='boolean'||!Number.isSafeInteger(d.page.version)||!Array.isArray(d.components)||d.components.length>100||!Array.isArray(d.incidents)||d.incidents.length>100||typeof d.truncated!=='boolean'||
    d.components.some(r=>!r.id||!Number.isSafeInteger(r.version)||!choices.includes(r.status))||d.incidents.some(r=>!r.id||!Number.isSafeInteger(r.version)))throw Error('The exact native page detail could not be verified.');
  return d;
 }
 async function run(fn:(signal:AbortSignal,current:()=>boolean)=>Promise<void>){
  if(!user||controller.current||getActiveTenantId()!==tenantKey)return;
  const c=new AbortController(),identityCurrent=captureIdentity(user);controller.current=c;setBusy(true);setError('');setNotice('');
  const current=()=>!c.signal.aborted&&getActiveTenantId()===tenantKey&&identityCurrent();
  try{await fn(c.signal,current);}catch(e){if(current())setError(e instanceof Error?e.message:'Status work could not be confirmed.');}
  finally{if(controller.current===c){controller.current=null;if(current())setBusy(false);}}
 }
 async function check(c:AbortSignal,current:()=>boolean,p?:typeof pending){
  const d=await read(c);if(!current())return;
  setDetail(d);
  if(creationUnconfirmed){setCreationUnconfirmed(false);setNotice('Current records reloaded. Inspect them before creating a new record; the original creation was not confirmed.');}
  if(p){const r=d.components.find(x=>x.id===p.id&&x.version===p.expectedVersion+1&&x.status===p.status);
   setPending(undefined);if(!r)throw Error('The requested exact status was not confirmed. Review the new record before another deliberate update.');
   setNotice('Exact current component status confirmed: '+label(p.status)+'. No monitoring probe or notification was sent.');onSaved();}
 }
 function update(e:FormEvent<HTMLFormElement>,row:Component){
  e.preventDefault();if(!detail||pending||creationUnconfirmed||controller.current)return;
  const f=new FormData(e.currentTarget),status=String(f.get('status')??'');
  if(!f.get('observed')||!choices.includes(status)||status===row.status)return;
  const p={id:row.id,expectedVersion:row.version,status};setPending(p);
  void run(async(signal,current)=>{
   // Check the exact page visibility and version again before the user-authorized native change.
   const fresh=await read(signal);if(!current())return;
   if(fresh.page.public!==detail.page.public||fresh.page.version!==detail.page.version||!fresh.components.some(x=>x.id===row.id&&x.version===row.version&&x.status===row.status)){setDetail(fresh);setPending(undefined);throw Error('The page or component changed. Review the new status before saving.');}
   if(!current())return;
   try{await request(signal,'/components/'+encodeURIComponent(row.id),'PATCH',{expectedVersion:row.version,status});}catch{/* only read after an ambiguous write */}
   await check(signal,current,p);
  });
 }
 function create(e:FormEvent<HTMLFormElement>,kind:'components'|'incidents'){
  e.preventDefault();if(!detail||pending||creationUnconfirmed||controller.current)return;const form=e.currentTarget,f=new FormData(form);
  const title=String(f.get('title')??'').trim(),description=String(f.get('description')??'').trim(),status=String(f.get('status')??'');
  if(!title||!f.get('observed')||kind==='components'&&!choices.includes(status)||kind==='incidents'&&(!description||!severity.includes(status)))return;
  const original=detail;
  void run(async(signal,current)=>{
   const fresh=await read(signal);if(!current())return;
   if(fresh.page.public!==original.page.public||fresh.page.version!==original.page.version){setDetail(fresh);throw Error('The page visibility changed. Review the new page before saving.');}
   const payload=kind==='components'?{name:title,description,status}:{title,description,severity:status};
   setCreationUnconfirmed(true);form.reset();
   let saved:{id?:string;version?:number}|undefined;
   try{saved=await request(signal,'/pages/'+encodeURIComponent(pageId)+'/'+kind,'POST',payload);}catch{/* no repeated create after an ambiguous response */}
   const latest=await read(signal);if(!current())return;setDetail(latest);setCreationUnconfirmed(false);
   const exact=kind==='components'?latest.components.some(r=>r.id===saved?.id&&r.version===saved?.version&&r.name===title&&r.status===status):latest.incidents.some(r=>r.id===saved?.id&&r.version===saved?.version&&r.title===title&&r.description===description&&r.severity===status);
   if(!exact){form.reset();throw Error('The original creation could not be confirmed. Inspect the refreshed records before creating again.');}
   setNotice(kind==='components'?'Exact component record confirmed.':'Exact actual incident record confirmed.');form.reset();onSaved();
  });
 }
 return <section aria-label="Exact service status work" style={field}>
  <button type="button" disabled={busy} onClick={()=>void run((signal,current)=>check(signal,current,pending))}>{pending?'Recheck original component status':creationUnconfirmed?'Recheck unconfirmed creation':'Load exact status page work'}</button>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
  {detail&&<><strong>{detail.page.title} - {detail.page.public?'Public page':'Private page'}</strong><p>{detail.page.public?'Changes are visible on this already-public page. Enter only information intended for visitors.':'Changes stay on this private native page.'} Status is operator-reported, never an automatic probe result.</p>
    {detail.page.public&&/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(detail.page.public_slug)&&<a href={'/public/techdeck/status/'+detail.page.public_slug} target="_blank" rel="noopener noreferrer">View existing public status page</a>}
    {detail.truncated&&<p>First 100 components and incidents shown. Additional records may exist.</p>}
    <h4>Service components</h4>{detail.components.length===0&&<p>No components recorded.</p>}
    {detail.components.map(row=><form key={row.id+':'+row.version} style={field} onSubmit={e=>update(e,row)}>
      <strong>{row.name}: {label(row.status)}</strong>
      <label>Observed status for {row.name}<select name="status" defaultValue="" required disabled={busy||!!pending||creationUnconfirmed}><option value="">Select actual observed state</option>{choices.filter(s=>s!==row.status).map(s=><option key={s} value={s}>{label(s)}</option>)}</select></label>
      <label><input type="checkbox" name="observed" required disabled={busy||!!pending||creationUnconfirmed}/> I verified the actual status and approve this {detail.page.public?'public':'private'} change.</label>
      <button disabled={busy||!!pending||creationUnconfirmed}>Save observed status</button>
    </form>)}
    <details><summary>Add a real service component</summary><form style={field} onSubmit={e=>create(e,'components')}>
      <label>Component name<input name="title" required maxLength={160}/></label><label>Component description<textarea name="description" maxLength={4000}/></label>
      <label>Actual initial status<select name="status" required defaultValue=""><option value="">Choose actual status</option>{choices.map(s=><option key={s} value={s}>{label(s)}</option>)}</select></label>
      <label><input type="checkbox" name="observed" required/> I verified this component and approve this {detail.page.public?'public':'private'} record.</label><button disabled={busy||!!pending||creationUnconfirmed}>Add observed component</button>
    </form></details>
    <h4>Recorded incidents</h4>{detail.incidents.length===0&&<p>No actual incidents recorded.</p>}{detail.incidents.map(r=><article key={r.id}><strong>{r.title} - {label(r.status)}</strong><p>{r.severity}: {r.description}</p></article>)}
    <details><summary>Record an actual incident</summary><form style={field} onSubmit={e=>create(e,'incidents')}>
      <label>Actual incident title<input name="title" required maxLength={200}/></label><label>Observed incident description<textarea name="description" required maxLength={8000}/></label>
      <label>Actual severity<select name="status" defaultValue="" required><option value="">Choose actual severity</option>{severity.map(s=><option key={s} value={s}>{label(s)}</option>)}</select></label>
      <label><input type="checkbox" name="observed" required/> I verified this actual incident and approve this {detail.page.public?'public':'private'} record.</label>
      <button disabled={busy||!!pending||creationUnconfirmed}>Record observed incident</button>
    </form></details>
  </>}
 </section>;
}
