'use client';
import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {ClipboardList,Copy,FileCheck,ShieldCheck} from 'lucide-react';
import {toolModulesApi,getActiveTenantId} from '@/lib/auth';
import {useAuth} from './AuthProvider';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';

type Evidence=Awaited<ReturnType<typeof toolModulesApi.officeexitDeliveryReadiness>>;
type Order=Evidence['orders'][number];
const button={...buttonStyles.secondary,minHeight:44,maxWidth:'100%'} as const;
const block={...cardStyle,display:'grid',gap:8,padding:12,minWidth:0,overflowWrap:'anywhere'} as const;
const step:CSSProperties={...block,background:'#132530',border:'1px solid #3a6979',color:'#e7f7ff'};
const grid:CSSProperties={display:'grid',gap:8,gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,130px),1fr))',minWidth:0};
const caption:CSSProperties={fontSize:10,letterSpacing:'.12em',textTransform:'uppercase',fontWeight:800,color:'#a5e2f3'};
const control:CSSProperties={width:'100%',minHeight:44,boxSizing:'border-box',background:'#101c24',color:'#f1f5f9',border:'1px solid #608593',borderRadius:7,padding:8};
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
 async function copyBrief(){
  if(!brief||!visible||!order||!evidence?.live())return;
  try{await navigator.clipboard.writeText(brief);if(evidence.live())setMessage('Private support reference copied locally. Nothing has been sent.');}
  catch{if(evidence.live())setMessage('Clipboard unavailable. Select the support reference below and copy it manually.');}
 }
 if(!user||getActiveTenantId()!==tenantId)return null;
 return <section style={{...step,marginTop:16,overflowWrap:'anywhere'}} aria-label="OfficeExit delivery troubleshooting">
  <header style={{display:'flex',gap:9,alignItems:'flex-start',minWidth:0}}><img src="/app-brand/officeexit-mark.svg" width={32} height={32} alt="" style={{flexShrink:0}}/><div><span style={caption}>OPERATOROS / OFFICEEXIT DELIVERY</span><h4 style={{margin:'4px 0',fontSize:18}}>License and delivery troubleshooting</h4></div></header>
  <p style={{color:'#c7dce6',margin:0,lineHeight:1.5}}>Check your organization's actual purchase and delivery ledger. This does not buy, activate, sync or revoke a license.</p>
  <button type="button" style={{...button,whiteSpace:'normal'}} disabled={busy} onClick={()=>void load()}><ClipboardList size={16} aria-hidden="true"/> Check OfficeExit delivery readiness</button>
  {busy&&<p role="status">Reading the current owner-scoped evidence…</p>}
  {visible&&<>
    <div><span style={caption}>01 / Recorded service configuration</span><p style={{margin:'4px 0',fontSize:13}}>Checked {new Date(visible.checkedAt).toLocaleString()}</p><dl style={{...grid,margin:0}}>{Object.entries({Checkout:visible.configuration.checkoutConfigured,'Account linking':visible.configuration.linkingConfigured,'License delivery':visible.configuration.deliveryConfigured,'Release artifact entry':visible.configuration.artifactConfigured}).map(([label,enabled])=><div key={label} style={{...step,padding:9,borderInlineStart:'3px solid '+(enabled?'#69b8ca':'#f5b671')}}><dt style={{fontWeight:700,fontSize:13}}>{label}</dt><dd style={{margin:0,fontSize:12,color:enabled?'#b6e5f0':'#fed7aa'}}>{enabled?'Configured, not live-verified':'Not configured'}</dd></div>)}</dl></div>
    <div><span style={caption}>02 / Purchase record</span>{visible.orders.length===0?<p>No OfficeExit purchase recorded for this organization.</p>:<label style={{display:'grid',gap:5,marginTop:6}}>Purchase to inspect<select style={control} value={selected} onChange={e=>{setSelected(e.target.value);setBrief('');setMessage('');}}><option value="">Choose exact purchase</option>{visible.orders.map(x=><option key={x.purchaseId} value={x.purchaseId}>{x.purchaseId.slice(0,8)} · {x.purchaseState} · {x.mode}</option>)}</select></label>}</div>
    {order&&<article style={{...step,borderInlineStart:'4px solid '+(order.mode==='test'||order.policyReviewRequired||order.deliveryState==='dead'?'#f5b671':'#69b8ca')}}><header><span style={caption}>03 / Delivery outcome</span><h5 style={{margin:'4px 0',fontSize:17}}>{order.purchaseState} · {order.mode} · revision {order.revision}</h5></header><strong>{states[order.deliveryState]}</strong><div style={grid}><div><small>Last confirmed update</small><p style={{margin:'3px 0'}}>{order.deliveryUpdatedAt?new Date(order.deliveryUpdatedAt).toLocaleString():'Not recorded'}</p></div><div><small>Attempts</small><p style={{margin:'3px 0'}}>{order.deliveryAttempts??'Not verified'}</p></div></div>
      <div style={{...step,borderColor:'#537c89',padding:10}}><span style={caption}>Recommended next step</span><p style={{margin:0,lineHeight:1.5}}>{next(order,visible.configuration)}</p></div>
      <button type="button" style={{...button,whiteSpace:'normal'}} onClick={()=>void prepare()}><FileCheck size={16} aria-hidden="true"/> Prepare private support reference</button>
      {brief&&<><label style={{display:'grid',gap:6}}>Exact support reference<textarea readOnly value={brief} style={{...control,minHeight:180}} onFocus={e=>e.currentTarget.select()}/></label><button type="button" style={button} onClick={()=>void copyBrief()}><Copy size={16} aria-hidden="true"/> Copy private support reference</button></>}
    </article>}
  </>}{message&&<p role="status">{message}</p>}
  <p style={{display:'flex',alignItems:'flex-start',gap:6,margin:0,fontSize:12,color:'#c7dce6'}}><ShieldCheck size={16} aria-hidden="true" style={{flexShrink:0}}/> No live OfficeExit access, installation, or release artifact integrity is verified by this screen.</p>
 </section>;
}
