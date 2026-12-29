'use client';
import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {History,GitCompareArrows} from 'lucide-react';
import {getActiveTenantId} from '@/lib/auth';
type Version={id:string;versionNumber:number;contentSha256:string;changeNote?:string|null};
type Content=Record<string,unknown>;
type Historical={id:string;challengeId:string;versionNumber:number;contentSha256:string;content:Content};
const panel:CSSProperties={display:'grid',gridTemplateColumns:'minmax(0,1fr)',gap:10,minWidth:0,overflowWrap:'anywhere',padding:12,border:'1px solid #7465ae',borderRadius:10,background:'#161326',color:'#f5f3ff'};
const button:CSSProperties={minHeight:44,minWidth:0,maxWidth:'100%',boxSizing:'border-box',padding:'8px 12px',border:'1px solid #a5b4fc',background:'#292249',borderRadius:8,color:'#e0e7ff',fontWeight:800,cursor:'pointer',whiteSpace:'normal'};
const sectionLabels:Record<string,string>={description:'Scenario',briefing:'Learner briefing',symptoms:'Symptoms',evidence:'Evidence items',commands:'Investigation commands',events:'Event log',tickets:'Ticket history',rootCauseOptions:'Cause options',rootCause:'Expected cause',remediation:'Remediation',remediationKeywords:'Scoring terms',hints:'Hints'};
const stable=(value:unknown):string=>JSON.stringify(value&&typeof value==='object'&&!Array.isArray(value)?Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,JSON.parse(stable(v))])):Array.isArray(value)?value.map(v=>JSON.parse(stable(v))):value)??'null';
export default function FaultlineRevisionDesk({tenantId,challengeId,challengeVersion,currentRevision,versions,rawContent,disabled,onRestore,onFork}:{tenantId:string;challengeId:string;challengeVersion:number;currentRevision:number;versions:Version[];rawContent:string;disabled:boolean;onRestore:(raw:string,revision:number)=>void;onFork?:(raw:string,revision:number)=>void}){
 const [selected,setSelected]=useState(''),[historical,setHistorical]=useState<Historical|null>(null),[busy,setBusy]=useState(false),[confirmed,setConfirmed]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[]);
 useEffect(()=>setConfirmed(false),[rawContent]);
 const list=versions.filter(v=>v.versionNumber<currentRevision&&v.versionNumber>0&&/^[a-f0-9]{64}$/.test(v.contentSha256));
 const rawRef=useRef(rawContent);rawRef.current=rawContent;
 let current:Content|null=null;try{const parsed=JSON.parse(rawContent);if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))current=parsed;}catch{/* invalid unsaved editor input */}
 const changed=historical?Array.from(new Set([...Object.keys(current??{}),...Object.keys(historical.content)])).filter(k=>stable(current?.[k])!==stable(historical.content[k])):[];
 async function fetchExact(version:Version,signal:AbortSignal){
  if(getActiveTenantId()!==tenantId)throw Error('Scope changed');
  const response=await fetch('/api/modules/faultlinelab/authoring/challenges/'+encodeURIComponent(challengeId)+'/revisions/'+version.versionNumber+'?expectedChallengeVersion='+challengeVersion,{credentials:'same-origin',cache:'no-store',redirect:'error',signal,headers:{'X-Tenant-Id':tenantId}});
  if(!response.ok||getActiveTenantId()!==tenantId)throw Error('Revision unavailable');const data=await response.json(),r=data?.revision;
  if(getActiveTenantId()!==tenantId||data.challengeId!==challengeId||data.challengeVersion!==challengeVersion||r?.challengeId!==challengeId||r?.id!==version.id||r?.versionNumber!==version.versionNumber||r?.contentSha256!==version.contentSha256||!r?.content||typeof r.content!=='object'||Array.isArray(r.content))throw Error('Exact revision mismatch');
  return r as Historical;
 }
 function run(version:Version,restore:boolean,fork=false){
  if(active.current||disabled)return;const c=new AbortController();active.current=c;setBusy(true);setError('');setNotice('');
  void(async()=>{const startingRaw=rawRef.current,verified=await fetchExact(version,c.signal);if(c.signal.aborted)return;
   if(restore){if(startingRaw!==rawRef.current||!historical||stable(verified.content)!==stable(historical.content))throw Error('Editor or revision changed');(fork&&onFork?onFork:onRestore)(JSON.stringify(verified.content,null,2),verified.versionNumber);setConfirmed(false);setNotice('Historical content is in your unsaved editor. Make a distinct content edit before saving a revision.');}
   else{setHistorical(verified);setConfirmed(false);}
  })().catch(()=>{if(!c.signal.aborted){setHistorical(null);setConfirmed(false);setError('Could not verify this exact historical revision. Reload the current authoring workspace.');}}).finally(()=>{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}});
 }
 return <section aria-label="Private challenge revision recovery" style={panel}><header style={{...panel,background:'linear-gradient(100deg,#0a1028f5,#10163cb5),url(/app-brand/faultlinelab-hero.webp) center/cover #0a1028'}}><small>FAULTLINELAB / AUTHOR REVISION VAULT</small><h3 style={{margin:0}}><History size={18}/> Compare and recover saved content</h3><p>Load an exact earlier author revision into the working copy, then edit and save a new revision. For unchanged historical content, create a separate personal draft. Published cases and prior attempts remain unchanged.</p></header>
  {!list.length?<p>Save at least two revisions to compare an earlier version.</p>:<><label>Historical author revision<select value={selected} disabled={busy||disabled} onChange={e=>{const id=e.currentTarget.value;setSelected(id);setHistorical(null);setConfirmed(false);const v=list.find(v=>v.id===id);if(v)run(v,false);}}><option value="">Choose earlier revision</option>{list.map(v=><option key={v.id} value={v.id}>Revision {v.versionNumber}: {v.changeNote||'Saved content'}</option>)}</select></label>
  {historical&&<article style={panel}><h4><GitCompareArrows size={17}/> Revision {historical.versionNumber} vs current editor</h4><p>{current?changed.length+' changed content sections.':'The current editor is not valid JSON; restoring will replace that unsaved text.'}</p>{changed.map(k=><details key={k}><summary>{sectionLabels[k]??k}</summary><div style={panel}><strong>Current editor</strong><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',margin:0,maxHeight:200,overflow:'auto'}}>{JSON.stringify(current?.[k]??null,null,2)}</pre><strong>Saved revision {historical.versionNumber}</strong><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',margin:0,maxHeight:200,overflow:'auto'}}>{JSON.stringify(historical.content[k]??null,null,2)}</pre></div></details>)}
  <label style={{display:'flex',alignItems:'flex-start',gap:8}}><input style={{width:'auto'}} type="checkbox" checked={confirmed} disabled={busy||disabled} onChange={e=>setConfirmed(e.currentTarget.checked)}/> Replace the unsaved editor content with this exact earlier version; leave saved revisions intact.</label><button type="button" style={button} disabled={busy||disabled||!confirmed} onClick={()=>{const v=list.find(v=>v.id===selected);if(v)run(v,true);}}>Load earlier content into editor</button>{onFork&&<button type="button" style={button} disabled={busy||disabled||!confirmed} onClick={()=>{const v=list.find(v=>v.id===selected);if(v)run(v,true,true);}}>Start separate personal draft from earlier content</button>}</article>}</>}
  {busy&&<p role="status">Checking private native revision.</p>}{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
 </section>;
}
