'use client';
import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {FolderOpen,Layers3} from 'lucide-react';
import {getActiveTenantId} from '@/lib/auth';
type SetRow={id:string;title:string;folderId:string|null;version:number;status:string;course?:string|null};
type Folder={id:string;name:string;color:string;version:number};
type Entry={setId:string;sourceFolderId:string|null;expectedVersion:number};
type Command={destinationFolderId:string|null;destinationVersion:number|null;entries:Entry[]};
type Placement={setId:string;folderId:string|null;version:number};
type Result={destinationFolderId:string|null;destinationVersion:number|null;sets:Placement[];verifiedCurrentPlacement:boolean};
const panel:CSSProperties={display:'grid',gap:10,minWidth:0,maxWidth:'100%',boxSizing:'border-box',overflowWrap:'anywhere',padding:12,border:'1px solid #8976b1',borderRadius:10,background:'#171427',color:'#f5f3ff'};
const button:CSSProperties={minHeight:44,minWidth:0,maxWidth:'100%',boxSizing:'border-box',whiteSpace:'normal',padding:9,border:'1px solid #bea4ff',borderRadius:7,background:'#342750',color:'#fff'};
const field:CSSProperties={width:'100%',minWidth:0,maxWidth:'100%',boxSizing:'border-box',minHeight:44,padding:8,border:'1px solid #9589b0',borderRadius:7,background:'#0b0a13',color:'#fff'};
export default function StudyForgeFolderWorkbench({tenantId,sets,folders,canWrite,disabled,onChanged,onRefresh,onFolderChanged}:{tenantId:string;sets:SetRow[];folders:Folder[];canWrite:boolean;disabled:boolean;onChanged:(rows:Placement[])=>void;onRefresh:()=>void;onFolderChanged?:(folder:Folder)=>void}){
 const [selected,setSelected]=useState<Entry[]>([]),[destination,setDestination]=useState<string>(''),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[pending,setPending]=useState<Command|null>(null),[notice,setNotice]=useState(''),[error,setError]=useState('');
 const [edit,setEdit]=useState<{folder:Folder;name:string;color:string}|null>(null);
 const [folderPending,setFolderPending]=useState<{folder:Folder;name:string;color:string}|null>(null);
 const [retire,setRetire]=useState<Folder|null>(null),[retirePending,setRetirePending]=useState(false);
 const active=useRef<AbortController|null>(null);useEffect(()=>()=>active.current?.abort(),[]);useEffect(()=>{if(!canWrite){active.current?.abort();setEdit(null);setFolderPending(null);setRetire(null);setRetirePending(false);setBusy(false);active.current=null;}},[canWrite]);
 const name=(id:string|null)=>id===null?'Unfiled':folders.find(f=>f.id===id)?.name??'Unavailable folder';
 const target=destination==='unfiled'?null:folders.find(f=>f.id===destination);
 const stale=selected.some(e=>!sets.some(s=>s.id===e.setId&&s.folderId===e.sourceFolderId&&s.version===e.expectedVersion));
 const invalid=destination===''||destination!=='unfiled'&&!target||selected.some(e=>e.sourceFolderId===(target?.id??null));
 const locked=busy||disabled||!!pending||!canWrite||!!edit||!!folderPending||!!retire;
 function toggle(row:SetRow){setConfirmed(false);setSelected(current=>current.some(e=>e.setId===row.id)?current.filter(e=>e.setId!==row.id):current.length<20?[...current,{setId:row.id,sourceFolderId:row.folderId??null,expectedVersion:row.version}]:current);}
 async function execute(command:Command,verify:boolean){
  if(active.current||disabled||(!verify&&!canWrite))return;
  const c=new AbortController();active.current=c;setBusy(true);setError('');setNotice('');if(!verify)setPending(command);
  try{
   if(getActiveTenantId()!==tenantId)throw Error('Scope changed');
   const r=await fetch('/api/modules/studyforge-ai/study-sets/organize'+(verify?'/verify':''),{method:verify?'POST':'PUT',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId},body:JSON.stringify(command)});
   if(getActiveTenantId()!==tenantId||!r.headers.get('cache-control')?.includes('no-store'))throw Error('Scope or response changed');
   if(!r.ok){if([400,401,403,409].includes(r.status)&&!verify){setPending(null);setConfirmed(false);}throw Error(verify?'Current exact placement could not be verified; do not repeat this move automatically.':'The exact library placement could not be confirmed.');}
   const d=await r.json() as Result;
   if(c.signal.aborted||getActiveTenantId()!==tenantId)return;
   if(d.destinationFolderId!==command.destinationFolderId||d.destinationVersion!==command.destinationVersion||d.verifiedCurrentPlacement!==verify||!Array.isArray(d.sets)||d.sets.length!==command.entries.length||command.entries.some((e,i)=>d.sets[i]?.setId!==e.setId||d.sets[i]?.folderId!==command.destinationFolderId||d.sets[i]?.version!==e.expectedVersion+1))throw Error('Unconfirmed placement');
   onChanged(d.sets);setPending(null);setSelected([]);setConfirmed(false);setNotice(verify?'Exact current folder placement verified; no second move issued.':'Selected native study sets moved together. Learning material and history remain unchanged.');
  }catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Could not confirm the placement.');}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 async function saveFolder(verify:boolean){
  const command=verify?folderPending:edit;
  if(!command||active.current||disabled||!canWrite||!command.name.trim()||!/^#[0-9a-f]{6}$/i.test(command.color))return;
  const input={name:command.name.trim(),color:command.color,expectedVersion:command.folder.version};
  const c=new AbortController();active.current=c;setBusy(true);setError('');setNotice('');if(!verify)setFolderPending(command);
  try{
   if(getActiveTenantId()!==tenantId)throw Error('Scope changed');
   const r=await fetch('/api/modules/studyforge-ai/folders/'+encodeURIComponent(command.folder.id),{method:verify?'GET':'PATCH',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenantId,...(!verify?{'Content-Type':'application/json'}:{})},...(!verify?{body:JSON.stringify(input)}:{})});
   if(getActiveTenantId()!==tenantId||!r.headers.get('cache-control')?.includes('no-store'))throw Error('Scope or response changed');
   if(!r.ok){if([400,401,403,404,409].includes(r.status)&&!verify){setFolderPending(null);setEdit(null);onRefresh();}throw Error('Folder revision was not confirmed. Review the current library.');}
   const saved=await r.json() as Folder;
   if(c.signal.aborted||getActiveTenantId()!==tenantId)return;
   if(saved.id!==command.folder.id||saved.version!==command.folder.version+1||saved.name!==input.name||saved.color!==input.color)throw Error('Exact saved folder revision not confirmed. Reload the library before another change.');
   onFolderChanged?.(saved);if(!onFolderChanged)onRefresh();setEdit(null);setFolderPending(null);setNotice(verify?'Exact current folder revision verified; no second update issued.':'Personal folder updated. Saved sets and learning history are unchanged.');
  }catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Could not confirm folder revision.');}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 async function retireFolder(verify:boolean){
  const f=retire;if(!f||active.current||disabled||!canWrite)return;
  const c=new AbortController();active.current=c;setBusy(true);setError('');setNotice('');setRetirePending(true);
  try{
   if(getActiveTenantId()!==tenantId)throw Error('Scope changed');
   const r=await fetch('/api/modules/studyforge-ai/folders/'+encodeURIComponent(f.id)+'/empty-retirement',{method:verify?'GET':'POST',cache:'no-store',credentials:'same-origin',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenantId,...(!verify?{'Content-Type':'application/json'}:{})},...(!verify?{body:JSON.stringify({expectedVersion:f.version,confirmEmptyRetirement:true})}:{})});
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||getActiveTenantId()!==tenantId)throw Error('Empty-folder retirement not confirmed. A folder containing saved material cannot be retired here.');
   const result=await r.json() as Folder&{retiredEmpty:boolean};
   if(c.signal.aborted||getActiveTenantId()!==tenantId)return;
   if(result.id!==f.id||result.version!==f.version+1||result.name!==f.name||result.color!==f.color||result.retiredEmpty!==true)throw Error('Exact retirement not confirmed.');
   setRetire(null);setRetirePending(false);onRefresh();setNotice(verify?'Current exact retired empty folder state verified without a second write.':'Exact empty folder retired; saved study material and history are unchanged.');
  }catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Retirement not confirmed.');}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 function submit(){if(locked||stale||invalid||!selected.length||!confirmed)return;void execute({destinationFolderId:target?.id??null,destinationVersion:target?.version??null,entries:selected},false);}
 return <section style={panel} aria-label="Personal study library organizer">
 <header style={{...panel,background:'linear-gradient(105deg,#161025ed,#2b1b4599),url(/app-brand/studyforge-ai-hero.webp) center/cover #25183d'}}><small>STUDYFORGE / PERSONAL LIBRARY</small><h3 style={{margin:0}}><FolderOpen size={18}/> Organize a whole study project</h3><p style={{margin:0}}>Move selected saved sets into an existing personal folder in one action. No regeneration, new activity or sharing.</p></header>
 <div style={{display:'grid',gap:6,gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,130px),1fr))'}}>{[{id:null,name:'Unfiled',color:'#a78bfa'},...folders].map(f=><article key={f.id??'unfiled'} style={{...panel,borderLeft:'4px solid '+(/^#[0-9a-f]{6}$/i.test(f.color)?f.color:'#a78bfa')}}><strong>{f.name}</strong><small>{sets.filter(s=>(s.folderId??null)===f.id).length} loaded sets</small>{f.id&&canWrite&&<button type="button" style={button} disabled={locked} onClick={()=>{const folder=folders.find(item=>item.id===f.id);if(folder){setEdit({folder,name:folder.name,color:/^#[0-9a-f]{6}$/i.test(folder.color)?folder.color:'#a78bfa'});setNotice('');setError('');}}}>Edit folder {f.name}</button>}{f.id&&canWrite&&!sets.some(s=>s.folderId===f.id)&&<button type="button" style={button} disabled={locked} onClick={()=>{const target=folders.find(item=>item.id===f.id);if(target){setRetire(target);setError('');setNotice('');}}}>Retire empty folder {f.name}</button>}</article>)}</div>
 {notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}
 {canWrite&&retire&&<article style={panel}><strong>Retire {retire.name}?</strong><p>The server must verify the exact saved folder version and confirm no study set, including archived material, references it. No material is moved or deleted.</p>
 {!retirePending?<button type="button" style={button} disabled={busy||disabled} onClick={()=>void retireFolder(false)}>Confirm empty-folder retirement</button>:<button type="button" style={button} disabled={busy||disabled} onClick={()=>void retireFolder(true)}>Check original retirement result</button>}
 <button type="button" style={button} disabled={busy} onClick={()=>{setRetire(null);setRetirePending(false);onRefresh();}}>Reload library without repeating retirement</button></article>}
 {canWrite&&edit&&!folderPending&&<form style={panel} onSubmit={event=>{event.preventDefault();void saveFolder(false);}}>
  <h4 style={{margin:0}}>Revise personal folder</h4><p>Exact saved folder version {edit.folder.version}. This changes the label and color only, not the study material.</p>
  <label>Folder name<input style={field} value={edit.name} maxLength={160} required disabled={busy||disabled} onChange={event=>setEdit({...edit,name:event.target.value})}/></label>
  <label>Folder color<input style={{...field,height:48}} type="color" value={edit.color} disabled={busy||disabled} onChange={event=>setEdit({...edit,color:event.target.value})}/></label>
  <div style={{...panel,borderLeft:'5px solid '+edit.color}}><strong>{edit.name||'Untitled'}</strong><small>Personal folder preview</small></div>
  <button type="submit" style={button} disabled={busy||disabled||!edit.name.trim()||(edit.name.trim()===edit.folder.name&&edit.color===edit.folder.color)||!folders.some(f=>f.id===edit.folder.id&&f.version===edit.folder.version)}>Save folder name and color</button>
  <button type="button" style={button} disabled={busy} onClick={()=>setEdit(null)}>Cancel folder edit</button>
 </form>}
 {canWrite&&folderPending&&<article style={panel}><strong>Folder revision not yet confirmed</strong><button type="button" style={button} disabled={busy||disabled} onClick={()=>void saveFolder(true)}>Check exact saved folder revision</button><button type="button" style={button} disabled={busy||disabled} onClick={()=>{setEdit(null);setFolderPending(null);onRefresh();setNotice('Reloading the library; previous revision remains unconfirmed.');}}>Reload without repeating folder update</button></article>}
 {pending?<article style={panel}><strong>Move outcome not yet confirmed</strong><p>Check the exact current destination and versions before another action.</p><button type="button" style={button} disabled={busy||disabled} onClick={()=>void execute(pending,true)}>Verify current saved folder placement</button><button type="button" style={button} disabled={busy||disabled} onClick={()=>{setPending(null);setSelected([]);setConfirmed(false);onRefresh();setNotice('Reloading the library; the previous move outcome remains unconfirmed.');}}>Reload library without repeating move</button></article>:<>
 <label>Destination folder<select style={field} value={destination} disabled={locked} onChange={e=>{setDestination(e.target.value);setConfirmed(false);}}><option value="">Choose destination</option><option value="unfiled">Unfiled</option>{folders.map(f=><option key={f.id} value={f.id}>{f.name}</option>)}</select></label>
 <div aria-label="Select exact study sets" style={{...panel,maxHeight:340,overflowY:'auto'}}>{sets.map(row=><label key={row.id} style={{display:'grid',gridTemplateColumns:'auto minmax(0,1fr)',gap:8,alignItems:'start',padding:7,borderBottom:'1px solid #5a4b76'}}><input type="checkbox" aria-label={'Select study set '+row.title} checked={selected.some(e=>e.setId===row.id)} disabled={locked||selected.length>=20&&!selected.some(e=>e.setId===row.id)} onChange={()=>toggle(row)}/><span><strong>{row.title}</strong><br/><small>{name(row.folderId??null)} / {row.course||'General'} / {row.status}</small></span></label>)}</div>
 <p><Layers3 size={17}/> {selected.length} of 20 selected{destination&&' / destination: '+(target?.name??'Unfiled')}</p>
 {stale&&<p role="alert">Selection changed. Clear the selection and review the current library.</p>}
 {invalid&&selected.length>0&&destination&&<p>Remove sets already in the destination before moving.</p>}
 <label style={{display:'flex',alignItems:'start',gap:7}}><input type="checkbox" checked={confirmed} disabled={locked||stale||invalid||!selected.length} onChange={e=>setConfirmed(e.target.checked)}/> Move these exact saved sets to this folder.</label>
 <button type="button" style={button} disabled={locked||stale||invalid||!selected.length||!confirmed} onClick={submit}>Move selected study sets</button><button type="button" style={button} disabled={locked||!selected.length} onClick={()=>{setSelected([]);setConfirmed(false);}}>Clear selected sets</button>
 </>}
 </section>;
}
