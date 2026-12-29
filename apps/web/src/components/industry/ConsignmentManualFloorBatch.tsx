'use client';
import {useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {matchConsignmentTag} from './consignment-label';
import {canReviewManualFloor} from './ConsignmentManualFloorRelease';
import type {IndustryRecord} from './useIndustryRecords';
type Pin={stockId:string;version:number;sku:string;title:string;askingCents:number;consignorId:string;movementId:string;binCode:string;condition:string;observation:string};
type Command={requestId:string;lines:(Pin&{requestId:string;reviewed:true})[];reviewed:true};
const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const},money=(n:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100);
const path='/api/modules/consignment/industry-operations/manual-floor-release/batch';
function pin(records:IndustryRecord[],tenantId:string,tag:string):Pin|null{
 const found=matchConsignmentTag(records.filter(r=>r.kind==='stock_item'||r.kind==='owned_stock_item'),tag),r=found[0];
 if(found.length!==1||r.tenantId!==tenantId||!canReviewManualFloor(r)||!Number.isSafeInteger(r.data.askingPriceCents)||Number(r.data.askingPriceCents)<1||!Number.isSafeInteger(r.version)||typeof r.data.sku!=='string'||typeof r.data.consignorId!=='string')return null;
 const move=records.find(v=>v.tenantId===tenantId&&v.kind==='bin_transfer'&&v.status==='recorded'&&v.id===r.data.binTransferId&&v.data.stockId===r.id&&v.data.sku===r.data.sku&&v.data.stageAtMove==='received'&&v.data.destination===r.data.binCode&&v.data.newVersion===r.version&&v.data.expectedVersion===r.version-1);
 const party=records.find(v=>v.tenantId===tenantId&&v.kind==='consignor'&&v.status==='active'&&v.id===r.data.consignorId);
 if(!move||!party)return null;return {stockId:r.id,version:r.version,sku:r.data.sku,title:r.title,askingCents:Number(r.data.askingPriceCents),consignorId:r.data.consignorId,movementId:String(r.data.binTransferId),binCode:String(r.data.binCode),condition:'',observation:''};
}
export default function ConsignmentManualFloorBatch({tenantId,records,canEdit,onSaved}:{tenantId:string;records:IndustryRecord[];canEdit:boolean;onSaved:()=>void}){
 const [tag,setTag]=useState(''),[pins,setPins]=useState<Pin[]>([]),[ack,setAck]=useState(false),[busy,setBusy]=useState(false),[pending,setPending]=useState<Command|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const running=useRef(false),input=useRef<HTMLInputElement>(null),active=()=>getActiveTenantId()===tenantId;
 const enabled=canEdit&&!busy&&!pending&&active(),current=pins.every(p=>{const v=pin(records,tenantId,p.sku);return v&&JSON.stringify(v)===JSON.stringify({...p,condition:'',observation:''});});
 const ready=enabled&&current&&ack&&pins.length>=2&&pins.every(p=>['new','excellent','good','fair'].includes(p.condition)&&p.observation.trim().length>=10);
 function add(){if(!enabled||pins.length>=8)return;const p=pin(records,tenantId,tag);if(!p||pins.some(v=>v.stockId===p.stockId)){setError('Exact manually received and currently binned tag not found, ambiguous, or already selected. Sealed batch and exception tags require their own review.');return;}setPins(old=>[...old,p]);setTag('');setAck(false);setError('');input.current?.focus();}
 async function submit(recover=false){if(!active()||running.current||(recover?!pending:!ready))return;const c:Command=pending??{requestId:crypto.randomUUID(),lines:pins.map(p=>({...p,observation:p.observation.trim(),requestId:crypto.randomUUID(),reviewed:true})),reviewed:true};running.current=true;setBusy(true);setError('');setPending(c);
 try{const res=await fetch(path+(recover?'?requestId='+encodeURIComponent(c.requestId):''),{method:recover?'GET':'POST',cache:'no-store',credentials:'same-origin',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},...(!recover?{body:JSON.stringify(c)}:{})}),r=await res.json();if(!active())return;
 if(!recover&&res.status===409&&r.code==='FLOOR_BATCH_CHANGED'){setPending(null);setAck(false);throw Error(r.error);}
 if(!res.ok||!r.receiptId||r.requestId!==c.requestId||!Array.isArray(r.lines)||r.lines.length!==c.lines.length||!c.lines.every(p=>r.lines.filter((l:Record<string,unknown>)=>l.stockId===p.stockId&&l.requestId===p.requestId&&l.priorVersion===p.version&&l.newVersion===p.version+1&&l.sku===p.sku&&l.binCode===p.binCode&&l.askingCents===p.askingCents&&l.condition===p.condition&&l.status==='on_floor').length===1))throw Error('Original batch release was not confirmed. Recover original before making another change.');
 setPending(null);setPins([]);setAck(false);setNotice('Confirmed '+c.lines.length+' physical items on floor. Original costs, asking prices, custody bins and agreements unchanged.');onSaved();
 }catch(e){if(active())setError(e instanceof Error?e.message:'Original batch not confirmed.');}finally{running.current=false;setBusy(false);}}
 const eligible=records.some(r=>r.tenantId===tenantId&&r.kind==='stock_item'&&canReviewManualFloor(r));
 if(!eligible&&!pins.length&&!pending&&!notice)return null;
 return <details style={panel}><summary>Release several inspected manual receiving tags</summary><p>Manager only: scan 2–8 original manually received, named-bin items. Review each physical condition and price separately, then release all or none to the floor. No sale or money movement.</p>
 <label>Scan manual receiving tag<input ref={input} value={tag} maxLength={48} disabled={!enabled} onChange={e=>setTag(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();add();}}}/></label><button type="button" style={buttonStyles.secondary} disabled={!enabled||!tag.trim()||pins.length>=8} onClick={add}>Add exact inspected tag</button>
 {pins.map(p=><article key={p.stockId} style={panel}><strong>{p.sku} · {p.title}</strong><span>{p.binCode} · {money(p.askingCents)}</span><label>Observed condition {p.sku}<select value={p.condition} disabled={!enabled} onChange={e=>{setPins(old=>old.map(v=>v.stockId===p.stockId?{...v,condition:e.target.value}:v));setAck(false);}}><option value="">Select acceptable condition</option>{['new','excellent','good','fair'].map(c=><option key={c}>{c}</option>)}</select></label><label>Physical observation {p.sku}<textarea value={p.observation} maxLength={160} disabled={!enabled} onChange={e=>{setPins(old=>old.map(v=>v.stockId===p.stockId?{...v,observation:e.target.value}:v));setAck(false);}}/></label><button type="button" style={buttonStyles.secondary} disabled={!enabled} onClick={()=>{setPins(old=>old.filter(v=>v.stockId!==p.stockId));setAck(false);}}>Remove {p.sku}</button></article>)}
 {!current&&<p role="alert">One original stock or bin basis changed. Remove it and review current records.</p>}<label><input type="checkbox" checked={ack} disabled={!enabled||!current||pins.length<2} onChange={e=>setAck(e.target.checked)}/> I physically reviewed every original item, tag, bin and acceptable condition.</label><button type="button" style={buttonStyles.primary} disabled={!ready} onClick={()=>void submit()}>Release all reviewed manual tags to floor</button>{pending&&<button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void submit(true)}>Recover original floor release batch</button>}{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}</details>;
}
