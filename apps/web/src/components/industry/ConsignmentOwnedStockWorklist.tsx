'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import type {OwnedWorkStage} from './ConsignmentOwnedMovementBatch';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
const path='/api/modules/consignment/industry-operations/owned-stock-worklist';
const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
type Line={id:string;version:number;sku:string;title:string;verified:boolean;acquiredOn:string|null;ageDays:number|null;stage:string|null;bin:string|null;condition:string|null;lastEventOn:string|null};
type Report={asOf:string;range:{start:string;end:string};counts:{received:number;quarantined:number;retired:number;unresolved:number;active90:number};lines:Line[];digest:string};
const iso=(n:number)=>new Date(n).toISOString().slice(0,10);
const day=/^20\d{2}-\d{2}-\d{2}$/;
export default function ConsignmentOwnedStockWorklist({tenantId,onStage}:{tenantId:string;onStage?:OwnedWorkStage['stage']}){
 const now=Date.now(),[from,setFrom]=useState(iso(now-364*86400000)),[through,setThrough]=useState(iso(now)),[report,setReport]=useState<Report|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [selected,setSelected]=useState<string[]>([]);
 const request=useRef<AbortController|null>(null);useEffect(()=>()=>request.current?.abort(),[]);
 const valid=day.test(from)&&day.test(through)&&from<=through&&through<=iso(now)&&Date.parse(through)-Date.parse(from)<366*86400000;
 function reset(){setSelected([]);setReport(null);setNotice('');setError('');}
 async function run(download=false){
  if(!valid||request.current||getActiveTenantId()!==tenantId||download&&(!report||report.range.start!==from||report.range.end!==through))return;
  const ctl=new AbortController();request.current=ctl;setBusy(true);setError('');setNotice('');if(!download){setReport(null);setSelected([]);}
  try{
   const q=new URLSearchParams({from,through,...(download&&report?{digest:report.digest}:{})});
   const res=await fetch(path+(download?'.csv':'')+'?'+q,{credentials:'same-origin',cache:'no-store',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId}});
   if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
   if(!res.ok){const data=await res.json().catch(()=>null);throw Error(data?.error??'Current owned inventory evidence is unavailable.');}
   if(download){
    if(!res.headers.get('Content-Type')?.startsWith('text/csv'))throw Error('The reviewed worklist did not produce a CSV.');
    const blob=await res.blob();if(!blob.size||ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
    const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='owned-stock-worklist-'+through+'.csv';document.body.append(a);try{a.click();}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}setNotice('Exact reviewed worklist downloaded. This is retained custody evidence, not a physical count or valuation.');return;
   }
   const d=await res.json() as Report;if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
   if(!d||d.range?.start!==from||d.range?.end!==through||!day.test(d.asOf)||!/^[a-f0-9]{64}$/.test(d.digest)||!Array.isArray(d.lines)||d.lines.length>100||new Set(d.lines.map(l=>l.id)).size!==d.lines.length||!d.lines.every(l=>typeof l.id==='string'&&Number.isSafeInteger(l.version)&&typeof l.sku==='string'&&typeof l.title==='string'&&(l.verified===true?typeof l.acquiredOn==='string'&&day.test(l.acquiredOn)&&Number.isInteger(l.ageDays)&&Number(l.ageDays)>=0&&['received','quarantined','retired'].includes(String(l.stage))&&typeof l.bin==='string'&&typeof l.condition==='string':l.verified===false&&l.acquiredOn===null&&l.ageDays===null&&l.stage===null&&l.bin===null&&l.condition===null))||d.counts?.received!==d.lines.filter(l=>l.stage==='received').length||d.counts.quarantined!==d.lines.filter(l=>l.stage==='quarantined').length||d.counts.retired!==d.lines.filter(l=>l.stage==='retired').length||d.counts.unresolved!==d.lines.filter(l=>!l.verified).length||d.counts.active90!==d.lines.filter(l=>l.verified&&l.stage==='received'&&Number(l.ageDays)>=90).length)throw Error('Exact report totals or current custody evidence could not be verified.');
   setReport(d);
  }catch(e){if(!ctl.signal.aborted&&getActiveTenantId()===tenantId){setError(e instanceof Error?e.message:'Worklist unavailable.');if(download)setReport(null);}}finally{if(request.current===ctl)request.current=null;if(!ctl.signal.aborted)setBusy(false);}
 }
 const chosen=report?.lines.filter(l=>selected.includes(l.id)&&l.verified&&['received','quarantined'].includes(String(l.stage)))??[];
 async function stage(action:'quarantine'|'retire'){
  if(!onStage||!report||!valid||busy||request.current||getActiveTenantId()!==tenantId||chosen.length!==selected.length||chosen.length<2||chosen.length>8||action==='quarantine'&&chosen.some(l=>l.stage!=='received'))return;
  const origin=report,ctl=new AbortController();request.current=ctl;setBusy(true);setError('');setNotice('');
  try{
   const res=await fetch(path+'?'+new URLSearchParams({from,through}),{credentials:'same-origin',cache:'no-store',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId}}),fresh=await res.json() as Report;
   if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
   if(!res.ok||fresh.digest!==origin.digest||fresh.range?.start!==from||fresh.range?.end!==through||!Array.isArray(fresh.lines)||!chosen.every(l=>fresh.lines.filter(r=>r.id===l.id&&r.verified===true&&r.version===l.version&&r.sku===l.sku&&r.stage===l.stage&&r.bin===l.bin&&r.condition===l.condition&&r.title===l.title).length===1))throw Error('The exact owned acquisition or custody worklist changed. Refresh and recheck selected physical stock.');
   const pins=chosen.map(l=>({id:l.id,version:l.version,sku:l.sku,stage:l.stage!,bin:l.bin!,condition:l.condition!}));
   if(!onStage(action,pins))throw Error('Existing physical action draft must be cleared or the exact selected stock rechecked before staging.');
   setNotice('Staged '+pins.length+' original native owned tags. Fresh physical evidence and independent action confirmation remain required.');
  }catch(e){if(!ctl.signal.aborted&&getActiveTenantId()===tenantId)setError(e instanceof Error?e.message:'Original worklist changed.');}
  finally{if(request.current===ctl)request.current=null;if(!ctl.signal.aborted)setBusy(false);}
 }
 return <section style={panel} aria-label="Owned inventory aging and reconciliation">
 <h3>Owned inventory aging and reconciliation</h3><p>Review shop-owned acquisitions in a recorded UTC date range, including retired entries. Exact original acquisitions and retained custody chains are verified independently of the loaded inventory list. No sale, payment, valuation or physical presence is inferred.</p>
 <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,150px),1fr))',gap:space.sm}}><label>Acquired from<input type="date" value={from} max={through} disabled={busy} onChange={e=>{setFrom(e.target.value);reset();}}/></label><label>Acquired through<input type="date" value={through} max={iso(now)} disabled={busy} onChange={e=>{setThrough(e.target.value);reset();}}/></label></div>
 <button style={{...buttonStyles.primary,minHeight:44}} type="button" disabled={busy||!valid} onClick={()=>void run()}>Review owned-stock worklist</button>
 {report&&<><small>Recorded facts as of {report.asOf} UTC · {report.lines.length} items in selected acquisition period (maximum 100).</small><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,120px),1fr))',gap:space.sm}}>{[['Received',report.counts.received],['Quarantined',report.counts.quarantined],['Retired',report.counts.retired],['Received 90+ days',report.counts.active90],['Unresolved evidence',report.counts.unresolved]].map(([label,count])=><div style={panel} key={label}><strong style={{fontSize:24}}>{count}</strong><span>{label}</span></div>)}</div>
 {report.counts.unresolved>0&&<p role="alert">Unresolved tags are excluded from verified status and age counts. Review their original acquisition and movement evidence; do not treat them as verified stock.</p>}
 {onStage&&<section style={panel} aria-label="Review owned-stock operation selection"><strong>{chosen.length} / 8 verified active tags selected</strong><p>Choose actual owned items for a fresh physical operation review. Nothing is recorded or removed simply by selecting an aged item.</p><button type="button" style={buttonStyles.secondary} disabled={busy||chosen.length<2||chosen.some(l=>l.stage!=='received')} onClick={()=>void stage('quarantine')}>Stage selected owned tags for quarantine review</button><button type="button" style={buttonStyles.secondary} disabled={busy||chosen.length<2} onClick={()=>void stage('retire')}>Stage selected owned tags for retirement review</button><button type="button" style={buttonStyles.secondary} disabled={busy||!selected.length} onClick={()=>setSelected([])}>Clear owned-stock action selection</button></section>}
 <div style={{maxHeight:400,overflowY:'auto',display:'grid',gap:space.sm,minWidth:0}}>
 {report.lines.map(l=><article key={l.id} style={panel}><strong>{l.sku||'Unverified tag'} · {l.title}</strong>{l.verified?<span>{l.acquiredOn} · {l.ageDays} days · {l.stage} · {l.bin} · {l.condition?.replaceAll('_',' ')}</span>:<span>Original retained custody could not be verified. No current state or age asserted.</span>}{onStage&&l.verified&&['received','quarantined'].includes(String(l.stage))&&<label><input type="checkbox" checked={selected.includes(l.id)} disabled={busy||!selected.includes(l.id)&&selected.length>=8} onChange={e=>setSelected(old=>e.target.checked?[...old,l.id]:old.filter(id=>id!==l.id))}/> Select exact tag {l.sku} for physical action review</label>}</article>)}
 {!report.lines.length&&<p>No recorded acquisitions in this period.</p>}</div><button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={busy} onClick={()=>void run(true)}>Download exact current reviewed CSV</button></>}
 {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
 </section>;
}
