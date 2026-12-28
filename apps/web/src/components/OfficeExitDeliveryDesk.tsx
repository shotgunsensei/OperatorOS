'use client';
import {useEffect,useRef,useState} from 'react';
import {toolModulesApi,getActiveTenantId} from '@/lib/auth';
import {useAuth} from './AuthProvider';
import {buttonStyles,cardStyle,colors} from '@/lib/design-tokens';

type Evidence=Awaited<ReturnType<typeof toolModulesApi.officeexitDeliveryReadiness>>;
type Order=Evidence['orders'][number];
const button={...buttonStyles.secondary,minHeight:44,maxWidth:'100%'} as const;
const block={...cardStyle,display:'grid',gap:8,padding:12,minWidth:0,overflowWrap:'anywhere'} as const;
const states={not_expected:'No license delivery expected yet',missing:'No delivery record found',revision_unverified:'Current purchase and delivery revision could not be matched',pending:'Delivery queued',leased:'Delivery worker processing',delivered:'Matching delivery acknowledged by the bridge',dead:'Automatic delivery attempts exhausted'} as const;
function next(order:Order,config:Evidence['configuration']){
 if(order.mode==='test')return 'This is a test record. Do not treat it as a live license.';
 if(order.policyReviewRequired)return 'Purchase requires policy review. Do not start a second checkout.';
 if(order.purchaseState==='pending')return 'Payment is not confirmed. Keep the purchase reference for support; do not repeat checkout.';
 if(order.purchaseState!=='paid')return 'Purchase is not active. Stop using this purchase as license authority.';
 if(order.deliveryState==='dead'||order.deliveryState==='revision_unverified'||order.deliveryState==='missing')return 'Save the exact diagnostic reference for support. Do not buy a replacement license.';
 if(!config.linkingConfigured||!config.deliveryConfigured)return 'The linking or delivery service is not configured. Keep your purchase reference for support.';
 if(order.deliveryState!=='delivered')return 'Wait for matching delivery acknowledgement and refresh this check.';
 return 'Verify access in OfficeExit itself before performing work. A bridge acknowledgement does not prove the application is usable.';
}
export default function OfficeExitDeliveryDesk({tenantId}:{tenantId:string}){
 const {user,captureIdentity}=useAuth(),[evidence,setEvidence]=useState<{data:Evidence;live:()=>boolean}|null>(null),[selected,setSelected]=useState(''),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[brief,setBrief]=useState('');
 const pending=useRef<AbortController|null>(null),scope=JSON.stringify([tenantId,user?.id]),current=useRef(scope);current.current=scope;
 useEffect(()=>{const clear=()=>{pending.current?.abort();pending.current=null;setEvidence(null);setSelected('');setBrief('');setBusy(false);setMessage('');};clear();const hidden=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hidden);return()=>{pending.current?.abort();window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hidden);};},[scope]);
 const visible=evidence?.live()&&evidence.data.tenantId===tenantId?evidence.data:null;
 const order=visible?.orders.find(x=>x.purchaseId===selected);
 async function load(){
  if(!user||pending.current||getActiveTenantId()!==tenantId||!navigator.onLine)return;
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&identity()&&current.current===scope&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  pending.current=ctl;setBusy(true);setEvidence(null);setBrief('');setSelected('');setMessage('');
  try{const data=await toolModulesApi.officeexitDeliveryReadiness(tenantId,ctl.signal);
   if(data.tenantId!==tenantId||!Number.isFinite(Date.parse(data.checkedAt))||!Array.isArray(data.orders)||data.orders.length>20||data.orders.some(x=>!/^[0-9a-f-]{36}$/i.test(x.purchaseId)||!Number.isSafeInteger(x.revision)||x.revision<1||!['pending','paid','refunded','disputed','cancelled'].includes(x.purchaseState)||!['test','live'].includes(x.mode)||!Object.hasOwn(states,x.deliveryState))||!data.configuration||Object.values(data.configuration).some(x=>typeof x!=='boolean'))throw Error('Invalid readiness response');
   if(live()){setEvidence({data,live});if(data.orders.length===1)setSelected(data.orders[0].purchaseId);}
  }catch{if(live())setMessage('Could not verify current OfficeExit delivery evidence. No purchase or license changed.');}finally{if(pending.current===ctl){pending.current=null;setBusy(false);}}
 }
 async function prepare(){
  if(!visible||!order||!evidence?.live())return;
  const text=['OfficeExit 2026 private support reference','Checked: '+visible.checkedAt,'Purchase reference: '+order.purchaseId,'Revision: '+order.revision,'Purchase: '+order.purchaseState+' ('+order.mode+')','Delivery: '+states[order.deliveryState],'Last confirmed delivery update: '+(order.deliveryUpdatedAt??'none'),'Attempts: '+(order.deliveryAttempts??'not verified'),'Policy review: '+(order.policyReviewRequired?'required':'not flagged'),'Next step: '+next(order,visible.configuration),'No live OfficeExit access, installation, or artifact integrity verified.'].join('\n');
  setBrief(text);setMessage('Private support reference prepared. Copy it if you need to contact support; nothing has been sent.');
 }
 if(!user||getActiveTenantId()!==tenantId)return null;
 return <section style={block} aria-label="OfficeExit delivery troubleshooting">
  <h4 style={{margin:0}}>License and delivery troubleshooting</h4><p style={{color:colors.textDim,margin:0}}>Check your organization's actual purchase and delivery ledger. This does not buy, activate, sync or revoke a license.</p>
  <button type="button" style={button} disabled={busy} onClick={()=>void load()}>Check OfficeExit delivery readiness</button>
  {visible&&<><p>Checked {new Date(visible.checkedAt).toLocaleString()}</p><dl style={{display:'grid',gap:4,margin:0}}>{Object.entries({Checkout:visible.configuration.checkoutConfigured,'Account linking':visible.configuration.linkingConfigured,'License delivery':visible.configuration.deliveryConfigured,'Release artifact entry':visible.configuration.artifactConfigured}).map(([label,enabled])=><div key={label}><dt style={{fontWeight:600}}>{label}</dt><dd style={{margin:0}}>{enabled?'Configured, not live-verified':'Not configured'}</dd></div>)}</dl>
    {visible.orders.length===0?<p>No OfficeExit purchase recorded for this organization.</p>:<label>Purchase to inspect<select style={{width:'100%',minHeight:44}} value={selected} onChange={e=>{setSelected(e.target.value);setBrief('');setMessage('');}}><option value="">Choose exact purchase</option>{visible.orders.map(x=><option key={x.purchaseId} value={x.purchaseId}>{x.purchaseId.slice(0,8)} · {x.purchaseState} · {x.mode}</option>)}</select></label>}
    {order&&<article style={block}><strong>{order.purchaseState} · {order.mode} · revision {order.revision}</strong><p>{states[order.deliveryState]}</p><p>{next(order,visible.configuration)}</p><button type="button" style={button} onClick={()=>void prepare()}>Prepare private support reference</button>{brief&&<label>Exact support reference<textarea readOnly value={brief} style={{width:'100%',minHeight:180,boxSizing:'border-box'}} onFocus={e=>e.currentTarget.select()}/></label>}</article>}
  </>}{message&&<p role="status">{message}</p>}</section>;
}
