'use client';
import {useRef,useState,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodOpeningFloatPlanReview,type FoodOpeningFloatPlanInput} from '@/lib/auth';
import {denoms} from './cash-denominations';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
const money=(n:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100);
const total=(v:number[])=>v.reduce((n,count,i)=>n+count*denoms[i][2],0);
const valid=(v:unknown):v is number[]=>Array.isArray(v)&&v.length===denoms.length&&v.every(n=>Number.isInteger(n)&&n>=0&&n<=9999)&&total(v)<=999999999;
type Pending={id:string;input:FoodOpeningFloatPlanInput};
export type OpeningReserveGuide={revision:number;counts:number[]};
export default function FoodTruckOpeningFloatPlan({tenant,station,manage,disabled=false,onGuide}:{tenant:string;station:string;manage:boolean;disabled?:boolean;onGuide?:(guide:OpeningReserveGuide|null)=>void}){
 const [review,setReview]=useState<FoodOpeningFloatPlanReview|null>(null),[counts,setCounts]=useState<string[]>([]),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<Pending|null>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const lock=useRef(false),current=()=>getActiveTenantId()===tenant&&navigator.onLine&&!document.hidden;
 const parsed=counts.map(v=>/^\d{1,4}$/.test(v)?Number(v):NaN),draftValid=valid(parsed);
 function change(i:number,value:string){setCounts(old=>old.map((v,j)=>i===j?value:v));setConfirmed(false);}
 async function load(){if(disabled||lock.current||pending||!current())return;lock.current=true;setBusy(true);setReview(null);setNotice('');if(!manage)onGuide?.(null);
  try{const r=await api.openingFloatPlan(tenant,station);
   if(!current()||r.stationId!==station||!r.currentActorId||!Number.isSafeInteger(r.revision)||r.revision<0||typeof r.configured!=='boolean'||r.configured!==(r.counts!==null)||r.configured!==(r.revision>0)||r.counts!==null&&!valid(r.counts)||manage&&!r.canManage)throw Error();
   setReview(r);setCounts((r.counts??denoms.map(()=>0)).map(String));setConfirmed(false);if(!manage&&r.counts)onGuide?.({revision:r.revision,counts:[...r.counts]});
  }catch{setNotice('Could not verify the current opening reserve plan. Review again when online.');}finally{lock.current=false;setBusy(false);}
 }
 async function save(m:Pending){if(disabled||!manage||lock.current||!current())return;lock.current=true;setBusy(true);setNotice('');
  try{const r=await api.saveOpeningFloatPlan(tenant,station,m.id,m.input);
   if(!current()||r.stationId!==station||r.actorId!==m.input.expectedActorId||r.commandId!==m.id||r.revision!==m.input.expectedRevision+1||r.input.expectedActorId!==m.input.expectedActorId||r.input.expectedRevision!==m.input.expectedRevision||r.input.reviewed!==true||JSON.stringify(r.input.counts)!==JSON.stringify(m.input.counts)||!Number.isFinite(Date.parse(r.recordedAt)))throw Error();
   setPending(null);setReview(null);setConfirmed(false);setNotice('Opening reserve plan saved. No cash counted, moved or drawer opened.');
  }catch(error){const c=error&&typeof error==='object'&&'code' in error?String(error.code):'';
   if(['REGISTER_STATION_CONFLICT','REGISTER_STATION_NOT_FOUND','REGISTER_INVALID_STATION_COMMAND'].includes(c)){setPending(null);setReview(null);setConfirmed(false);setNotice('Station or plan revision changed; review the current plan.');}
   else setNotice('Original opening reserve plan unconfirmed; retry only the saved reference.');
  }finally{lock.current=false;setBusy(false);}
 }
 function submit(e:FormEvent){e.preventDefault();if(disabled||!manage||!review||!draftValid||!confirmed||pending||busy||JSON.stringify(parsed)===JSON.stringify(review.counts))return;
  const m:Pending={id:crypto.randomUUID(),input:{expectedActorId:review.currentActorId,expectedRevision:review.revision,counts:parsed,reviewed:true}};setPending(m);void save(m);
 }
 return <details><summary>{manage?'Configure opening cash reserve':'Opening cash reserve guide'}</summary><section aria-label={manage?'Configure opening cash reserve':'Opening cash reserve guide'} style={{...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <p>{manage?'Plan the starting change denominations for this register.':'Check the manager’s planned starting change denominations before physically counting the drawer.'} This is guidance only: never copy planned cash into a physical count. A different actual count is allowed.</p>
  {notice&&<p role="status">{notice}</p>}
  {!pending?<button type="button" style={button} disabled={disabled||busy} onClick={()=>void load()}>Load opening reserve plan</button>:<button type="button" style={button} disabled={disabled||busy} onClick={()=>void save(pending)}>Retry original opening reserve plan</button>}
  {review&&!manage&&<>{review.counts?<><strong>Planned reserve {money(total(review.counts))} · revision {review.revision}</strong>
   {denoms.map(([id,label,cents],i)=>review.counts![i]>0?<p key={id}>{review.counts![i]} × {label} · {money(review.counts![i]*cents)}</p>:null)}
   <p>Physically verify each denomination with the separate opening count calculator. Do not assume the planned total is present.</p></>:<p>No opening reserve plan configured. Physically count your opening cash as usual.</p>}</>}
  {manage&&review&&!pending&&<form aria-label="Review opening cash reserve" onSubmit={submit} style={{display:'grid',gap:8,minWidth:0}}>
   <p>{review.configured?'Current revision '+review.revision:'No plan configured'}</p>
   {denoms.map(([id,label,cents],i)=><div key={id} style={{display:'grid',gridTemplateColumns:'minmax(0,1fr) auto auto',alignItems:'end',gap:4,minWidth:0}}><label>Planned {label}<input value={counts[i]??''} inputMode="numeric" maxLength={4} required style={{width:'100%',minHeight:44,boxSizing:'border-box'}} disabled={busy||disabled} onChange={e=>change(i,e.target.value)}/></label>
    {[1,5].map(n=><button type="button" key={n} style={button} aria-label={'Add '+n+' planned '+label} disabled={busy||disabled||!Number.isInteger(parsed[i])||parsed[i]+n>9999} onClick={()=>change(i,String(parsed[i]+n))}>+{n}</button>)}
   </div>)}
   {draftValid?<strong>Planned opening reserve {money(total(parsed))}</strong>:<p role="alert">Use whole quantities between 0 and 9999 for every denomination and an allowed total.</p>}
   <label><input type="checkbox" checked={confirmed} disabled={busy||disabled} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed this planned change reserve. It is not an actual cash count.</label>
   <button style={button} disabled={disabled||busy||!confirmed||!draftValid||JSON.stringify(parsed)===JSON.stringify(review.counts)}>Save reviewed opening reserve plan</button>
  </form>}
 </section></details>;
}
