'use client';
import {useState,type CSSProperties} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
import ConsignmentLocationCorrectionBatch from './ConsignmentLocationCorrectionBatch';
import ConsignmentLocationCorrection from './ConsignmentLocationCorrection';
import ConsignmentLocationMissingFound from './ConsignmentLocationMissingFound';
import ConsignmentLocationVarianceBatch from './ConsignmentLocationVarianceBatch';
import {type IndustryRecord,type useIndustryRecords} from './useIndustryRecords';
const panel:CSSProperties={...cardStyle,display:'grid',gap:space.sm,padding:space.md,minWidth:0,overflowWrap:'anywhere'};
const input:CSSProperties={minHeight:44,width:'100%',boxSizing:'border-box',minWidth:0};
const binPattern=/^[A-Z0-9][A-Z0-9_-]{0,11}(?:\/[A-Z0-9][A-Z0-9_-]{0,11}){0,3}$/;
const referencePattern=/^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/;
type Row={id:string;version:number;sku:string;title:string;status:string;binCode:string};
type Observation={outcome:'seen'|'missing'|'misplaced';observedBin:string|null};
type Recorded=Row&Observation;
type Cohort={state:'ready';tenantId:string;bin:string;stage:'received'|'on_floor';rows:Row[];digest:string};
function readLines(r:IndustryRecord):Recorded[]{try{const rows=JSON.parse(String(r.data.lines));return Array.isArray(rows)&&rows.length===r.data.expectedCount&&rows.length<=24&&new Set(rows.map(l=>l.id)).size===rows.length&&rows.every(l=>l.status===r.data.stage&&l.binCode===r.data.bin&&['seen','missing','misplaced'].includes(l.outcome))?rows:[];}catch{return [];}}
function IndependentReview({count,line,ops,tenantId,canEdit}:{count:IndustryRecord;line:Recorded;ops:ReturnType<typeof useIndustryRecords>;tenantId:string;canEdit:boolean}){
 const [scan,setScan]=useState(''),[outcome,setOutcome]=useState(''),[bin,setBin]=useState(''),[ref,setRef]=useState(''),[reason,setReason]=useState(''),[verified,setVerified]=useState(false),[error,setError]=useState('');
 const current=ops.records.find(r=>r.kind==='stock_item'&&r.id===line.id),match=current?.version===line.version&&current.status===line.status&&current.data.binCode===line.binCode&&current.data.sku===line.sku;
 const prior=ops.records.filter(r=>r.kind==='location_count_review'&&r.data.countId===count.id&&r.data.stockId===line.id);
 const enabled=canEdit&&ops.consignmentLocationCount&&match&&count.data.recordedByMe===false&&getActiveTenantId()===tenantId;
 const destination=outcome==='still_missing'?null:bin.trim().toUpperCase(),reference=ref.trim().toUpperCase();
 const reset=()=>{setVerified(false);setError('');};
 async function save(){
  if(!enabled||!verified||scan.trim().toUpperCase()!==line.sku.trim().toUpperCase())return;
  const data={countId:count.id,stockId:line.id,expectedVersion:line.version,outcome,observedBin:destination,reference,reason:reason.trim(),verified:true};
  try{await ops.create({kind:'location_count_review',title:'Independent location variance review',status:'reviewed',data},saved=>saved.kind==='location_count_review'&&saved.status==='reviewed'&&saved.data.countId===count.id&&saved.data.stockId===line.id&&saved.data.expectedVersion===line.version&&saved.data.reference===reference&&saved.data.outcome===outcome&&saved.data.observedBin===destination&&saved.data.reason===data.reason);ops.reload();}catch(e){setError(e instanceof Error?e.message:'Review not confirmed. Refresh before trying again.');}
 }
 if(prior.length)return <div style={panel}>{prior.length===1?<><strong>Independent finding: {String(prior[0].data.outcome).replaceAll('_',' ')}</strong><span>{String(prior[0].data.reason)} · observed bin {String(prior[0].data.observedBin??'none')} · {String(prior[0].data.reference)}</span><ConsignmentLocationCorrection key={'correction:'+prior[0].id} tenantId={tenantId} count={count} review={prior[0]} item={current} enabled={canEdit&&ops.consignmentLocationCount&&!ops.refreshRequired} onSaved={ops.reload}/><ConsignmentLocationMissingFound key={'found:'+prior[0].id} tenantId={tenantId} count={count} review={prior[0]} item={current} enabled={canEdit&&ops.consignmentLocationCount&&!ops.refreshRequired} onSaved={ops.reload}/></>:<span role="alert">Conflicting variance receipts. No conclusion is inferred.</span>}</div>;
 if(count.data.recordedByMe!==false||!match)return <small>{count.data.recordedByMe!==false?'A different manager must review this variance.':'Current stock changed; recount before drawing a conclusion.'}</small>;
 return <details style={panel}><summary>Independent variance review</summary><label>Exact original tag / scan evidence<input style={input} value={scan} disabled={!enabled} onChange={e=>{reset();setScan(e.target.value);}}/></label>
  <label>Physical finding<select style={input} value={outcome} disabled={!enabled} onChange={e=>{reset();setOutcome(e.target.value);setBin('');}}><option value="">Choose actual finding</option><option value="located_in_expected_bin">Located in expected bin</option><option value="still_missing">Still missing</option><option value="located_elsewhere">Located in different bin</option><option value="physically_quarantined">Physically isolated in quarantine bin</option></select></label>
  {outcome&&outcome!=='still_missing'&&<label>Verified physical bin<input style={input} value={bin} disabled={!enabled} onChange={e=>{reset();setBin(e.target.value);}}/></label>}
  <label>Independent review reference<input style={input} value={ref} disabled={!enabled} onChange={e=>{reset();setRef(e.target.value);}}/></label><label>Reason and physical evidence<textarea style={input} value={reason} disabled={!enabled} onChange={e=>{reset();setReason(e.target.value);}}/></label>
  <label><input type="checkbox" checked={verified} disabled={!enabled} onChange={e=>setVerified(e.target.checked)}/> I independently investigated the exact tag and observed location. This records evidence only; no system stock move or write-off occurs.</label>
  <button style={buttonStyles.primary} type="button" disabled={!enabled||!verified||scan.trim().toUpperCase()!==line.sku.trim().toUpperCase()||!outcome||!referencePattern.test(reference)||reason.trim().length<8||reason.trim().length>240||destination!==null&&!binPattern.test(destination)||outcome==='located_in_expected_bin'&&destination!==line.binCode||['located_elsewhere','physically_quarantined'].includes(outcome)&&destination===line.binCode} onClick={()=>void save()}>Record independent location finding</button>{error&&<p role="alert">{error}</p>}</details>;
}
export default function ConsignmentLocationCount({tenantId,ops,canEdit}:{tenantId:string;ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean}){
 const [bin,setBin]=useState(''),[stage,setStage]=useState<'received'|'on_floor'>('on_floor'),[cohort,setCohort]=useState<Cohort|null>(null),[obs,setObs]=useState<Record<string,Observation>>({}),[scan,setScan]=useState(''),[observedBin,setObservedBin]=useState(''),[selected,setSelected]=useState<string|null>(null),[reason,setReason]=useState(''),[ref,setRef]=useState(''),[verified,setVerified]=useState(false),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const enabled=canEdit&&!busy&&ops.consignmentLocationCount&&getActiveTenantId()===tenantId,normalized=bin.trim().toUpperCase(),reference=ref.trim().toUpperCase();
 const rows=cohort?.rows??[],item=rows.find(r=>r.id===selected),current=cohort&&rows.every(r=>ops.records.some(s=>s.kind==='stock_item'&&s.id===r.id&&s.version===r.version&&s.data.sku===r.sku&&s.status===r.status&&s.data.binCode===r.binCode));
 const allObserved=rows.length>0&&rows.every(r=>!!obs[r.id]),hasVariance=Object.values(obs).some(o=>o.outcome!=='seen');
 const reset=()=>{setCohort(null);setObs({});setScan('');setSelected(null);setVerified(false);setError('');};
 async function load(){
  if(!enabled||!binPattern.test(normalized))return;reset();setBusy(true);
  try{const r=await fetch('/api/modules/consignment/industry-operations/location-count-preview?'+new URLSearchParams({bin:normalized,stage}),{credentials:'same-origin',cache:'no-store',headers:{'X-Tenant-Id':tenantId}}),body=await r.json();
   if(!r.ok||body.state!=='ready'){const message:Record<string,string>={empty:'No recorded items for this bin and stage.',over_limit:'More than the current supported full-bin limit ('+(body.maximum===24?24:12)+'). This cohort cannot be sealed using a partial subset.',ambiguous:'Duplicate or ambiguous tags. Resolve before counting.'};throw Error(message[body.state]??'Location cohort unavailable.');}
   if(getActiveTenantId()!==tenantId||body.tenantId!==tenantId||body.bin!==normalized||body.stage!==stage||typeof body.digest!=='string'||!/^[a-f0-9]{64}$/.test(body.digest)||!Array.isArray(body.rows)||body.rows.length<1||body.rows.length>24||new Set(body.rows.map((x:Row)=>x.id)).size!==body.rows.length||body.rows.some((x:Row)=>x.binCode!==normalized||x.status!==stage||typeof x.sku!=='string'||!Number.isSafeInteger(x.version)))throw Error('Cohort changed. Refresh before counting.');
   setCohort(body);setObservedBin(body.bin);
  }catch(e){setError(e instanceof Error?e.message:'Could not load the complete location cohort.');}finally{setBusy(false);}
 }
 function selectTag(){const matches=rows.filter(r=>r.sku.trim().toUpperCase()===scan.trim().toUpperCase());setSelected(matches.length===1?matches[0].id:null);setError(matches.length===1?'':'Scan the exact unique expected tag.');setVerified(false);}
 function observe(r:Row,outcome:Observation['outcome']){
  if(!enabled||!current)return;const physical=observedBin.trim().toUpperCase();if(outcome!=='missing'&&(r.id!==selected||!binPattern.test(physical)||outcome==='seen'&&physical!==cohort?.bin||outcome==='misplaced'&&physical===cohort?.bin))return;
  setObs(previous=>({...previous,[r.id]:{outcome,observedBin:outcome==='missing'?null:physical}}));setVerified(false);setSelected(null);setScan('');setError('');
 }
 async function seal(){
  if(!enabled||busy||!cohort||!current||!allObserved||!verified)return;
  setBusy(true);
  try{const observations=JSON.stringify(rows.slice().sort((a,b)=>a.id.localeCompare(b.id)).map(r=>[r.id,r.version,r.sku,obs[r.id].outcome,obs[r.id].observedBin]));if(observations.length>(rows.length>12?5000:2000))throw Error('Exact evidence exceeds the supported bound; no partial location count was sealed.');
   const data={bin:cohort.bin,stage:cohort.stage,cohortDigest:cohort.digest,reference,reason:hasVariance?reason.trim():'',observations,verified:true};
   if(rows.length>12){
    const response=await fetch('/api/modules/consignment/industry-operations/location-count-large',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId},body:JSON.stringify(data)}),saved=await response.json();
    if(getActiveTenantId()!==tenantId)return;
    if(!response.ok||!saved.id||saved.tenantId!==tenantId||saved.kind!=='location_cycle_count'||saved.status!=='recorded'||saved.version!==1||saved.data?.recordedByMe!==true||saved.data.reference!==reference||saved.data.cohortDigest!==cohort.digest||saved.data.observations!==observations||saved.data.expectedCount!==rows.length)throw Error('Exact larger count could not be verified. Refresh original count receipts before submitting again.');
   }else await ops.create({kind:'location_cycle_count',title:'Reviewed full location cohort count',status:'recorded',data},saved=>saved.kind==='location_cycle_count'&&saved.status==='recorded'&&saved.data.reference===reference&&saved.data.cohortDigest===cohort.digest&&saved.data.observations===observations&&saved.data.expectedCount===rows.length);
   reset();ops.reload();
  }catch(e){setError(e instanceof Error?e.message:'Count could not be confirmed. Refresh before retrying.');}finally{setBusy(false);}
 }
 return <section aria-label="Complete location cycle count" style={panel}><h2>Complete location cycle count</h2><p>Count every recorded consigned item in one named bin and stock stage. A count records observations, not stock corrections or balances.</p>
 {!ops.consignmentLocationCount&&<p role="status">Complete location counts are disabled; existing sealed evidence remains available.</p>}
 {ops.consignmentLocationCount&&<><label>Named inventory bin<input style={input} value={bin} disabled={!enabled||busy} onChange={e=>{reset();setBin(e.target.value);}}/></label><label>Recorded stock stage<select style={input} value={stage} disabled={!enabled||busy} onChange={e=>{reset();setStage(e.target.value as typeof stage);}}><option value="on_floor">On floor</option><option value="received">Received</option></select></label><button type="button" style={buttonStyles.primary} disabled={!enabled||busy||!binPattern.test(normalized)} onClick={()=>void load()}>Load complete location cohort</button></>}
 {cohort&&<section style={panel} aria-label="Exact location cohort"><h3>{cohort.bin} · {cohort.stage} · {rows.length} expected items</h3><strong>{Object.keys(obs).length}/{rows.length} physical observations recorded in this draft</strong>{rows.length>12&&<small>Complete larger bin count. Every exact tag remains required; independent discrepancy reviews can be handled in groups of up to twelve after sealing.</small>}{!current&&<p role="alert">Loaded stock changed. Reload the complete cohort; no old observations can be sealed.</p>}
 <label>Scan or enter exact expected tag<input style={input} value={scan} disabled={!enabled||!current} onChange={e=>{setScan(e.target.value);setSelected(null);}} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();selectTag();}}}/></label><button type="button" style={buttonStyles.secondary} disabled={!enabled||!current||!scan.trim()} onClick={selectTag}>Find exact location tag</button>
 {item&&<div style={panel}><strong>{item.sku} · {item.title}</strong><label>Actually observed bin<input style={input} value={observedBin} disabled={!enabled||!current} onChange={e=>setObservedBin(e.target.value)}/></label><button type="button" disabled={!enabled||!current||observedBin.trim().toUpperCase()!==cohort.bin} style={buttonStyles.primary} onClick={()=>observe(item,'seen')}>Seen in expected bin</button><button type="button" disabled={!enabled||!current||!binPattern.test(observedBin.trim().toUpperCase())||observedBin.trim().toUpperCase()===cohort.bin} style={buttonStyles.secondary} onClick={()=>observe(item,'misplaced')}>Seen in different bin</button></div>}
 {rows.map(r=><article key={r.id} style={panel}><strong>{r.sku} · {r.title}</strong><span>{obs[r.id]?.outcome??'Not counted'}{obs[r.id]?.observedBin?' · '+obs[r.id].observedBin:''}</span><button type="button" style={buttonStyles.secondary} disabled={!enabled||!current} onClick={()=>observe(r,'missing')}>Mark {r.sku} missing after search</button></article>)}
 <label>Count reference<input style={input} value={ref} disabled={busy} onChange={e=>{setVerified(false);setRef(e.target.value);}}/></label>{hasVariance&&<label>Variance reason / investigation reference<textarea style={input} value={reason} disabled={busy} onChange={e=>{setVerified(false);setReason(e.target.value);}}/></label>}
 <label><input type="checkbox" checked={verified} disabled={!enabled||!current||!allObserved} onChange={e=>setVerified(e.target.checked)}/> I physically counted this complete exact cohort and reviewed each observation.</label><button type="button" style={buttonStyles.primary} disabled={!enabled||busy||!current||!allObserved||!verified||!referencePattern.test(reference)||hasVariance&&(reason.trim().length<8||reason.trim().length>240)} onClick={()=>void seal()}>Seal complete location count</button></section>}
 {error&&<p role="alert">{error}</p>}
 <h3>Retained full location count receipts</h3>{ops.records.filter(r=>r.kind==='location_cycle_count'&&r.tenantId===tenantId).map(r=><details key={r.id} style={panel}><summary>{String(r.data.reference)} · {String(r.data.bin)} · {String(r.data.stage)} · {String(r.data.expectedCount)} expected</summary><span>{String(r.data.seenCount)} seen · {String(r.data.missingCount)} missing · {String(r.data.misplacedCount)} misplaced</span><ConsignmentLocationVarianceBatch key={'batch:'+r.id} tenantId={tenantId} count={r} lines={readLines(r)} ops={ops} canEdit={canEdit}/><ConsignmentLocationCorrectionBatch key={'move-batch:'+r.id} tenantId={tenantId} count={r} ops={ops} canEdit={canEdit}/>{readLines(r).map(l=><div key={l.id} style={panel}><strong>{l.sku} · {l.outcome}</strong><span>Expected {l.binCode} · observed {l.observedBin??'not located'}</span>{l.outcome!=='seen'&&<IndependentReview key={l.id+':'+r.id} count={r} line={l} ops={ops} tenantId={tenantId} canEdit={canEdit}/>}</div>)}</details>)}
 </section>;
}
