'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
const base='/api/modules/hoa-property-management/industry-operations/internal-maintenance';
const pane={display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere' as const};
const button={minHeight:44,width:'100%',whiteSpace:'normal' as const};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9-]{36}$/i.test(v);
type Input={propertyName:string;unitCodes:string[]};
type Row={propertyName:string;unitCode:string;title:string};
type Review={tenantId:string;rows:Row[];digest:string};
type Pending=Input&{requestId:string;expectedDigest:string;verifiedLocationCodes:true};
type Receipt={id:string;requestId:string;units:(Row&{unitId:string;unitVersion:number})[]};
export default function PropertyUnitIntake({tenantId,disabled,onChanged}:{tenantId:string;disabled:boolean;onChanged:()=>void}){
 const {user,captureIdentity}=useAuth();const running=useRef<AbortController|null>(null);
 const [property,setProperty]=useState(''),[codes,setCodes]=useState(''),[review,setReview]=useState<Review|null>(null),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<Pending|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 useEffect(()=>{const clear=()=>{running.current?.abort();running.current=null;setProperty('');setCodes('');setReview(null);setConfirmed(false);setPending(null);setBusy(false);setMessage('');};clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};document.addEventListener('visibilitychange',hide);window.addEventListener('offline',clear);window.addEventListener('storage',clear);return()=>{running.current?.abort();running.current=null;document.removeEventListener('visibilitychange',hide);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);};},[tenantId,user]);
 async function run(op:(api:(path:string,body?:object)=>Promise<any>,current:()=>boolean)=>Promise<void>){
  if(!user||disabled||running.current||!navigator.onLine||getActiveTenantId()!==tenantId)return;
  const c=new AbortController(),identity=captureIdentity(user),current=()=>identity()&&!c.signal.aborted&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';running.current=c;setBusy(true);setMessage('');
  const api=async(path:string,body?:object)=>{if(!current())throw Error();const r=await fetch(base+path,{method:body?'POST':'GET',signal:c.signal,credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!current())throw Object.assign(Error(),{status:r.status});return r.json();};
  try{await op(api,current);}catch{if(current())setMessage('Exact location intake could not be verified. Check for existing or duplicate codes before another review.');}finally{if(running.current===c){running.current=null;setBusy(false);}}
 }
 const input:Input={propertyName:property.trim(),unitCodes:codes.split(/\r?\n/).map(s=>s.trim()).filter(Boolean)};
 const valid=input.propertyName.length>=2&&input.unitCodes.length>=2&&input.unitCodes.length<=50&&input.unitCodes.every(code=>code.length<=45)&&new Set(input.unitCodes.map(c=>c.toLowerCase())).size===input.unitCodes.length;
 function prepare(){if(!valid||pending)return;setReview(null);setConfirmed(false);void run(async(api,current)=>{
  const r=await api('/unit-directory-intake-review',input) as Review;
  if(r.tenantId!==tenantId||!/^[a-f0-9]{64}$/.test(r.digest)||!Array.isArray(r.rows)||r.rows.length!==input.unitCodes.length||!input.unitCodes.every((code,i)=>r.rows[i].unitCode===code&&r.rows[i].propertyName===input.propertyName&&r.rows[i].title===input.propertyName+' / '+code))throw Error();
  if(current())setReview(r);
 });}
 function save(write:boolean){
  const cmd:Pending|null=write&&review?{propertyName:review.rows[0].propertyName,unitCodes:review.rows.map(r=>r.unitCode),requestId:crypto.randomUUID(),expectedDigest:review.digest,verifiedLocationCodes:true}:pending;
  if(!cmd||write&&(!confirmed||pending))return;
  void run(async(api,current)=>{
   if(write){setPending(cmd);try{await api('/unit-directory-intake',cmd);}catch(e){if([400,403,404,409].includes((e as {status?:number}).status??0)){if(current()){setPending(null);setReview(null);setConfirmed(false);}throw e;}}}
   const {receipt:r}=await api('/unit-directory-intake-receipts/'+cmd.requestId) as {receipt:Receipt};
   if(!r||!uuid(r.id)||r.requestId!==cmd.requestId||!Array.isArray(r.units)||r.units.length!==cmd.unitCodes.length||new Set(r.units.map(u=>u.unitId)).size!==r.units.length||!cmd.unitCodes.every((code,i)=>r.units[i].unitCode===code&&r.units[i].propertyName===cmd.propertyName&&r.units[i].title===cmd.propertyName+' / '+code&&uuid(r.units[i].unitId)&&r.units[i].unitVersion===1))throw Error();
   if(current()){setPending(null);setReview(null);setConfirmed(false);setProperty('');setCodes('');setMessage('Registered '+r.units.length+' separate active property locations. No occupancy, ownership or access was created.');onChanged();}
  });
 }
 if(!user||!uuid(tenantId))return null;
 return <details style={{...pane,border:'1px solid currentColor',padding:12,borderRadius:8}}><summary>Register several verified locations together</summary><section aria-label="Property location intake" style={pane}>
 <p>Paste actual unit or shared-area codes for one association, 2–50 rows. Do not enter access codes, identities, ownership or occupancy. Existing codes are not overwritten.</p>
 <fieldset disabled={disabled||busy||!!pending} style={pane}>
 <label>Association or property name<input value={property} maxLength={110} onChange={e=>{setProperty(e.target.value);setReview(null);setConfirmed(false);}} style={{width:'100%'}}/></label>
 <label>Actual location codes, one per line<textarea value={codes} rows={7} maxLength={2500} onChange={e=>{setCodes(e.target.value);setReview(null);setConfirmed(false);}} style={{width:'100%',boxSizing:'border-box'}}/></label>
 <p>{input.unitCodes.length} listed codes</p><button type="button" style={button} disabled={!valid} onClick={prepare}>Review distinct new locations</button></fieldset>
 {review&&<><h4>Exact locations to register</h4><ol>{review.rows.map(r=><li key={r.unitCode}>{r.title}</li>)}</ol>{!pending&&<label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I verified each physical location code against association records.</label>}</>}
 {!pending&&review&&<button type="button" style={button} disabled={disabled||busy||!confirmed} onClick={()=>save(true)}>Register all reviewed locations</button>}
 {pending&&<button type="button" style={button} disabled={disabled||busy} onClick={()=>save(false)}>Check original location intake receipt</button>}
 {message&&<p role="status">{message}</p>}
 </section></details>;
}
