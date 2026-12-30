'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
const path='/api/modules/consignment/industry-operations/store-credit-accounts',panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const code=/^CR-[0-9A-F]{16}$/,uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
type Row={accountCode:string;revision:number;recordedBalance:number;registered:boolean;registeredAt:string|null};
type Directory={accounts:Row[];writeEnabled:boolean};
type Command={requestId:string;externalReference:string;reviewedNoBalance:true};
type Receipt={id:string;accountCode:string;requestId:string;externalReference:string;registeredAt:string;openingCents:0};
const money=(v:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(v/100);
const instant=(v:unknown)=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const int=(v:unknown,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=max;
function directory(v:Directory){return !!v&&typeof v.writeEnabled==='boolean'&&Array.isArray(v.accounts)&&v.accounts.length<=200&&new Set(v.accounts.map(r=>r.accountCode)).size===v.accounts.length&&v.accounts.every(r=>code.test(r.accountCode)&&int(r.revision,250)&&int(r.recordedBalance,1000000)&&typeof r.registered==='boolean'&&(r.registered?instant(r.registeredAt):r.registeredAt===null));}
function receipt(v:Receipt,c:Command){return !!v&&uuid.test(v.id)&&code.test(v.accountCode)&&v.requestId===c.requestId&&v.externalReference===c.externalReference&&instant(v.registeredAt)&&v.openingCents===0;}
export default function ConsignmentCreditAccounts({tenantId,canEdit,locked,onOpen}:{tenantId:string;canEdit:boolean;locked:boolean;onOpen:(account:string)=>void}){
 const [data,setData]=useState<Directory|null>(null),[query,setQuery]=useState(''),[reference,setReference]=useState(''),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[attempt,setAttempt]=useState<Command|null>(null),[saved,setSaved]=useState<Receipt|null>(null),[error,setError]=useState('');const ctl=useRef<AbortController|null>(null);
 useEffect(()=>()=>ctl.current?.abort(),[]);
 const active=()=>getActiveTenantId()===tenantId,edit=canEdit&&!locked&&!busy&&!attempt&&active();
 async function run(mode:'directory'|'create'|'recover'){
  if(ctl.current||locked||!active()||mode!=='directory'&&!canEdit)return;
  if(mode==='create'&&(!edit||!data?.writeEnabled||!confirmed||!uuid.test(reference)))return;
  if(mode==='recover'&&!attempt)return;
  const command=mode==='create'?{requestId:crypto.randomUUID(),externalReference:reference,reviewedNoBalance:true as const}:attempt;
  if(mode==='create'){setAttempt(command);setSaved(null);setConfirmed(false);}
  const c=new AbortController();ctl.current=c;setBusy(true);setError('');
  try{const r=await fetch(path+(mode==='recover'?'?requestId='+encodeURIComponent(command!.requestId):''),{credentials:'same-origin',cache:'no-store',headers:{'X-Tenant-Id':tenantId,...(mode==='create'?{'Content-Type':'application/json'}:{})},signal:c.signal,...(mode==='create'?{method:'POST',body:JSON.stringify(command)}:{})}),v=await r.json();if(c.signal.aborted||!active())return;
   if(mode==='directory'){setData(null);if(!r.ok||!directory(v))throw Error('The exact opaque account directory could not be verified.');setData(v);return;}
   if(r.status===409&&mode==='create'){setAttempt(null);setData(null);throw Error('Registration not accepted. Reload the current directory.');}
   if(!r.ok||!command||!receipt(v,command))throw Error('Original registration not confirmed. Retain its command and use the read-only check.');
   setSaved(v);setAttempt(null);setReference('');setData(null);
  }catch(e){if(!c.signal.aborted&&active()){setError(e instanceof Error?e.message:'Credit account directory unavailable.');if(mode==='directory')setData(null);}}
  finally{if(ctl.current===c){ctl.current=null;setBusy(false);}}
 }
 const filtered=data?.accounts.filter(r=>r.accountCode.includes(query.trim().toUpperCase()))??[];
 return <details style={panel}><summary>Find and register opaque external credit accounts</summary><p>Manage account references without collecting contact details. Registration always begins at zero recorded credit and does not create a voucher, native tender, liability, account-holder login, or financial authorization.</p><button type="button" style={buttonStyles.secondary} disabled={locked||busy} onClick={()=>void run('directory')}>Load verified account directory</button>
 {data&&<><label>Find by opaque account code<input value={query} maxLength={19} disabled={locked||busy} onChange={e=>setQuery(e.target.value)}/></label><small>{filtered.length} verified matches. Existing externally evidenced ledgers may be unregistered legacy references.</small><ul style={{listStyle:'none',padding:0,display:'grid',gap:8}}>{filtered.map(r=><li key={r.accountCode} style={panel}><strong>{r.accountCode}</strong><span>{money(r.recordedBalance)} recorded · revision {r.revision} · {r.registered?'registered':'legacy external code'}</span><button type="button" style={buttonStyles.secondary} disabled={locked||busy||!active()} onClick={()=>onOpen(r.accountCode)}>Open exact account history</button></li>)}</ul>
 {canEdit&&<section style={panel}><strong>Register a zero-balance external account reference</strong><label>Unique external evidence UUID<input value={reference} maxLength={36} disabled={!edit||!data.writeEnabled} onChange={e=>{setReference(e.target.value);setConfirmed(false);}}/></label><button type="button" style={buttonStyles.secondary} disabled={!edit||!data.writeEnabled} onClick={()=>{setReference(crypto.randomUUID());setConfirmed(false);}}>Generate opaque registration reference</button><label><input type="checkbox" checked={confirmed} disabled={!edit||!data.writeEnabled} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed the external account reference and confirm that this registration does not record credit or a financial transaction.</label><button type="button" style={buttonStyles.primary} disabled={!edit||!data.writeEnabled||!confirmed||!uuid.test(reference)} onClick={()=>void run('create')}>Register new opaque account</button>{!data.writeEnabled&&<small>New account registrations are unavailable until compatible readers are rolled out.</small>}</section>}</>}
 {attempt&&<><small>Original registration {attempt.requestId}</small><button type="button" style={buttonStyles.secondary} disabled={locked||busy} onClick={()=>void run('recover')}>Check original registration</button></>}
 {saved&&<article style={panel}><strong>Registered {saved.accountCode} · zero opening credit</strong><small>No credit entry recorded.</small><button type="button" style={buttonStyles.secondary} disabled={locked||busy||!active()} onClick={()=>onOpen(saved.accountCode)}>Open this account's exact recorded history</button></article>}{error&&<p role="alert">{error}</p>}</details>;
}
