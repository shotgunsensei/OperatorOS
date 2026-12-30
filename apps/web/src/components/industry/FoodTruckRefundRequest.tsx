'use client';
import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodCashRefundRequestDesk,type FoodCashRefundRequestInput,type FoodCashRefundDecisionInput,type FoodCashRefundRequest} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
type Marker={id:string;kind:'request';input:FoodCashRefundRequestInput}|{id:string;kind:'decision';input:FoodCashRefundDecisionInput};
const panel={...cardStyle,minWidth:0,display:'grid',gap:8,overflowWrap:'anywhere'} satisfies CSSProperties;
const field={minHeight:44,width:'100%',boxSizing:'border-box',background:semantic.bg,color:semantic.text} satisfies CSSProperties;
const btn={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
const money=(v:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(v/100);
const amount=(s:string)=>{if(!/^\d{1,7}(?:\.\d{1,2})?$/.test(s))return 0;const [w,f='']=s.split('.');return Number(w)*100+Number(f.padEnd(2,'0'));};
export default function FoodTruckRefundRequest({tenant,station,drawer,receipt,disabled,onState,onRecorded,onResolved,onRecoveryState,expectedRequestId}:{tenant:string;station:string;drawer:string;receipt:string;disabled:boolean;onState:(blocked:boolean)=>void;onRecorded:()=>void;onResolved?:()=>void;onRecoveryState?:(blocked:boolean)=>void;expectedRequestId?:string}){
 const [desk,setDesk]=useState<FoodCashRefundRequestDesk|null>(null),[pending,setPending]=useState<Marker|null>(null),[blocked,setBlocked]=useState(false),[busy,setBusy]=useState(false);
 const [value,setValue]=useState(''),[reason,setReason]=useState(''),[decision,setDecision]=useState(''),[witness,setWitness]=useState(false),[message,setMessage]=useState('');
 const [storageChecked,setStorageChecked]=useState(false);
 const lock=useRef(false),key='food-cash-refund-request:'+tenant+':'+drawer+':'+receipt;
 useEffect(()=>{try{const raw=sessionStorage.getItem(key);if(raw){const m=JSON.parse(raw) as Marker;if(!/^[a-f0-9-]{36}$/i.test(m.id)||!m.input||!['request','decision'].includes(m.kind)||expectedRequestId&&(m.id!==expectedRequestId||m.kind!=='decision'))throw Error('Invalid marker');setPending(m);}}catch{setBlocked(true);}finally{setStorageChecked(true);}},[key,expectedRequestId]);
 useEffect(()=>onState(busy||!!pending||blocked||desk?.request?.status==='pending'),[busy,pending,blocked,desk?.request?.status,onState]);
 useEffect(()=>onRecoveryState?.(!storageChecked||busy||!!pending||blocked),[storageChecked,busy,pending,blocked,onRecoveryState]);
 async function refresh(){const result=await api.readCashRefundRequest(tenant,drawer,receipt);if(getActiveTenantId()!==tenant||!uuid(result.currentActorId)||expectedRequestId&&result.request?.id!==expectedRequestId||result.request&&(result.request.stationId!==station||result.request.receiptId!==receipt||result.request.drawerId!==drawer))throw Error('Receipt scope changed.');setDesk(result);}
 async function run(fn:()=>Promise<void>){if(lock.current||getActiveTenantId()!==tenant)return;lock.current=true;setBusy(true);setMessage('');try{await fn();}catch(e){setMessage(e&&typeof e==='object'&&'error' in e?String(e.error):e instanceof Error?e.message:'Could not confirm the request. Keep the original reference.');}finally{lock.current=false;setBusy(false);}}
 async function persist(m:Marker){
   if(expectedRequestId&&(m.kind!=='decision'||m.id!==expectedRequestId))throw Error('Wrong original refund request.');
   const result=m.kind==='request'?await api.createCashRefundRequest(tenant,drawer,receipt,m.id,m.input):await api.decideCashRefundRequest(tenant,drawer,receipt,m.id,m.input);
   await accept(m,result);
 }
 async function checkOriginal(m:Marker){
   if(expectedRequestId&&(m.kind!=='decision'||m.id!==expectedRequestId))throw Error('Wrong original refund request.');
   const r=await api.readExactCashRefundRequest(tenant,drawer,receipt,m.id,m.kind,m.input.expectedActorId);
   if(getActiveTenantId()!==tenant||!uuid(r.actorId)||m.input.expectedActorId!==undefined&&r.actorId!==m.input.expectedActorId)throw Error('Original actor not verified.');
   if(m.kind==='decision'&&r.request.status==='pending'){
    if(r.request.id!==m.id||r.request.basis!==m.input.basis||r.request.stationId!==station||r.request.drawerId!==drawer||r.request.receiptId!==receipt)throw Error('Wrong original pending refund.');
    setMessage('No exact decision recorded at this check. Keep the original reference; never return cash again. Retry only the saved decision if eligible.');return;
   }
   await accept(m,r.request);
 }
 async function accept(m:Marker,result:FoodCashRefundRequest){
   if(getActiveTenantId()!==tenant||result.id!==m.id||result.stationId!==station||result.drawerId!==drawer||result.receiptId!==receipt||result.basis!==m.input.basis||m.input.expectedActorId!==undefined&&(m.kind==='request'?result.requesterId!==m.input.expectedActorId:result.managerId!==m.input.expectedActorId)||
      (m.kind==='request'?(result.amountCents!==m.input.amountCents||result.reason!==m.input.reason):(result.decisionReason!==m.input.reason||result.status!==(m.input.outcome==='decline'?'declined':'recorded')||
        (result.status==='recorded'&&(!result.refund||result.refund.id!==m.id||result.refund.amountCents!==result.amountCents)))))throw Error('Original request or decision not confirmed.');
   if(JSON.stringify(JSON.parse(sessionStorage.getItem(key)??'null'))!==JSON.stringify(m))throw Error('Original recovery marker changed.');
   sessionStorage.removeItem(key);setPending(null);setValue('');setReason('');setDecision('');setWitness(false);
   if(result.status==='recorded')onRecorded();
   // A resolved manager decision may no longer be the latest request. Close the
   // pinned queue selection only after the exact native result is confirmed.
   if(!expectedRequestId||result.status==='pending')await refresh();setMessage(result.status==='recorded'?'Exact returned cash recorded once. No money was sent.':result.status==='declined'?'Request declined. No cash changed.':'Request saved. No cash changed.');
   if(result.status!=='pending')onResolved?.();
 }
 function send(m:Marker){if(disabled||busy||pending||blocked||!storageChecked||expectedRequestId&&(m.kind!=='decision'||m.id!==expectedRequestId))return;try{if(sessionStorage.getItem(key)!==null)throw Error();sessionStorage.setItem(key,JSON.stringify(m));setPending(m);}catch{setBlocked(true);return;}void run(()=>persist(m));}
 const r=desk?.request;
 return <details><summary>Cashier refund request and manager decision</summary><section aria-label="Cashier refund request and manager decision" style={panel}>
   <p>Cashier requests a reasoned refund from this exact paid receipt without handing out cash. A different manager reviews the request and records only the cash actually returned from the original open drawer. This does not send money.</p>
   {message&&<p role="status">{message}</p>}{blocked&&<p role="alert">Saved request recovery unavailable. Check the exact receipt before proceeding.</p>}
   <button type="button" style={btn} disabled={disabled||busy||!!pending} onClick={()=>void run(refresh)}>Review cash refund request</button>
   {pending&&<><button type="button" style={btn} disabled={disabled||busy||blocked} onClick={()=>void run(()=>checkOriginal(pending))}>Check original refund request or decision</button><button type="button" style={btn} disabled={disabled||busy||blocked} onClick={()=>void run(()=>persist(pending))}>Retry original refund request or decision</button></>}
   {r&&<article><p>Request {r.id}; {money(r.amountCents)} / {r.reason}; status {r.status}. Original paid {money(r.totalCents)}, previously refunded {money(r.refundedCents)}.</p>{r.decisionReason&&<p>Manager decision: {r.decisionReason}</p>}{r.refund&&<p>Native refund recorded {money(r.refund.amountCents)} / {r.refund.id}</p>}</article>}
   {desk?.canRequest&&!expectedRequestId&&!pending&&<><label>Requested refund amount ($)<input style={field} inputMode="decimal" value={value} disabled={disabled||busy} onChange={e=>setValue(e.target.value)}/></label>
   <label>Cashier refund request reason<textarea style={field} maxLength={240} value={reason} disabled={disabled||busy} onChange={e=>setReason(e.target.value)}/></label>
   <button type="button" style={btn} disabled={disabled||busy||blocked||amount(value)<=0||amount(value)>desk.totalCents-desk.refundedCents||!reason.trim()} onClick={()=>send({id:crypto.randomUUID(),kind:'request',input:{basis:desk.basis,amountCents:amount(value),reason:reason.trim(),expectedActorId:desk.currentActorId}})}>Send manager cash refund request</button></>}
   {r?.canDecline&&!pending&&<><label>Manager cash refund decision reason<textarea style={field} maxLength={240} value={decision} disabled={disabled||busy} onChange={e=>setDecision(e.target.value)}/></label>
   {r.canRecord&&<><label><input type="checkbox" checked={witness} disabled={disabled||busy} onChange={e=>setWitness(e.target.checked)}/> I independently verified and physically returned exactly {money(r.amountCents)} from this original drawer. Do not return it again.</label>
   <button type="button" style={btn} disabled={disabled||busy||blocked||!witness||!decision.trim()} onClick={()=>send({id:r.id,kind:'decision',input:{basis:r.basis,outcome:'record-returned-cash',reason:decision.trim(),physicallyReturned:true,expectedActorId:desk!.currentActorId}})}>Record verified requested cash refund</button></>}
   <button type="button" style={btn} disabled={disabled||busy||blocked||witness||!decision.trim()} onClick={()=>send({id:r.id,kind:'decision',input:{basis:r.basis,outcome:'decline',reason:decision.trim(),physicallyReturned:false,expectedActorId:desk!.currentActorId}})}>Decline cash refund request</button></>}
 </section></details>;
}
