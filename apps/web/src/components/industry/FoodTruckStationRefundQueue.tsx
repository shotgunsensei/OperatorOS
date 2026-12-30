'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodStationRefundQueue} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import FoodTruckRefundRequest from './FoodTruckRefundRequest';
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
const panel={...cardStyle,minWidth:0,display:'grid',gap:8,overflowWrap:'anywhere' as const};
const money=(v:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(v/100);
const labels={current:'Current open drawer and exact receipt',changed:'Receipt changed: decline or investigate; no returned cash recording','drawer-closed-or-held':'Drawer closed or held: no returned cash recording','unavailable':'Original receipt unavailable: investigate with manager'};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
type Selection={tenant:string;station:string;id:string;drawerId:string;receiptId:string};
export default function FoodTruckStationRefundQueue({tenant,station}:{tenant:string;station:string}){
 const [data,setData]=useState<FoodStationRefundQueue|null>(null),[selected,setSelected]=useState<Selection|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [checked,setChecked]=useState(false),[blocked,setBlocked]=useState(false),[childLocked,setChildLocked]=useState(true);
 const lock=useRef(false),details=useRef<HTMLDetailsElement>(null),storage='food-station-refund-review-v1:'+tenant+':'+station;
 const ignore=useCallback(()=>{},[]);
 function read():Selection|null{const raw=sessionStorage.getItem(storage);if(raw===null)return null;const m=JSON.parse(raw) as Selection;if(!m||m.tenant!==tenant||m.station!==station||![m.id,m.drawerId,m.receiptId].every(uuid))throw Error('Invalid selected refund reference');return m;}
 useEffect(()=>{try{const m=read();if(m){setSelected(m);if(details.current)details.current.open=true;}}catch{setBlocked(true);}finally{setChecked(true);}},[storage]);
 async function refresh(){if(lock.current||getActiveTenantId()!==tenant)return;lock.current=true;setBusy(true);setError('');try{const result=await api.stationRefundRequests(tenant,station);if(getActiveTenantId()!==tenant||result.stationId!==station||!Array.isArray(result.requests)||result.requests.length>50||result.requests.some(r=>r.stationId!==station||r.status!=='pending'||!Object.hasOwn(labels,r.sourceState)||!Number.isSafeInteger(r.amountCents)||r.amountCents<=0||r.sourceState!=='current'&&r.canRecord||![r.id,r.drawerId,r.receiptId].every(uuid))||new Set(result.requests.map(r=>r.id)).size!==result.requests.length)throw Error();setData(result);}catch{setData(null);setError('Could not verify pending refund requests. Review original receipt before recording cash.');}finally{lock.current=false;setBusy(false);}}
 function choose(r:FoodStationRefundQueue['requests'][number]){
  if(selected||busy||blocked||!checked||getActiveTenantId()!==tenant)return;
  const m={tenant,station,id:r.id,drawerId:r.drawerId,receiptId:r.receiptId};
  try{if(read())throw Error();sessionStorage.setItem(storage,JSON.stringify(m));if(JSON.stringify(read())!==JSON.stringify(m))throw Error();setSelected(m);setChildLocked(true);}catch{setBlocked(true);setError('The original refund decision could not be retained. No decision started.');}
 }
 function finish(resolved=false){
  if(!selected||getActiveTenantId()!==tenant||!resolved&&childLocked)return;
  try{if(JSON.stringify(read())!==JSON.stringify(selected))throw Error();sessionStorage.removeItem(storage);setSelected(null);setChildLocked(true);if(resolved)void refresh();}
  catch{setBlocked(true);setError('Original refund review reference cannot be released. Ask a manager to reconcile the original receipt.');}
 }
 return <details ref={details}><summary>Pending cashier refund requests</summary><section aria-label="Manager refund request queue" style={panel}><h3 style={{margin:0}}>Pending refund decisions for this truck</h3><p>Review exact original receipts before the drawer closes. A different authorized manager uses the existing signed refund decision, never collects or sends money through this queue.</p>
  <button type="button" style={button} disabled={busy||!!selected||blocked||!checked} onClick={()=>void refresh()}>{data?'Refresh pending refund requests':'Load pending refund requests'}</button>{error&&<p role="alert">{error}</p>}{blocked&&<p role="alert">The original selected refund reference is unreadable. Do not return cash again.</p>}
  {data&&<>{data.truncated&&<p>First 50 pending requests. Resolve current entries, then refresh.</p>}{data.requests.length===0&&<p>No pending refund requests for this truck.</p>}{data.requests.map(r=><article key={r.id} style={panel}><strong>{money(r.amountCents)} requested | {new Date(r.requestedAt).toLocaleString()}</strong><small>{r.reason}</small><span>{labels[r.sourceState]}</span><small>Receipt {r.receiptId.slice(-6)} | request {r.id.slice(-6)}</small>{r.canDecline&&<button type="button" style={button} disabled={busy||!!selected||blocked||!checked} onClick={()=>choose(r)}>Review refund decision {r.id.slice(-6)}</button>}{!r.canDecline&&<p>Independent eligible manager must review this request; no action here.</p>}</article>)}</>}
  {selected&&<section aria-label="Exact selected refund decision" style={panel}><strong>Selected receipt {selected.receiptId}</strong><p>Original request {selected.id}. This selection remains available after a reload even if the native decision committed and disappeared from the pending queue. Never return cash again to recover a response.</p>
   <FoodTruckRefundRequest key={tenant+':'+selected.id} tenant={tenant} station={station} drawer={selected.drawerId} receipt={selected.receiptId} expectedRequestId={selected.id} disabled={busy||blocked} onState={ignore} onRecoveryState={setChildLocked} onRecorded={ignore} onResolved={()=>finish(true)}/>
   <button type="button" style={button} disabled={busy||blocked||childLocked} onClick={()=>finish()}>Return to pending refunds without recording</button>
  </section>}
 </section></details>;
}
