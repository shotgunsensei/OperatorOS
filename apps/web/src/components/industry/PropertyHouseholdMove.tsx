'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
type Choice={id:string;name:string};
type Account=Choice&{priorId:string;firstDate:string};
type Pin={destinationUnitId:string;effectiveOn:string;accountIds:string[]};
type ReviewEntry={accountId:string;accountName:string;unitId:string;destinationUnitId:string;effectiveOn:string;sourcePriorId:string;destinationPriorId:string|null;sourceDigest:string;sourceName:string;destinationName:string};
type Review={unitId:string;destinationUnitId:string;effectiveOn:string;entries:ReviewEntry[]};
type CommandEntry=Pick<ReviewEntry,'accountId'|'sourcePriorId'|'destinationPriorId'|'sourceDigest'>&{endId:string;startId:string};
type Command={destinationUnitId:string;effectiveOn:string;entries:CommandEntry[];sourceConfirmed:true};
type Pending={requestId:string;command:Command};
type Event={id:string;unitId:string;kind:string;accountId:string;effectiveOn:string;priorId:string|null;recordedAt:string};
const box={...cardStyle,minWidth:0,overflowWrap:'anywhere',display:'grid',gap:8} as const;
export default function PropertyHouseholdMove({tenantId,unitId,units,accounts,disabled,onChanged}:{tenantId:string;unitId:string;units:Choice[];accounts:Account[];disabled:boolean;onChanged:()=>void}){
 const [chosen,setChosen]=useState<string[]>([]),[view,setView]=useState<Review|null>(null),[pending,setPending]=useState<Pending|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const active=useRef<AbortController|null>(null),scope=JSON.stringify([tenantId,unitId]),latest=useRef(scope);latest.current=scope;
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setChosen([]);setView(null);setPending(null);setBusy(false);setMessage('');};clear();
  const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hide);
  return()=>{active.current?.abort();window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hide);};
 },[scope]);
 async function run(mode:'review'|'write'|'recover',input:Pin|Pending){
  if(active.current||disabled||getActiveTenantId()!==tenantId||!navigator.onLine)return;
  const c=new AbortController(),live=()=>!c.signal.aborted&&latest.current===scope&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  active.current=c;setBusy(true);setMessage('');if('command' in input)setPending(input);
  async function call(path:string,method:'POST'|'PUT',body:object){
   if(!live())throw Error();const r=await fetch('/api/modules/hoa-property-management/primary-owner-ledger/'+encodeURIComponent(unitId)+'/occupancy'+path,{method,cache:'no-store',redirect:'error',credentials:'same-origin',signal:c.signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify(body)});
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error();return r.json();
  }
  try{
   if(mode==='review'&&!('command' in input)){
    const v=await call('/household-move-preview','POST',input) as Review;
    if(v.unitId!==unitId||v.destinationUnitId!==input.destinationUnitId||v.effectiveOn!==input.effectiveOn||!Array.isArray(v.entries)||v.entries.length!==input.accountIds.length||
      !input.accountIds.every(id=>v.entries.filter(e=>e.accountId===id&&e.unitId===unitId&&e.destinationUnitId===input.destinationUnitId&&e.effectiveOn===input.effectiveOn&&accounts.some(a=>a.id===id&&a.priorId===e.sourcePriorId)&&/^[a-f0-9]{64}$/.test(e.sourceDigest)&&e.sourceName&&e.destinationName&&e.accountName).length===1))throw Error();
    if(live())setView(v);return;
   }
   if(!('command' in input))throw Error();
   const {requestId,command}=input,path='/household-moves/'+encodeURIComponent(requestId);
   let result;try{result=await call(path+(mode==='recover'?'/recover':''),mode==='recover'?'POST':'PUT',command);}catch{if(mode==='recover'||!live())throw Error();result=await call(path+'/recover','POST',command);}
   if(result.requestId!==requestId||result.unitId!==unitId||result.destinationUnitId!==command.destinationUnitId||result.effectiveOn!==command.effectiveOn||
     !Array.isArray(result.events)||result.events.length!==command.entries.length*2)throw Error();
   const events=result.events as Event[];
   if(!command.entries.every(e=>events.filter(x=>x.id===e.endId&&x.unitId===unitId&&x.kind==='end'&&x.accountId===e.accountId&&x.priorId===e.sourcePriorId&&x.effectiveOn===command.effectiveOn&&Number.isFinite(Date.parse(x.recordedAt))).length===1&&
     events.filter(x=>x.id===e.startId&&x.unitId===command.destinationUnitId&&x.kind==='start'&&x.accountId===e.accountId&&x.priorId===e.destinationPriorId&&x.effectiveOn===command.effectiveOn&&Number.isFinite(Date.parse(x.recordedAt))).length===1))throw Error();
   if(live()){setPending(null);setView(null);setChosen([]);setMessage('All exact household source ends and destination starts recorded together. No access, title or billing changed.');}
  }catch{if(live())setMessage(mode==='review'?'One or more relationships changed or cannot move. Reload the source before review.':'The original household move could not be confirmed. Check the same saved command without a new write.');}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 function preview(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(chosen.length<2||chosen.length>8||chosen.some(id=>!accounts.some(a=>a.id===id)))return;
  const f=new FormData(e.currentTarget);setView(null);void run('review',{destinationUnitId:String(f.get('destination')),effectiveOn:String(f.get('date')),accountIds:chosen});
 }
 function confirm(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(!view||pending||new FormData(e.currentTarget).get('confirmed')!=='on'||view.entries.some(v=>!accounts.some(a=>a.id===v.accountId&&a.priorId===v.sourcePriorId)))return;
  void run('write',{requestId:crypto.randomUUID(),command:{destinationUnitId:view.destinationUnitId,effectiveOn:view.effectiveOn,sourceConfirmed:true,
   entries:view.entries.map(({accountId,sourcePriorId,destinationPriorId,sourceDigest})=>({accountId,sourcePriorId,destinationPriorId,sourceDigest,endId:crypto.randomUUID(),startId:crypto.randomUUID()}))}});
 }
 if(!pending&&(!units.length||accounts.length<2))return null;
 return <details style={box}><summary>Move several recorded occupants together</summary><p>Review two to eight existing accounts moving between the same two active units on the same date. All exact source ends and destination starts record together or none do. Other unit relationships remain unchanged. No portal, title, billing or legal occupancy authority.</p>
  {!pending&&<form style={box} onSubmit={preview}>
   {accounts.map(a=><label key={a.id}><input type="checkbox" checked={chosen.includes(a.id)} disabled={busy||disabled||(!chosen.includes(a.id)&&chosen.length>=8)} onChange={event=>{setView(null);setChosen(old=>event.target.checked?[...old,a.id]:old.filter(id=>id!==a.id));}}/> {a.name} · {a.firstDate}</label>)}
   <label>Household destination<select name="destination" required disabled={busy||disabled} onChange={()=>setView(null)}><option value="">Choose unit</option>{units.map(u=><option key={u.id} value={u.id}>{u.name}</option>)}</select></label>
   <label>Shared household move date<input name="date" type="date" min="2000-01-01" max="2099-12-31" required disabled={busy||disabled} onChange={()=>setView(null)}/></label>
   <button disabled={busy||disabled||chosen.length<2} style={buttonStyles.secondary}>Review exact household move</button>
  </form>}
  {view&&!pending&&<form style={box} onSubmit={confirm}>
   {view.entries.map(e=><p key={e.accountId}>{e.accountName}: {e.sourceName} ends and {e.destinationName} starts on {e.effectiveOn}.</p>)}
   <label><input name="confirmed" type="checkbox" disabled={busy||disabled} required/> I verified each account, both units and the shared effective date against association source records.</label>
   <button style={buttonStyles.primary} disabled={busy||disabled}>Record {view.entries.length} exact paired occupancy moves</button>
  </form>}
  {pending&&<button type="button" style={buttonStyles.secondary} disabled={busy||disabled} onClick={()=>void run('recover',pending)}>Check original household move</button>}
  {message&&<p role="status">{message}</p>}{!pending&&message&&<button type="button" style={buttonStyles.secondary} disabled={busy||disabled} onClick={onChanged}>Reload household source history</button>}
 </details>;
}
