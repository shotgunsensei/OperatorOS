'use client';

import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId,type IndustryRecord} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {matchConsignmentTag} from './consignment-label';
type Line={id:string;version:number;sku:string;askingCents:number};
type Pin=Line&{from:string|null};
type Command={requestId:string;batchVersion:number;handoffId:string;handoffVersion:number;reviewed:true;destination:string;reason:string;selection:Pin[]};
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/,bin=/^[A-Z0-9][A-Z0-9_-]{0,11}(?:\/[A-Z0-9][A-Z0-9_-]{0,11}){0,3}$/;
const panel={...cardStyle,display:'grid',gap:space.sm,padding:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const field={width:'100%',minHeight:44,minWidth:0,boxSizing:'border-box' as const};
export default function ConsignmentIntakeFloorPlacement({batch,review,records,eligible,disabled,onPending,onReload}:{batch:IndustryRecord;review:IndustryRecord;records:IndustryRecord[];eligible:Line[];disabled:boolean;onPending:(v:boolean)=>void;onReload:()=>void}){
 const [scan,setScan]=useState(''),[pins,setPins]=useState<Pin[]>([]),[destination,setDestination]=useState(''),[reason,setReason]=useState(''),[checked,setChecked]=useState(false),[busy,setBusy]=useState(false),[pending,setPending]=useState<Command|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const running=useRef(false),mounted=useRef(true),input=useRef<HTMLInputElement>(null);useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 const current=()=>mounted.current&&getActiveTenantId()===batch.tenantId,ready=!disabled&&!busy&&!pending&&current(),target=destination.trim().toUpperCase();
 function exactPin(sku:string){const matches=matchConsignmentTag(records.filter(r=>r.tenantId===batch.tenantId&&['stock_item','owned_stock_item'].includes(r.kind)),sku),item=matches[0],line=matches.length===1?eligible.find(l=>l.id===item.id&&l.version===item.version&&l.sku===item.data.sku):undefined;if(!line||!item||item.kind!=='stock_item'||item.status!=='received')return null;const from=item.data.binCode??null;return from===null||typeof from==='string'&&bin.test(from)?{...line,from}:null;}
 const live=pins.every(p=>JSON.stringify(exactPin(p.sku))===JSON.stringify(p));
 const valid=ready&&live&&checked&&pins.length>=1&&pins.length<=8&&bin.test(target)&&pins.every(p=>p.from!==target||records.some(r=>r.id===p.id&&r.version===p.version&&r.tenantId===batch.tenantId&&uuid.test(String(r.data.binTransferId))))&&reason.trim().length>=8&&reason.trim().length<=120;
 function reset(){setChecked(false);setError('');setNotice('');}
 function add(){if(!ready||pins.length>=8)return;const p=exactPin(scan);if(!p||pins.some(x=>x.id===p.id)){setError('Scan an exact distinct healthy present tag from this original sealed receiving handoff.');return;}reset();setPins(old=>[...old,p]);setScan('');input.current?.focus();}
 async function run(recover=false){
  if(running.current||!current()||recover&&!pending||!recover&&!valid)return;
  const c=pending??{requestId:crypto.randomUUID(),batchVersion:batch.version,handoffId:review.id,handoffVersion:review.version,reviewed:true as const,destination:target,reason:reason.trim(),selection:pins};
  setPending(c);onPending(true);running.current=true;setBusy(true);setError('');
  try{const special=c.selection.length===1||c.selection.some(p=>p.from===c.destination),path='/api/modules/consignment/industry-operations/'+(!recover&&special?'intake-floor-ready':'intake-floor-placement')+'/'+encodeURIComponent(batch.id),r=await fetch(path+(recover?'?requestId='+encodeURIComponent(c.requestId):''),{method:recover?'GET':'POST',credentials:'same-origin',cache:'no-store',headers:{'X-Tenant-Id':batch.tenantId,...(recover?{}:{'Content-Type':'application/json'})},...(recover?{}:{body:JSON.stringify(c)})}),d=await r.json();if(!current())return;
   if(!recover&&[400,401,403,404,409].includes(r.status)){setPending(null);onPending(false);setChecked(false);setError('The exact placement was rejected. Refresh and review current receiving stock before retrying.');return;}
   if(!r.ok||!uuid.test(d.receiptId)||d.requestId!==c.requestId||d.batchId!==batch.id||d.batchVersion!==c.batchVersion||d.handoffId!==c.handoffId||d.handoffVersion!==c.handoffVersion||d.destination!==c.destination||!Array.isArray(d.lines)||d.lines.length!==c.selection.length||!c.selection.every(p=>d.lines.filter((l:Pin&{resultingVersion:number;movementId:string|null;priorMovementId?:string})=>Object.entries(p).every(([k,v])=>l[k as keyof Pin]===v)&&(p.from===c.destination?l.resultingVersion===p.version+1&&l.movementId===null&&uuid.test(String(l.priorMovementId)):l.resultingVersion===p.version+2&&uuid.test(String(l.movementId)))).length===1))throw Error('Exact floor placement not confirmed. Recover the original before another write.');
   setPending(null);onPending(false);setPins([]);setChecked(false);setNotice('Confirmed '+c.selection.length+' exact tags physically placed in '+c.destination+' and released to floor stock. Original prices, splits, terms and ownership are unchanged.');onReload();
  }catch(e){if(current())setError(e instanceof Error?e.message:'Original floor placement not confirmed.');}finally{running.current=false;if(current())setBusy(false);}
 }
 if(eligible.length<1&&!pending&&!notice)return null;
 return <details style={panel} data-testid="consignment-intake-floor-placement"><summary>Place matched receiving tags into a named floor bin and release</summary><p>For 1–8 healthy tags physically checked in the same actual named floor bin. Items already in that verified bin are released without another movement; others are moved and released atomically. Damaged or changed tags stay in receiving.</p>
 <form onSubmit={e=>{e.preventDefault();add();}}><label>Scan next physically placed tag<input ref={input} style={field} value={scan} maxLength={48} disabled={!ready||pins.length>=8} onChange={e=>setScan(e.target.value)}/></label><button type="submit" style={buttonStyles.secondary} disabled={!ready||!scan.trim()||pins.length>=8}>Add exact placed tag</button></form>
 {pins.map(p=><div key={p.id} style={panel}><strong>{p.sku} · original bin {p.from??'unassigned'}</strong><button type="button" style={buttonStyles.secondary} disabled={!ready} onClick={()=>{reset();setPins(old=>old.filter(x=>x.id!==p.id));}}>Remove {p.sku}</button></div>)}
 {!live&&<p role="alert">Original receiving or item evidence changed. Remove and rescan before placement.</p>}
 {pins.length>0&&<><label>Actual floor bin<input style={field} value={destination} maxLength={51} disabled={!ready} onChange={e=>{reset();setDestination(e.target.value);}}/></label><label>Placement observation<textarea style={field} value={reason} maxLength={120} disabled={!ready} onChange={e=>{reset();setReason(e.target.value);}}/></label><label><input type="checkbox" checked={checked} disabled={!ready} onChange={e=>setChecked(e.target.checked)}/> I physically checked every selected tag is in this named floor bin, including items already placed there. Their original intake terms remain unchanged.</label><button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={!valid} onClick={()=>void run()}>Record bin placement and floor release</button></>}
 {pending&&<button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void run(true)}>Recover original floor placement</button>}{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}</details>;
}
