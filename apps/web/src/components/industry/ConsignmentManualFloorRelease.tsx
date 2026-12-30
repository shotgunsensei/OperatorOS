'use client';
import {useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';
import {matchConsignmentTag} from './consignment-label';
export function canReviewManualFloor(r:IndustryRecord){
 return r.kind==='stock_item'&&r.status==='received'&&!r.data.batchIntakeId&&!r.data.intakeSplitExceptionId&&typeof r.data.binTransferId==='string'&&typeof r.data.binCode==='string';
}
type Command={requestId:string;stockId:string;version:number;sku:string;title:string;askingCents:number;consignorId:string;movementId:string;binCode:string;condition:string;observation:string;reviewed:true};
const path='/api/modules/consignment/industry-operations/manual-floor-release';
const money=(n:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100);
export default function ConsignmentManualFloorRelease({tenantId,item,ops,canEdit}:{tenantId:string;item:IndustryRecord;ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean}){
 const [condition,setCondition]=useState(''),[observation,setObservation]=useState(''),[ack,setAck]=useState(false),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState<Command|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const running=useRef(false),matches=matchConsignmentTag(ops.records.filter(r=>r.kind==='stock_item'||r.kind==='owned_stock_item'),String(item.data.sku));
 const move=ops.records.find(r=>r.id===item.data.binTransferId&&r.kind==='bin_transfer'&&r.status==='recorded'&&r.tenantId===tenantId&&r.data.stockId===item.id&&r.data.sku===item.data.sku&&r.data.destination===item.data.binCode&&r.data.stageAtMove==='received'&&r.data.newVersion===item.version);
 const party=ops.records.find(r=>r.id===item.data.consignorId&&r.kind==='consignor'&&r.status==='active'&&r.tenantId===tenantId);
 const exact=matches.length===1&&matches[0].id===item.id&&matches[0].version===item.version&&matches[0].tenantId===tenantId&&canReviewManualFloor(item)&&move&&party;
 const valid=!!exact&&ops.canManage&&canEdit&&!ops.refreshRequired&&getActiveTenantId()===tenantId&&!busy&&!uncertain;
 const ready=valid&&ack&&['new','excellent','good','fair'].includes(condition)&&observation.trim().length>=10;
 function change(){setAck(false);setError('');setNotice('');}
 async function submit(recover=false){
  if(running.current||getActiveTenantId()!==tenantId||!ops.canManage||(recover?!uncertain:!ready))return;
  const cmd:Command=uncertain??{requestId:crypto.randomUUID(),stockId:item.id,version:item.version,sku:String(item.data.sku),title:item.title,askingCents:Number(item.data.askingPriceCents),consignorId:String(item.data.consignorId),movementId:String(item.data.binTransferId),binCode:String(item.data.binCode),condition,observation:observation.trim(),reviewed:true};
  running.current=true;setBusy(true);setError('');if(!recover)setUncertain(cmd);
  try{const res=await fetch(path+(recover?'?requestId='+encodeURIComponent(cmd.requestId):''),{method:recover?'GET':'POST',credentials:'same-origin',cache:'no-store',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},...(!recover?{body:JSON.stringify(cmd)}:{})});const r=await res.json();if(getActiveTenantId()!==tenantId)return;
   if(!recover&&res.status===409&&r.code==='FLOOR_REVIEW_CHANGED'){setUncertain(null);setAck(false);throw Error(String(r.error));}
   if(!res.ok||!r.receiptId||r.requestId!==cmd.requestId||r.stockId!==cmd.stockId||r.priorVersion!==cmd.version||r.newVersion!==cmd.version+1||r.sku!==cmd.sku||r.binCode!==cmd.binCode||r.askingCents!==cmd.askingCents||r.condition!==cmd.condition||r.status!=='on_floor')throw Error('Original floor release not confirmed. Read the original result; do not submit a second release.');
   setUncertain(null);setNotice('Exact item released to on-floor inventory. Original asking price, custody bin and agreement remain unchanged.');ops.reload();
  }catch(e){if(getActiveTenantId()===tenantId)setError(e instanceof Error?e.message:'Could not confirm floor release.');}
  finally{running.current=false;setBusy(false);}
 }
 return <details style={{...cardStyle,padding:space.sm,minWidth:0,overflowWrap:'anywhere'}}><summary>Review physical item and release to floor</summary><div style={{display:'grid',gap:space.sm}}>
  <strong>{String(item.data.sku)} · {item.title} · {money(Number(item.data.askingPriceCents))}</strong><p>Current recorded bin {String(item.data.binCode)} · {party?.title??'Consignor unavailable'}. Verify the physical tag, current asking price and acceptable condition before releasing stock for sale. No payment or sale is recorded.</p>
  {move&&<small>Original movement: {String(move.data.reason)}</small>}{!exact&&<p role="alert">Current named-bin evidence or active consignor could not be verified. Refresh the record.</p>}
  <label>Current acceptable condition<select disabled={!valid} value={condition} onChange={e=>{change();setCondition(e.target.value);}}><option value="">Select actual observed condition</option>{['new','excellent','good','fair'].map(c=><option key={c} value={c}>{c}</option>)}</select></label>
  <small>If condition needs review, keep this stock in receiving.</small>
  <label>Physical release observation<textarea maxLength={160} disabled={!valid} value={observation} onChange={e=>{change();setObservation(e.target.value);}}/></label>
  <label><input type="checkbox" disabled={!valid} checked={ack} onChange={e=>setAck(e.target.checked)}/> I physically verified this exact item, current bin, asking-price tag and acceptable condition for floor placement.</label>
  <button type="button" style={buttonStyles.primary} disabled={!ready} onClick={()=>void submit()}>Release reviewed item to floor</button>
  {uncertain&&<button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void submit(true)}>Recover original floor release</button>}
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
 </div></details>;
}
