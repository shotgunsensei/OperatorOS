'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
type Preview={display:{label:string;selectionPrompt:string|null;plannedStart:string;plannedThrough:string}[];documents:{label:string;availability:'reference_only'}[]};
type Receipt={id:string;viewedAt:string};
type Readback={grantId:string;displayDigest:string;receipt:Receipt|null};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const iso=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
async function displayDigest(grantId:string,preview:Preview){
 const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([grantId,preview.display.map(i=>[i.label,i.selectionPrompt,i.plannedStart,i.plannedThrough]),preview.documents.map(i=>[i.label,i.availability])])));
 return Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('');
}
export function HomeownerViewedReceipt({tenantId,grantId,preview,expiresAt,current,managerEndpoint,recipientId,disabled=false}:{tenantId:string;grantId:string;preview:Preview;expiresAt:string;current:()=>boolean;managerEndpoint?:string;recipientId?:string;disabled?:boolean}){
 const [receipt,setReceipt]=useState<Receipt|null>(),[working,setWorking]=useState(false),[checked,setChecked]=useState(false),[ambiguous,setAmbiguous]=useState(false),[notice,setNotice]=useState('');
 const running=useRef<AbortController|null>(null);const latest=useRef(current);latest.current=current;
 const path=managerEndpoint??'/api/modules/permit-warranty/homeowner-schedules/viewed-receipt';
 useEffect(()=>{return ()=>{running.current?.abort();running.current=null;};},[]);
 async function run(write=false){
  if(running.current||disabled||!latest.current()||getActiveTenantId()!==tenantId||Date.parse(expiresAt)<=Date.now()||write&&(!!managerEndpoint||!checked||ambiguous))return;
  const ctl=new AbortController();running.current=ctl;setWorking(true);setNotice('');setReceipt(undefined);
  const valid=()=>!ctl.signal.aborted&&latest.current()&&Date.parse(expiresAt)>Date.now()&&getActiveTenantId()===tenantId;
  try{
   const expected=await displayDigest(grantId,preview);if(!valid())return;
   if(write){setAmbiguous(true);setChecked(false);
    try{await fetch(path,{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify({grantId,displayDigest:expected,confirmedViewed:true})});}catch{/* Only exact current GET establishes the receipt; never replay automatically. */}
   }
   if(!valid())return;
   const query=new URLSearchParams({grantId,...(managerEndpoint&&recipientId?{recipientId}:{})});
   const res=await fetch(path+'?'+query,{credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId}});
   if(!res.ok||!res.headers.get('cache-control')?.includes('no-store'))throw Error();
   const r=await res.json() as Readback;if(!valid())return;
   if(!r||Object.keys(r).length!==3||r.grantId!==grantId||r.displayDigest!==expected||r.receipt!==null&&(!r.receipt||Object.keys(r.receipt).length!==2||!uuid(r.receipt.id)||!iso(r.receipt.viewedAt)||r.receipt.viewedAt>=expiresAt))throw Error();
   setReceipt(r.receipt);setAmbiguous(false);
   setNotice(r.receipt?'Exact viewed-only receipt verified. No schedule, selection or contract was approved.':write?'No viewed receipt was confirmed. Review the current display before another explicit action.':'No viewed receipt recorded for this current edition.');
  }catch{if(valid())setNotice('The exact current viewed receipt could not be verified. Recheck this current edition; no second submission was sent.');}
  finally{if(running.current===ctl){running.current=null;setWorking(false);}}
 }
 return <section aria-label="Viewed-only schedule receipt" style={{...cardStyle,padding:10,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <h4>Viewed-only schedule receipt</h4><p>{managerEndpoint?'Check whether the exact authorized homeowner explicitly recorded viewing this current edition.':'Record that you viewed these exact planned dates, selections and reference labels. This is not agreement, approval or a legal signature.'}</p>
  {receipt&&<p>Viewed at {receipt.viewedAt}. Receipt {receipt.id}.</p>}
  {notice&&<p role="status">{notice}</p>}
  {!managerEndpoint&&!receipt&&!ambiguous&&<><label><input type="checkbox" checked={checked} disabled={working||disabled} onChange={e=>setChecked(e.target.checked)}/> I viewed this exact schedule edition only.</label><button type="button" style={buttonStyles.primary} disabled={!checked||working||disabled} onClick={()=>void run(true)}>Record that I viewed this schedule</button></>}
  <button type="button" style={buttonStyles.secondary} disabled={working||disabled} onClick={()=>void run()}>{ambiguous?'Recheck the original viewed receipt':'Check current viewed receipt'}</button>
 </section>;
}
