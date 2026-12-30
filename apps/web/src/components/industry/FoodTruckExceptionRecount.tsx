'use client';

import {useEffect,useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {foodRegisterApi as api,type FoodExceptionRecountPlan,type FoodExceptionRecountInput,
  type FoodExceptionRecountRecorded} from '@/lib/auth';
import FoodTruckExceptionFollowup from './FoodTruckExceptionFollowup';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';

const panel={...cardStyle,minWidth:0,display:'grid',gap:10,padding:'clamp(10px,3vw,18px)',overflowWrap:'anywhere'} satisfies CSSProperties;
const field={boxSizing:'border-box',width:'100%',minHeight:44,padding:8,borderRadius:6,border:'1px solid '+semantic.border,
  background:semantic.bg,color:semantic.text} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} satisfies CSSProperties;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const whole=(value:unknown)=>typeof value==='number'&&Number.isInteger(value)&&value>=0&&value<=999_999_999;
const number=(text:string)=>/^\d{1,9}$/.test(text)?Number(text):null;
const code=(e:unknown)=>e&&typeof e==='object'&&'code' in e&&typeof e.code==='string'?e.code:'';
type Pending={commandId:string;input:FoodExceptionRecountInput};

function exactPlan(value:FoodExceptionRecountPlan,receipt:string){
  if(value.receiptId!==receipt||!Array.isArray(value.ingredients))return false;
  if(value.state==='unavailable')return value.ingredients.length===0;
  if(value.state!=='countable'||!['uncounted_stock','insufficient_stock'].includes(value.usageStatus)||!value.ingredients.length||
    value.ingredients.length>12||new Set(value.ingredients.map(row=>row.ingredientId)).size!==value.ingredients.length)return false;
  return value.ingredients.every(row=>uuid.test(row.ingredientId)&&typeof row.name==='string'&&row.name.trim()&&row.name.length<=80
    &&['g','mL','each'].includes(row.unit)&&whole(row.requiredQuantity)&&row.requiredQuantity>0&&(row.onHand===null||whole(row.onHand))
    &&Number.isInteger(row.revision)&&row.revision>=0&&row.revision<2_147_483_647);
}

function exactReceipt(value:FoodExceptionRecountRecorded,receipt:string,pending:Pending){
  if(value.state!=='recorded'||value.receiptId!==receipt||value.commandId!==pending.commandId||!Array.isArray(value.counts)||
    value.counts.length!==pending.input.counts.length||new Set(value.counts.map(row=>row.movementId)).size!==value.counts.length)return false;
  return pending.input.counts.every(expected=>{
    const matching=value.counts.filter(row=>row.ingredientId===expected.ingredientId);
    return matching.length===1&&matching[0].revision===expected.revision+1&&matching[0].unit===expected.unit
      &&matching[0].quantity===expected.quantity&&uuid.test(matching[0].movementId);
  });
}

