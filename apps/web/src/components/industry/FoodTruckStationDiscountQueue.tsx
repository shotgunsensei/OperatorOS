'use client';
import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodStationDiscountQueue} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
const panel={...cardStyle,minWidth:0,display:'grid',gap:8,overflowWrap:'anywhere'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
const money=(n:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100);
const status={current:'Current unpaid ticket — existing discount approval is available to an independent manager',changed:'Original ticket price, state or cash changed — no new approval', 'drawer-closed':'Original drawer closed — no new approval','offline-held':'Offline cash reconciliation pending — no new approval',unavailable:'Original ticket unavailable — investigate before deciding'};
const uuid=(s:unknown):s is string=>typeof s==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(s);
type Marker={actorId:string;stationId:string;drawerId:string;orderId:string;id:string;expectedVersion:number;reason:string};
const valid=(m:Marker)=>m&&[m.actorId,m.stationId,m.drawerId,m.orderId,m.id].every(uuid)&&Number.isSafeInteger(m.expectedVersion)&&m.expectedVersion>0&&typeof m.reason==='string'&&m.reason.trim().length>0&&m.reason.length<=240;
export default function FoodTruckStationDiscountQueue({tenant,station,onResolved}:{tenant:string;station:string;onResolved?:()=>void}){
  const [data,setData]=useState<FoodStationDiscountQueue|null>(null),[selected,setSelected]=useState(''),[reason,setReason]=useState(''),[reviewed,setReviewed]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  const [pending,setPending]=useState<Marker|null>(null),[blocked,setBlocked]=useState(false),details=useRef<HTMLDetailsElement>(null),lock=useRef(false),key='food-manager-station-discount-v1:'+tenant+':'+station;
  useEffect(()=>{try{const raw=sessionStorage.getItem(key);if(raw){const m=JSON.parse(raw) as Marker;if(!valid(m)||m.stationId!==station)throw Error();setPending(m);if(details.current)details.current.open=true;}}catch{setBlocked(true);}},[key,station]);
  const current=()=>navigator.onLine&&getActiveTenantId()===tenant;
  async function read(){const r=await api.stationDiscountRequests(tenant,station);
    if(!current()||r.stationId!==station||!uuid(r.actorId)||typeof r.truncated!=='boolean'||!Array.isArray(r.requests)||r.requests.length>50||new Set(r.requests.map(x=>x.id)).size!==r.requests.length||r.requests.some(x=>x.stationId!==station||!uuid(x.drawerId)||!uuid(x.orderId)||!uuid(x.id)||x.status!=='pending'||!Object.hasOwn(status,x.sourceState)||typeof x.canDecline!=='boolean'||x.canDecline&&x.requesterId===r.actorId||!Number.isSafeInteger(x.expectedVersion)||x.expectedVersion<1))throw Error('Wrong request queue');
    setData(r);return r;
  }
  async function run(fn:()=>Promise<void>){if(lock.current||!current())return;lock.current=true;setBusy(true);setNotice('');try{await fn();}catch{setNotice('Could not confirm the original decision. Keep its exact saved reference; no discount or returned cash was recorded by this desk.');}finally{lock.current=false;setBusy(false);}}
  const chosen=data?.requests.find(r=>r.id===selected);
  async function decline(){
    if(blocked||busy||!current())return;
    const m=pending??(chosen?.canDecline&&data&&reason.trim()&&reviewed?{actorId:data.actorId,stationId:station,drawerId:chosen.drawerId,orderId:chosen.orderId,id:chosen.id,expectedVersion:chosen.expectedVersion,reason:reason.trim()}:null);
    if(!m||!valid(m))return;
    await run(async()=>{
      // Current signed actor must still own this exact pending decision, even if
      // the request committed and is no longer returned by the pending queue.
      const fresh=await read();if(fresh.actorId!==m.actorId)throw Error('Different manager');
      if(!pending&&!fresh.requests.some(r=>r.id===m.id&&r.drawerId===m.drawerId&&r.orderId===m.orderId&&r.expectedVersion===m.expectedVersion&&r.canDecline))throw Error('Request changed');
      try{const raw=sessionStorage.getItem(key);if(raw&&JSON.stringify(JSON.parse(raw))!==JSON.stringify(m))throw Error();sessionStorage.setItem(key,JSON.stringify(m));setPending(m);}catch{setBlocked(true);throw Error('Saved decision unavailable');}
      const saved=await api.declineDiscountRequest(tenant,m.drawerId,m.orderId,m.id,{expectedVersion:m.expectedVersion,reason:m.reason,expectedActorId:m.actorId});
      if(!current()||saved.stationId!==station||saved.drawerId!==m.drawerId||saved.orderId!==m.orderId||saved.id!==m.id||saved.expectedVersion!==m.expectedVersion||saved.status!=='declined'||saved.managerId!==m.actorId||saved.declineReason!==m.reason)throw Error('Exact decision unconfirmed');
      sessionStorage.removeItem(key);setPending(null);setSelected('');setReason('');setReviewed(false);setNotice('Original cashier request declined by the independent manager. Ticket, cash, and original request evidence are unchanged.');await read();onResolved?.();
    });
  }
  return <details ref={details}><summary>Pending cashier discount and comp requests</summary><section aria-label="Manager station discount request queue" style={panel}>
    <h3 style={{margin:0}}>Resolve pending discounts for this truck</h3><p style={{margin:0,color:semantic.textMuted}}>Current and older drawer requests are retained. Use the existing manager discount desk for a current approval. This queue declines an exact request without repricing, voiding or returning cash, including one that can no longer be approved.</p>
    <button type="button" style={button} disabled={busy||!!pending} onClick={()=>void run(async()=>{await read();setSelected('');setReason('');setReviewed(false);})}>Load pending discount requests</button>
    {notice&&<p role="status">{notice}</p>}{blocked&&<p role="alert">Saved original manager decision storage is unreadable or unavailable; resolve it before another request.</p>}
    {pending&&<button type="button" style={button} disabled={busy||blocked} onClick={()=>void decline()}>Retry original manager discount decline</button>}
    {data&&<>{data.truncated&&<p>First 50 pending requests. Resolve current entries and refresh.</p>}{data.requests.length===0&&<p>No pending cashier discount requests.</p>}{data.requests.map(r=><article key={r.id} style={panel}><strong>{r.compLineIndex===undefined?'Discount':'Item comp'} {money(r.amountCents)} · Ticket {r.orderId.slice(-6).toUpperCase()}</strong><small>Requested {new Date(r.requestedAt).toLocaleString()} · Drawer {r.drawerId.slice(-6).toUpperCase()}</small><span>{status[r.sourceState]}</span><p>Cashier reason: {r.reason}</p>{r.compLineName&&<span>Original item: {r.compLineName}</span>}<button type="button" style={button} disabled={busy||!!pending||blocked||!r.canDecline} onClick={()=>{setSelected(r.id);setReason('');setReviewed(false);}}>Review decline for {r.id.slice(-6)}</button>{!r.canDecline&&<small>Independent eligible manager or original drawer evidence required.</small>}</article>)}</>}
    {!pending&&chosen?.canDecline&&<section aria-label="Exact cashier discount decline" style={panel}><strong>Decline request {chosen.id.slice(-6)} for original {money(chosen.amountCents)} · {status[chosen.sourceState]}</strong><label>Manager decline reason<input style={{display:'block',width:'100%',boxSizing:'border-box',minHeight:44}} maxLength={240} value={reason} disabled={busy} onChange={e=>{setReason(e.target.value);setReviewed(false);}}/></label><label><input type="checkbox" checked={reviewed} disabled={busy} onChange={e=>setReviewed(e.target.checked)}/> I reviewed this exact cashier request and decline it without changing the ticket or cash.</label><button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={busy||blocked||!reviewed||!reason.trim()} onClick={()=>void decline()}>Record exact discount request decline</button></section>}
  </section></details>;
}
