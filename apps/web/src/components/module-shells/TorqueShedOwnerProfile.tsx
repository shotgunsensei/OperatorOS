'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId,moduleShellApi} from '@/lib/auth';
import {GARAGE_COVERS,GARAGE_STYLES,type GarageAppearance} from './torqueshed-profile-appearance';
type Fields={displayName:string;bio:string;specialties:string;locality:string;region:string;countryCode:string;visibility:'private'|'tenant'};
type RecordView=Fields&{version:number};
const empty:RecordView={displayName:'',bio:'',specialties:'',locality:'',region:'',countryCode:'US',visibility:'private',version:0};
const input={width:'100%',minHeight:44,boxSizing:'border-box' as const,background:'#111417',color:'#fff',border:'1px solid #78716c',borderRadius:6,padding:8};
const fields=['displayName','specialties','bio','locality','region','countryCode'] as const;
const limits={displayName:100,specialties:500,bio:1000,locality:100,region:100,countryCode:2};
const names={displayName:'Builder name',specialties:'Workshop specialties',bio:'Your build story',locality:'City (optional)',region:'Region (optional)',countryCode:'Country code'};
const garageSpecialties=['Restoration','Engine building','Diagnostics & electrical','Street performance','Drag racing','Off-road & 4x4','Autocross & track','Bodywork & paint','Fabrication','Classic trucks','Daily drivers'] as const;
const normalize=(v:unknown)=>typeof v==='string'?v.normalize('NFKC').trim():'';
const from=(r:Record<string,any>|null):RecordView=>r?{...Object.fromEntries(fields.map(k=>[k,normalize(r[k])])),visibility:r.visibility,version:r.version} as RecordView:{...empty};
export default function TorqueShedOwnerProfile({tenant,actor,canWrite,appearance}:{tenant:string;actor:string;canWrite:boolean;appearance:GarageAppearance}){
 const [saved,setSaved]=useState<RecordView|null>(null),[draft,setDraft]=useState<RecordView|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const operation=useRef(0),alive=useRef(false),active=useRef(false);const accent=GARAGE_STYLES.find(s=>s.name===appearance.styleName)?.accent??GARAGE_STYLES[0].accent,cover=GARAGE_COVERS.find(c=>c.id===appearance.coverId)??GARAGE_COVERS[0];
 const action={minHeight:44,border:'1px solid '+accent,borderRadius:6,padding:'9px 12px',background:'#17191c',color:accent,fontWeight:800};
 const current=(n:number)=>alive.current&&operation.current===n&&getActiveTenantId()===tenant;
 const start=()=>{if(active.current||getActiveTenantId()!==tenant)return null;active.current=true;setBusy(true);setError('');setNotice('');return ++operation.current;};
 const finish=(n:number)=>{if(current(n)){active.current=false;setBusy(false);}};
 async function read(n:number){const r=await moduleShellApi.torqueshed.getCommunityProfile();if(!current(n)||r.viewerUserId!==actor||(r.profile&&(r.profile.userId!==actor||!Number.isSafeInteger(r.profile.version)||!['private','tenant'].includes(r.profile.visibility))))throw Error('Current profile could not be confirmed.');return from(r.profile);}
 async function load(){const n=start();if(n===null)return;setSaved(null);setDraft(null);try{const row=await read(n);if(current(n)){setSaved(row);setDraft(row);}}catch{if(current(n))setError('Could not verify your native builder profile. Reload before editing.');}finally{finish(n);}}
 useEffect(()=>{alive.current=true;void load();return()=>{alive.current=false;operation.current++;active.current=false;};},[tenant,actor]);
 async function save(e:FormEvent){e.preventDefault();if(!draft||!saved||!canWrite)return;const n=start();if(n===null)return;
  const payload={...Object.fromEntries(fields.map(k=>[k,normalize(draft[k])])) as Record<typeof fields[number],string>,countryCode:normalize(draft.countryCode).toUpperCase()||'US',visibility:draft.visibility,expectedVersion:saved.version};
  try{const response=await moduleShellApi.torqueshed.saveCommunityProfile(payload);if(!current(n)||response.userId!==actor||response.version!==saved.version+1)throw Error('Receipt mismatch');const row=await read(n);if(row.version!==response.version||row.visibility!==payload.visibility||fields.some(k=>row[k]!==normalize(payload[k])))throw Error('Readback mismatch');setSaved(row);setDraft(row);setNotice('Builder profile saved to your account and verified.');}
  catch{if(current(n)){setSaved(null);setDraft(null);setError('Save could not be confirmed or the profile changed. Reload the current profile before editing again.');}}finally{finish(n);}}
 const dirty=!!draft&&!!saved&&(draft.visibility!==saved.visibility||fields.some(k=>draft[k]!==saved[k]));
 const currentlySelected=(tag:string)=>draft?.specialties.split(',').some(v=>normalize(v).toLowerCase()===tag.toLowerCase())??false;
 function toggleSpecialty(tag:string){
  if(!draft||!canWrite||busy)return;
  const parts=draft.specialties.split(',').map(normalize).filter(Boolean);
  const next=currentlySelected(tag)?parts.filter(v=>v.toLowerCase()!==tag.toLowerCase()).join(', '):[...parts,tag].join(', ');
  if(next.length<=limits.specialties)setDraft({...draft,specialties:next});
 }
 return <section aria-label="Native builder profile" style={{gridColumn:'1/-1',display:'grid',gap:12,minWidth:0,background:'#151719',color:'#fff',border:'1px solid '+accent,borderRadius:10,padding:14,overflowWrap:'anywhere'}}>
  <header style={{padding:'clamp(16px,4vw,30px)',minWidth:0,borderBottom:'4px solid '+accent,borderRadius:7,background:`linear-gradient(90deg,#080a0cf5,#080a0caa),url("${cover.image}") ${cover.position}/cover`}}><small style={{color:accent,fontWeight:900,letterSpacing:'.12em'}}>BUILDER SPOTLIGHT / EDITORIAL PREVIEW</small><h2 style={{fontSize:'clamp(26px,5vw,42px)',fontStyle:'italic',margin:'8px 0'}}>{draft?.displayName||'Make this garage yours'}</h2><p style={{margin:'6px 0',color:accent,fontWeight:800}}>{draft?.specialties||'Your workshop specialties'}</p>{draft?.bio&&<p style={{whiteSpace:'pre-wrap'}}>{draft.bio}</p>}<div style={{display:'flex',flexWrap:'wrap',gap:8,marginTop:10}}><span style={{border:'1px solid '+accent,borderRadius:5,padding:'5px 8px',color:accent}}>{saved?saved.version?`Saved profile / revision ${saved.version}`:'New profile / not saved':'Profile not yet verified'}</span><span style={{border:'1px solid #a8a29e',borderRadius:5,padding:'5px 8px'}}>{saved?.version?saved.visibility==='tenant'?'Saved visibility: organization':'Saved visibility: private':saved?'Default: private (not saved)':'Visibility not yet verified'}</span></div><small>Native builder identity; editorial cover artwork stays local to this browser.</small></header>
  <p style={{margin:0}}>Set your saved builder name, specialties and story. Private is the default for a new profile. Organization visibility allows other members of this organization to view the profile; it does not publish your private vehicle records.</p>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
  <div style={{display:'flex',flexWrap:'wrap',gap:8}}>
  <button type="button" disabled={busy||dirty} style={action} onClick={()=>void load()}>Reload my builder profile</button>
  {dirty&&<button type="button" disabled={busy} style={action} onClick={()=>{if(saved)setDraft({...saved});setNotice('Unsaved profile edits discarded.');}}>Discard unsaved profile edits</button>}
  </div>{dirty&&<p role="status">Unsaved builder edits; the saved visibility and native profile remain unchanged.</p>}
  {draft&&saved&&<form aria-label="Edit builder profile" onSubmit={save} style={{display:'grid',gap:10,minWidth:0}}><fieldset disabled={busy||!canWrite} style={{minWidth:0,border:'1px solid '+accent,borderRadius:6,padding:10}}><legend>Build your workshop specialties</legend>
  <p style={{margin:'0 0 8px'}}>Choose the types of work you do, or write your own. These update the editable native specialties field, not a separate profile.</p>
  <div style={{display:'flex',flexWrap:'wrap',gap:8}}>{garageSpecialties.map(tag=><button key={tag} type="button" style={{...action,background:currentlySelected(tag)?'#34412f':'#17191c'}} aria-pressed={currentlySelected(tag)} onClick={()=>toggleSpecialty(tag)}>{tag}</button>)}</div>
  </fieldset>{fields.map(k=><label key={k} style={{display:'grid',gap:5}}>{names[k]}{k==='bio'||k==='specialties'?<textarea style={input} rows={k==='bio'?4:2} maxLength={limits[k]} disabled={busy||!canWrite} value={draft[k]} onChange={e=>setDraft({...draft,[k]:e.target.value})}/>:<input style={input} required={k==='displayName'} minLength={k==='displayName'?2:undefined} maxLength={limits[k]} disabled={busy||!canWrite} value={draft[k]} onChange={e=>setDraft({...draft,[k]:e.target.value})}/>}</label>)}<label>Profile visibility<select style={input} disabled={busy||!canWrite} value={draft.visibility} onChange={e=>setDraft({...draft,visibility:e.target.value as Fields['visibility']})}><option value="private">Private - only me</option><option value="tenant">Organization members</option></select></label><button style={action} disabled={busy||!canWrite||!dirty}>Save verified builder profile</button></form>}
 </section>;
}