export default function FoodTruckExceptionRecount({tenant,station,receipt,onClose,onRecorded}:{
  tenant:string;station:string;receipt:string;onClose:()=>void;onRecorded:()=>void;
}){
  const [plan,setPlan]=useState<FoodExceptionRecountPlan|null>(null),[epoch,setEpoch]=useState(0);
  const [values,setValues]=useState<Record<string,string>>({}),[confirmed,setConfirmed]=useState(false);
  const [pending,setPending]=useState<Pending|null>(null),[result,setResult]=useState<FoodExceptionRecountRecorded|null>(null);
  const [retry,setRetry]=useState(false),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [followupRecorded,setFollowupRecorded]=useState(false);
  const lock=useRef(false);
  useEffect(()=>{
    const abort=new AbortController();
    setLoading(true);setError('');setPlan(null);setValues({});setConfirmed(false);
    void api.stockExceptionRecount(tenant,station,receipt,abort.signal).then(view=>{
      if(abort.signal.aborted)return;
      if(!exactPlan(view,receipt))throw new Error('Mismatched recount plan');
      setPlan(view);
    }).catch(()=>{if(!abort.signal.aborted)setError('Could not verify this exact paid receipt and ingredient map. Refresh before counting.');})
      .finally(()=>{if(!abort.signal.aborted)setLoading(false);});
    return ()=>abort.abort();
  },[tenant,station,receipt,epoch]);
  const eligible=plan?.state==='countable'&&plan.ingredients.every(row=>number(values[row.ingredientId]??'')!==null);
  const finish=(view:FoodExceptionRecountRecorded,original:Pending)=>{
    if(!exactReceipt(view,receipt,original))throw new Error('Mismatched measured recount response');
    setResult(view);setPending(null);setRetry(false);setError('');
    onRecorded();
  };
  async function run(work:()=>Promise<void>){
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');
    try{await work();}finally{lock.current=false;setBusy(false);}
  }
  async function submit(original:Pending){
    setPending(original);setRetry(false);
    try{finish(await api.saveStockExceptionRecount(tenant,station,receipt,original.commandId,original.input),original);}
    catch(e){
      if(['REGISTER_STOCK_CHANGED','REGISTER_RECOUNT_UNAVAILABLE','REGISTER_INVALID_STOCK'].includes(code(e))){
        // These typed refusals commit no count. Re-measure against the exact
        // fresh ingredient revision rather than repeating the old quantities.
        setPending(null);setPlan(null);setValues({});setConfirmed(false);
        setError('The ingredient basis changed or is no longer eligible. Refresh and physically measure every ingredient again.');
      }else setError('Count outcome is unconfirmed. Check the original recount before trying again.');
    }
  }
  function save(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(!plan||!eligible||!confirmed||pending||busy||result)return;
    const input:FoodExceptionRecountInput={confirmed:true,counts:plan.ingredients.map(row=>({ingredientId:row.ingredientId,
      unit:row.unit,revision:row.revision,quantity:number(values[row.ingredientId])!}))};
    void run(()=>submit({commandId:crypto.randomUUID(),input}));
  }
  function check(){
    if(!pending)return;const original=pending;
    void run(async()=>{
      setRetry(false);
      try{
        const receiptResult=await api.stockExceptionRecountReceipt(tenant,station,receipt,original.commandId);
        if(receiptResult.state==='recorded')finish(receiptResult,original);
        else if(receiptResult.state==='not_recorded'&&receiptResult.receiptId===receipt&&receiptResult.commandId===original.commandId)setRetry(true);
        else throw new Error('Different recount reference');
      }catch{setError('Count outcome is unconfirmed. The original recount could not be verified; do not submit another measurement.');}
    });
  }
  return <section aria-label="Paid stock exception recount" style={panel}>
    <h4 style={{margin:0}}>Paid stock exception recount</h4>
    <p>Original paid receipt and exception remain unchanged. Measure the actual stock now: the frozen recipe requirement is context only, not an amount to subtract.</p>
    {loading&&<p role="status">Checking the exact paid receipt and frozen ingredient map…</p>}
    {error&&<p role="alert">{error}</p>}
    {!loading&&!pending&&!result&&(!plan||plan.state==='unavailable')&&<div>
      {plan&&<p>No complete exact recipe map for this receipt can be counted here. Use independently measured stock counts if necessary.</p>}
      <button type="button" style={button} disabled={busy} onClick={()=>setEpoch(value=>value+1)}>Refresh exact recount</button>
    </div>}
    {plan?.state==='countable'&&!pending&&!result&&!followupRecorded&&<form style={{display:'grid',gap:10}} onSubmit={save}>
      {plan.ingredients.map(row=><div style={panel} key={row.ingredientId}>
        <strong>{row.name}</strong>
        <p style={{margin:0}}>Frozen recipe required {row.requiredQuantity} {row.unit}. Recorded on hand: {row.onHand===null?'not counted':row.onHand+' '+row.unit}.</p>
        <label>Measured {row.name} ({row.unit})<input style={field} inputMode="numeric" required maxLength={9} disabled={busy}
          value={values[row.ingredientId]??''} onChange={e=>{const measured=e.currentTarget.value;setValues(value=>({...value,[row.ingredientId]:measured}));}}/></label>
      </div>)}
      <label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.currentTarget.checked)}/> I physically counted all listed ingredients now</label>
      <button style={button} disabled={!eligible||!confirmed||busy}>Record measured ingredient counts</button>
    </form>}
    {pending&&<div style={{display:'grid',gap:8}}>
      <p role="status">{retry?'No record of this exact recount. Recheck the physical measurements before an explicit retry.':'Keep the original recount reference.'}</p>
      <button type="button" style={button} disabled={busy} onClick={check}>Check original recount</button>
      {retry&&<>
        <button type="button" style={button} disabled={busy} onClick={()=>void run(()=>submit(pending))}>Retry original measured recount</button>
        <button type="button" style={button} disabled={busy} onClick={()=>{setPending(null);setRetry(false);setEpoch(value=>value+1);}}>Discard unrecorded draft and measure again</button>
      </>}
    </div>}
    {result&&<>
      <p role="status">Original measured recount recorded. No sale deduction or payment was changed.</p>
      <p>These are the original measured count movements; subsequent stock activity may have changed balances.</p>
      <ul>{result.counts.map(row=><li key={row.movementId}>{plan?.ingredients.find(ingredient=>ingredient.ingredientId===row.ingredientId)?.name??'Ingredient'}: {row.quantity} {row.unit} counted</li>)}</ul>
    </>}
    {!pending&&<FoodTruckExceptionFollowup tenant={tenant} station={station} receipt={receipt} recountCommand={result?.commandId} onRecorded={()=>setFollowupRecorded(true)}/>}
    <button type="button" style={button} disabled={busy||!!pending} onClick={onClose}>Close recount</button>
  </section>;
}
