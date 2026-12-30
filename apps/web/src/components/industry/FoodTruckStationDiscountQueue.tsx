'use client';
import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodStationDiscountQueue,type FoodRegisterDiscountAudit,type FoodRegisterDiscountRequest} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import {exactApproval,type DiscountApprovalBasis} from './FoodTruckDiscountDesk';
const panel={...cardStyle,minWidth:0,display:'grid',gap:8,overflowWrap:'anywhere'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
const money=(n:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100);
const status={current:'Current unpaid ticket — existing discount approval is available to an independent manager',changed:'Original ticket price, state or cash changed — no new approval', 'drawer-closed':'Original drawer closed — no new approval','offline-held':'Offline cash reconciliation pending — no new approval',unavailable:'Original ticket unavailable — investigate before deciding'};
const uuid=(s:unknown):s is string=>typeof s==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(s);
type Marker={actorId:string;stationId:string;drawerId:string;orderId:string;id:string;expectedVersion:number;reason:string};
type ApprovalMarker={actorId:string;stationId:string;drawerId:string;basis:DiscountApprovalBasis;compName?:string;compVariant?:string|null};
const cents=(n:unknown)=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0&&n<=999999999;
function validApproval(m:ApprovalMarker){const b=m?.basis,c=b?.command;
 return !!m&&[m.actorId,m.stationId,m.drawerId,b?.orderId,b?.id].every(uuid)&&!!c&&c.expectedActorId===m.actorId&&c.requestId===b.id&&Number.isSafeInteger(c.expectedVersion)&&c.expectedVersion>0&&typeof c.reason==='string'&&c.reason.trim()===c.reason&&c.reason.length>=1&&c.reason.length<=240&&cents(b.amountCents)&&b.amountCents>0&&b.amountCents<=5000&&cents(b.subtotalCents)&&b.subtotalCents>b.amountCents&&cents(b.originalTaxCents)&&cents(b.originalTotalCents)&&b.originalTotalCents>=b.subtotalCents+b.originalTaxCents&&
 ('compLineIndex' in c?Number.isInteger(c.compLineIndex)&&c.compLineIndex>=0&&c.compLineIndex<50&&typeof m.compName==='string'&&m.compName.length>0&&(m.compVariant===null||typeof m.compVariant==='string'):c.amountCents===b.amountCents&&b.amountCents<=Math.floor(b.subtotalCents/2)&&m.compName===undefined&&m.compVariant===undefined);
}
function makeApproval(actorId:string,stationId:string,r:FoodRegisterDiscountRequest):ApprovalMarker{
 const comp=r.compLineIndex!==undefined;
 return {actorId,stationId,drawerId:r.drawerId,basis:{id:r.id,orderId:r.orderId,amountCents:r.amountCents,subtotalCents:r.subtotalCents,originalTaxCents:r.taxCents,originalTotalCents:r.totalCents,
  command:{expectedActorId:actorId,requestId:r.id,expectedVersion:r.expectedVersion,reason:r.reason,...(comp?{compLineIndex:r.compLineIndex!}:{amountCents:r.amountCents})}},...(comp?{compName:r.compLineName,compVariant:r.compVariantName}:{})};
}
const valid=(m:Marker)=>m&&[m.actorId,m.stationId,m.drawerId,m.orderId,m.id].every(uuid)&&Number.isSafeInteger(m.expectedVersion)&&m.expectedVersion>0&&typeof m.reason==='string'&&m.reason.trim().length>0&&m.reason.length<=240;
export default function FoodTruckStationDiscountQueue({tenant,station,onResolved}:{tenant:string;station:string;onResolved?:()=>void}){
  const [data,setData]=useState<FoodStationDiscountQueue|null>(null),[selected,setSelected]=useState(''),[reason,setReason]=useState(''),[reviewed,setReviewed]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  const [approval,setApproval]=useState<ApprovalMarker|null>(null),[approvalMode,setApprovalMode]=useState(false),[approved,setApproved]=useState<FoodRegisterDiscountAudit|null>(null);
  const [pending,setPending]=useState<Marker|null>(null),[blocked,setBlocked]=useState(false),details=useRef<HTMLDetailsElement>(null),lock=useRef(false),key='food-manager-station-discount-v1:'+tenant+':'+station,approvalKey=key+':approval';
  useEffect(()=>{try{const raw=sessionStorage.getItem(key);if(raw){const m=JSON.parse(raw) as Marker;if(!valid(m)||m.stationId!==station)throw Error();setPending(m);if(details.current)details.current.open=true;}const a=sessionStorage.getItem(approvalKey);if(a){const m=JSON.parse(a) as ApprovalMarker;if(raw||!validApproval(m)||m.stationId!==station)throw Error();setApproval(m);if(details.current)details.current.open=true;}}catch{setBlocked(true);}},[key,approvalKey,station]);
  const current=()=>navigator.onLine&&getActiveTenantId()===tenant;
  async function read(){const r=await api.stationDiscountRequests(tenant,station);
    if(!current()||r.stationId!==station||!uuid(r.actorId)||typeof r.truncated!=='boolean'||!Array.isArray(r.requests)||r.requests.length>50||new Set(r.requests.map(x=>x.id)).size!==r.requests.length||r.requests.some(x=>x.stationId!==station||!uuid(x.drawerId)||!uuid(x.orderId)||!uuid(x.id)||x.status!=='pending'||!Object.hasOwn(status,x.sourceState)||typeof x.canDecline!=='boolean'||typeof x.canReview!=='boolean'||(x.canDecline||x.canReview)&&x.requesterId===r.actorId||x.canReview&&x.sourceState!=='current'||!Number.isSafeInteger(x.expectedVersion)||x.expectedVersion<1))throw Error('Wrong request queue');
    setData(r);return r;
  }
  async function run(fn:()=>Promise<void>){if(lock.current||!current())return;lock.current=true;setBusy(true);setNotice('');try{await fn();}catch{setNotice('Could not confirm the original decision. Keep its exact saved reference and do not assume the ticket price changed.');}finally{lock.current=false;setBusy(false);}}
  const chosen=data?.requests.find(r=>r.id===selected);
  async function decline(){
    if(blocked||busy||approval||!current())return;
    const m=pending??(chosen?.canDecline&&data&&reason.trim()&&reviewed?{actorId:data.actorId,stationId:station,drawerId:chosen.drawerId,orderId:chosen.orderId,id:chosen.id,expectedVersion:chosen.expectedVersion,reason:reason.trim()}:null);
    if(!m||!valid(m))return;
    await run(async()=>{
      // Current signed actor must still own this exact pending decision, even if
      // the request committed and is no longer returned by the pending queue.
      const fresh=await read();if(fresh.actorId!==m.actorId)throw Error('Different manager');
      if(!pending&&!fresh.requests.some(r=>r.id===m.id&&r.drawerId===m.drawerId&&r.orderId===m.orderId&&r.expectedVersion===m.expectedVersion&&r.canDecline))throw Error('Request changed');
      try{const raw=sessionStorage.getItem(key);if(raw&&JSON.stringify(JSON.parse(raw))!==JSON.stringify(m)||sessionStorage.getItem(approvalKey)!==null)throw Error();sessionStorage.setItem(key,JSON.stringify(m));setPending(m);}catch{setBlocked(true);throw Error('Saved decision unavailable');}
      const saved=await api.declineDiscountRequest(tenant,m.drawerId,m.orderId,m.id,{expectedVersion:m.expectedVersion,reason:m.reason,expectedActorId:m.actorId});
      if(!current()||saved.stationId!==station||saved.drawerId!==m.drawerId||saved.orderId!==m.orderId||saved.id!==m.id||saved.expectedVersion!==m.expectedVersion||saved.status!=='declined'||saved.managerId!==m.actorId||saved.declineReason!==m.reason)throw Error('Exact decision unconfirmed');
      sessionStorage.removeItem(key);setPending(null);setSelected('');setReason('');setReviewed(false);setNotice('Original cashier request declined by the independent manager. Ticket, cash, and original request evidence are unchanged.');await read();onResolved?.();
    });
  }
  function reviewApproval(r:FoodRegisterDiscountAudit,m:ApprovalMarker){const c=m.basis.command,index='compLineIndex' in c?c.compLineIndex:undefined;
    return current()&&r.actorId===m.actorId&&exactApproval(r,m.basis)&&Number.isFinite(Date.parse(r.approvedAt))&&(index===undefined||(r.originalQuote.lines[index]?.name===m.compName&&(r.originalQuote.lines[index]?.variantName??null)===m.compVariant));
  }
  async function approve(readOnly=false){
    if(blocked||busy||pending||!current())return;
    const m=approval??(chosen?.canReview&&chosen.sourceState==='current'&&data&&reviewed?makeApproval(data.actorId,station,chosen):null);
    if(!m||!validApproval(m))return;
    await run(async()=>{
      const fresh=await read();if(fresh.actorId!==m.actorId)throw Error('Different manager');
      if(!approval){const r=fresh.requests.find(r=>r.id===m.basis.id&&r.canReview&&r.sourceState==='current');if(!r||JSON.stringify(makeApproval(fresh.actorId,station,r))!==JSON.stringify(m))throw Error('Request changed');}
      try{const raw=sessionStorage.getItem(approvalKey);if(raw&&JSON.stringify(JSON.parse(raw))!==JSON.stringify(m)||sessionStorage.getItem(key)!==null)throw Error();sessionStorage.setItem(approvalKey,JSON.stringify(m));setApproval(m);}catch{setBlocked(true);throw Error('Original approval unavailable');}
      let saved:FoodRegisterDiscountAudit;
      try{saved=readOnly?await api.discountAudit(tenant,m.drawerId,m.basis.orderId):await api.approveDiscount(tenant,m.drawerId,m.basis.orderId,m.basis.id,m.basis.command);}
      catch(error){const code=error&&typeof error==='object'&&'code' in error?String(error.code):'';
        // These native refusals occur only after checking the original approval
        // ID for a prior exact receipt. No new approval was recorded by this call.
        if(!readOnly&&['REGISTER_DISCOUNT_TENDER_PRESENT','REGISTER_DISCOUNT_OFFLINE_PENDING','REGISTER_DISCOUNT_DRAWER_CLOSED','REGISTER_DISCOUNT_VOIDED','REGISTER_DISCOUNT_ALREADY_APPROVED','REGISTER_DISCOUNT_PRICE_CHANGED','REGISTER_DISCOUNT_LIMIT','REGISTER_COMP_LINE_INVALID','REGISTER_DISCOUNT_QUOTE_INVALID','REGISTER_DISCOUNT_REQUEST_CHANGED','REGISTER_DISCOUNT_REQUEST_PENDING'].includes(code)&&current()){
          if(JSON.stringify(JSON.parse(sessionStorage.getItem(approvalKey)??'null'))!==JSON.stringify(m))throw Error('Original marker changed');
          sessionStorage.removeItem(approvalKey);setApproval(null);setSelected('');setReviewed(false);setApprovalMode(false);await read();setNotice('The original request is no longer eligible. No new approval was recorded by this action. Review the current queue.');return;
        }throw error;
      }
      if(!reviewApproval(saved,m)||JSON.stringify(JSON.parse(sessionStorage.getItem(approvalKey)??'null'))!==JSON.stringify(m))throw Error('Exact approval unconfirmed');
      sessionStorage.removeItem(approvalKey);setApproval(null);setSelected('');setReviewed(false);setApprovalMode(false);setApproved(saved);setNotice('Original cashier request approved. Cashier must refresh the exact ticket before taking payment. No cash was collected.');await read();onResolved?.();
    });
  }
  return <details ref={details}><summary>Pending cashier discount and comp requests</summary><section aria-label="Manager station discount request queue" style={panel}>
    <h3 style={{margin:0}}>Resolve pending discounts for this truck</h3><p style={{margin:0,color:semantic.textMuted}}>Current and older drawer requests are retained. Approve a current exact unpaid request or decline an outdated one here. Existing independent manager and original frozen price controls still apply. No cash is collected or returned here.</p>
    <button type="button" style={button} disabled={busy||!!pending||!!approval} onClick={()=>void run(async()=>{await read();setSelected('');setReason('');setReviewed(false);setApprovalMode(false);})}>Load pending discount requests</button>
    {notice&&<p role="status">{notice}</p>}{blocked&&<p role="alert">Saved original manager decision storage is unreadable or unavailable; resolve it before another request.</p>}
    {approval&&<><p role="status">Original approval {approval.basis.id} awaiting exact confirmation.</p><button type="button" style={button} disabled={busy||blocked} onClick={()=>void approve(true)}>Check original manager discount approval</button><button type="button" style={button} disabled={busy||blocked} onClick={()=>void approve()}>Retry original manager discount approval</button></>}
    {approved&&<p role="status">{approved.discountedQuote.compLineIndex===undefined?'Discount':'Comp'} approved: {money(approved.amountCents)} · New total {money(approved.discountedQuote.totalCents)}</p>}
    {pending&&<button type="button" style={button} disabled={busy||blocked} onClick={()=>void decline()}>Retry original manager discount decline</button>}
    {data&&<>{data.truncated&&<p>First 50 pending requests. Resolve current entries and refresh.</p>}{data.requests.length===0&&<p>No pending cashier discount requests.</p>}{data.requests.map(r=><article key={r.id} style={panel}><strong>{r.compLineIndex===undefined?'Discount':'Item comp'} {money(r.amountCents)} · Ticket {r.orderId.slice(-6).toUpperCase()}</strong><small>Requested {new Date(r.requestedAt).toLocaleString()} · Drawer {r.drawerId.slice(-6).toUpperCase()}</small><span>{status[r.sourceState]}</span><p>Cashier reason: {r.reason}</p>{r.compLineName&&<span>Original item: {r.compLineName}</span>}<button type="button" style={button} disabled={busy||!!pending||!!approval||blocked||!r.canDecline} onClick={()=>{setSelected(r.id);setReason('');setReviewed(false);setApprovalMode(false);}}>Review decline for {r.id.slice(-6)}</button>{r.canReview&&r.sourceState==='current'&&<button type="button" style={button} disabled={busy||!!pending||!!approval||blocked} onClick={()=>{setSelected(r.id);setReviewed(false);setApprovalMode(true);setApproved(null);}}>Review approval for {r.id.slice(-6)}</button>}{!r.canDecline&&<small>Independent eligible manager or original drawer evidence required.</small>}</article>)}</>}
    {!pending&&!approval&&approvalMode&&chosen?.canReview&&chosen.sourceState==='current'&&<section aria-label="Exact cashier discount approval" style={panel}><strong>{chosen.compLineIndex===undefined?'Discount':'Item comp'} {money(chosen.amountCents)} requested on {money(chosen.totalCents)}</strong><p>Original subtotal {money(chosen.subtotalCents)} · Tax {money(chosen.taxCents)} · Ticket revision {chosen.expectedVersion}</p>{chosen.compLineName&&<p>Original comp item: {chosen.compLineName} {chosen.compVariantName}</p>}<p>Cashier reason: {chosen.reason}</p><p>The native server recalculates tax and retains the exact original line prices. Refresh the approved ticket to verify its exact adjusted balance and split-cash eligibility.</p><label><input type="checkbox" checked={reviewed} disabled={busy} onChange={e=>setReviewed(e.target.checked)}/> I reviewed this exact unpaid request and authorize its existing permitted discount or item comp.</label><button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={busy||blocked||!reviewed} onClick={()=>void approve()}>Approve exact cashier request</button></section>}
    {!pending&&!approval&&!approvalMode&&chosen?.canDecline&&<section aria-label="Exact cashier discount decline" style={panel}><strong>Decline request {chosen.id.slice(-6)} for original {money(chosen.amountCents)} · {status[chosen.sourceState]}</strong><label>Manager decline reason<input style={{display:'block',width:'100%',boxSizing:'border-box',minHeight:44}} maxLength={240} value={reason} disabled={busy} onChange={e=>{setReason(e.target.value);setReviewed(false);}}/></label><label><input type="checkbox" checked={reviewed} disabled={busy} onChange={e=>setReviewed(e.target.checked)}/> I reviewed this exact cashier request and decline it without changing the ticket or cash.</label><button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={busy||blocked||!reviewed||!reason.trim()} onClick={()=>void decline()}>Record exact discount request decline</button></section>}
  </section></details>;
}
