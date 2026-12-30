'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
const base='/api/modules/hoa-property-management/vendor-work';
const pane={display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere' as const};
const button={minHeight:44,width:'100%',whiteSpace:'normal' as const};
type Profile={company:string;trades:string;contact:string;phone:string;email:string;privateNote:string;sourceConfirmed:true};
type Choice={id:string;name:string};
type Entry={vendorId:string;profile:Profile};
type Pending={requestId:string;entries:Entry[];verifiedEachContact:true};
const blank:Profile={company:'',trades:'',contact:'',phone:'',email:'',privateNote:'',sourceConfirmed:true};
const fields=[['company','Company / business name',120],['trades','Trades / services',200],['contact','Business contact',160],['phone','Business phone',60],['email','Business email',160],['privateNote','Private routing notes',500]] as const;
async function fingerprint(p:Profile){const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(p)));return [...new Uint8Array(hash)].map(v=>v.toString(16).padStart(2,'0')).join('');}
export default function PropertyVendorDirectoryIntake({tenantId,vendors}:{tenantId:string;vendors:Choice[]}){
 const {user,captureIdentity}=useAuth();const active=useRef<AbortController|null>(null);
 const [selected,setSelected]=useState<string[]>([]),[profiles,setProfiles]=useState<Entry[]>([]),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<Pending|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setSelected([]);setProfiles([]);setConfirmed(false);setPending(null);setBusy(false);setMessage('');};clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};document.addEventListener('visibilitychange',hide);window.addEventListener('offline',clear);window.addEventListener('storage',clear);return()=>{active.current?.abort();active.current=null;document.removeEventListener('visibilitychange',hide);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);};},[tenantId,user]);
 async function run(op:(api:(path:string,body?:object,method?:string)=>Promise<any>,current:()=>boolean)=>Promise<void>){
  if(!user||active.current||!navigator.onLine||getActiveTenantId()!==tenantId)return;
  const c=new AbortController(),identity=captureIdentity(user),current=()=>identity()&&!c.signal.aborted&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';active.current=c;setBusy(true);setMessage('');
  const api=async(path:string,body?:object,method=body?'PUT':'GET')=>{if(!current())throw Error();const r=await fetch(base+path,{method,signal:c.signal,credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!current())throw Object.assign(Error(),{status:r.status});return r.json();};
  try{await op(api,current);}catch{if(current())setMessage('Exact contact intake could not be verified. Existing cards are never overwritten. Reopen current accounts or check the original receipt.');}finally{if(active.current===c){active.current=null;setBusy(false);}}
 }
 function prepare(){if(pending||selected.length<2||selected.length>10)return;setProfiles([]);setConfirmed(false);void run(async(api,current)=>{
  const rows:Entry[]=[];
  for(const vendorId of selected){const r=await api('/directory/'+vendorId);if(r.vendorId!==vendorId||r.version!==0||r.profile!==null)throw Error();rows.push({vendorId,profile:{...blank}});}
  if(current())setProfiles(rows);
 });}
 const valid=profiles.length===selected.length&&profiles.length>=2&&profiles.every(x=>x.profile.company.trim().length>=2&&x.profile.trades.trim().length>=2&&vendors.some(v=>v.id===x.vendorId));
 function save(write:boolean){const cmd:Pending|null=write?{requestId:crypto.randomUUID(),entries:profiles.map(e=>({vendorId:e.vendorId,profile:{company:e.profile.company.trim(),trades:e.profile.trades.trim(),contact:e.profile.contact.trim(),phone:e.profile.phone.trim(),email:e.profile.email.trim(),privateNote:e.profile.privateNote.trim(),sourceConfirmed:true}})),verifiedEachContact:true}:pending;
  if(!cmd||write&&(!valid||!confirmed||pending))return;
  void run(async(api,current)=>{
   const {requestId,...body}=cmd,path='/directory-intake-batches/'+requestId;
   if(write){setPending(cmd);try{await api(path,body);}catch(e){if([400,403,404,409].includes((e as {status?:number}).status??0)){if(current()){setPending(null);setProfiles([]);setConfirmed(false);}throw e;}}}
   const r=await api(path+'/recover',body,'POST');
   if(r.requestId!==requestId||!Array.isArray(r.cards)||r.cards.length!==cmd.entries.length)throw Error();
   for(const e of cmd.entries){const dig=await fingerprint(e.profile);if(r.cards.filter((c:{vendorId:string;version:number;profileDigest:string})=>c.vendorId===e.vendorId&&c.version===1&&c.profileDigest===dig).length!==1)throw Error();}
   if(current()){setPending(null);setSelected([]);setProfiles([]);setConfirmed(false);setMessage('Created '+r.cards.length+' separately verified business contact cards. No access, assignment or notice changed.');}
  });
 }
 if(!user)return null;
 return <details style={pane}><summary>Register several existing vendor contact cards</summary><section aria-label="Vendor contact intake group" style={pane}>
 <p>Choose 2–10 already authorized vendor accounts with no contact card. Verify their business information separately; no account creation, permission change or outreach.</p>
 <fieldset disabled={busy||!!pending} style={pane}>
 {vendors.map(v=><label key={v.id}><input type="checkbox" checked={selected.includes(v.id)} disabled={!selected.includes(v.id)&&selected.length>=10} onChange={e=>{setSelected(prior=>e.target.checked?[...prior,v.id]:prior.filter(id=>id!==v.id));setProfiles([]);setConfirmed(false);}}/> {v.name}</label>)}
 <button type="button" style={button} disabled={selected.length<2} onClick={prepare}>Verify selected accounts have no contact card</button>
 {profiles.map(row=><section key={row.vendorId} style={{...pane,border:'1px solid currentColor',padding:8,borderRadius:6}}><strong>{vendors.find(v=>v.id===row.vendorId)?.name??'Verified account'}</strong>
 {fields.map(([key,label,max])=><label key={key}>{label}<input type={key==='email'?'email':'text'} maxLength={max} value={row.profile[key]} onChange={e=>{setConfirmed(false);setProfiles(list=>list.map(x=>x.vendorId===row.vendorId?{...x,profile:{...x.profile,[key]:e.target.value}}:x));}} style={{width:'100%',boxSizing:'border-box'}}/></label>)}
 </section>)}
 {profiles.length>=2&&<label><input type="checkbox" checked={confirmed} disabled={!valid} onChange={e=>setConfirmed(e.target.checked)}/> I verified the business contact details against the existing source for every selected account.</label>}</fieldset>
 {!pending&&<button type="button" style={button} disabled={busy||!valid||!confirmed} onClick={()=>save(true)}>Register verified contact cards together</button>}
 {pending&&<button type="button" style={button} disabled={busy} onClick={()=>save(false)}>Check original vendor intake receipt</button>}
 {message&&<p role="status">{message}</p>}
 </section></details>;
}
