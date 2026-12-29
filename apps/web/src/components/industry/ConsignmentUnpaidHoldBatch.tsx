'use client';
import {useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {matchConsignmentTag} from './consignment-label';
import type {IndustryRecord} from './useIndustryRecords';
type Pin={id:string;version:number;sku:string;askingCents:number;title:string};
type HeldPin=Pin&{holdUntil:string};
type Command={requestId:string;selection:Pin[];reviewed:true;existing?:HeldPin[]};
const path='/api/modules/consignment/industry-operations/unpaid-hold-batch';
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
function match(records:IndustryRecord[],tenant:string,p:Pin){const rows=matchConsignmentTag(records.filter(r=>r.kind==='stock_item'||r.kind==='owned_stock_item'),p.sku);const r=rows[0];return rows.length===1&&r.kind==='stock_item'&&r.tenantId===tenant&&r.id===p.id&&r.version===p.version&&r.status==='on_floor'&&r.data.sku===p.sku&&r.data.askingPriceCents===p.askingCents&&r.title===p.title;}
function heldPins(records:IndustryRecord[],tenant:string,basket:IndustryRecord[]):HeldPin[]|null{
 if(basket.length>6||new Set(basket.map(r=>r.id)).size!==basket.length)return null;
 const result:HeldPin[]=[];
 for(const r of basket){const sku=r.data.sku,askingCents=r.data.askingPriceCents,holdUntil=r.data.holdUntil,rows=typeof sku==='string'?matchConsignmentTag(records.filter(x=>x.kind==='stock_item'||x.kind==='owned_stock_item'),sku):[];
  if(r.tenantId!==tenant||r.kind!=='stock_item'||r.status!=='held'||r.data.heldByMe!==true||typeof sku!=='string'||typeof askingCents!=='number'||!Number.isSafeInteger(askingCents)||askingCents<1||typeof holdUntil!=='string'||!(Date.parse(holdUntil)>Date.now())||rows.length!==1||rows[0].id!==r.id||rows[0].version!==r.version||rows[0].data.holdUntil!==holdUntil||rows[0].data.askingPriceCents!==askingCents||rows[0].data.heldByMe!==true||rows[0].status!=='held')return null;
  result.push({id:r.id,version:r.version,sku,askingCents,title:r.title,holdUntil});
 }
 return result;
}
export default function ConsignmentUnpaidHoldBatch({tenantId,records,canEdit,empty,basket=[],onBusy,onStaged,onRefresh}:{tenantId:string;records:IndustryRecord[];canEdit:boolean;empty:boolean;basket?:IndustryRecord[];onBusy:(busy:boolean)=>void;onStaged:(ids:string[],existingIds?:string[])=>void;onRefresh:()=>void}){
 const [scan,setScan]=useState(''),[pins,setPins]=useState<Pin[]>([]),[ack,setAck]=useState(false),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState<Command|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const input=useRef<HTMLInputElement>(null),running=useRef(false),active=()=>getActiveTenantId()===tenantId;
 const existing=empty?[]:basket.length?heldPins(records,tenantId,basket):null,capacity=existing?8-existing.length:0;
 const latest=useRef({records,basket,empty});latest.current={records,basket,empty};
 const enabled=canEdit&&!!existing&&capacity>=2&&!busy&&!uncertain&&active(),current=pins.length<=capacity&&pins.every(p=>match(records,tenantId,p));
 function choose(){if(!enabled||pins.length>=capacity)return;const rows=matchConsignmentTag(records.filter(r=>r.kind==='stock_item'||r.kind==='owned_stock_item'),scan);const r=rows[0];
  if(rows.length!==1||r.tenantId!==tenantId||r.kind!=='stock_item'||r.status!=='on_floor'||pins.some(p=>p.id===r.id)||typeof r.data.askingPriceCents!=='number'||!Number.isSafeInteger(r.data.askingPriceCents)||r.data.askingPriceCents<=0||typeof r.data.sku!=='string'){setError('Exact available consigned tag not found, ambiguous or already selected.');return;}
  setPins(old=>[...old,{id:r.id,version:r.version,title:r.title,sku:r.data.sku as string,askingCents:r.data.askingPriceCents as number}]);setScan('');setAck(false);setError('');setNotice('');input.current?.focus();
 }
 async function reserve(recover=false){if(running.current||!active()||(recover?!uncertain:!enabled||!current||pins.length<2||!ack))return;
 const c:Command=uncertain??{requestId:crypto.randomUUID(),selection:pins,reviewed:true,...(existing?.length?{existing}:{})};running.current=true;setBusy(true);onBusy(true);setError('');if(!recover)setUncertain(c);
 let keepLocked=true;
 try{const res=await fetch(path+(recover?'?requestId='+encodeURIComponent(c.requestId):''),{method:recover?'GET':'POST',credentials:'same-origin',cache:'no-store',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},...(!recover?{body:JSON.stringify(c)}:{})}),r=await res.json();if(!active())return;
 if(!recover&&res.status===409&&r.code==='HOLD_BATCH_CHANGED'){setUncertain(null);setAck(false);keepLocked=false;throw Error(String(r.error));}
 if(!res.ok||!r.receiptId||r.requestId!==c.requestId||typeof r.holdUntil!=='string'||(c.existing?JSON.stringify(r.existing)!==JSON.stringify(c.existing):Object.hasOwn(r,'existing'))||!Array.isArray(r.lines)||r.lines.length!==c.selection.length||!c.selection.every(p=>r.lines.filter((l:Pin&{resultingVersion:number})=>l.id===p.id&&l.version===p.version&&l.sku===p.sku&&l.title===p.title&&l.askingCents===p.askingCents&&l.resultingVersion===p.version+1).length===1))throw Error('Original holds not confirmed. Check original request before selecting again.');
 setUncertain(null);setPins([]);setAck(false);keepLocked=false;
 const currentExisting=latest.current.empty?[]:heldPins(latest.current.records,tenantId,latest.current.basket);
 if(!(Date.parse(r.holdUntil)>Date.now())||c.existing&&JSON.stringify(currentExisting)!==JSON.stringify(c.existing)){setNotice('Original holds were recorded, but the existing basket or hold expiry changed. Refresh and resume exact active unpaid holds; do not collect tender.');onRefresh();return;}
 setNotice('Exact unpaid holds confirmed. Review basket and external tender separately.');onStaged(c.selection.map(p=>p.id),c.existing?.map(p=>p.id));
 }catch(e){if(active())setError(e instanceof Error?e.message:'Original holds not confirmed.');}finally{running.current=false;setBusy(false);if(active())onBusy(keepLocked);}
 }
 if(!empty&&capacity<2&&!uncertain&&!notice)return null;
 return <details style={panel}><summary>Stage several available tags together</summary><div style={{display:'grid',gap:space.sm,minWidth:0}}><p>{empty?'Start an empty unpaid basket with two to eight physically scanned available consigned tags.':'Append two or more available tags to these exact existing unpaid holds, up to eight total. The original hold expiry is never extended.'} Review all listed prices; new native holds are recorded together or none for 15 minutes. No tender is taken.</p>
  {existing&&existing.length>0&&<small>{existing.length} existing held items · {capacity} remaining spaces · earliest existing hold ends {new Date(Math.min(...existing.map(p=>Date.parse(p.holdUntil)))).toLocaleTimeString()}</small>}<label>Scan next unpaid basket tag<input ref={input} value={scan} disabled={!enabled||pins.length>=capacity} maxLength={48} onChange={e=>setScan(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();choose();}}}/></label><button type="button" style={buttonStyles.secondary} disabled={!enabled||!scan.trim()||pins.length>=capacity} onClick={choose}>Add exact tag for review</button>
  {pins.map(p=><article key={p.id} style={panel}><strong>{p.sku} · {p.title}</strong><span>{usd.format(p.askingCents/100)}</span><button type="button" style={buttonStyles.secondary} disabled={!enabled} onClick={()=>{setPins(old=>old.filter(x=>x.id!==p.id));setAck(false);}}>Remove staged tag</button></article>)}
  {pins.length>0&&<strong>{pins.length} items · {usd.format(pins.reduce((sum,p)=>sum+p.askingCents,0)/100)} asking total before tax or discounts</strong>}
  {!current&&<p role="alert">One or more original available tags changed. Review stock again before adding.</p>}
  <label><input type="checkbox" checked={ack} disabled={!enabled||!current||pins.length<2} onChange={e=>setAck(e.target.checked)}/> I reviewed all actual available tags and listed asking prices for this unpaid basket.{empty?'':' I confirm no tender has been accepted for the existing or added items.'}</label><button type="button" style={buttonStyles.primary} disabled={!enabled||!current||!ack||pins.length<2} onClick={()=>void reserve()}>Reserve all reviewed unpaid tags</button>
  {uncertain&&<><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void reserve(true)}>Recover original unpaid holds</button><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>{setUncertain(null);setPins([]);setAck(false);onBusy(false);onRefresh();}}>Stop review and refresh current holds (no tender)</button></>}
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
 </div></details>;
}
