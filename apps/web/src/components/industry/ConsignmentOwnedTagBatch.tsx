'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {canPrintThermalStockTag,consignmentLabelBatchDocument,matchConsignmentTag} from './consignment-label';
import type {IndustryRecord} from './useIndustryRecords';
const box={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
export default function ConsignmentOwnedTagBatch({tenantId,intakeId,originalIds,records,canEdit}:{tenantId:string;intakeId:string;originalIds:string[];records:IndustryRecord[];canEdit:boolean}){
 const [selected,setSelected]=useState<string[]>([]),[reviewed,setReviewed]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[info,setInfo]=useState('');
 const controller=useRef<AbortController|null>(null);useEffect(()=>()=>controller.current?.abort(),[]);
 const all=records.filter(r=>r.tenantId===tenantId&&['stock_item','owned_stock_item'].includes(r.kind)),candidates=all.filter(r=>r.kind==='owned_stock_item'&&r.status==='received'&&r.data.ownedIntakeId===intakeId&&originalIds.includes(r.id)&&typeof r.data.sku==='string'&&matchConsignmentTag(all,r.data.sku).length===1);
 const chosen=candidates.filter(r=>selected.includes(r.id)),eligible=canEdit&&getActiveTenantId()===tenantId&&chosen.length>=2&&chosen.length<=8&&chosen.length===selected.length&&reviewed&&!busy;
 if(candidates.length<2)return null;
 async function download(format:'standard'|'thermal'){
  if(!eligible||controller.current||format==='thermal'&&!chosen.every(r=>canPrintThermalStockTag(String(r.data.sku))))return;
  const ctl=new AbortController();controller.current=ctl;setBusy(true);setError('');setInfo('');const selection=chosen.map(r=>({id:r.id,version:r.version,sku:r.data.sku}));
  try{const response=await fetch('/api/modules/consignment/industry-operations/owned-tag-print-batch',{method:'POST',credentials:'same-origin',cache:'no-store',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify({intakeId,selection,reviewed:true})});const value=await response.json();
   if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
   if(!response.ok||value.intakeId!==intakeId||!Array.isArray(value.lines)||value.lines.length!==chosen.length||!chosen.every(r=>value.lines.filter((line:Record<string,unknown>)=>line.id===r.id&&line.version===r.version&&line.sku===r.data.sku&&line.title===r.title&&line.bin===r.data.binCode&&line.condition===r.data.condition&&line.ownership==='shop_owned'&&line.checkoutAllowed===false).length===1))throw Error('At least one original custody label does not match current evidence. No label was downloaded.');
   const html=consignmentLabelBatchDocument(chosen.map(r=>({title:format==='thermal'?r.title.replace(/[\x00-\x1f\x7f]/g,' ').replace(/\s+/g,' ').trim().slice(0,42):r.title,sku:String(r.data.sku),price:'SHOP-OWNED / CUSTODY ONLY / NO CHECKOUT'})),format);if(!html)throw Error('The selected tags do not fit this label format.');
   const url=URL.createObjectURL(new Blob([html],{type:'text/html;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download=format==='thermal'?'shop-owned-custody-batch-4x2.html':'shop-owned-custody-batch.html';document.body.append(a);try{a.click();}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}setInfo(`Prepared ${chosen.length} exact original custody labels. No inventory or price changed.`);
  }catch(e){if(!ctl.signal.aborted&&getActiveTenantId()===tenantId)setError(e instanceof Error?e.message:'Could not verify original labels.');}finally{if(controller.current===ctl)controller.current=null;if(!ctl.signal.aborted)setBusy(false);}
 }
 return <section style={box} aria-label="Original acquisition custody labels"><strong>Print original acquisition custody tags</strong><p>Only still-active, unambiguous received tags from this exact acquisition qualify. Quarantined and retired stock stays excluded. These are custody labels, never checkout tags.</p>
 <button type="button" disabled={busy||!canEdit} style={buttonStyles.secondary} onClick={()=>{setReviewed(false);setSelected(candidates.map(r=>r.id).slice(0,8));}}>Select current received acquisition tags</button>
 {candidates.map(r=><label key={r.id}><input type="checkbox" checked={selected.includes(r.id)} disabled={busy||!canEdit||(!selected.includes(r.id)&&selected.length===8)} onChange={e=>{setReviewed(false);setSelected(ids=>e.target.checked?[...ids,r.id]:ids.filter(id=>id!==r.id));}}/> {String(r.data.sku)} · {r.title} · {String(r.data.binCode)}</label>)}
 <label><input type="checkbox" checked={reviewed} disabled={busy||!canEdit} onChange={e=>setReviewed(e.target.checked)}/> I reviewed the current exact custody tags for this original acquisition.</label>
 <button type="button" style={buttonStyles.secondary} disabled={!eligible} onClick={()=>void download('standard')}>Download selected owned custody labels</button>
 <button type="button" style={buttonStyles.secondary} disabled={!eligible||!chosen.every(r=>canPrintThermalStockTag(String(r.data.sku)))} onClick={()=>void download('thermal')}>Download selected owned 4 x 2-inch labels</button>
 {error&&<p role="alert">{error}</p>}{info&&<p role="status">{info}</p>}</section>;
}
