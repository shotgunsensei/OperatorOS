'use client';

import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {useTenant} from '@/components/TenantProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
const path='/api/modules/consignment/industry-operations/consignor-portal/self-withdrawal/pair';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
type Pair={archiveGrantId:string;payoutGrantId:string;month:string;expiresAt:string};
type Command=Pick<Pair,'archiveGrantId'|'payoutGrantId'>&{commandId:string;expectedVersion:1;confirmed:true};
const panel={...cardStyle,display:'grid',gap:8,padding:12,minWidth:0,overflowWrap:'anywhere' as const};
export default function ConsignorPairedWithdrawal({pairs,onPending,onConfirmed}:{pairs:Pair[];onPending:(value:boolean)=>void;onConfirmed:()=>void}){
 const {user,captureIdentity}=useAuth(),{activeTenant,activeRole}=useTenant(),tenant=activeTenant?.id??'',scope=JSON.stringify([tenant,user?.id,activeRole]),latest=useRef(scope);latest.current=scope;
 const [chosen,setChosen]=useState(''),[eligible,setEligible]=useState(false),[reviewed,setReviewed]=useState(false),[busy,setBusy]=useState(false),[pending,setPending]=useState<Command|null>(null),[message,setMessage]=useState('');
 const running=useRef<AbortController|null>(null);
 const pair=pairs.find(p=>p.archiveGrantId===chosen&&Date.parse(p.expiresAt)>Date.now());
 const active=()=>!!user&&activeRole==='viewer'&&getActiveTenantId()===tenant&&document.visibilityState==='visible'&&navigator.onLine;
 useEffect(()=>{running.current?.abort();running.current=null;setChosen('');setEligible(false);setReviewed(false);setBusy(false);setPending(null);setMessage('');onPending(false);return()=>{running.current?.abort();running.current=null;};},[scope]);
 async function call(ctl:AbortController,query:string,body?:Command){
  const r=await fetch(path+query,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  if(!r.ok||!r.headers.get('cache-control')?.includes('no-store'))throw Error();return await r.json();
 }
 async function run(action:'review'|'withdraw'|'recover'){
  if(!user||!active()||running.current||action==='review'&&(!pair||pending)||action==='withdraw'&&(!pair||!eligible||!reviewed||pending)||action==='recover'&&!pending)return;
  const ctl=new AbortController(),identity=captureIdentity(user),origin=scope;running.current=ctl;setBusy(true);setMessage('');
  const alive=()=>identity()&&!ctl.signal.aborted&&latest.current===origin&&active();
  const command=pending??(pair?{archiveGrantId:pair.archiveGrantId,payoutGrantId:pair.payoutGrantId,commandId:crypto.randomUUID(),expectedVersion:1 as const,confirmed:true as const}:null);
  try{
   if(action==='review'&&pair){setEligible(false);setReviewed(false);const d=await call(ctl,'?'+new URLSearchParams({archiveGrantId:pair.archiveGrantId,payoutGrantId:pair.payoutGrantId}));if(!alive())return;
    if(d.tenantId!==tenant||d.recipientId!==user.id||d.archiveGrantId!==pair.archiveGrantId||d.payoutGrantId!==pair.payoutGrantId||d.state!=='active'||d.version!==1)throw Error();
    setEligible(d.writeEnabled===true);if(d.writeEnabled!==true)setMessage('Paired withdrawal is not enabled for this account.');return;
   }
   if(!command)return;setPending(command);onPending(true);
   if(action==='withdraw'){try{await call(ctl,'',command);}catch{/* Only read exact original command receipt next. */}}
   const d=await call(ctl,'?'+new URLSearchParams({commandId:command.commandId}));if(!alive())return;
   if(d.tenantId!==tenant||d.recipientId!==user.id||d.commandId!==command.commandId||d.archiveGrantId!==command.archiveGrantId||d.payoutGrantId!==command.payoutGrantId||d.state!=='revoked'||d.version!==2||!uuid.test(d.receiptId))throw Error();
   setPending(null);setChosen('');setEligible(false);setReviewed(false);setMessage('Your access to both exact historical records was withdrawn. Other documents and financial records are unchanged.');onConfirmed();onPending(false);
  }catch{if(alive()){setEligible(false);setMessage(action==='review'?'Current paired access could not be verified.':'Withdrawal not confirmed. The paired view stays hidden. Check the original receipt; no second write is attempted.');}}
  finally{if(running.current===ctl){running.current=null;if(!ctl.signal.aborted)setBusy(false);}}
 }
 if(!pairs.length&&!pending&&!message)return null;
 return <section style={panel} aria-label="Withdraw both exact historical authorizations" data-testid="consignor-paired-withdrawal"><strong>Withdraw my access to both matched records</strong><small>This only declines the two existing document authorizations for one period; no stock, payout or shop record is changed.</small>
 {!pending&&pairs.length>0&&<><label>Exact matched period<select value={chosen} disabled={busy} style={{minHeight:44,width:'100%'}} onChange={e=>{setChosen(e.target.value);setEligible(false);setReviewed(false);setMessage('');}}><option value="">Choose matched period</option>{pairs.map(p=><option key={p.archiveGrantId} value={p.archiveGrantId}>{p.month} · archived statement and recorded payout</option>)}</select></label><button type="button" disabled={busy||!pair} style={buttonStyles.secondary} onClick={()=>void run('review')}>Review exact paired access</button>{eligible&&pair&&<><label><input type="checkbox" checked={reviewed} disabled={busy} onChange={e=>setReviewed(e.target.checked)}/> Withdraw my access to both of these exact documents. I understand this does not cancel or change any payment.</label><button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={busy||!reviewed} onClick={()=>void run('withdraw')}>Withdraw both matched document authorizations</button></>}</>}
 {pending&&<button type="button" disabled={busy} style={buttonStyles.secondary} onClick={()=>void run('recover')}>Check original paired withdrawal receipt</button>}{message&&<p role="status">{message}</p>}</section>;
}
