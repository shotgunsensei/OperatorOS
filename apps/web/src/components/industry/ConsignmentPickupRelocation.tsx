'use client';

import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {matchConsignmentTag} from './consignment-label';
import type {IndustryRecord} from './useIndustryRecords';
const panel={...cardStyle,display:'grid',gap:space.sm,padding:space.md,minWidth:0,overflowWrap:'anywhere' as const};
const field={width:'100%',minHeight:44,minWidth:0,boxSizing:'border-box' as const};
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/,bin=/^[A-Z0-9][A-Z0-9_-]{0,11}(?:\/[A-Z0-9][A-Z0-9_-]{0,11}){0,3}$/,day=/^20\d{2}-\d{2}-\d{2}$/;
type Pin={id:string;version:number;sku:string;from:string|null;movementId:string|null;noticeOn:string;noticeReference:string;pickupDueOn:string;termsId:string};
type Command={requestId:string;consignorId:string;destination:string;reason:string;selection:Pin[];reviewed:true};
function pin(r:IndustryRecord):Pin|null{
 if(r.kind!=='stock_item'||r.status!=='withdrawn'||!uuid.test(String(r.data.custodyTermsId))||!(r.data.binTransferId==null&&r.data.binCode==null||uuid.test(String(r.data.binTransferId))&&bin.test(String(r.data.binCode)))||!day.test(String(r.data.noticeSentOn))||!day.test(String(r.data.pickupDueOn))||typeof r.data.noticeReference!=='string'||!r.data.noticeReference.trim()||typeof r.data.sku!=='string')return null;
 return {id:r.id,version:r.version,sku:r.data.sku,from:r.data.binCode==null?null:String(r.data.binCode),movementId:r.data.binTransferId==null?null:String(r.data.binTransferId),noticeOn:String(r.data.noticeSentOn),noticeReference:r.data.noticeReference,pickupDueOn:String(r.data.pickupDueOn),termsId:String(r.data.custodyTermsId)};
}
export default function ConsignmentPickupRelocation({tenantId,records,canEdit,onReload}:{tenantId:string;records:IndustryRecord[];canEdit:boolean;onReload:()=>void}){
 const [scan,setScan]=useState(''),[selected,setSelected]=useState<{pin:Pin;title:string;consignorId:string}[]>([]),[destination,setDestination]=useState(''),[reason,setReason]=useState(''),[reviewed,setReviewed]=useState(false),[busy,setBusy]=useState(false),[pending,setPending]=useState<Command|null>(null),[notice,setNotice]=useState(''),[error,setError]=useState('');
 const mounted=useRef(true),running=useRef(false),scanner=useRef<HTMLInputElement>(null);useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 const current=()=>mounted.current&&getActiveTenantId()===tenantId;
 const matching=(s:string)=>matchConsignmentTag(records.filter(r=>r.tenantId===tenantId&&['stock_item','owned_stock_item'].includes(r.kind)),s);
 const enabled=canEdit&&current()&&!busy&&!pending,live=selected.every(s=>{const matches=matching(s.pin.sku);return matches.length===1&&JSON.stringify(pin(matches[0]))===JSON.stringify(s.pin)&&matches[0].data.consignorId===s.consignorId;});
 const target=destination.trim().toUpperCase(),valid=enabled&&live&&reviewed&&selected.length>0&&selected.length<=8&&bin.test(target)&&selected.every(s=>s.pin.from!==target)&&reason.trim().length>=8&&reason.trim().length<=120;
 function reset(){setReviewed(false);setError('');setNotice('');}
 function add(){if(!enabled||selected.length>=8)return;const rows=matching(scan),r=rows[0],p=rows.length===1&&r?pin(r):null;if(!p||!uuid.test(String(r.data.consignorId))||selected.some(s=>s.pin.id===p.id)||selected.length&&selected[0].consignorId!==r.data.consignorId){setError('Choose an unambiguous exact currently withdrawn tag with original notice, frozen terms and a consistent location or no prior bin, for the same consignor.');return;}reset();setSelected(old=>[...old,{pin:p,title:r.title,consignorId:String(r.data.consignorId)}]);setScan('');scanner.current?.focus();}
 async function run(recover=false){
  if(running.current||!current()||recover&&!pending||!recover&&!valid)return;
  const c=pending??{requestId:crypto.randomUUID(),consignorId:selected[0].consignorId,destination:target,reason:reason.trim(),selection:selected.map(s=>s.pin),reviewed:true as const};
  running.current=true;setBusy(true);setPending(c);setError('');
  try{const path='/api/modules/consignment/industry-operations/pickup-bin-relocation',r=await fetch(path+(recover?'?requestId='+encodeURIComponent(c.requestId):''),{method:recover?'GET':'POST',credentials:'same-origin',cache:'no-store',headers:{'X-Tenant-Id':tenantId,...(recover?{}:{'Content-Type':'application/json'})},...(recover?{}:{body:JSON.stringify(c)})}),d=await r.json();if(!current())return;
   if(!r.ok||!uuid.test(d.receiptId)||d.requestId!==c.requestId||d.consignorId!==c.consignorId||d.destination!==c.destination||!Array.isArray(d.lines)||d.lines.length!==c.selection.length||!c.selection.every(p=>d.lines.filter((l:Pin&{newVersion:number;newMovementId:string})=>Object.entries(p).every(([k,v])=>l[k as keyof Pin]===v)&&l.newVersion===p.version+1&&uuid.test(l.newMovementId)).length===1))throw Error('Exact relocation was not confirmed. Check its original reference before another write.');
   setPending(null);setSelected([]);setReviewed(false);setNotice('Confirmed '+c.selection.length+' withdrawn tag locations in '+c.destination+'. Original notice, pickup dates, withdrawal, ownership and financial records remain unchanged.');onReload();
  }catch(e){if(current())setError(e instanceof Error?e.message:'Original relocation was not confirmed.');}finally{running.current=false;if(current())setBusy(false);}
 }
 return <details style={panel} data-testid="consignment-pickup-bin-relocation"><summary>Relocate stock already waiting for pickup</summary><p>Physically move 1–8 tags for one original consignor to a named pickup bin, including the first recorded bin for previously unassigned withdrawn items. This records their new location only, not another withdrawal, handback, notice or donation.</p>
 <form onSubmit={e=>{e.preventDefault();add();}}><label>Scan exact withdrawn tag<input ref={scanner} style={field} disabled={!enabled||selected.length>=8} value={scan} maxLength={48} onChange={e=>setScan(e.target.value)}/></label><button type="submit" style={buttonStyles.secondary} disabled={!enabled||!scan.trim()||selected.length>=8}>Add physically checked tag</button></form>
 {selected.map(s=><section key={s.pin.id} style={panel}><strong>{s.pin.sku} · {s.title}</strong><span>{s.pin.from?'Recorded bin '+s.pin.from:'No recorded bin · first physical placement'} · original pickup due {s.pin.pickupDueOn} UTC</span><small>Original notice {s.pin.noticeOn} · {s.pin.noticeReference}</small><button type="button" style={buttonStyles.secondary} disabled={!enabled} onClick={()=>{reset();setSelected(old=>old.filter(x=>x.pin.id!==s.pin.id));}}>Remove {s.pin.sku}</button></section>)}
 {!live&&<p role="alert">Original recorded custody changed. Remove and rescan before recording any move.</p>}
 {selected.length>0&&<><label>Actual new pickup bin<input style={field} value={destination} maxLength={51} disabled={!enabled} onChange={e=>{reset();setDestination(e.target.value);}}/></label><label>Actual reason for relocation<textarea style={field} value={reason} maxLength={120} disabled={!enabled} onChange={e=>{reset();setReason(e.target.value);}}/></label><label><input type="checkbox" checked={reviewed} disabled={!enabled} onChange={e=>setReviewed(e.target.checked)}/> I physically placed or relocated each exact original tag and verified the existing pickup deadline and notice remain unchanged.</label><button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={!valid} onClick={()=>void run()}>Record pickup bin relocation</button></>}
 {pending&&<button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void run(true)}>Recover original pickup relocation</button>}{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}</details>;
}
