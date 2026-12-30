'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {useAuth} from '@/components/AuthProvider';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
const path='/api/modules/consignment/industry-operations/consignor-portal/admin/recipient-lookup';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
export default function ConsignorRecipientLookup({tenant,disabled,onSelect}:{tenant:string;disabled:boolean;onSelect:(id:string)=>void}){
 const {user,captureIdentity}=useAuth();
 const [email,setEmail]=useState(''),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const ctl=useRef<AbortController|null>(null),current=useRef('');current.current=tenant+':'+(user?.id??'');
 useEffect(()=>{setEmail('');setMessage('');setBusy(false);return()=>{ctl.current?.abort();ctl.current=null;};},[tenant,user?.id]);
 async function lookup(){
  const value=email.trim(),scope=current.current;if(disabled||ctl.current||!user||getActiveTenantId()!==tenant||value.length>320||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))return;
  const c=new AbortController(),identity=captureIdentity(user);ctl.current=c;setBusy(true);setMessage('');
  const live=()=>!c.signal.aborted&&identity()&&current.current===scope&&getActiveTenantId()===tenant;
  try{
   const r=await fetch(path,{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'X-Tenant-Id':tenant,'Content-Type':'application/json'},body:JSON.stringify({email:value}),signal:c.signal});
   if(!live())return;const v=await r.json();if(!live())return;
   if(!r.ok||v.tenantId!==tenant||typeof v.recipientId!=='string'||!uuid.test(v.recipientId)||v.access!=='explicit_module_deny'||v.membership!=='viewer')throw Error('Exact eligible viewer could not be verified. Ask the tenant owner to finish account setup in the central account settings first.');
   setEmail('');setMessage('Existing viewer account found. Review the full statement and recipient before release.');onSelect(v.recipientId);
  }catch(e){if(live())setMessage(e instanceof Error?e.message:'Eligible viewer lookup failed.');}
  finally{if(ctl.current===c){ctl.current=null;setBusy(false);}}
 }
 return <details style={panel}><summary>Find existing portal-only account by known email</summary><p>Use the exact sign-in address provided by the consignor. This finds only an existing active tenant viewer with explicitly denied shop access. It does not invite, create, activate or release access.</p><label>Known sign-in email<input type="email" value={email} autoComplete="off" maxLength={320} disabled={busy||disabled} onChange={e=>{setEmail(e.target.value);setMessage('');}}/></label><button type="button" style={buttonStyles.secondary} disabled={busy||disabled||!email.trim()} onClick={()=>void lookup()}>Find an eligible existing account</button>{message&&<p role="status">{message}</p>}</details>;
}
