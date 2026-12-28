'use client';
import {useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {matchConsignmentTag} from './consignment-label';
import {consignmentBinCode} from './consignment-bin-history';
import {matchesMovement,confirmRetainedMove,type ReviewedMove} from './consignment-bin-receipt';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';
export function canReceiveIntoBin(r:IndustryRecord){return r.kind==='stock_item'&&r.status==='received'&&!r.data.batchIntakeId&&!r.data.binTransferId&&!r.data.binCode&&typeof r.data.sku==='string'&&r.data.sku.length>0;}
const conditions=['new','excellent','good','fair','needs_review'] as const;
export default function ConsignmentReceivingLocation({tenantId,item,ops,canEdit}:{tenantId:string;item:IndustryRecord;ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean}){
 const [observed,setObserved]=useState(''),[bin,setBin]=useState(''),[reference,setReference]=useState(''),[note,setNote]=useState(''),[ack,setAck]=useState(false),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState<ReviewedMove|null>(null),[notice,setNotice]=useState(''),[error,setError]=useState('');
 const running=useRef(false),matches=matchConsignmentTag(ops.records.filter(r=>r.kind==='stock_item'||r.kind==='owned_stock_item'),String(item.data.sku));
 const exact=matches.length===1&&matches[0].id===item.id&&matches[0].tenantId===tenantId&&matches[0].version===item.version&&matches[0].data.sku===item.data.sku&&canReceiveIntoBin(matches[0]);
 const valid=canEdit&&ops.canManage&&!ops.refreshRequired&&getActiveTenantId()===tenantId&&exact&&!busy&&!uncertain;
 const destination=bin.trim().toUpperCase(),ref=reference.trim().toUpperCase(),reason='Receiving condition: '+observed+'. '+note.trim();
 const ready=valid&&ack&&conditions.some(c=>c===observed)&&consignmentBinCode.test(destination)&&/^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(ref)&&note.trim().length>=5&&reason.length<=180;
 function changed(){setAck(false);setError('');setNotice('');}
 async function save(recover=false){
  if(running.current||getActiveTenantId()!==tenantId||!ops.canManage||(recover?!uncertain:!ready))return;
  const command:ReviewedMove=uncertain??{stockId:item.id,sku:String(item.data.sku),expectedVersion:item.version,expectedFrom:null,destination,reference:ref,reason,reviewed:true};
  running.current=true;setBusy(true);setError('');if(!recover)setUncertain(command);
  try{
   if(recover){if(!await confirmRetainedMove(tenantId,command,'received'))throw Error('Original location and movement do not match. Refresh current records; no new move was sent.');}
   else await ops.create({kind:'bin_transfer',title:'Stock bin movement',data:command},saved=>matchesMovement(saved,tenantId,command,'received'));
   if(getActiveTenantId()!==tenantId)return;
   setUncertain(null);setNotice('Verified original receiving bin and observed condition evidence. Item remains received; no price, sale or balance changed.');ops.reload();
  }catch(e){if(getActiveTenantId()===tenantId){const cause=e instanceof Error?e.cause:undefined;const status=cause&&typeof cause==='object'&&'status'in cause?cause.status:undefined;if(!recover&&typeof status==='number'&&[400,401,403,404,409,422,429].includes(status))setUncertain(null);setError(e instanceof Error?e.message:'Unable to confirm original receiving location.');}}
  finally{running.current=false;setBusy(false);}
 }
 return <details style={{...cardStyle,padding:space.sm,minWidth:0,overflowWrap:'anywhere'}}><summary>Inspect receiving condition and assign first bin</summary><div style={{display:'grid',gap:space.sm}}>
  <strong>{String(item.data.sku)} · {item.title}</strong><p>Correct any permitted catalog price/title error first. After checking this actual tag, document observed condition in native movement evidence and assign the physical receiving bin. This is not floor approval, and does not update original agreement or asking price.</p>
  <label>Observed physical condition<select value={observed} disabled={!valid} onChange={e=>{changed();setObserved(e.target.value);}}><option value="">Select actual condition</option>{conditions.map(c=><option key={c} value={c}>{c.replaceAll('_',' ')}</option>)}</select></label>
  {observed==='needs_review'&&<p role="status">Keep this item in receiving until its issue is resolved. No floor release occurs here.</p>}
  <label>Verified receiving bin<input value={bin} maxLength={51} disabled={!valid} onChange={e=>{changed();setBin(e.target.value);}} placeholder="RECEIVING/A1"/></label>
  <label>Receiving movement reference<input value={reference} maxLength={80} disabled={!valid} onChange={e=>{changed();setReference(e.target.value);}}/></label>
  <label>Actual observation<textarea value={note} maxLength={140} disabled={!valid} onChange={e=>{changed();setNote(e.target.value);}} placeholder="Describe the observed item and location"/></label>
  <label><input type="checkbox" checked={ack} disabled={!valid} onChange={e=>setAck(e.target.checked)}/> I physically inspected the exact tagged item and verified the first receiving bin.</label>
  <button type="button" style={buttonStyles.primary} disabled={!ready} onClick={()=>void save()}>Record inspected receiving location</button>
  {uncertain&&<button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void save(true)}>Recover original receiving movement</button>}
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
 </div></details>;
}
