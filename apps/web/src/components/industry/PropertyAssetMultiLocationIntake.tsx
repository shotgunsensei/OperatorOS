'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {parseAssetIntake} from './PropertyAssetIntake';
import type {IndustryRecord as Row} from './useIndustryRecords';
const base='/api/modules/hoa-property-management/industry-operations/asset-intake/multi-location';
const pane={display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere' as const};
const button={minHeight:44,width:'100%',whiteSpace:'normal' as const};
type Entry=ReturnType<typeof parseAssetIntake>[number]&{unitId:string;unitVersion:number;locationKind:'unit'|'common_area'};
type Draft={requestId:string;sourceConfirmed:true;rows:Entry[]};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9-]{36}$/i.test(v);
export default function PropertyAssetMultiLocationIntake({tenantId,units,assets,allowed,onChanged}:{tenantId:string;units:Row[];assets:Row[];allowed:boolean;onChanged:()=>void}){
 const {user,captureIdentity}=useAuth();const running=useRef<AbortController|null>(null);
 const [text,setText]=useState(''),[draft,setDraft]=useState<Draft|null>(null),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 useEffect(()=>{const clear=()=>{running.current?.abort();running.current=null;setText('');setDraft(null);setConfirmed(false);setPending(false);setBusy(false);setMessage('');};clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};document.addEventListener('visibilitychange',hide);window.addEventListener('offline',clear);window.addEventListener('storage',clear);return()=>{running.current?.abort();running.current=null;document.removeEventListener('visibilitychange',hide);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);};},[tenantId,user]);
 const locations=units.filter(u=>u.tenantId===tenantId&&u.status==='active');
 function prepare(){
  if(!allowed||pending||busy)return;setDraft(null);setConfirmed(false);setMessage('');
  try{const lines=text.trim().split(/\r?\n/).filter(line=>line.trim()).map(line=>line.split('\t').map(c=>c.trim()));
   if(lines.length<2||lines.length>20)throw Error('Paste two to twenty asset rows.');
   const baseRows=parseAssetIntake(lines.map(line=>line.slice(3).join('\t')).join('\n'));
   const rows:Entry[]=baseRows.map((row,i)=>{
    const [property,code,kind]=lines[i],matches=locations.filter(u=>u.data.propertyName===property&&u.data.unitCode===code);
    if(matches.length!==1||kind!=='unit'&&kind!=='common_area')throw Error('Row '+(i+1)+': use an exact current property/location code and explicit classification.');
    return {...row,unitId:matches[0].id,unitVersion:matches[0].version,locationKind:kind};
   });
   if(rows.some(row=>assets.some(a=>String(a.data.assetTag).toUpperCase()===row.assetTag)))throw Error('A listed asset tag already exists.');
   setDraft({requestId:crypto.randomUUID(),sourceConfirmed:true,rows});
  }catch(e){setMessage(e instanceof Error?e.message:'Check pasted inventory.');}
 }
 function save(write:boolean){
  if(!user||!draft||!allowed||busy||running.current||!navigator.onLine||getActiveTenantId()!==tenantId||write&&(!confirmed||pending))return;
  const cmd=draft,c=new AbortController(),identity=captureIdentity(user),current=()=>identity()&&!c.signal.aborted&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';running.current=c;setBusy(true);setMessage('');
  const api=async(path:string)=>{if(!current())throw Error();const r=await fetch(base+path,{method:'POST',signal:c.signal,credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify(cmd)});if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!current())throw Object.assign(Error(),{status:r.status});return r.json();};
  void(async()=>{try{
   if(write){setPending(true);try{await api('');}catch(e){if([400,403,404,409].includes((e as {status?:number}).status??0)){if(current()){setPending(false);setDraft(null);setConfirmed(false);}throw e;}}}
   const r=await api('/recover');
   if(r.requestId!==cmd.requestId||!Array.isArray(r.assets)||r.assets.length!==cmd.rows.length||new Set(r.assets.map((a:{id:string})=>a.id)).size!==cmd.rows.length||!cmd.rows.every(row=>r.assets.some((a:{id:string;assetTag:string;version:number;unitId:string;unitVersion:number;locationKind:string})=>uuid(a.id)&&a.assetTag===row.assetTag&&a.version===1&&a.unitId===row.unitId&&a.unitVersion===row.unitVersion&&a.locationKind===row.locationKind)))throw Error();
   if(current()){setPending(false);setDraft(null);setConfirmed(false);setText('');setMessage('Registered '+r.assets.length+' separately reviewed assets at their exact locations. No work, inspection or access created.');onChanged();}
  }catch{if(current())setMessage('Exact asset intake could not be confirmed. Check the original receipt or refresh current locations and tags.');}finally{if(running.current===c){running.current=null;setBusy(false);}}})();
 }
 if(!user||!uuid(tenantId))return null;
 return <details style={{...pane,border:'1px solid currentColor',padding:12,borderRadius:8}}><summary>Import existing assets across many locations</summary><section aria-label="Multi-location asset inventory intake" style={pane}>
 <p>Paste 2–20 actual spreadsheet rows, tab-separated, no header. Each begins with exact property name, unit/shared-area code, and location classification (unit or common_area), followed by tag, name, location detail, category, condition, optional manufacturer, model and serial. No inferred locations, ownership or occupancy.</p>
 <label>Paste multi-location asset inventory<textarea maxLength={20000} rows={8} value={text} disabled={!allowed||busy||pending} onChange={e=>{setText(e.target.value);setDraft(null);setConfirmed(false);}} style={{width:'100%',boxSizing:'border-box'}}/></label>
 <button type="button" style={button} disabled={!allowed||busy||pending||!text.trim()} onClick={prepare}>Review exact asset locations</button>
 {draft&&<><h4>Reviewed inventory rows</h4><ol>{draft.rows.map(row=>{const unit=locations.find(u=>u.id===row.unitId);return <li key={row.assetTag}>{row.assetTag} · {row.title} · {String(unit?.data.propertyName)} / {String(unit?.data.unitCode)} · {row.locationKind} · {row.locationDetail} · {row.category} · {row.condition} · {row.manufacturer??'—'} / {row.model??'—'} / {row.serialNumber??'—'}</li>;})}</ol>
 {!pending&&<><label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> I verified every physical asset, tag, current location and classification against actual property records.</label>
 <button type="button" style={button} disabled={!allowed||busy||!confirmed} onClick={()=>save(true)}>Register all verified assets</button></>}</>}
 {pending&&<button type="button" style={button} disabled={!allowed||busy} onClick={()=>save(false)}>Check original multi-location intake receipt</button>}
 {message&&<p role="status">{message}</p>}
 </section></details>;
}
