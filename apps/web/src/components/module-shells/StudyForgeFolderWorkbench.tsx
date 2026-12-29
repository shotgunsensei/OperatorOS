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
export default function StudyForgeFolderWorkbench({tenantId,sets,folders,canWrite,disabled,onChanged,onRefresh}:{tenantId:string;sets:SetRow[];folders:Folder[];canWrite:boolean;disabled:boolean;onChanged:(rows:Placement[])=>void;onRefresh:()=>void}){
 const [selected,setSelected]=useState<Entry[]>([]),[destination,setDestination]=useState<string>(''),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[pending,setPending]=useState<Command|null>(null),[notice,setNotice]=useState(''),[error,setError]=useState('');
 const active=useRef<AbortController|null>(null);useEffect(()=>()=>active.current?.abort(),[]);
 const name=(id:string|null)=>id===null?'Unfiled':folders.find(f=>f.id===id)?.name??'Unavailable folder';
 const target=destination==='unfiled'?null:folders.find(f=>f.id===destination);
 const stale=selected.some(e=>!sets.some(s=>s.id===e.setId&&s.folderId===e.sourceFolderId&&s.version===e.expectedVersion));
 const invalid=destination===''||destination!=='unfiled'&&!target||selected.some(e=>e.sourceFolderId===(target?.id??null));
 const locked=busy||disabled||!!pending||!canWrite;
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
 function submit(){if(locked||stale||invalid||!selected.length||!confirmed)return;void execute({destinationFolderId:target?.id??null,destinationVersion:target?.version??null,entries:selected},false);}
 return <section style={panel} aria-label="Personal study library organizer">
 <header style={{...panel,background:'linear-gradient(105deg,#161025ed,#2b1b4599),url(/app-brand/studyforge-ai-hero.webp) center/cover #25183d'}}><small>STUDYFORGE / PERSONAL LIBRARY</small><h3 style={{margin:0}}><FolderOpen size={18}/> Organize a whole study project</h3><p style={{margin:0}}>Move selected saved sets into an existing personal folder in one action. No regeneration, new activity or sharing.</p></header>
 <div style={{display:'grid',gap:6,gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,130px),1fr))'}}>{[{id:null,name:'Unfiled',color:'#a78bfa'},...folders].map(f=><article key={f.id??'unfiled'} style={{...panel,borderLeft:'4px solid '+(/^#[0-9a-f]{6}$/i.test(f.color)?f.color:'#a78bfa')}}><strong>{f.name}</strong><small>{sets.filter(s=>(s.folderId??null)===f.id).length} loaded sets</small></article>)}</div>
 {notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}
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
