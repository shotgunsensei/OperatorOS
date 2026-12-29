'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId,type IndustryRecord} from '@/lib/auth';
import {buttonStyles} from '@/lib/design-tokens';
import ConsignmentIntakeFloorPlacement from './ConsignmentIntakeFloorPlacement';
import ConsignmentCameraScan from './ConsignmentCameraScan';
import {matchConsignmentTag} from './consignment-label';

type Line={id:string;version:number;sku:string;askingCents:number};
type Command={requestId:string;batchVersion:number;handoffId:string;handoffVersion:number;reviewed:true;selection:Line[]};
type Receipt={receiptId:string;tenantId:string;batchId:string;requestId:string;batchVersion:number;handoffId:string;handoffVersion:number;lines:Array<Line&{resultingVersion:number}>};
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const money=(n:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100);
const frozen=['consignorId','consignorShareBps','agreementId','agreementEffectiveOn','custodyTermsId','custodyTermsSnapshot'];
function choices(batch:IndustryRecord,review:IndustryRecord,records:IndustryRecord[]):Line[]{
 try{
  const original=JSON.parse(String(batch.data.receiptRows)),seen=JSON.parse(String(review.data.recordedRows));
  if(batch.status!=='recorded'||review.status!=='recorded'||review.tenantId!==batch.tenantId||review.data.batchId!==batch.id||review.data.batchVersion!==batch.version||records.filter(row=>row.tenantId===batch.tenantId&&row.kind==='intake_review'&&row.data.batchId===batch.id).length!==1||!Array.isArray(original)||!Array.isArray(seen)||original.length!==batch.data.itemCount||original.length<2||original.length>8||seen.length!==original.length||new Set(original.map(x=>x.id)).size!==original.length)return [];
  const native=records.filter(row=>row.tenantId===batch.tenantId&&row.kind==='stock_item');
  return original.flatMap(line=>{
   const witnesses=seen.filter(x=>x.id===line.id&&x.sku===line.sku),w=witnesses[0];
   if(witnesses.length!==1||w.result!=='present'||!['new','excellent','good','fair'].includes(line.condition)||!Number.isSafeInteger(line.askingCents)||line.askingCents<1||line.askingCents>99999999||typeof line.sku!=='string')return [];
   const matches=native.filter(row=>row.id===line.id||String(row.data.sku).trim().toUpperCase()===line.sku.trim().toUpperCase()),r=matches[0];
   if(matches.length!==1||r.id!==line.id||r.version!==w.version||r.status!=='received'||r.data.sku!==line.sku||r.data.batchIntakeId!==batch.id||r.data.batchCondition!==line.condition||r.data.batchCategory!==line.category||r.data.askingPriceCents!==line.askingCents||frozen.some(k=>r.data[k]!==batch.data[k]))return [];
   return [{id:r.id,version:r.version,sku:line.sku,askingCents:line.askingCents}];
  });
 }catch{return [];}
}
function validReceipt(raw:Receipt,tenant:string,batchId:string,command?:Command){
 if(!raw||raw.tenantId!==tenant||raw.batchId!==batchId||!uuid.test(raw.receiptId)||!uuid.test(raw.requestId)||!Array.isArray(raw.lines)||raw.lines.length<2||raw.lines.length>8||new Set(raw.lines.map(x=>x.id)).size!==raw.lines.length||raw.lines.some(x=>!uuid.test(x.id)||!Number.isSafeInteger(x.version)||x.version<1||x.resultingVersion!==x.version+1||typeof x.sku!=='string'||!Number.isSafeInteger(x.askingCents)||x.askingCents<1))return false;
 return !command||(raw.requestId===command.requestId&&raw.batchVersion===command.batchVersion&&raw.handoffId===command.handoffId&&raw.handoffVersion===command.handoffVersion&&raw.lines.length===command.selection.length&&raw.lines.every((line,i)=>Object.entries(command.selection[i]).every(([k,v])=>line[k as keyof Line]===v)));
}
const id=()=>{const b=crypto.getRandomValues(new Uint8Array(16));b[6]=b[6]&15|64;b[8]=b[8]&63|128;const h=Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;};
export default function ConsignmentIntakeFloorBatch({batch,review,records,disabled,onReload}:{batch:IndustryRecord;review:IndustryRecord;records:IndustryRecord[];disabled:boolean;onReload:()=>void}){
 const eligible=choices(batch,review,records),key=JSON.stringify([batch.version,review.id,review.version,eligible]);
 const [draft,setDraft]=useState<{key:string;ids:string[];checked:boolean}>({key:'',ids:[],checked:false});
 const [pending,setPending]=useState<Command|null>(null),[receipts,setReceipts]=useState<Receipt[]>([]),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[placementPending,setPlacementPending]=useState(false);
 const [scan,setScan]=useState(''),[scanNotice,setScanNotice]=useState('');const scanInput=useRef<HTMLInputElement>(null);
 const request=useRef<AbortController|null>(null);useEffect(()=>()=>request.current?.abort(),[]);
 const selected=draft.key===key?eligible.filter(x=>draft.ids.includes(x.id)):[],checked=draft.key===key&&draft.checked;
 const blocked=disabled||busy||!!pending||placementPending;
 function capture(tag=scan){if(blocked||request.current||getActiveTenantId()!==batch.tenantId)return;const matches=matchConsignmentTag(records.filter(r=>r.tenantId===batch.tenantId&&['stock_item','owned_stock_item'].includes(r.kind)),tag),record=matches[0],line=matches.length===1&&record.kind==='stock_item'?eligible.find(l=>l.id===record.id&&l.version===record.version&&l.sku===record.data.sku):undefined;if(!line){setScanNotice('No unique unchanged healthy tag from this exact receiving handoff. Nothing staged.');return;}if(selected.some(l=>l.id===line.id)){setScanNotice('This exact tag is already selected.');return;}setDraft({key,ids:[...selected.map(l=>l.id),line.id],checked:false});setScan('');setScanNotice(line.sku+' staged for actual floor release review.');scanInput.current?.focus();}
 async function work(mode:'save'|'check'|'history'){
  if(request.current||disabled||placementPending||getActiveTenantId()!==batch.tenantId)return;
  let command=pending;if(mode==='save'){if(pending||selected.length<2||!checked)return;command={requestId:id(),batchVersion:batch.version,handoffId:review.id,handoffVersion:review.version,reviewed:true,selection:selected};setPending(command);}
  if(mode==='check'&&!command)return;
  const ctl=new AbortController();request.current=ctl;setBusy(true);setMessage('');
  try{
   const url='/api/modules/consignment/industry-operations/intake-floor-batch/'+encodeURIComponent(batch.id)+(mode==='check'?'?requestId='+encodeURIComponent(command!.requestId):'');
   const res=await fetch(url,{credentials:'same-origin',cache:'no-store',signal:ctl.signal,headers:{'X-Tenant-Id':batch.tenantId,'Content-Type':'application/json'},...(mode==='save'?{method:'POST',body:JSON.stringify(command)}:{})});
   const body=await res.json();if(ctl.signal.aborted||getActiveTenantId()!==batch.tenantId)return;
   if(!res.ok){if(mode==='save'&&[400,401,403,404,409].includes(res.status)){setPending(null);setDraft({key:'',ids:[],checked:false});setMessage('The selected batch could not be released. Refresh and review current stock.');return;}throw new Error('Unconfirmed receipt');}
   if(mode==='history'){if(body.tenantId!==batch.tenantId||body.batchId!==batch.id||!Array.isArray(body.receipts)||body.receipts.length>4||body.receipts.some((r:Receipt)=>!validReceipt(r,batch.tenantId,batch.id)))throw new Error('Unverified history');setReceipts(body.receipts);setMessage('Original saved release receipts loaded.');return;}
   if(!command||!validReceipt(body,batch.tenantId,batch.id,command))throw new Error('Unverified receipt');
   setReceipts(prev=>[body,...prev.filter(r=>r.receiptId!==body.receiptId)]);setPending(null);setDraft({key:'',ids:[],checked:false});setMessage('The exact reviewed floor release was saved. Refresh stock for current locations and status.');onReload();
  }catch{if(!ctl.signal.aborted)setMessage(mode==='history'?'Could not verify saved receipts.':'The original release is unconfirmed. Check the original receipt without sending another release.');}
  finally{request.current=null;if(!ctl.signal.aborted)setBusy(false);}
 }
 return <section aria-label="Release matched intake batch" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <h4>Release matched intake stock to floor</h4><p>Select 2–8 exact physically matched items already placed on the floor. Unresolved conditions, changed tags and exceptions must use their own review. No bin, price or payable changes.</p>
  <ConsignmentIntakeFloorPlacement key={batch.id+':'+review.id} batch={batch} review={review} records={records} eligible={eligible} disabled={disabled||busy||!!pending} onPending={setPlacementPending} onReload={onReload}/>
  {eligible.length>=2&&<section aria-label="Scan physically placed intake tags" style={{display:'grid',gap:8,minWidth:0}}><strong>Scan physically placed tags for release</strong><p>Use this when already physically placed and no bin movement is needed. Scanning stages an exact healthy tag from the original sealed review, not a stock change.</p><label>Scan next already placed tag<input ref={scanInput} value={scan} maxLength={48} autoComplete="off" spellCheck={false} disabled={blocked||selected.length>=eligible.length} onChange={e=>setScan(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();capture();}}} style={{width:'100%',boxSizing:'border-box',minHeight:44}}/></label><button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={blocked||!scan.trim()||selected.length>=eligible.length} onClick={()=>capture()}>Stage exact floor tag</button><ConsignmentCameraScan tenantId={batch.tenantId} disabled={blocked||selected.length>=eligible.length} onTag={tag=>capture(tag)}/><small>{selected.length} of {eligible.length} eligible tags selected for release.</small>{scanNotice&&<p role="status">{scanNotice}</p>}{selected.length>0&&<button type="button" style={buttonStyles.secondary} disabled={blocked} onClick={()=>{setDraft({key,ids:[],checked:false});setScanNotice('');setScan('');}}>Clear staged floor release tags</button>}</section>}
  {!eligible.length?<p>No unchanged matched received items available.</p>:eligible.map(line=><label key={line.id} style={{minHeight:44,display:'flex',alignItems:'center',gap:8}}><input type="checkbox" disabled={blocked} checked={selected.some(x=>x.id===line.id)} onChange={e=>setDraft({key,ids:e.currentTarget.checked?[...selected.map(x=>x.id),line.id]:selected.filter(x=>x.id!==line.id).map(x=>x.id),checked:false})}/>{line.sku} · {money(line.askingCents)} · recorded bin {String(records.find(r=>r.tenantId===batch.tenantId&&r.id===line.id&&r.version===line.version)?.data.binCode??'unassigned')}</label>)}
  {eligible.length>=2&&<><label><input type="checkbox" disabled={blocked||selected.length<2} checked={checked} onChange={e=>setDraft({key,ids:selected.map(x=>x.id),checked:e.currentTarget.checked})}/> I physically matched every selected tag and confirmed floor placement.</label>
  <button type="button" style={{...buttonStyles.primary,minHeight:44,whiteSpace:'normal'}} disabled={blocked||selected.length<2||!checked} onClick={()=>void work('save')}>Release {selected.length} reviewed items together</button></>}
  {pending&&<><small>Original request: {pending.requestId}</small><button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={busy||disabled} onClick={()=>void work('check')}>Check original floor release</button></>}
  <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={blocked} onClick={()=>void work('history')}>Load my saved floor release receipts</button>
  {message&&<p role="status">{message}</p>}{receipts.map(r=><div key={r.receiptId}><strong>Original floor release {r.receiptId.slice(-8)}</strong><p>Historical receipt, not current stock status.</p><ul>{r.lines.map(line=><li key={line.id}>{line.sku} · {money(line.askingCents)} · released version {line.resultingVersion}</li>)}</ul></div>)}
 </section>;
}
