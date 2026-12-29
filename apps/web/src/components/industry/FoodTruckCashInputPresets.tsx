'use client';
import {useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodCashInputPresetReview,type FoodCashInputPresetInput} from '@/lib/auth';
import {defaultQuickCashPresets,validCashPresets} from './food-quick-cash-tender';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';

const panel={...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
const field={boxSizing:'border-box',width:'100%',minHeight:44,padding:8,background:semantic.bg,color:semantic.text,border:'1px solid '+semantic.border,borderRadius:6} satisfies CSSProperties;
const dollars=(n:number)=>(n/100).toFixed(2);
const cents=(raw:string)=>{const m=/^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(raw.trim());return m?Number(m[1])*100+Number((m[2]??'').padEnd(2,'0')):NaN;};
type Pending={id:string;input:FoodCashInputPresetInput};
export default function FoodTruckCashInputPresets({tenant,station}:{tenant:string;station:string}){
 const [review,setReview]=useState<FoodCashInputPresetReview|null>(null),[amounts,setAmounts]=useState<string[]>([]),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<Pending|null>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const lock=useRef(false),current=()=>getActiveTenantId()===tenant&&navigator.onLine;
 const parsed=amounts.map(cents),valid=validCashPresets(parsed);
 const change=(next:string[])=>{setAmounts(next);setConfirmed(false);};
 async function load(){if(lock.current||pending||!current())return;lock.current=true;setBusy(true);setReview(null);setNotice('');
  try{const r=await api.cashInputPresets(tenant,station);if(!current()||r.stationId!==station||!r.canManage||!r.currentActorId||!Number.isSafeInteger(r.revision)||r.revision<0||!validCashPresets(r.amounts))throw Error();
   setReview(r);change(r.amounts.map(dollars));}
  catch{setNotice('Could not verify current station cash shortcuts. Review again.');}finally{lock.current=false;setBusy(false);}}
 async function save(m:Pending){if(lock.current||!current())return;lock.current=true;setBusy(true);setNotice('');
  try{const r=await api.saveCashInputPresets(tenant,station,m.id,m.input);
   if(!current()||r.stationId!==station||r.actorId!==m.input.expectedActorId||r.commandId!==m.id||r.revision!==m.input.expectedRevision+1||
     r.input.expectedActorId!==m.input.expectedActorId||r.input.expectedRevision!==m.input.expectedRevision||r.input.reviewed!==true||JSON.stringify(r.input.amounts)!==JSON.stringify(m.input.amounts)||!Number.isFinite(Date.parse(r.recordedAt)))throw Error();
   setReview(null);setPending(null);setConfirmed(false);setNotice('Station cash input shortcuts saved. The exact-cash button and current tender rules remain unchanged.');
  }catch(error){const c=error&&typeof error==='object'&&'code' in error?String(error.code):'';
   if(['REGISTER_STATION_CONFLICT','REGISTER_STATION_NOT_FOUND','REGISTER_INVALID_STATION_COMMAND'].includes(c)){setReview(null);setPending(null);setConfirmed(false);setNotice('The station shortcut revision or access changed. Review the current configuration.');}
   else setNotice('The original shortcut revision is unconfirmed. Retry the same reference only.');
  }finally{lock.current=false;setBusy(false);}}
 function submit(e:FormEvent){e.preventDefault();if(!review||!valid||!confirmed||busy||pending||JSON.stringify(parsed)===JSON.stringify(review.amounts))return;
  const m:Pending={id:crypto.randomUUID(),input:{expectedActorId:review.currentActorId,expectedRevision:review.revision,amounts:parsed,reviewed:true}};setPending(m);void save(m);}
 return <details><summary>Program cash received shortcut buttons</summary><section aria-label="Program station cash input shortcuts" style={panel}>
  <p>Choose common cash amounts physically received at this truck, in the desired button order. These amounts only fill Cash received; the cashier must still verify the notes or coins and explicitly record the native tender. Exact-cash and full-only discount rules cannot be removed.</p>
  {notice&&<p role="status">{notice}</p>}
  {pending?<button type="button" style={button} disabled={busy} onClick={()=>void save(pending)}>Retry original cash shortcut revision</button>:<>
    <button type="button" style={button} disabled={busy} onClick={()=>void load()}>Load current cash shortcuts</button>
    {review&&<form aria-label="Review station tender shortcuts" style={{display:'grid',gap:8}} onSubmit={submit}>
      <p>Current revision {review.revision} · {review.configured?'Station configured':'Standard defaults'}</p>
      {amounts.map((v,i)=><div key={i} style={{display:'grid',gridTemplateColumns:'minmax(0,1fr) auto',gap:6,alignItems:'end'}}><label>Shortcut {i+1} amount (dollars)<input style={field} value={v} inputMode="decimal" disabled={busy} onChange={e=>change(amounts.map((x,j)=>i===j?e.target.value:x))}/></label><button type="button" style={button} disabled={busy||amounts.length===1} onClick={()=>change(amounts.filter((_,j)=>i!==j))}>Remove {i+1}</button></div>)}
      <button type="button" style={button} disabled={busy||amounts.length>=8} onClick={()=>change([...amounts,''])}>Add cash shortcut</button>
      <button type="button" style={button} disabled={busy} onClick={()=>change(defaultQuickCashPresets.map(dollars))}>Use standard shortcut draft</button>
      {!valid&&<p role="alert">Use 1–8 distinct positive dollar amounts with at most two decimal places.</p>}
      {valid&&<div aria-label="Cash button preview" style={{display:'flex',flexWrap:'wrap',gap:6}}>{parsed.map(c=><span key={c} style={{...button,display:'inline-flex',alignItems:'center',padding:8}}>{'$'+dollars(c)}</span>)}</div>}
      <label><input type="checkbox" disabled={busy} checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed the exact amounts and button order for this station.</label>
      <button type="submit" style={{...buttonStyles.primary,minHeight:44}} disabled={busy||!confirmed||!valid||JSON.stringify(parsed)===JSON.stringify(review.amounts)}>Save reviewed cash shortcuts</button>
    </form>}
  </>}
 </section></details>;
}
