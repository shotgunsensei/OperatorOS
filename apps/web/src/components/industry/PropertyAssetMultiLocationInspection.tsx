'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord as Row} from './useIndustryRecords';
const root='/api/modules/hoa-property-management/industry-operations/asset-intake/inspection-multi-location';
const pane={display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere' as const};
const button={minHeight:44,width:'100%',whiteSpace:'normal' as const};
const conditions=['good','attention','out_of_service','unknown'];
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9-]{36}$/i.test(v);
type Entry={assetId:string;assetVersion:number;unitId:string;unitVersion:number;condition:string;note:string;work:{priority:string;dueDate:string}|null};
type Draft={requestId:string;observationsConfirmed:true;rows:Entry[]};
export default function PropertyAssetMultiLocationInspection({tenantId,units,assets,allowed,onChanged}:{tenantId:string;units:Row[];assets:Row[];allowed:boolean;onChanged:()=>void}){
 const {user,captureIdentity}=useAuth();const running=useRef<AbortController|null>(null);
 const [chosen,setChosen]=useState<string[]>([]),[followups,setFollowups]=useState<string[]>([]),[draft,setDraft]=useState<Draft|null>(null),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 useEffect(()=>{const clear=()=>{running.current?.abort();running.current=null;setChosen([]);setFollowups([]);setDraft(null);setConfirmed(false);setPending(false);setBusy(false);setMessage('');};clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};document.addEventListener('visibilitychange',hide);window.addEventListener('offline',clear);window.addEventListener('storage',clear);return()=>{running.current?.abort();running.current=null;document.removeEventListener('visibilitychange',hide);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);};},[tenantId,user]);
 const locations=units.filter(u=>u.tenantId===tenantId&&u.status==='active'),eligible=assets.filter(a=>a.tenantId===tenantId&&a.status==='active'&&locations.some(u=>u.id===a.data.unitId));
 const selected=eligible.filter(a=>chosen.includes(a.id)),valid=selected.length===chosen.length&&selected.length>=2&&selected.length<=20&&new Set(selected.map(a=>a.data.unitId)).size>=2;
 function reset(){setDraft(null);setConfirmed(false);}
 function prepare(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(!valid||!allowed||pending||busy)return;const f=new FormData(e.currentTarget),get=(key:string)=>String(f.get(key)??'').trim();
  const rows=selected.map(a=>{const u=locations.find(u=>u.id===a.data.unitId)!;return {assetId:a.id,assetVersion:a.version,unitId:u.id,unitVersion:u.version,condition:get(a.id+'condition'),note:get(a.id+'note'),work:followups.includes(a.id)?{priority:get(a.id+'priority'),dueDate:get(a.id+'due')}:null};});
  if(rows.some(row=>!conditions.includes(row.condition)||!row.note||row.work&&!['attention','out_of_service'].includes(row.condition))){setMessage('Enter separate actual observations; selected maintenance follow-up requires attention or out-of-service condition.');return;}
  setDraft({requestId:crypto.randomUUID(),observationsConfirmed:true,rows});setConfirmed(false);
 }
 function save(write:boolean){
  if(!user||!draft||!allowed||busy||running.current||!navigator.onLine||getActiveTenantId()!==tenantId||write&&(!confirmed||pending))return;
  const cmd=draft,c=new AbortController(),identity=captureIdentity(user),current=()=>identity()&&!c.signal.aborted&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';running.current=c;setBusy(true);setMessage('');
  const api=async(path:string)=>{if(!current())throw Error();const r=await fetch(root+path,{method:'POST',signal:c.signal,credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify(cmd)});if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!current())throw Object.assign(Error(),{status:r.status});return r.json();};
  void(async()=>{try{
   if(write){setPending(true);try{await api('');}catch(e){if([400,403,404,409].includes((e as {status?:number}).status??0)){if(current()){setPending(false);setDraft(null);setConfirmed(false);}throw e;}}}
   const r=await api('/recover');
   if(r.requestId!==cmd.requestId||!Array.isArray(r.observations)||r.observations.length!==cmd.rows.length||!cmd.rows.every(row=>r.observations.filter((a:{assetId:string;unitId:string;unitVersion:number;beforeVersion:number;afterVersion:number;condition:string;note:string;workId:string|null})=>a.assetId===row.assetId&&a.unitId===row.unitId&&a.unitVersion===row.unitVersion&&a.beforeVersion===row.assetVersion&&a.afterVersion===row.assetVersion+1&&a.condition===row.condition&&a.note===row.note&&(row.work?uuid(a.workId):a.workId===null)).length===1))throw Error();
   if(current()){setPending(false);setDraft(null);setConfirmed(false);setChosen([]);setFollowups([]);setMessage('Recorded '+r.observations.length+' actual asset observations across verified locations. Selected follow-up orders are unassigned; no preventive completion or dispatch.');onChanged();}
  }catch{if(current())setMessage('Exact observations could not be verified. Check original receipt or refresh current assets.');}finally{if(running.current===c){running.current=null;setBusy(false);}}})();
 }
 if(!user||!uuid(tenantId))return null;
 return <details style={{...pane,border:'1px solid currentColor',padding:12,borderRadius:8}}><summary>Record a physical inspection round across locations</summary><section aria-label="Multi-location physical asset inspection" style={pane}>
 <p>Record separate actual observations for 2–20 assets at two or more current locations. For a confirmed issue, use its actual observation as the description of a separate unassigned maintenance order. No forced work, preventive completion or notice.</p>
 <form style={pane} onSubmit={prepare}><fieldset disabled={!allowed||busy||pending} style={pane}>
 {eligible.map(a=>{const u=locations.find(u=>u.id===a.data.unitId)!;return <label key={a.id}><input type="checkbox" checked={chosen.includes(a.id)} disabled={!chosen.includes(a.id)&&chosen.length>=20} onChange={e=>{setChosen(prior=>e.target.checked?[...prior,a.id]:prior.filter(id=>id!==a.id));setFollowups(prior=>prior.filter(id=>id!==a.id));reset();}}/> {String(u.data.propertyName)} / {String(u.data.unitCode)} · {a.title} · {String(a.data.assetTag)}</label>;})}
 {selected.map(a=><section key={a.id+':'+a.version} style={{...pane,border:'1px solid currentColor',padding:8,borderRadius:6}}><strong>{a.title} · {String(a.data.assetTag)} · version {a.version}</strong>
 <label>Actual condition<select name={a.id+'condition'} defaultValue={String(a.data.condition)} onChange={reset} style={{width:'100%'}}>{conditions.map(c=><option key={c}>{c}</option>)}</select></label>
 <label>Actual separate operational observation<textarea name={a.id+'note'} rows={3} required maxLength={1000} onChange={reset} style={{width:'100%',boxSizing:'border-box'}}/></label>
 <label><input type="checkbox" checked={followups.includes(a.id)} onChange={e=>{setFollowups(prior=>e.target.checked?[...prior,a.id]:prior.filter(id=>id!==a.id));reset();}}/> Create separate ordinary work from this observed issue</label>
 {followups.includes(a.id)&&<><label>Work priority<select name={a.id+'priority'} onChange={reset}><option>standard</option><option>planned</option><option>urgent</option></select></label><label>Work due date<input name={a.id+'due'} type="date" required onChange={reset}/></label></>}
 </section>)}
 <button style={button} disabled={!valid}>Review all separate observations</button></fieldset></form>
 {draft&&<><h4>Exact observation round</h4><ol>{draft.rows.map(row=><li key={row.assetId}>{selected.find(a=>a.id===row.assetId)?.title} · {row.condition} · {row.note}{row.work?' · New ordinary work, '+row.work.priority+', due '+row.work.dueDate:''}</li>)}</ol>
 {!pending&&<><label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> I personally observed each selected asset and reviewed its exact location and follow-up need.</label>
 <button type="button" style={button} disabled={!allowed||busy||!confirmed} onClick={()=>save(true)}>Record reviewed observation round</button></>}</>}
 {pending&&<button type="button" style={button} disabled={!allowed||busy} onClick={()=>save(false)}>Check original observation receipt</button>}
 {message&&<p role="status">{message}</p>}
 </section></details>;
}
