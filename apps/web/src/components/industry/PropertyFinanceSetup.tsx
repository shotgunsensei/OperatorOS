'use client';
import {useEffect,useState,useRef,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Fund='operating'|'reserve';
type Draft={id:string;fund:Fund;authorId:string;reviewerId:string;preparerId:string;bookkeeperId:string;chart:Record<string,unknown>;digest:string;status:'draft'|'approved'|'enabled'|'withdrawn';enabledAt:string|null};
type Overview={actorId:string;candidates:{id:string;name:string}[];requests:Draft[];scopes:{fund:Fund;enabled:boolean}[];grants:{fund:Fund;user_id:string;role:string;active:boolean}[];activationAvailable:boolean};
const root='/api/modules/hoa-property-management/finance-setup';
const mapping=['receivableAccount','undepositedAccount','assessmentIncomeAccount','payableAccount','vendorExpenseAccount','waiverExpenseAccount','retainedEarningsAccount'];
const text=(f:FormData,k:string)=>String(f.get(k)??'').trim();
export default function PropertyFinanceSetup({tenantId}:{tenantId:string}){
 const [overview,setOverview]=useState<Overview|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[open,setOpen]=useState(false);
 const [pending,setPending]=useState<{path:string;body:unknown}|null>(null);
 const abort=useRef(new AbortController());
 async function request(path:string,body?:unknown){
  if(getActiveTenantId()!==tenantId)throw Error('scope');
  const r=await fetch(path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:abort.current.signal,headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  if(!r.ok||getActiveTenantId()!==tenantId)throw Error('unavailable');return r.json();
 }
 async function refresh(){const r=await request(root) as Overview;if(!Array.isArray(r.requests)||!Array.isArray(r.candidates))throw Error('unavailable');setOverview(r);}
 useEffect(()=>{abort.current=new AbortController();void refresh().catch(()=>{});return()=>abort.current.abort();},[tenantId]);
 if(!overview)return null;
 const name=(id:string)=>overview.candidates.find(c=>c.id===id)?.name??'Former or unavailable account';
 async function send(path:string,body:unknown){setBusy(true);setError('');setPending({path,body});try{await request(path,body);await refresh();setPending(null);}catch{setError('Setup response unconfirmed. Refresh or retry exactly the same request; do not start another approval.');}finally{setBusy(false);}}
 function prepare(e:FormEvent<HTMLFormElement>){e.preventDefault();const f=new FormData(e.currentTarget);try{
  const accounts=text(f,'accounts').split(/\r?\n/).filter(Boolean).map(line=>{const [id,kind,bank,...rest]=line.split(',').map(x=>x.trim());if(rest.length||!id||!['asset','liability','equity','income','expense'].includes(kind)||!['bank','nonbank'].includes(bank))throw Error();return {id,kind,bank:bank==='bank',openingCents:0};});
  const chart={policyRef:text(f,'policyRef'),policyDigest:text(f,'policyDigest'),chartVersion:Number(text(f,'chartVersion')),openingSourceDigest:'0'.repeat(64),graceDays:Number(text(f,'graceDays')),allowPaymentPlans:f.get('plans')==='on',allowWaivers:f.get('waivers')==='on',accounts,openingLots:[],openingBills:[],...Object.fromEntries(mapping.map(k=>[k,text(f,k)]))};
  void send(root+'/'+text(f,'fund'),{requestId:crypto.randomUUID(),reviewerId:text(f,'reviewer'),preparerId:text(f,'preparer'),bookkeeperId:text(f,'bookkeeper'),chart,confirmed:true});
 }catch{setError('Enter one account per row: account code, account kind, bank/nonbank.');}}
 function transition(e:FormEvent<HTMLFormElement>,d:Draft){e.preventDefault();const f=new FormData(e.currentTarget),action=text(f,'action');if(!action)return;void send(root+'/'+d.fund+'/'+d.id,{requestId:crypto.randomUUID(),digest:d.digest,action,reason:text(f,'reason'),...(action==='revoke'?{userId:text(f,'userId')}:{ }),confirmed:true});}
 const label={display:'grid',gap:3} as const,blocked=busy||!!pending;
 return <section style={{...cardStyle,display:'grid',gap:space.sm,minWidth:0}} aria-label="Finance setup">
  <button type="button" style={buttonStyles.secondary} aria-expanded={open} onClick={()=>setOpen(v=>!v)}>Configure approved finance roles and chart</button>
  {open&&<><p>Prepare a chart and exact policy reference for one fund. A different current administrator must review. This is internal accounting readiness, not legal authority, banking access or external payment.</p>
  {!overview.activationAvailable&&<p role="status">Activation is disabled by deployment policy. You may prepare and independently approve a draft; no ledger or grants will be activated.</p>}
  <div>{overview.scopes.map(s=><p key={s.fund}>{s.fund}: {s.enabled?'enabled':'disabled'}</p>)}</div>
  {overview.candidates.length<2&&<p>Two eligible current administrative accounts are required; no self-approval.</p>}
  <form onSubmit={prepare} style={{display:'grid',gap:space.sm}}>
   <label style={label}>Separate fund<select name="fund" required disabled={blocked}><option value="operating">Operating</option><option value="reserve">Reserve</option></select></label>
   <label style={label}>Approved policy reference (REF-...)<input name="policyRef" required pattern="REF-[A-Z0-9][A-Z0-9_.-]{3,55}" disabled={blocked}/></label>
   <label style={label}>SHA-256 of approved policy evidence<input name="policyDigest" required pattern="[a-f0-9]{64}" disabled={blocked}/></label>
   <label style={label}>Chart version<input name="chartVersion" type="number" min={1} required disabled={blocked}/></label>
   <label style={label}>Account definitions (code, kind, bank/nonbank; do not enter balances)<textarea name="accounts" rows={8} required disabled={blocked}/></label>
   {mapping.map(k=><label style={label} key={k}>{k.replace(/([A-Z])/g,' $1')}<input name={k} required disabled={blocked}/></label>)}
   <label style={label}>Approved aging grace days<input name="graceDays" type="number" min={0} max={365} required disabled={blocked}/></label>
   <label><input type="checkbox" name="plans" disabled={blocked}/> Approved policy permits reviewed internal payment plans</label>
   <label><input type="checkbox" name="waivers" disabled={blocked}/> Approved policy permits independently reviewed waivers</label>
   {[['reviewer','Independent setup reviewer'],['preparer','Named preparer'],['bookkeeper','Distinct transaction reviewer']].map(([k,t])=><label key={k} style={label}>{t}<select name={k} required disabled={blocked}><option value="">Choose current account</option>{overview.candidates.filter(c=>k!=='reviewer'||c.id!==overview.actorId).map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>)}
   <label><input type="checkbox" required disabled={blocked}/> I have actual reviewed policy evidence and authority to propose these exact definitions; opening balances require separate evidence and review.</label>
   <button style={buttonStyles.primary} disabled={blocked||overview.candidates.length<2}>Prepare finance configuration</button>
  </form>
  {overview.requests.map(d=><section key={d.id} style={{...cardStyle,display:'grid',gap:space.sm}}>
   <h4>{d.fund} · {d.status}</h4><p>Preparer: {name(d.preparerId)} · transaction reviewer: {name(d.bookkeeperId)} · setup author: {name(d.authorId)} · setup reviewer: {name(d.reviewerId)}</p>
   <details><summary>Exact chart and policy details</summary><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{JSON.stringify(d.chart,null,2)}</pre><p style={{overflowWrap:'anywhere'}}>{d.digest}</p></details>
   {((d.status==='draft'&&[d.authorId,d.reviewerId].includes(overview.actorId))||(d.status==='approved'&&[d.authorId,d.reviewerId].includes(overview.actorId))||(d.status==='enabled'&&[d.authorId,d.reviewerId].includes(overview.actorId)))&&
   <form style={{display:'grid',gap:space.sm}} onSubmit={e=>transition(e,d)}>
    <label style={label}>Action<select name="action" required disabled={blocked}><option value="">Choose action</option>
     {d.status==='draft'&&d.reviewerId===overview.actorId&&<option value="approve">Independently approve exact draft</option>}
     {d.status==='approved'&&d.authorId===overview.actorId&&overview.activationAvailable&&<option value="enable">Explicitly enable approved internal ledger</option>}
     {['draft','approved'].includes(d.status)&&<option value="withdraw">Withdraw setup</option>}
     {d.status==='enabled'&&<><option value="disable">Disable entire fund</option><option value="revoke">Revoke named grant</option></>}</select></label>
    {d.status==='enabled'&&<label style={label}>Account, if revoking<select name="userId"><option value="">Choose exact actor</option><option value={d.preparerId}>{name(d.preparerId)}</option><option value={d.bookkeeperId}>{name(d.bookkeeperId)}</option></select></label>}
    <label style={label}>Reason<input name="reason" required minLength={8} maxLength={250} disabled={blocked}/></label><label><input type="checkbox" required disabled={blocked}/> I reviewed the exact policy, roles and scope for this action.</label>
    <button style={buttonStyles.secondary} disabled={blocked}>Confirm selected action</button></form>}
   </section>)}
  {error&&<p role="alert">{error}</p>}
  {pending&&<button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void send(pending.path,pending.body)}>Retry identical original setup request</button>}
  <button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void refresh().catch(()=>setError('Could not refresh exact setup.'))}>Refresh setup</button></>}
 </section>;
}
