'use client';
import {useRef,useState,type CSSProperties} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';
const panel:CSSProperties={...cardStyle,display:'grid',gap:space.sm,padding:space.md,minWidth:0,overflowWrap:'anywhere'};
const releasedConditions=['new','excellent','good','fair'];
type BatchAction='move'|'quarantine'|'release';
const input:CSSProperties={minHeight:44,width:'100%',minWidth:0,boxSizing:'border-box'};
export default function ConsignmentOwnedMovementBatch({tenantId,ops,canEdit,items}:{tenantId:string;ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean;items:IndustryRecord[]}){
 const [selected,setSelected]=useState<string[]>([]),[scan,setScan]=useState(''),[action,setAction]=useState<BatchAction>('move'),[destination,setDestination]=useState(''),[reference,setReference]=useState(''),[reason,setReason]=useState(''),[verified,setVerified]=useState(false),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[error,setError]=useState(''),[info,setInfo]=useState('');
 const [releaseEvidence,setReleaseEvidence]=useState<Record<string,{condition:string;finding:string}>>({});
 const running=useRef(false),enabled=canEdit&&ops.canManage&&ops.consignmentOwnedIntake&&!ops.refreshRequired&&!ops.loading&&!ops.working&&getActiveTenantId()===tenantId;
 const candidates=items.filter(r=>r.tenantId===tenantId&&(action==='release'?r.status==='quarantined':r.status==='received'||(action==='move'&&r.status==='quarantined'))),chosen=candidates.filter(r=>selected.includes(r.id));
 const target=destination.trim().toUpperCase(),ref=reference.trim().toUpperCase();
 const valid=enabled&&verified&&chosen.length===selected.length&&chosen.length>=2&&chosen.length<=8&&/^[A-Z0-9][A-Z0-9_.:/-]{2,64}$/.test(ref)&&/^[A-Z0-9][A-Z0-9_-]{0,11}(?:\/[A-Z0-9][A-Z0-9_-]{0,11}){0,3}$/.test(target)&&reason.trim().length>=8&&reason.trim().length<=100&&chosen.every(r=>action==='release'?releasedConditions.includes(releaseEvidence[r.id]?.condition??'')&&(releaseEvidence[r.id]?.finding.trim().length??0)>=8&&(releaseEvidence[r.id]?.finding.trim().length??0)<=70:action==='quarantine'||r.data.binCode!==target);
 const clear=()=>{setVerified(false);setInfo('');setError('');};
 if(items.filter(r=>['received','quarantined'].includes(r.status)).length<2)return null;
 async function save(){
  if(!valid||running.current)return;running.current=true;setBusy(true);setError('');
  const selection=chosen.map(r=>({stockId:r.id,intakeId:r.data.ownedIntakeId,expectedVersion:r.version,expectedStatus:r.status,expectedBin:r.data.binCode,expectedCondition:r.data.condition,...(action==='release'?{sku:String(r.data.sku),condition:releaseEvidence[r.id].condition,finding:releaseEvidence[r.id].finding.trim()}:{})}));
  try{
   const response=await fetch('/api/modules/consignment/industry-operations/owned-movement-batch',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId},body:JSON.stringify({reference:ref,action,destination:target,reason:reason.trim(),selection,verified:true})});const data=await response.json();
   if(!response.ok||getActiveTenantId()!==tenantId||data.reference!==ref||!Array.isArray(data.records)||data.records.length!==selection.length||!chosen.every((r,i)=>data.records.filter((line:Record<string,unknown>)=>typeof line.id==='string'&&line.stockId===r.id&&line.reference===ref+'/TAG-'+(i+1)&&line.expectedVersion===r.version&&line.newVersion===r.version+1&&line.newStatus===(action==='quarantine'?'quarantined':action==='release'?'received':r.status)&&line.destination===target&&line.condition===(action==='quarantine'?'needs_review':action==='release'?releaseEvidence[r.id].condition:r.data.condition)).length===1))throw Error('The original exact batch could not be confirmed. Check the same command or reload saved physical receipts.');
   setInfo(`Confirmed ${chosen.length} original physical custody receipts. No ownership, price or money changed.`);setUncertain(false);setSelected([]);setReleaseEvidence({});setVerified(false);ops.reload();
  }catch(e){setUncertain(true);setError(e instanceof Error?e.message:'Batch not confirmed. Check the exact original command.');}finally{running.current=false;setBusy(false);}
 }
 function selectScan(){
  if(busy||uncertain||!enabled)return;const key=scan.trim().toUpperCase(),matches=ops.records.filter(r=>r.tenantId===tenantId&&['owned_stock_item','stock_item'].includes(r.kind)&&String(r.data.sku).trim().toUpperCase()===key);
  const item=matches.length===1?candidates.find(r=>r.id===matches[0].id):undefined;
  if(!item||(!selected.includes(item.id)&&selected.length===8)){setError('No unique eligible owned tag, or the batch already has eight tags.');return;}
  clear();setSelected(ids=>ids.includes(item.id)?ids:[...ids,item.id]);setScan('');
 }
 const disabled=busy||uncertain||!enabled;
 return <details style={panel} data-testid="consignment-owned-movement-batch"><summary>Move, quarantine or release multiple owned tags</summary><p>Use this when you physically moved a group of known owned tags to one destination. Every tag keeps its exact acquisition and physical action receipt. For release, enter a separate actual inspection result for each tag; unresolved items must stay quarantined. No checkout, disposal or accounting action.</p>
 <label>Batch physical action<select style={input} value={action} disabled={disabled} onChange={e=>{clear();setSelected([]);setReleaseEvidence({});setAction(e.target.value as BatchAction);}}><option value="move">Move to one bin</option><option value="quarantine">Quarantine damaged or suspect tags</option><option value="release">Release inspected tags from quarantine</option></select></label>
 <label>Scan exact owned tag to select<input style={input} value={scan} maxLength={48} disabled={disabled} onChange={e=>setScan(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();selectScan();}}}/></label>
 <button type="button" style={buttonStyles.secondary} disabled={disabled||!scan.trim()} onClick={selectScan}>Select scanned tag</button>
 <fieldset style={{...panel,margin:0}} disabled={disabled}><legend>Physically observed owned tags (2–8)</legend>{candidates.map(r=><label key={r.id} style={{display:'flex',gap:space.sm,alignItems:'start'}}><input type="checkbox" checked={selected.includes(r.id)} disabled={!selected.includes(r.id)&&selected.length>=8} onChange={e=>{clear();setSelected(ids=>e.target.checked?[...ids,r.id]:ids.filter(id=>id!==r.id));}}/><span>{String(r.data.sku)} · {r.title}<br/><small>{String(r.data.binCode)} · {String(r.data.condition)} · {r.status}</small></span></label>)}</fieldset>
 {action==='release'&&chosen.map(r=><section key={r.id} style={panel} aria-label={'Inspection finding for '+String(r.data.sku)}><strong>{String(r.data.sku)} · {r.title}</strong><label>Actual condition after inspection<select style={input} value={releaseEvidence[r.id]?.condition??''} disabled={disabled} onChange={e=>{clear();const condition=e.target.value;setReleaseEvidence(old=>({...old,[r.id]:{condition,finding:old[r.id]?.finding??''}}));}}><option value="">Choose observed acceptable condition</option>{releasedConditions.map(c=><option key={c}>{c}</option>)}</select></label><label>Actual inspection finding<textarea style={input} rows={2} maxLength={70} value={releaseEvidence[r.id]?.finding??''} disabled={disabled} onChange={e=>{clear();const finding=e.target.value;setReleaseEvidence(old=>({...old,[r.id]:{condition:old[r.id]?.condition??'',finding}}));}} placeholder="What was physically checked or corrected?"/></label></section>)}
 <label>Verified destination bin<input style={input} value={destination} maxLength={51} disabled={disabled} onChange={e=>{clear();setDestination(e.target.value);}}/></label>
 <label>Exact batch physical reference<input style={input} value={reference} maxLength={65} disabled={disabled} onChange={e=>{clear();setReference(e.target.value);}}/></label>
 <label>Observed reason<textarea style={input} value={reason} maxLength={100} disabled={disabled} onChange={e=>{clear();setReason(e.target.value);}}/></label>
 <label><input type="checkbox" checked={verified} disabled={disabled} onChange={e=>setVerified(e.target.checked)}/> I physically checked every selected tag and confirmed this action already happened at the named destination.{action==='release'?' I separately verified each listed condition and finding; no unresolved tag is included.':''}</label>
 <p>{chosen.length} tags selected · Destination {target||'not entered'}</p>
 <button type="button" disabled={busy||!valid} onClick={()=>void save()} style={buttonStyles.primary}>{uncertain?'Check exact original batch':'Record reviewed owned tag batch'}</button>
 {uncertain&&<button type="button" disabled={busy} style={buttonStyles.secondary} onClick={()=>{setUncertain(false);setSelected([]);setReleaseEvidence({});setVerified(false);ops.reload();}}>Exit and reload exact physical records</button>}
 {error&&<p role="alert">{error}</p>}{info&&<p role="status">{info}</p>}</details>;
}
