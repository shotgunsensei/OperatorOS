'use client';
import {useEffect,useRef,useState} from 'react';
import {getV2PlanQuote,type V2PlanKey,type V2Interval} from '@operatoros/sdk';
import {billingApi,getActiveTenantId} from '@/lib/auth';
import {useAuth} from '@/components/AuthProvider';
import {cardStyle,semantic} from '@/lib/design-tokens';

type Quote=NonNullable<ReturnType<typeof getV2PlanQuote>>;
type Attempt={attemptId:string;requestId:string;status:string;quote:Quote;paidThrough:string|null;cancelAtPeriodEnd:boolean};
type Status={mode:string;livePayment:boolean;quotes:Quote[];attempt:Attempt|null};
type OwnerScope={tenantId:string;ownerId:string;ownerCurrent:()=>boolean};
const key=(quote:Quote)=>`${quote.key}:${quote.interval}`;
const label=(quote:Quote)=>`${quote.label} · $${quote.amountCents/100}/${quote.interval} · ${quote.seatLimit} seat${quote.seatLimit===1?'':'s'}`;
const validQuote=(value:Quote)=>{const q=getV2PlanQuote(value?.key,value?.interval);return !!q&&q.amountCents===value.amountCents&&q.seatLimit===value.seatLimit&&q.currency===value.currency&&q.version===value.version;};
const validStatus=(value:Status)=>value?.mode==='v2_owner_stripe_test'&&value.livePayment===false&&Array.isArray(value.quotes)&&value.quotes.every(validQuote)&&(!value.attempt||!!value.attempt.attemptId&&!!value.attempt.requestId&&validQuote(value.attempt.quote));
const button={minHeight:44,padding:'8px 12px',background:'#132a38',color:semantic.text,border:'1px solid #4a7281',borderRadius:8,cursor:'pointer'};
const statusText:Record<string,string>={creating:'Preparing your saved test checkout. Resume the exact attempt if the response was lost.',pending:'Waiting for Stripe test payment. Returning from Checkout will not grant access; signed settlement must arrive.',active:'Verified test subscription in the disposable database. No live payment.',past_due:'Test payment is required. Subscription access is suspended.',canceled:'Test subscription ended. No new subscription will be opened automatically.',expired:'Previous unpaid test checkout expired. You can choose a new test checkout.',period_expired:'The verified test paid period ended. Await another signed payment.',attention:'Settlement requires review. No new purchase will be started.',risk_hold:'Payment risk hold. Subscription access is suspended.'};
export default function V2OwnerTestCheckoutPanel({tenantId}:{tenantId:string}){
 const {user,captureIdentity}=useAuth();const scope=useRef<OwnerScope|null>(null),inFlight=useRef<OwnerScope|null>(null),request=useRef<{choice:string;id:string}|null>(null);
 const [state,setState]=useState<{scope:OwnerScope;status:Status}|null>(null),[choice,setChoice]=useState(''),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[url,setUrl]=useState<string|null>(null);
 const current=(s:OwnerScope|null)=>!!s&&scope.current===s&&s.ownerCurrent()&&getActiveTenantId()===s.tenantId;
 const applyStatus=(s:OwnerScope,data:Status)=>{if(!current(s)||!validStatus(data))return;setState({scope:s,status:data});setChoice(old=>data.attempt&&data.attempt.status!=='expired'?key(data.attempt.quote):data.quotes.some(q=>key(q)===old)?old:data.quotes[0]?key(data.quotes[0]):'');if(data.attempt?.status!=='pending')setUrl(null);if(data.attempt?.status==='expired')request.current=null;};
 useEffect(()=>{
  if(!user||!['127.0.0.1','localhost','[::1]'].includes(window.location.hostname))return;
  const s={tenantId,ownerId:user.id,ownerCurrent:captureIdentity(user)};scope.current=s;inFlight.current=null;request.current=null;setState(null);setBusy(false);setNotice('');setUrl(null);setChoice('');
  void billingApi.v2OwnerTestStatus(tenantId).then(r=>{if(current(s)&&validStatus(r))applyStatus(s,r);}).catch(()=>{});
  return()=>{if(scope.current===s)scope.current=null;};
 },[tenantId,user,captureIdentity]);
 const data=state&&state.scope.ownerId===user?.id&&state.scope.tenantId===tenantId&&current(state.scope)?state.status:null;
 const operation=()=>{const s=scope.current;if(!s||!data||!current(s)||inFlight.current===s)return null;inFlight.current=s;setBusy(true);setNotice('');return s;};
 const finish=(s:OwnerScope)=>{if(inFlight.current===s)inFlight.current=null;if(current(s))setBusy(false);};
 async function refresh(){const s=operation();if(!s)return;try{const r=await billingApi.v2OwnerTestStatus(tenantId);if(!validStatus(r))throw new Error('Unverified status');applyStatus(s,r);setNotice('Saved test checkout status refreshed.');}catch{if(current(s)){setNotice('Could not verify current test checkout status. Try again before opening another checkout.');setUrl(null);}}finally{finish(s);}}
 async function begin(){const s=operation();if(!s||!data)return;try{
  const prior=data.attempt&&data.attempt.status!=='expired'?data.attempt:null,q=prior?.quote??data.quotes.find(x=>key(x)===choice);if(!q)throw new Error('Choose a test plan');
  if(prior&&!['creating','pending'].includes(prior.status))throw new Error('Existing test subscription');
  if(request.current?.choice!==key(q))request.current={choice:key(q),id:crypto.randomUUID()};
  const requestId=prior?.requestId??request.current.id;
  const r=await billingApi.v2OwnerTestCheckout(tenantId,q.key as V2PlanKey,q.interval as V2Interval,requestId);if(!current(s))return;
  if(r?.mode!=='v2_owner_stripe_test'||r.livePayment!==false||r.entitlementChanged!==false||r.attempt?.requestId!==requestId||!validQuote(r.attempt.quote)||key(r.attempt.quote)!==key(q))throw new Error('Unverified checkout');
  let nextUrl:null|string=null;if(r.checkoutUrl!==null){const target=new URL(r.checkoutUrl);if(target.origin!=='https://checkout.stripe.com'||target.username||target.password||!target.pathname.startsWith('/c/pay/'))throw new Error('Invalid checkout link');nextUrl=target.href;}
  applyStatus(s,{...data,attempt:r.attempt});setUrl(nextUrl);setNotice(nextUrl?'The exact test checkout is ready. Continue to Stripe using test payment details only.':'Waiting for signed test settlement. Refresh status to check the saved attempt.');
 }catch{if(current(s)){setUrl(null);setNotice('Test checkout is unconfirmed. Refresh the saved attempt before trying again; no live payment was authorized.');try{const r=await billingApi.v2OwnerTestStatus(tenantId);if(validStatus(r))applyStatus(s,r);}catch{/* Stay on current scope with explicit recovery text. */}}}finally{finish(s);}}
 if(!data)return null;
 const pending=data.attempt&&['creating','pending'].includes(data.attempt.status),canStart=!data.attempt||data.attempt.status==='expired';
 return <section aria-label="V2 owner test checkout" style={{...cardStyle,display:'grid',gap:10,marginBlock:24,minWidth:0,overflowWrap:'anywhere'}}>
  <h2 style={{margin:0}}>V2 plan checkout · test environment</h2><p style={{margin:0}}>Only this isolated owner test environment is offered. Real checkout remains closed. No paid access changes until Stripe signs a verified test settlement.</p>
  {data.attempt&&<div><strong>{label(data.attempt.quote)}</strong><p>{statusText[data.attempt.status]??'Saved test checkout requires review.'}</p>{data.attempt.paidThrough&&<p>Last verified test paid period through {new Date(data.attempt.paidThrough).toLocaleDateString()}{data.attempt.cancelAtPeriodEnd?' · ending at period boundary':''}</p>}</div>}
  {canStart&&<label>Choose test subscription plan<select aria-label="Choose test subscription plan" style={{width:'100%',minHeight:44,boxSizing:'border-box',background:'#061117',color:semantic.text,border:'1px solid #39716d',borderRadius:8,padding:8}} value={choice} disabled={busy} onChange={e=>setChoice(e.target.value)}>{data.quotes.map(q=><option key={key(q)} value={key(q)}>{label(q)}</option>)}</select></label>}
  <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>{(canStart||pending)&&<button style={button} disabled={busy||!choice&&canStart} onClick={()=>void begin()}>{pending?'Resume saved test checkout':'Start test checkout'}</button>}
  <button style={button} disabled={busy} onClick={()=>void refresh()}>Refresh settlement status</button>{url&&pending&&<a style={{...button,display:'inline-flex',alignItems:'center'}} href={url}>Continue to Stripe test checkout</a>}</div>
  <p role="status" style={{margin:0}}>{busy?'Checking saved test checkout…':notice}</p>
 </section>;
}
