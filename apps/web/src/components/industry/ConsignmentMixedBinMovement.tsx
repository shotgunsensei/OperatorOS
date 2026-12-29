'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {matchConsignmentTag} from './consignment-label';
import type {IndustryRecord} from './useIndustryRecords';
const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const},path='/api/modules/consignment/industry-operations/mixed-bin-movement';
const bin=(v:unknown):v is string=>typeof v==='string'&&/^[A-Z0-9][A-Z0-9_-]{0,11}(?:\/[A-Z0-9][A-Z0-9_-]{0,11}){0,3}$/.test(v);
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
type Pin={ownership:'consigned'|'shop_owned';id:string;version:number;sku:string;status:string;intakeId?:string;condition?:string};
type Command={requestId:string;source:string;destination:string;selection:Pin[];reason:string;reviewed:true};
function snapshot(r:IndustryRecord):Pin|null{
 const owned=r.kind==='owned_stock_item',d=r.data;
 if(!['stock_item','owned_stock_item'].includes(r.kind)||!uuid(r.id)||typeof d.sku!=='string'||!bin(d.binCode)||!(owned?r.status==='received':['received','on_floor'].includes(r.status))||owned&&(!uuid(d.ownedIntakeId)||typeof d.condition!=='string'))return null;
 return {ownership:owned?'shop_owned':'consigned',id:r.id,version:r.version,sku:d.sku,status:r.status,...(owned?{intakeId:String(d.ownedIntakeId),condition:String(d.condition)}:{})};
}
export default function ConsignmentMixedBinMovement({tenantId,records,canEdit,onRecorded}:{tenantId:string;records:IndustryRecord[];canEdit:boolean;onRecorded:()=>void}){
 const [scan,setScan]=useState(''),[selection,setSelection]=useState<Pin[]>([]),[source,setSource]=useState(''),[destination,setDestination]=useState(''),[reason,setReason]=useState(''),[reviewed,setReviewed]=useState(''),[enabled,setEnabled]=useState(false),[busy,setBusy]=useState(false),[pending,setPending]=useState<Command|null>(null),[error,setError]=useState(''),[info,setInfo]=useState('');
 const input=useRef<HTMLInputElement>(null),running=useRef(false),active=()=>getActiveTenantId()===tenantId;
 const all=records.filter(r=>r.tenantId===tenantId&&['stock_item','owned_stock_item'].includes(r.kind));
 useEffect(()=>{const ctl=new AbortController();fetch(path+'/readiness',{credentials:'same-origin',cache:'no-store',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId}}).then(async r=>{if(r.ok&&!ctl.signal.aborted&&getActiveTenantId()===tenantId)setEnabled((await r.json()).writeEnabled===true);}).catch(()=>{});return()=>ctl.abort();},[tenantId]);
 const basis=JSON.stringify([source,destination,reason,selection]),mutable=enabled&&canEdit&&active()&&!busy&&!pending;
 const current=selection.every(p=>{const matches=matchConsignmentTag(all,p.sku),r=matches[0];return matches.length===1&&r.data.binCode===source&&JSON.stringify(snapshot(r))===JSON.stringify(p);});
 const ready=mutable&&current&&selection.length>=2&&selection.some(p=>p.ownership==='consigned')&&selection.some(p=>p.ownership==='shop_owned')&&bin(source)&&bin(destination)&&source!==destination&&reason.trim().length>=8&&reviewed===basis;
 function add(){if(!mutable||selection.length>=8)return;const matches=matchConsignmentTag(all,scan),r=matches[0],p=matches.length===1?snapshot(r):null;
  if(!p||selection.some(v=>v.id===p.id)||source&&r.data.binCode!==source){setError('Scan one unique eligible physical stock tag in the same original named bin. Held, withdrawn, quarantined and retired stock are excluded.');return;}
  setSource(String(r.data.binCode));setSelection(old=>[...old,p]);setScan('');setReviewed('');setError('');setInfo('');input.current?.focus();
 }
 async function save(recover=false){if(running.current||!active()||(recover?!pending:!ready))return;const c=pending??{requestId:crypto.randomUUID(),source,destination,selection,reason:reason.trim(),reviewed:true};running.current=true;setBusy(true);setPending(c);setError('');
  try{const response=await fetch(path+(recover?'/receipt?requestId='+encodeURIComponent(c.requestId):''),{method:recover?'GET':'POST',cache:'no-store',credentials:'same-origin',headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId},...(!recover?{body:JSON.stringify(c)}:{})}),value=await response.json();if(!active())return;
   if(!response.ok||!uuid(value.receiptId)||value.requestId!==c.requestId||value.source!==c.source||value.destination!==c.destination||!Array.isArray(value.lines)||value.lines.length!==c.selection.length||!c.selection.every((p,i)=>{const line=value.lines[i];return line&&uuid(line.id)&&line.stockId===p.id&&line.sku===p.sku&&line.ownership===p.ownership&&line.status===p.status&&line.priorVersion===p.version&&line.newVersion===p.version+1;}))throw Error('Exact original shelf movement not confirmed. Recover the request before making a new move.');
   setPending(null);setSelection([]);setSource('');setReviewed('');setInfo('Recorded '+c.selection.length+' exact physical movements to '+c.destination+'. Original ownership, condition, stage and price are unchanged.');onRecorded();
  }catch(e){if(active())setError(e instanceof Error?e.message:'Original shelf movement unavailable.');}finally{running.current=false;setBusy(false);}
 }
 return <details style={panel}><summary>Move a mixed-ownership shelf together</summary><p>Scan physically present consigned and shop-owned stock from a single named bin. Move both lanes together using their own original custody records; no stock becomes saleable and no prices change.</p>
 {!enabled&&<small>Both existing manager stock-movement workflows must be enabled.</small>}
 <label>Scan physical tag<input value={scan} ref={input} maxLength={48} disabled={!mutable||selection.length>=8} onChange={e=>setScan(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();add();}}}/></label><button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={!mutable||!scan.trim()||selection.length>=8} onClick={add}>Add exact tag from shelf</button>
 {!!source&&<strong>Original named bin {source} · {selection.length}/8 tags</strong>}{selection.map(p=><div key={p.id} style={panel}><strong>{p.sku} · {p.ownership==='shop_owned'?'Shop-owned custody':'Consigned stock'} · {p.status.replaceAll('_',' ')}</strong><button type="button" disabled={!mutable} style={buttonStyles.secondary} onClick={()=>{setSelection(old=>old.filter(x=>x.id!==p.id));if(selection.length===1)setSource('');setReviewed('');}}>Remove {p.sku}</button></div>)}
 {!current&&<p role="alert">A selected original tag, ownership or location changed. Remove and rescan the physical tag.</p>}
 <label>Actual destination bin<input value={destination} disabled={!mutable} maxLength={51} onChange={e=>{setDestination(e.target.value.trim().toUpperCase());setReviewed('');}}/></label><label>Reason for actual shelf move<textarea value={reason} maxLength={180} disabled={!mutable} onChange={e=>{setReason(e.target.value);setReviewed('');}}/></label>
 <label><input type="checkbox" checked={reviewed===basis} disabled={!mutable||!current||selection.length<2} onChange={e=>setReviewed(e.target.checked?basis:'')}/> I physically moved every reviewed tag from the original bin to the named destination and verified both ownership lanes.</label><button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={!ready} onClick={()=>void save()}>Record whole physical shelf movement</button>
 {pending&&<><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void save(true)}>Recover original shelf movement</button><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>{setPending(null);setSelection([]);setSource('');setReviewed('');onRecorded();}}>Refresh actual stock before another move</button></>}{error&&<p role="alert">{error}</p>}{info&&<p role="status">{info}</p>}</details>;
}
