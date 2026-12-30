'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import {PetPracticeCalendar} from './PetPracticeCalendar';
type Pin={releaseId:string;reportDigest:string;purpose:'homework';grantId:string;sourceDigest:string};
type Choice='practiced'|'not_yet'|'need_help';
type Disposition='reviewed'|'follow_up_needed';
type Entry={id:string;day:string;choice:Choice;recordedAt:string;correction?:{id:string;originalChoice:Choice;choice:Choice;recordedAt:string};review:null|{id:string;disposition:Disposition;recordedAt:string}};
type View=Pin&{today:string;expiresAt:string;entries:Entry[]};
const choices:Record<Choice,string>={practiced:'Practice attempted',not_yet:'Not yet practiced',need_help:'Need help with the practice'};
const dispositions:Record<Disposition,string>={reviewed:'Reviewed',follow_up_needed:'Follow-up needed'};
const endpoint='/api/modules/pet-service-manager/industry-operations/owner-reports';
const panel={...cardStyle,padding:10,minWidth:0,display:'grid',gap:8,overflowWrap:'anywhere'} as const;
const button={...buttonStyles.secondary,minHeight:44};
const uuid=(v:unknown)=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
const date=(v:unknown)=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v));
const stamp=(v:unknown)=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
export function PetOwnerPracticeFeedback({tenantId,manager,pin}:{tenantId:string;manager:boolean;pin:Pin}){
 const {user,captureIdentity}=useAuth(),scope=JSON.stringify([user?.id,tenantId,manager,pin]),latest=useRef(scope);latest.current=scope;
 const [saved,setSaved]=useState<{v:View;live:()=>boolean;expires:number}|null>(null),[choice,setChoice]=useState<Choice>('practiced'),[disposition,setDisposition]=useState<Disposition>('reviewed'),[feedbackId,setFeedbackId]=useState(''),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const active=useRef<AbortController|null>(null),current=saved&&saved.live()&&saved.expires>Date.now()?saved.v:null;
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setSaved(null);setBusy(false);setMessage('');setConfirmed(false);setFeedbackId('');};
  clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);
  const t=window.setInterval(()=>setSaved(old=>old&&old.expires>Date.now()?old:null),1000);
  return()=>{active.current?.abort();window.clearInterval(t);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 const correctable=current?current.entries.find(e=>e.day===current.today&&!e.review&&!e.correction):undefined;
 async function run(write=false,correct=false){
  if(!user||getActiveTenantId()!==tenantId||active.current||!navigator.onLine||write&&(!confirmed||!current))return;
  const entry=current?.entries.find(x=>x.id===feedbackId&&!x.review);
  if(write&&(manager?!entry:correct?!correctable||!Object.hasOwn(choices,choice)||correctable.choice===choice:current!.entries.some(x=>x.day===current!.today)))return;
  const sent=write?(manager?{...pin,feedbackId:entry!.id,feedbackDay:entry!.day,...(entry!.correction?{correctionId:entry!.correction.id}:{}),disposition,confirmed:true}:correct?{...pin,feedbackId:correctable!.id,feedbackDay:correctable!.day,originalChoice:correctable!.choice,choice,confirmed:true}:{...pin,day:current!.today,choice,confirmed:true}):null;
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&latest.current===scope&&identity()&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  active.current=ctl;setBusy(true);setSaved(null);setConfirmed(false);setMessage('');setFeedbackId('');
  const path=endpoint+(manager?'/admin/practice-feedback':'/practice-feedback');
  async function call(body?:object){if(!live())throw Error();const res=await fetch(path+(body?(correct?'/correct':''):'?'+new URLSearchParams(pin)),{method:body?'POST':'GET',credentials:'same-origin',redirect:'error',cache:'no-store',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
   if(!res.ok||!res.headers.get('cache-control')?.includes('no-store')||!live())throw Error();return res.json();}
  try{
   if(sent){try{await call(sent);}catch{/* Exact current read recovers lost result without a second write. */}}
   const v=await call() as View;
   if(!v||Object.entries(pin).some(([k,value])=>v[k as keyof Pin]!==value)||!date(v.today)||!stamp(v.expiresAt)||Date.parse(v.expiresAt)<=Date.now()||!Array.isArray(v.entries)||v.entries.length>8||
    new Set(v.entries.map(x=>x.day)).size!==v.entries.length||v.entries.some(x=>!uuid(x.id)||!date(x.day)||!Object.hasOwn(choices,x.choice)||!stamp(x.recordedAt)||x.recordedAt.slice(0,10)!==x.day||x.recordedAt>=v.expiresAt||
    x.correction&&(!uuid(x.correction.id)||!Object.hasOwn(choices,x.correction.originalChoice)||x.correction.choice!==x.choice||x.correction.originalChoice===x.choice||!stamp(x.correction.recordedAt)||x.correction.recordedAt<x.recordedAt||x.correction.recordedAt.slice(0,10)!==x.day||x.correction.recordedAt>=v.expiresAt)||
    x.review!==null&&(!uuid(x.review.id)||!Object.hasOwn(dispositions,x.review.disposition)||!stamp(x.review.recordedAt)||x.review.recordedAt<(x.correction?.recordedAt??x.recordedAt)||x.review.recordedAt>=v.expiresAt)))throw Error();
   if(live()){setSaved({v,live,expires:Math.min(Date.now()+60_000,Date.parse(v.expiresAt))});
    if(sent){const found=manager?v.entries.find(x=>x.id===entry!.id&&x.review?.disposition===disposition):correct?v.entries.find(x=>x.id===correctable!.id&&x.correction?.choice===choice&&x.correction.originalChoice===correctable!.choice):v.entries.find(x=>x.day===current!.today&&x.choice===choice);
     setMessage(found?'Exact daily practice '+(manager?'review':correct?'correction':'self-report')+' recorded. No goal or clinical result changed.':'Action not confirmed; check the current exact record again.');}}
  }catch{if(live())setMessage('Current approved practice and authorization could not be verified. No action confirmed.');}
  finally{if(active.current===ctl){active.current=null;setBusy(false);}}
 }
 return <section aria-label={manager?'Daily household practice review':'Daily at-home practice log'} style={panel}>
  <h5 style={{margin:0}}>{manager?'Daily household practice review':'Daily at-home practice log'}</h5>
  <PetPracticeCalendar tenantId={tenantId} manager={manager} pin={pin}/>
  <p>Only the recipient of this acknowledged approved edition may record one self-report per UTC day while the release is current. The household may correct today's unreviewed entry once; the original remains recorded. These choices never count as measured training progress or medical outcomes.</p>
  <button type="button" style={button} disabled={busy} onClick={()=>void run()}>Check practice log</button>
  {current&&<><p>Today (UTC): {current.today}</p>{current.entries.map(e=><article key={e.id} style={panel}><strong>{e.day}: {choices[e.choice]}</strong>{e.correction&&<p>Corrected from: {choices[e.correction.originalChoice]}</p>}<p>{e.review?dispositions[e.review.disposition]:'Awaiting manager review'}</p>
    {manager&&!e.review&&<label><input type="radio" name="practiceFeedbackEntry" checked={feedbackId===e.id} onChange={()=>{setFeedbackId(e.id);setConfirmed(false);}}/> Review this exact daily report</label>}</article>)}
   {manager?feedbackId&&<label>Review disposition<select style={{minHeight:44,width:'100%'}} value={disposition} onChange={e=>{setDisposition(e.target.value as Disposition);setConfirmed(false);}}>{Object.entries(dispositions).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>:
    !current.entries.some(e=>e.day===current.today)&&<label>Today's practice experience<select value={choice} style={{minHeight:44,width:'100%'}} onChange={e=>{setChoice(e.target.value as Choice);setConfirmed(false);}}>{Object.entries(choices).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>}
   {!manager&&correctable&&<><label>Correct today's practice experience<select value={choice===correctable.choice?'':choice} style={{minHeight:44,width:'100%'}} onChange={e=>{setChoice(e.target.value as Choice);setConfirmed(false);}}><option value="">Choose corrected experience</option>{Object.entries(choices).filter(([k])=>k!==correctable.choice).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label><label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I confirm the corrected choice; preserve my original entry.</label><button type="button" style={button} disabled={!confirmed||busy||!choice||choice===correctable.choice} onClick={()=>void run(true,true)}>Correct today's practice entry</button></>}
   {(manager?!!feedbackId:!current.entries.some(e=>e.day===current.today))&&<><label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> Confirm this exact {manager?'review':'self-report'}.</label><button type="button" style={button} disabled={!confirmed||busy} onClick={()=>void run(true)}>{manager?'Save exact practice review':'Record today’s practice experience'}</button></>}
  </>}{message&&<p role="status">{message}</p>}
 </section>;
}
