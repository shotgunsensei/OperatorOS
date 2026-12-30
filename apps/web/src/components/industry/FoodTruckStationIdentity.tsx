'use client';
import {useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodRegisterStationLabelReview,type FoodRegisterStationLabelInput} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';

const panel={...cardStyle,display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
const field={boxSizing:'border-box',width:'100%',minHeight:44,padding:8,background:semantic.bg,color:semantic.text,border:'1px solid '+semantic.border,borderRadius:6} satisfies CSSProperties;
type Pending={commandId:string;input:FoodRegisterStationLabelInput};
export default function FoodTruckStationIdentity({tenant,station,updated}:{tenant:string;station:string;updated:()=>void}){
 const [review,setReview]=useState<FoodRegisterStationLabelReview|null>(null),[label,setLabel]=useState(''),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[pending,setPending]=useState<Pending|null>(null),[notice,setNotice]=useState('');
 const lock=useRef(false),current=()=>getActiveTenantId()===tenant&&navigator.onLine;
 async function load(){if(lock.current||pending||!current())return;lock.current=true;setBusy(true);setNotice('');setReview(null);setConfirmed(false);
  try{const r=await api.stationLabelReview(tenant,station);if(!current()||r.stationId!==station||!r.actorId||!r.label||!Number.isSafeInteger(r.revision)||r.revision<0)throw Error();setReview(r);setLabel(r.label);}
  catch{setNotice('Could not verify this station identity. Recheck the exact station before editing.');}finally{lock.current=false;setBusy(false);}}
 async function save(m:Pending){if(lock.current||!current())return;lock.current=true;setBusy(true);setNotice('');
  try{const r=await api.renameStationLabel(tenant,station,m.commandId,m.input);
   if(!current()||r.stationId!==station||r.commandId!==m.commandId||r.actorId!==m.input.expectedActorId||r.revision!==m.input.expectedRevision+1||
     r.input.expectedActorId!==m.input.expectedActorId||r.input.expectedLabel!==m.input.expectedLabel||r.input.expectedRevision!==m.input.expectedRevision||r.input.label!==m.input.label||r.input.reviewed!==true||!Number.isFinite(Date.parse(r.recordedAt)))throw Error();
   setReview(null);setPending(null);setConfirmed(false);setNotice('Station label corrected from '+m.input.expectedLabel+' to '+m.input.label+'. Existing identity, cashier, menu and stock remain unchanged.');updated();
  }catch(error){const c=error&&typeof error==='object'&&'code' in error?String(error.code):'';
   if(['REGISTER_STATION_CONFLICT','REGISTER_STATION_LABEL_HISTORY','REGISTER_STATION_NOT_FOUND'].includes(c)){
    setPending(null);setReview(null);setConfirmed(false);setNotice('No matching label correction was confirmed. Recheck the current station before another decision.');
   }else setNotice('The original correction could not be confirmed. Retry this exact reference only.');
  }finally{lock.current=false;setBusy(false);}}
 function submit(e:FormEvent){e.preventDefault();if(!review?.canRename||!confirmed||busy||pending||!label.trim()||label.trim()===review.label||label.trim().length>100)return;
  const m:Pending={commandId:crypto.randomUUID(),input:{expectedActorId:review.actorId,expectedLabel:review.label,expectedRevision:review.revision,label:label.trim(),reviewed:true}};
  setPending(m);void save(m);}
 return <details><summary>Correct a new station label</summary><section aria-label="Review and correct station label" style={panel}>
  <p>Correct a station name before its first drawer is opened. Existing station identity, menu, inventory and assignments remain intact. Once it has any drawer history, the label stays fixed for accurate reporting.</p>
  {notice&&<p role="status">{notice}</p>}
  {pending?<button type="button" style={button} disabled={busy} onClick={()=>void save(pending)}>Retry original station label correction</button>:<>
   <button type="button" style={button} disabled={busy} onClick={()=>void load()}>Review current station label</button>
   {review&&<><strong>Current label: {review.label}</strong>{!review.canRename?<p>This station has drawer history and cannot be renamed here.</p>:
    <form aria-label="Correct pre-service station label" style={{display:'grid',gap:8}} onSubmit={submit}>
      <label>Corrected station name<input style={field} maxLength={100} required value={label} disabled={busy} onChange={e=>{setLabel(e.target.value);setConfirmed(false);}}/></label>
      <label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed this exact station and its corrected label before service.</label>
      <button type="submit" style={{...buttonStyles.primary,minHeight:44}} disabled={busy||!confirmed||!label.trim()||label.trim()===review.label}>Record reviewed station label correction</button>
    </form>}</>}
  </>}
 </section></details>;
}
