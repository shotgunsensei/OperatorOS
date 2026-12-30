'use client';
import {useEffect,useRef,useState} from 'react';
import {CreditCard,LockKeyhole} from 'lucide-react';
import {getV2PlanQuote,getV2ContractQuote} from '@operatoros/sdk';
import {billingApi,getActiveTenantId} from '@/lib/auth';
import {useAuth} from '../AuthProvider';
import {useTenant} from '../TenantProvider';
import {cardStyle,buttonStyles,semantic} from '@/lib/design-tokens';

type Quote=NonNullable<ReturnType<typeof getV2PlanQuote>>;
type Offer={quote:Quote;configured:boolean};
type Attempt={attemptId:string;requestId:string;status:string;planSlug:string;quote:Quote;paidThrough:string|null;cancelAtPeriodEnd:boolean};
type Status={mode:'v2_live_stripe';tenantId:string;checkoutConfigured:boolean;newSalesPaused:boolean;occupiedSeats:number;existingContract:boolean;offers:Offer[];attempt:Attempt|null;portalAvailable:boolean};
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:0});
const key=(q:Quote)=>q.key+':'+q.interval;
const money=(q:Quote)=>usd.format(q.amountCents/100)+' / '+q.interval;
const validQuote=(q:Quote)=>{const e=getV2PlanQuote(q?.key,q?.interval);return !!e&&e.amountCents===q.amountCents&&e.seatLimit===q.seatLimit&&q.currency==='USD';};
const validAttempt=(a:Attempt)=>{const e=getV2ContractQuote(a?.planSlug,a?.quote?.interval,a?.quote?.amountCents);return !!e&&e.key===a.quote.key&&e.seatLimit===a.quote.seatLimit&&a.quote.currency==='USD'&&typeof a.attemptId==='string'&&typeof a.requestId==='string';};
const labels:Record<string,string>={creating:'Preparing the saved checkout.',pending:'Payment is not confirmed. Resume checkout or refresh after payment.',active:'Paid subscription active. Stripe payment was verified.',canceled:'This subscription ended. Contact billing support to review another contract.',expired:'The prior unpaid checkout expired. Choose again.',past_due:'Payment is needed. Subscription access is suspended.',period_expired:'The verified paid period ended. Await another signed payment.',attention:'Billing requires reconciliation.',risk_hold:'Subscription access is suspended while billing is reviewed.'};
const errors:Record<string,string>={V2_LIVE_PRICE_MISMATCH:'The plan price could not be confirmed against Stripe.',V2_LIVE_ACCOUNT_MISMATCH:'The billing provider account could not be verified.',V2_LIVE_SEAT_LIMIT:'Choose a plan that covers current members and invitations.',V2_LIVE_EXISTING_CONTRACT:'An existing billing contract requires management or support.',V2_LIVE_NEW_SALES_PAUSED:'New subscriptions are temporarily unavailable.',V2_LIVE_SKU_UNAVAILABLE:'This price is not configured for checkout.',V2_LIVE_RESUME_EXISTING_ATTEMPT:'Refresh and resume the original saved checkout.',V2_LIVE_WEBHOOK_NOT_READY:'Payment verification is not ready. Checkout was not opened.',V2_LIVE_PORTAL_NOT_CONFIGURED:'Payment management is not configured. Checkout was not opened.',V2_LIVE_OWNER_REQUIRED:'The verified organization owner must complete checkout.'};
export default function V2SubscriptionPanel(){
 const {user,captureIdentity}=useAuth();const {activeTenant,activeRole,tenants,switchTenant}=useTenant();
 const tenantId=activeTenant?.id??null, owner=activeRole==='owner'&&!!user&&!!tenantId;
 const [data,setData]=useState<{id:string;userId:string;current:()=>boolean;status:Status}|null>(null);
 const [choice,setChoice]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[refresh,setRefresh]=useState(0);
 const generation=useRef(0),flight=useRef<string|null>(null),request=useRef<{choice:string;id:string}|null>(null);
 useEffect(()=>{
  const n=++generation.current;flight.current=null;request.current=null;setData(null);setChoice('');setBusy(false);setError('');setNotice('');
  if(!user||!tenantId||!owner)return;
  const currentIdentity=captureIdentity(user),current=()=>generation.current===n&&currentIdentity()&&getActiveTenantId()===tenantId;
  void billingApi.v2LiveStatus(tenantId).then((s:Status)=>{
    if(!current())return;
    if(s?.mode!=='v2_live_stripe'||s.tenantId!==tenantId||!Array.isArray(s.offers)||!s.offers.length||
      !s.offers.every(o=>validQuote(o.quote)&&typeof o.configured==='boolean')||!Number.isSafeInteger(s.occupiedSeats)||s.occupiedSeats<1||s.attempt&&!validAttempt(s.attempt))throw Error('Unverified status');
    const url=new URL(window.location.href),preferred=getV2PlanQuote(url.searchParams.get('plan'),url.searchParams.get('interval'));
    setData({id:tenantId,userId:user.id,current,status:s});
    setChoice(s.attempt&&s.attempt.status!=='expired'?key(s.attempt.quote):preferred&&s.offers.some(o=>key(o.quote)===key(preferred))?key(preferred):key(s.offers.find(o=>o.quote.interval==='month'&&o.quote.seatLimit>=s.occupiedSeats)?.quote??s.offers[0].quote));
    const returned=url.searchParams.get('v2-checkout');
    if(returned==='returned')setNotice('Checkout returned. Refresh to verify signed payment; returning alone does not grant access.');
    if(returned==='canceled')setNotice('Checkout was closed. Resume the saved checkout or refresh after it expires.');
  }).catch(e=>{if(current())setError(errors[e?.code]??'Could not verify billing details. Confirm email verification and the selected organization, then refresh.');});
  return()=>{if(generation.current===n)generation.current++;};
 },[tenantId,user,owner,captureIdentity,refresh]);
 const status=data&&data.id===tenantId&&data.userId===user?.id&&data.current()?data.status:null;
 const prior=status?.attempt&&status.attempt.status!=='expired'?status.attempt:null;
 const selected=status?.offers.find(o=>key(o.quote)===choice);
 const pending=!!prior&&['creating','pending'].includes(prior.status);
 const canStart=!!status&&!status.existingContract&&!prior&&!status.newSalesPaused&&status.checkoutConfigured;
 const actionAllowed=!!(pending&&status?.checkoutConfigured||canStart&&selected?.configured&&selected.quote.seatLimit>=status!.occupiedSeats);
 const ownedTenants=tenants.filter(t=>t.role==='owner'&&t.status==='active');
 async function operate(portal=false){
  if(!status||!data||!owner||!tenantId||flight.current===tenantId||(!portal&&!actionAllowed)||(portal&&!status.portalAvailable))return;
  const id=tenantId,current=data.current;flight.current=id;setBusy(true);setError('');
  let leaving=false;
  try{
   if(portal){
    const r=await billingApi.v2LivePortal(id);if(!current())return;const u=new URL(r.url);
    if(u.origin!=='https://billing.stripe.com'||u.username||u.password)throw Error('Invalid portal URL');
    window.location.assign(u.href);leaving=true;return;
   }
   const q=prior?.quote??selected?.quote;if(!q)return;
   if(request.current?.choice!==key(q))request.current={choice:key(q),id:crypto.randomUUID()};
   const requestId=prior?.requestId??request.current.id;
   const r=await billingApi.v2LiveCheckout(id,q.key,q.interval,requestId);if(!current())return;
   if(r?.mode!=='v2_live_stripe'||r.paymentConfirmed!==false||r.entitlementChanged!==false||r.attempt?.requestId!==requestId||!validAttempt(r.attempt)||key(r.attempt.quote)!==key(q))throw Error('Unverified checkout');
   if(r.checkoutUrl===null){setRefresh(x=>x+1);return;}
   const u=new URL(r.checkoutUrl);if(u.origin!=='https://checkout.stripe.com'||u.username||u.password||!u.pathname.startsWith('/c/pay/'))throw Error('Invalid checkout URL');
   window.location.assign(u.href);leaving=true;
  }catch(e:any){if(current())setError(errors[e?.code]??'Could not verify the billing action. Refresh the saved status before retrying; no payment or access change is assumed.');}
  finally{if(!leaving&&current()){flight.current=null;setBusy(false);}}
 }
 return <section id="v2-subscriptions" aria-labelledby="v2-subscriptions-title" style={{...cardStyle,display:'grid',gap:16,marginBottom:24,scrollMarginTop:84,minWidth:0}}>
  <h2 id="v2-subscriptions-title" style={{margin:0,display:'flex',alignItems:'center',gap:8}}><CreditCard size={21}/> Choose or manage your subscription</h2>
  <p style={{margin:0,color:semantic.textMuted}}>Billing organization: <strong>{activeTenant?.name??'None selected'}</strong>. Independently purchased tools and separately billed provider services are not included.</p>
  {ownedTenants.length>0&&(!owner||ownedTenants.length>1)&&<label>Choose billing organization<select aria-label="Choose billing organization" disabled={busy} value={tenantId??''} onChange={e=>void switchTenant(e.target.value)} style={{display:'block',minHeight:44,width:'100%',maxWidth:420,padding:8,color:semantic.text,background:'#0c1720',border:'1px solid #537d9a',borderRadius:8}}>{!ownedTenants.some(t=>t.id===tenantId)&&<option value={tenantId??''}>Current organization (not owned)</option>}{ownedTenants.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label>}
  {!owner?<p role="status">Ask the verified organization owner to select or manage a subscription.</p>:!status&&!error?<p role="status">Checking the selected organization's subscription...</p>:null}
  {error&&<p role="alert" style={{color:'#ffb7a0',margin:0}}>{error}</p>}
  {status?.existingContract&&<p role="status">An existing billing contract is recorded. Use its management controls or contact support; duplicate checkout is blocked.</p>}
  {prior&&<div style={{padding:12,border:'1px solid #456270',borderRadius:8}}><strong>{prior.quote.label} · {money(prior.quote)}</strong><p>{labels[prior.status]??'Billing status requires review.'}</p>{prior.paidThrough&&<p>Verified paid period through {new Date(prior.paidThrough).toLocaleDateString()}{prior.cancelAtPeriodEnd?' (ends at period boundary)':''}.</p>}</div>}
  {status&&!prior&&!status.existingContract&&<><p style={{margin:0}}>{status.occupiedSeats} occupied seat{status.occupiedSeats===1?'':'s'}, including members and outstanding invitations.</p>
    <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,220px),1fr))',gap:10}}>{status.offers.map(({quote:q,configured})=>{
      const k=key(q),monthly=getV2PlanQuote(q.key,'month');
      return <label key={k} style={{border:'1px solid '+(choice===k?'#85d7ea':'#456270'),background:choice===k?'#142f3a':'#0c1720',borderRadius:10,padding:12,display:'grid',gap:8,cursor:'pointer'}}>
       <span><input type="radio" name="v2-subscription-choice" checked={choice===k} disabled={busy} onChange={()=>setChoice(k)}/> <strong>{q.label}</strong> · {q.seatLimit} {q.seatLimit===1?'user':'users'}</span>
       <strong style={{fontSize:20}}>{money(q)}</strong>{q.interval==='year'&&monthly&&<small>Save {usd.format((monthly.amountCents*12-q.amountCents)/100)} annually. Billed once per year, VIP support included.</small>}
       {q.seatLimit<status.occupiedSeats&&<small style={{color:'#ffb7a0'}}>Current organization needs more seats.</small>}{!configured&&<small>Checkout not configured for this price yet.</small>}
      </label>;})}</div>
    {(!status.checkoutConfigured||status.newSalesPaused)&&<p role="status">Plans can be compared now. Checkout requires a configured, verified billing provider and exact price. No automatic charge or subscription has started.</p>}</>}
  <div style={{display:'flex',gap:10,flexWrap:'wrap',alignItems:'center'}}>
    {owner&&(pending||canStart)&&<button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={busy||!actionAllowed} onClick={()=>void operate()}><LockKeyhole size={15}/> {pending?'Resume secure checkout':selected?'Continue to Stripe · '+money(selected.quote):'Select a plan'}</button>}
    {owner&&status?.portalAvailable&&<button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={busy} onClick={()=>void operate(true)}>Manage payments, invoices & cancellation</button>}
    {owner&&<button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={busy} onClick={()=>setRefresh(x=>x+1)}>Refresh billing status</button>}
  </div>
  {notice&&<p role="status">{notice}</p>}
  <p style={{margin:0,color:semantic.textMuted,fontSize:12}}>Selecting a plan opens secure Stripe Checkout. Access begins only after exact signed payment is independently verified, not simply because you return from Stripe.</p>
 </section>;
}
