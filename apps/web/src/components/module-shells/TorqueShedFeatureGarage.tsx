'use client';
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import Link from 'next/link';
import {getActiveTenantId,moduleShellApi,type TorqueShedVehicle} from '@/lib/auth';
import {GARAGE_COVERS,GARAGE_STYLES,readFeaturedVehicle,saveFeaturedVehicle,type GarageAppearance} from './torqueshed-profile-appearance';
const fields=['nickname','engine','transmission','drivetrain'] as const;
type Field=typeof fields[number];
type Props={userId:string;tenantId:string;scope:string;appearance:GarageAppearance;garageHref:string;vehicleHref:(id:string)=>string;canWrite:boolean};
const vehicleName=(row:TorqueShedVehicle)=>`${row.year} ${row.make} ${row.model}`;
const normalize=(v:unknown)=>typeof v==='string'?v.trim().replace(/\s+/g,' '):'';
const fieldStyle={width:'100%',minHeight:44,boxSizing:'border-box' as const,background:'#111417',color:'#f5f5f5',border:'1px solid #78716c',borderRadius:6,padding:8};
const action={minHeight:44,background:'#fbbf24',color:'#1c1917',border:0,borderRadius:6,padding:'10px 14px',fontWeight:800,display:'inline-flex',alignItems:'center',textDecoration:'none'} as const;
export default function TorqueShedFeatureGarage({userId,tenantId,scope,appearance,garageHref,vehicleHref,canWrite}:Props){
 const [cars,setCars]=useState<TorqueShedVehicle[]>([]),[selected,setSelected]=useState<string|null>(null),[vehicle,setVehicle]=useState<TorqueShedVehicle|null>(null),[loaded,setLoaded]=useState(false),[busy,setBusy]=useState(false),[editing,setEditing]=useState(false),[note,setNote]=useState(''),[error,setError]=useState('');
 const alive=useRef(false),op=useRef(0),active=useRef(false);const cover=GARAGE_COVERS.find(c=>c.id===appearance.coverId)??GARAGE_COVERS[0],accent=GARAGE_STYLES.find(s=>s.name===appearance.styleName)?.accent??GARAGE_STYLES[0].accent;
 const current=useCallback((n:number)=>alive.current&&n===op.current&&getActiveTenantId()===tenantId,[tenantId]);
 const own=useCallback((row:TorqueShedVehicle|undefined|null,id:string):row is TorqueShedVehicle=>!!row&&row.id===id&&row.ownerUserId===userId&&Number.isSafeInteger(row.version)&&row.version>0,[userId]);
 const begin=useCallback(()=>{if(active.current||getActiveTenantId()!==tenantId)return null;active.current=true;setBusy(true);setError('');setNote('');return ++op.current;},[tenantId]);
 const end=useCallback((n:number)=>{if(alive.current&&n===op.current){active.current=false;setBusy(false);}},[]);
 const read=useCallback(async(id:string,n:number):Promise<TorqueShedVehicle>=>{const result=await moduleShellApi.torqueshed.getVehicle(id);if(!current(n)||!own(result?.vehicle,id))throw Error('Current owned vehicle unavailable');return result.vehicle;},[current,own]);
 const load=useCallback(async()=>{const n=begin();if(n===null)return;setVehicle(null);setCars([]);setEditing(false);try{
  const pinned=readFeaturedVehicle(window.localStorage,scope),result=await moduleShellApi.torqueshed.listVehicles('limit=100');if(!current(n))return;
  const rows=result.vehicles.filter(row=>own(row,row.id));setCars(rows);setSelected(pinned);setLoaded(true);
  if(pinned){try{const row=await read(pinned,n);if(current(n)){setVehicle(row);setCars(old=>old.some(c=>c.id===row.id)?old:[row,...old]);}}catch{if(current(n)){setSelected(null);setError('The previously featured vehicle could not be verified. Reload your owned garage or select another current vehicle.');}}}
 }catch{if(current(n))setError('Your garage could not be loaded. No cached vehicle details are shown.');}finally{end(n);}},[begin,current,end,own,read,scope]);
 useEffect(()=>{alive.current=true;void load();return()=>{alive.current=false;op.current++;active.current=false;};},[load]);
 async function select(id:string){const n=begin();if(n===null)return;setEditing(false);setVehicle(null);try{
  if(!id){if(current(n)){setSelected(null);saveFeaturedVehicle(window.localStorage,scope,null);setNote('Featured ride cleared on this browser.');}return;}
  if(!cars.some(c=>c.id===id))throw Error('No current selection');const row=await read(id,n);if(!current(n))return;setVehicle(row);setSelected(id);setNote(saveFeaturedVehicle(window.localStorage,scope,id)?'Featured ride saved on this browser.':'Preview only: this browser could not save the choice.');
 }catch{if(current(n)){setSelected(null);setError('The selected vehicle is no longer available. Reload your owned garage.');}}finally{end(n);}}
 async function save(event:FormEvent<HTMLFormElement>){event.preventDefault();if(!vehicle||!canWrite||vehicle.ownerUserId!==userId)return;
  const form=new FormData(event.currentTarget),changes=Object.fromEntries(fields.map(key=>[key,normalize(form.get(key))])) as Record<Field,string>;
  if(fields.every(key=>normalize(vehicle[key])===changes[key])){setEditing(false);return;}
  const original=vehicle,n=begin();if(n===null)return;setEditing(false);
  try{const saved=await moduleShellApi.torqueshed.updateVehicle(original.id,{expectedVersion:original.version,...changes});if(!current(n))return;
   if(!own(saved,original.id)||saved.version!==original.version+1||saved.visibility!==original.visibility||fields.some(key=>normalize(saved[key])!==changes[key]))throw Error('Update receipt mismatch');
   const row=await read(original.id,n);if(row.version!==saved.version||row.visibility!==original.visibility||fields.some(key=>normalize(row[key])!==changes[key]))throw Error('Current record changed');
   setVehicle(row);setCars(old=>old.map(c=>c.id===row.id?row:c));setNote('Garage details saved to your vehicle record. Visibility unchanged.');
  }catch{if(current(n)){setVehicle(null);setError('The change could not be confirmed or the vehicle changed elsewhere. Reload the current record before editing again.');}}finally{end(n);}}
 return <article data-testid="torqueshed-featured-ride" aria-label="Featured garage ride" style={{gridColumn:'1/-1',background:'#141719',border:`1px solid ${accent}`,borderRadius:12,overflow:'hidden',minWidth:0,overflowWrap:'anywhere',color:'#fff'}}>
  <div style={{padding:'clamp(16px,4vw,32px)',minHeight:180,background:`linear-gradient(90deg,rgba(8,10,12,.96),rgba(8,10,12,.5)),url("${cover.image}") ${cover.position}/cover #080a0c`,borderBottom:`4px solid ${accent}`}}>
   <p style={{margin:0,color:accent,fontWeight:900,letterSpacing:'.15em',fontSize:12}}>GARAGE FEATURE / OWNER EDITION</p><h2 style={{fontSize:'clamp(27px,5vw,46px)',lineHeight:1.05,fontStyle:'italic',fontWeight:900,margin:'10px 0'}}>{vehicle?.nickname|| (vehicle?vehicleName(vehicle):'Put your own ride on the cover.')}</h2>
   {vehicle&&<p style={{fontWeight:700}}>{vehicleName(vehicle)}{vehicle.trim?' · '+vehicle.trim:''}</p>}<small>Illustrative editorial cover art, not a photo of your vehicle.</small>
  </div>
  <div style={{padding:16,display:'grid',gap:12,minWidth:0}}><p style={{margin:0,color:'#d6d3d1'}}>Feature a real vehicle you own. The cover selection stays on this browser; changes to your vehicle details save to the garage record itself. Nothing here publishes a profile or changes record visibility.</p>
  <label style={{display:'grid',gap:5}}>Featured vehicle<select value={selected??''} disabled={busy||!loaded} style={fieldStyle} onChange={e=>void select(e.target.value)}><option value="">No featured vehicle</option>{cars.map(row=><option key={row.id} value={row.id}>{row.nickname?row.nickname+' / ':''}{vehicleName(row)}</option>)}</select></label>
  <div style={{display:'flex',gap:8,flexWrap:'wrap'}}><button type="button" style={action} disabled={busy} onClick={()=>void load()}>Reload my garage vehicles</button>{!cars.length&&loaded&&<Link href={garageHref} style={{...action,background:'#292524',color:'#fff'}}>Go to my garage</Link>}</div>
  {error&&<p role="alert" style={{color:'#fca5a5'}}>{error}</p>}{note&&<p aria-live="polite" style={{color:accent}}>{note}</p>}
  {vehicle&&<><dl style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,145px),1fr))',gap:8,margin:0}}>{[['Engine',vehicle.engine],['Transmission',vehicle.transmission],['Drivetrain',vehicle.drivetrain],['Odometer',typeof vehicle.currentMileage==='number'&&Number.isFinite(vehicle.currentMileage)?vehicle.currentMileage.toLocaleString()+' mi':'Not recorded']].map(([name,value])=><div key={name} style={{background:'#202428',borderRadius:6,borderTop:`2px solid ${accent}`,padding:10,minWidth:0}}><dt style={{color:'#d6d3d1',fontSize:12,textTransform:'uppercase'}}>{name}</dt><dd style={{margin:0,fontWeight:800,fontSize:18}}>{value||'Not recorded'}</dd></div>)}</dl>
   <div style={{display:'flex',gap:8,flexWrap:'wrap'}}><Link style={action} href={vehicleHref(vehicle.id)}>Open featured vehicle record</Link>{canWrite&&!editing&&<button type="button" disabled={busy} style={{...action,background:'#292524',color:'#fff'}} onClick={()=>setEditing(true)}>Edit featured vehicle details</button>}</div>
   {editing&&canWrite&&<form aria-label="Edit featured vehicle details" onSubmit={event=>void save(event)} style={{display:'grid',gap:8,minWidth:0}}>{fields.map(key=><label key={key} style={{display:'grid',gap:4}}>{({nickname:'Vehicle nickname',engine:'Engine specification',transmission:'Transmission specification',drivetrain:'Drivetrain specification'})[key]}<input name={key} maxLength={({nickname:100,engine:160,transmission:120,drivetrain:80})[key]} defaultValue={vehicle[key]??''} style={fieldStyle} disabled={busy}/></label>)}<div style={{display:'flex',gap:8,flexWrap:'wrap'}}><button style={action} disabled={busy}>Save native vehicle details</button><button type="button" style={{...action,background:'#292524',color:'#fff'}} onClick={()=>setEditing(false)}>Cancel edit</button></div></form>}
  </>}
  </div>
 </article>;
}
