'use client';

import {useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {foodRegisterApi as api,type FoodCateringWitnessInput,type FoodCateringWitnessReceipt,type FoodCateringWitnessState} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';

const panel={...cardStyle,display:'grid',gap:10,minWidth:0,padding:'clamp(10px,3vw,16px)',overflowWrap:'anywhere'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} satisfies CSSProperties;
const field={display:'block',width:'100%',minWidth:0,minHeight:44,boxSizing:'border-box',padding:8,borderRadius:5,
  border:'1px solid '+semantic.border,background:semantic.bg,color:semantic.text} satisfies CSSProperties;
const money=(cents:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(cents/100);
type Pending={key:string;input:FoodCateringWitnessInput};
type Props={tenant:string;inquiry:string;quote:string;subtotal:number;approvedAt:string};

export default function FoodTruckCateringWitnessedAcceptance({tenant,inquiry,quote,subtotal,approvedAt}:Props){
  const [state,setState]=useState<FoodCateringWitnessState|null>(null);
  const [pending,setPending]=useState<Pending|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const lock=useRef(false);
  const run=async(task:()=>Promise<void>)=>{
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');
    try{await task();}catch(e){setError(e instanceof Error?e.message:'Could not confirm the witnessed acceptance.');}
    finally{lock.current=false;setBusy(false);}
  };
  const assertReceipt=(receipt:FoodCateringWitnessReceipt,action:Pending)=>{
    if(receipt.quoteId!==quote||receipt.commandId!==action.key||receipt.quoteSubtotalCents!==subtotal||
      receipt.quoteApprovedAt!==approvedAt||receipt.reference!==action.input.reference||receipt.method!==action.input.method||
      receipt.witnessedOnly!==true||receipt.witnessActorId!==action.input.expectedActorId)throw new Error('Receipt differs from the original action. Check the saved receipt before continuing.');
  };
  const checkedRead=async()=>{
    const value=await api.cateringWitnessedAcceptance(tenant,inquiry,quote);
    if(value.quoteId!==quote||value.quoteSubtotalCents!==subtotal||value.quoteApprovedAt!==approvedAt||
      !value.currentWitnessActorId||value.recordedReceivedCents!==null||value.actualOutstandingCents!==null||
      (value.state==='witnessed')!==!!value.receipt||
      (value.receipt&&(value.receipt.quoteId!==quote||value.receipt.quoteSubtotalCents!==subtotal||
        value.receipt.quoteApprovedAt!==approvedAt||value.receipt.witnessedOnly!==true)))
      throw new Error('The approved quote or receipt could not be confirmed. Reopen the exact inquiry.');
    return value;
  };
  const reload=()=>void run(async()=>{
    setState(null);
    const value=await checkedRead();
    if(pending&&value.receipt)assertReceipt(value.receipt,pending);
    setState(value);
    if(value.receipt)setPending(null);
  });
  const persist=async(action:Pending)=>{
    setPending(action);
    const receipt=await api.recordCateringWitnessedAcceptance(tenant,inquiry,quote,action.key,action.input);
    assertReceipt(receipt,action);
    const value=await checkedRead();
    if(!value.receipt)throw new Error('Save was not confirmed on readback. Check the saved receipt.');
    assertReceipt(value.receipt,action);
    setState(value);setPending(null);
  };
  function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(busy||pending||state?.state!=='awaiting_witness')return;
    const f=new FormData(event.currentTarget),reference=String(f.get('reference')??'').trim().toUpperCase(),method=f.get('method');
    if(!/^[A-Z0-9][A-Z0-9-]{5,39}$/.test(reference)||!(method==='in_person'||method==='phone')||f.get('attested')!=='on'){
      setError('Use an opaque reference, select how you personally witnessed acceptance, and confirm the exact quote.');return;
    }
    const action:Pending={key:crypto.randomUUID(),input:{reference,method,witnessedExactQuote:true as const,
      expectedApprovedAt:approvedAt,expectedSubtotalCents:subtotal,expectedActorId:state.currentWitnessActorId}};
    void run(()=>persist(action));
  }
  return <section aria-label="Witnessed customer acceptance" style={panel}>
    <h4>Witnessed customer acceptance</h4>
    <p>Record only acceptance you personally witnessed for this exact frozen quote. Refer to the items, service time and subtotal above; use an opaque external evidence reference, not a customer name, phone number or email. Not a customer signature, deposit receipt, or invoice.</p>
    <button type="button" style={button} disabled={busy} onClick={reload}>{pending?'Check saved acceptance receipt':state?'Refresh acceptance receipt':'Load acceptance receipt'}</button>
    {error&&<p role="alert">{error}</p>}
    {pending&&<div style={panel}><p role="status">Original result is not confirmed. Check the saved receipt before repeating the same action. To resolve a different saved receipt, reopen this inquiry; it cannot be overwritten.</p>
      <button type="button" style={button} disabled={busy} onClick={()=>void run(()=>persist(pending))}>Retry original witnessed acceptance</button></div>}
    {state?.state==='service_passed'&&<p>Service has passed. No new witnessed acceptance can be recorded.</p>}
    {state?.receipt&&<div style={panel} role="status">
      <strong>Manager-witnessed acceptance recorded</strong>
      <p>External evidence reference: {state.receipt.reference}</p>
      <p>Witnessed {state.receipt.method==='in_person'?'in person':'by phone'} · Recorded {state.receipt.recordedAt}</p>
      <p>Witness account: {state.receipt.witnessActorId??'Former account unavailable'} · Quote subtotal {money(state.receipt.quoteSubtotalCents)} before tax or fees</p>
      <p>Acceptance evidence is immutable; it does not prove current booking status or later changes. Next: verify deposit and invoice terms separately. Deposit received and actual balance remain unverified.</p>
    </div>}
    {state?.state==='awaiting_witness'&&!pending&&<form onSubmit={submit} style={panel} aria-label="Record witnessed acceptance">
      <p>Reviewed frozen quote subtotal: {money(subtotal)} before tax or fees. Any different terms require a separate review.</p>
      <label>External acceptance reference<input name="reference" style={field} minLength={6} maxLength={40} required disabled={busy} /></label>
      <label>How acceptance was witnessed<select name="method" style={field} required defaultValue="" disabled={busy}>
        <option value="" disabled>Choose witness method</option><option value="in_person">In person</option><option value="phone">By phone</option>
      </select></label>
      <label><input type="checkbox" name="attested" required disabled={busy}/> I personally witnessed the customer accept the exact frozen items, quantities, service time and subtotal. I am not recording a payment or customer signature.</label>
      <button style={button} disabled={busy}>Record witnessed acceptance</button>
    </form>}
  </section>;
}
