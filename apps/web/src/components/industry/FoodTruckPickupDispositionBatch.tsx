'use client';
import {useEffect,useRef,useState} from 'react';
import {foodRegisterApi as api,getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import type {FoodPickupStaffQueue,FoodPickupBatchInput} from '@/lib/food-pickup-staff-queue';
import {pickupCodePattern,verifyPickupDisposition} from './food-pickup-handoff';
type Action='collected'|'dismissed';
type Marker={id:string;station:string;input:FoodPickupBatchInput};
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
export default function FoodTruckPickupDispositionBatch({tenant,station,queue,canUse,onBlocked,onRecorded}:{tenant:string;station:string;queue:FoodPickupStaffQueue|null;canUse:boolean;onBlocked:(v:boolean)=>void;onRecorded:()=>void}){
  const storage='food-pickup-disposition-batch-v1:'+tenant;
  const [selection,setSelection]=useState<Record<string,Action>>({}),[review,setReview]=useState<Marker|null>(null),[checked,setChecked]=useState<Record<string,boolean>>({}),
    [pending,setPending]=useState<Marker|null>(null),[blocked,setBlocked]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
  const lock=useRef(false);
  useEffect(()=>{try{const raw=sessionStorage.getItem(storage);if(raw){const m=JSON.parse(raw) as Marker;
    if(!/^[a-f0-9-]{36}$/i.test(m.id)||!m.station||!m.input||!m.input.expectedActorId||!Array.isArray(m.input.entries)||m.input.entries.length<2||m.input.entries.length>12||
      m.input.entries.some(e=>!pickupCodePattern.test(e.code)||!['collected','dismissed'].includes(e.action)||!e.physicallyChecked))throw Error('Invalid marker');setPending(m);}}
    catch{setBlocked(true);}},[storage]);
  const blocking=blocked||busy||!!pending||!!review||Object.keys(selection).length>0;
  useEffect(()=>{onBlocked(blocking);return()=>onBlocked(false);},[blocking,onBlocked]);
  const current=()=>canUse&&navigator.onLine&&!document.hidden&&getActiveTenantId()===tenant;
  const originalStation=!!pending&&pending.station!==station;
  function clear(){setSelection({});setReview(null);setChecked({});}
  async function preview(){
    if(lock.current||!current()||blocked||pending||!queue)return;
    const chosen=Object.entries(selection);if(chosen.length<2||chosen.length>12)return;
    if(chosen.some(([code,action])=>!queue.entries.some(e=>e.code===code&&(action==='collected'?e.canCollect:e.canDismiss&&!e.canCollect&&e.state!=='preparing')))){setMessage('The queue changed. Refresh and select current codes.');return;}
    lock.current=true;setBusy(true);setMessage('');
    try{
      const entries=chosen.map(([code,action])=>({code,action,commandId:crypto.randomUUID(),physicallyChecked:true as const}));
      const facts=await Promise.all(entries.map(e=>api.pickupDisposition(tenant,station,e.code,{action:e.action,commandId:e.commandId})));
      const actor=facts[0]?.actorId;
      if(!current()||!actor||facts.some((fact,i)=>!verifyPickupDisposition(fact,{tenant,station,code:entries[i].code,command:{action:entries[i].action,commandId:entries[i].commandId,expectedActorId:actor}})||fact.state!=='not_recorded'||!fact.retryAllowed))throw Error('Incomplete current disposition');
      setReview({id:crypto.randomUUID(),station,input:{expectedActorId:actor,entries}});setChecked({});
    }catch{setMessage('Could not verify every selected code. Do not hand off based on this review.');clear();}finally{lock.current=false;setBusy(false);}
  }
  async function record(){
    if(lock.current||!current()||blocked||originalStation)return;
    const m=pending??review;if(!m||!pending&&!m.input.entries.every(e=>checked[e.code]))return;
    try{sessionStorage.setItem(storage,JSON.stringify(m));setPending(m);}catch{setBlocked(true);return;}
    lock.current=true;setBusy(true);setMessage('');
    try{
      const r=await api.endPickupBatch(tenant,station,m.id,m.input);
      if(!current()||r.id!==m.id||r.stationId!==station||r.actorId!==m.input.expectedActorId||r.entries.length!==m.input.entries.length||r.dispositions.length!==m.input.entries.length||
        !m.input.entries.every(e=>r.entries.some(x=>x.code===e.code&&x.action===e.action&&x.commandId===e.commandId&&x.physicallyChecked)&&r.dispositions.some(x=>x.code===e.code&&x.action===e.action)))throw Error('Wrong receipt');
      sessionStorage.removeItem(storage);setPending(null);clear();setMessage('Original batch verified: '+r.dispositions.length+' pickup dispositions.');onRecorded();
    }catch(e){
      const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';
      if(code==='REGISTER_PICKUP_NOT_READY'){
        try{sessionStorage.removeItem(storage);setPending(null);clear();}catch{setBlocked(true);}
        setMessage('No batch records were saved. Do not repeat a physical handoff; a manager must reconcile the actual dispositions individually.');onRecorded();
      }else setMessage('Original pickup batch is unconfirmed. Do not repeat physical handoff; retry only the saved reference.');
    }finally{lock.current=false;setBusy(false);}
  }
  return <details><summary>Batch pickup dispositions</summary><section aria-label="Batch pickup dispositions" style={{...cardStyle,minWidth:0,display:'grid',gap:8,overflowWrap:'anywhere'}}>
    <p>Review 2–12 current codes. Follow normal physical customer-code checks for each handoff; removals are explicitly not handoffs. The records commit together or none do.</p>
    {blocked&&<p role="alert">Saved batch storage is unavailable. Do not repeat an uncertain pickup disposition.</p>}{message&&<p role="status">{message}</p>}
    {originalStation&&<p role="alert">Return to the original pickup station before recording another disposition.</p>}
    {pending?<button type="button" style={button} disabled={busy||!canUse||blocked||originalStation} onClick={()=>void record()}>Retry original pickup disposition batch</button>:
      review?<>{review.input.entries.map(e=><label key={e.code}><input type="checkbox" checked={!!checked[e.code]} disabled={busy||!canUse||blocked}
        onChange={v=>{const value=v.target.checked;setChecked(p=>({...p,[e.code]:value}));}}/> {e.code}: {e.action==='collected'?'Physically verified customer code and completed handoff':'Verified removal without handoff'}</label>)}
        <button type="button" style={button} disabled={busy||!canUse||blocked||!review.input.entries.every(e=>checked[e.code])} onClick={()=>void record()}>Record verified pickup disposition batch</button>
        <button type="button" style={button} disabled={busy} onClick={clear}>Cancel batch review</button></>:
      <>{queue?.entries.filter(e=>e.canCollect||e.canDismiss&&!e.canCollect&&e.state!=='preparing').map(e=><label key={e.code}>
        <input type="checkbox" checked={!!selection[e.code]} disabled={busy||!canUse||blocked||(!selection[e.code]&&Object.keys(selection).length>=12)}
          onChange={v=>{const value=v.target.checked;setSelection(p=>{const next={...p};if(value)next[e.code]=e.canCollect?'collected':'dismissed';else delete next[e.code];return next;});}}/>
        Select {e.code} for batch {e.canCollect?'handoff':'removal'}</label>)}
        {Object.keys(selection).length>0&&<><button type="button" style={button} disabled={busy||!canUse||blocked||!queue||Object.keys(selection).length<2} onClick={()=>void preview()}>Review selected pickup dispositions</button>
          <button type="button" style={button} disabled={busy} onClick={clear}>Clear disposition batch selection</button></>}</>}
  </section></details>;
}
