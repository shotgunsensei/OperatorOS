'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';
type Line={id:string;revision:number;reference:string;action:string;fromBin:string;fromCondition:string;fromStatus:string;bin:string;condition:string;status:string;recordedOn:string};
type Document={format:'consignment-owned-custody-v1';stockId:string;version:number;sku:string;intakeId:string;acquisitionReference:string;acquiredOn:string;originalBin:string;originalCondition:string;status:string;bin:string;condition:string;history:Line[]};
const escape=(s:unknown)=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c as '&'|'<'|'>'|'"'|"'"]!));
function exact(d:Document,item:IndustryRecord){
 if(d?.format!=='consignment-owned-custody-v1'||d.stockId!==item.id||d.version!==item.version||d.sku!==item.data.sku||d.intakeId!==item.data.ownedIntakeId||d.acquiredOn!==item.data.acquiredOn||d.originalBin!==(item.version===1?item.data.binCode:item.data.intakeBinCode)||d.originalCondition!==(item.version===1?item.data.condition:item.data.intakeCondition)||d.status!==item.status||d.bin!==item.data.binCode||d.condition!==item.data.condition||!Array.isArray(d.history)||d.history.length!==item.version-1||new Set(d.history.map(h=>h.id)).size!==d.history.length)return false;
 let bin=d.originalBin,condition=d.originalCondition,status='received';
 for(let i=0;i<d.history.length;i++){const h=d.history[i];if(h.revision!==i+2||h.fromBin!==bin||h.fromCondition!==condition||h.fromStatus!==status||typeof h.reference!=='string'||typeof h.recordedOn!=='string')return false;bin=h.bin;condition=h.condition;status=h.status;}
 return bin===d.bin&&condition===d.condition&&status===d.status&&(d.history.at(-1)?.id??null)===(item.data.lastOwnedMovementId??null);
}
export default function ConsignmentOwnedCustodyDocument({item}:{item:IndustryRecord}){
 const [proof,setProof]=useState<Document|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');const running=useRef<AbortController|null>(null);
 useEffect(()=>()=>running.current?.abort(),[]);
 async function review(download=false){
  if(running.current||getActiveTenantId()!==item.tenantId)return;
  const ctl=new AbortController();running.current=ctl;setBusy(true);setError('');setNotice('');if(!download)setProof(null);
  try{
   const res=await fetch('/api/modules/consignment/industry-operations/owned-custody-document/'+encodeURIComponent(item.id)+'?version='+item.version,{headers:{'X-Tenant-Id':item.tenantId},credentials:'same-origin',cache:'no-store',signal:ctl.signal}),d=await res.json() as Document;
   if(ctl.signal.aborted||getActiveTenantId()!==item.tenantId)return;
   if(!res.ok||!exact(d,item)||download&&(!proof||JSON.stringify(proof)!==JSON.stringify(d)))throw Error('Original movement evidence is unavailable or changed. Refresh current stock and review again.');
   setProof(d);
   if(download){
    const html='<!doctype html><html><head><meta charset="utf-8"><title>Owned stock custody record</title><style>body{font:14px system-ui;color:#14232e;margin:32px}table{border-collapse:collapse;width:100%}td,th{padding:8px;border-bottom:1px solid #9aabb6;text-align:left}th{background:#e5edf2}@media print{body{margin:12mm}}</style></head><body><h1>Verified physical custody record</h1><p>Shop-owned tag '+escape(d.sku)+' · revision '+d.version+'</p><p>Original acquisition '+escape(d.acquisitionReference)+' · '+escape(d.acquiredOn)+' · '+escape(d.originalBin)+' / '+escape(d.originalCondition)+'</p><p>Latest recorded state '+escape(d.status)+' · '+escape(d.bin)+' / '+escape(d.condition)+'</p><table><thead><tr><th>Recorded UTC / reference</th><th>Previous state</th><th>Recorded action / resulting state</th></tr></thead><tbody>'+d.history.map(h=>'<tr><td>'+escape(h.recordedOn)+'<br>'+escape(h.reference)+' · rev '+h.revision+'</td><td>'+escape(h.fromStatus)+' · '+escape(h.fromBin)+' / '+escape(h.fromCondition)+'</td><td>'+escape(h.action)+' · '+escape(h.status)+' · '+escape(h.bin)+' / '+escape(h.condition)+'</td></tr>').join('')+'</tbody></table><p>Historical retained records only; not a physical count, proof of disposal, payment, valuation or sale.</p><small>Stock '+escape(d.stockId)+' · acquisition '+escape(d.intakeId)+'</small></body></html>';
    const url=URL.createObjectURL(new Blob([html],{type:'text/html;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download='owned-custody-'+d.stockId+'.html';document.body.append(a);try{a.click();}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}setNotice('Verified custody record downloaded. Open locally to print or save as PDF.');
   }
  }catch(e){if(!ctl.signal.aborted&&getActiveTenantId()===item.tenantId){setError(e instanceof Error?e.message:'Custody evidence could not be verified.');setProof(null);}}finally{if(running.current===ctl){running.current=null;if(!ctl.signal.aborted)setBusy(false);}}
 }
 return <details style={{...cardStyle,padding:12,minWidth:0,overflowWrap:'anywhere'}}><summary>Physical custody record</summary><div style={{display:'grid',gap:8,marginTop:8}}><small>Verify original acquisition and every recorded move, inspection, quarantine, release or retirement before printing. No current physical presence or money is certified.</small><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void review()}>Verify complete custody chain</button>{proof&&<><strong>Verified original {proof.originalBin} / {proof.originalCondition} → {proof.bin} / {proof.condition} · {proof.status}</strong>{proof.history.map(h=><div key={h.id}><strong>{h.action.replaceAll('_',' ')} · revision {h.revision}</strong><br/>{h.fromBin} / {h.fromCondition} → {h.bin} / {h.condition}<br/><small>{h.recordedOn} · {h.reference}</small></div>)}<button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void review(true)}>Download printable custody history</button></>}{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}</div></details>;
}
