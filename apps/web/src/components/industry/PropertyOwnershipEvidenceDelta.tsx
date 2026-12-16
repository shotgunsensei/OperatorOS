'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
type Period={id:string;effectiveOn:string;untilOnExclusive:string|null};
type Delta={from:string;through:string;designation:{status:string;before:Period|null;after:Period|null;changes:Period[]};
 occupancy:{status:'unresolved-no-trusted-dated-source'}};
const labels:Record<string,string>={'designation-changed':'Designation changed','first-designation-in-window':'First designation in the window',
 'same-designation':'Same designation','no-dated-designation':'No dated designation'};
export default function PropertyOwnershipEvidenceDelta({tenantId,unitId}:{tenantId:string;unitId:string}){
 const [result,setResult]=useState<Delta|null>(null);
 const [error,setError]=useState('');
 const [busy,setBusy]=useState(false);
 const current=useRef<AbortController|null>(null);
 useEffect(()=>()=>current.current?.abort(),[tenantId,unitId]);
 function clear(){current.current?.abort();setResult(null);setError('');setBusy(false);}
 async function compare(event:FormEvent<HTMLFormElement>){
  event.preventDefault();clear();
  const c=new AbortController(),values=new FormData(event.currentTarget);current.current=c;setBusy(true);
  try{
   if(getActiveTenantId()!==tenantId)throw 403;
   const query=new URLSearchParams({from:String(values.get('from')??''),through:String(values.get('through')??'')});
   const response=await fetch('/api/modules/hoa-property-management/ownership-evidence-delta/'+encodeURIComponent(unitId)+'?'+query,{
    signal:c.signal,cache:'no-store',credentials:'same-origin',redirect:'error',headers:{'X-Tenant-Id':tenantId}});
   if(!response.ok)throw response.status;
   const data=await response.json() as Delta;
   if(!c.signal.aborted&&getActiveTenantId()===tenantId)setResult(data);
  }catch(status){
   if(!c.signal.aborted)setError(status===409?'Choose two distinct dates up to one year apart, neither in the future.':'The scoped designation comparison is unavailable.');
  }finally{if(!c.signal.aborted)setBusy(false);}
 }
 const today=new Date().toISOString().slice(0,10);
 return <section aria-label="Private dated designation comparison" style={{display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'}}>
  <h3>Compare dated designation evidence</h3>
  <p>Internal primary designation only. Not legal title or proof of who occupies the unit.</p>
  <form onSubmit={event=>void compare(event)} onChange={clear} style={{display:'grid',gap:8}}>
   <label>Compare from (UTC) <input name="from" type="date" required max={today} style={{display:'block'}}/></label>
   <label>Compare through (UTC) <input name="through" type="date" required max={today} style={{display:'block'}}/></label>
   <div><button type="submit" disabled={busy}>Compare this unit</button></div>
  </form>
  {error&&<p role="alert">{error}</p>}
  {result&&<>
   <p>{labels[result.designation.status]??'Designation status unresolved'}</p>
   <p>Starting receipt: {result.designation.before?.id??'No recorded designation'}</p>
   <p>Ending receipt: {result.designation.after?.id??'No recorded designation'}</p>
   {result.designation.changes.length>0&&<ul>{result.designation.changes.map(row=><li key={row.id}>
    {row.effectiveOn}: receipt {row.id}
   </li>)}</ul>}
   <p>Occupancy changes are unresolved. There is no trusted dated occupancy record for this comparison.</p>
  </>}
 </section>;
}
