'use client';
import {useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {quoteRegisterMenuSelection} from '@operatoros/sdk/food-register-pricing';
import {foodRegisterApi as api,getActiveTenantId,type FoodRegisterMenu,type FoodRegisterOrder,type FoodRegisterOrderInput,type FoodRegisterSelection,type FoodHeldCorrectionInput} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} satisfies CSSProperties;
const field={boxSizing:'border-box',width:'100%',minHeight:44,padding:8,background:semantic.bg,color:semantic.text,border:'1px solid '+semantic.border,borderRadius:6} satisfies CSSProperties;
const panel={...cardStyle,minWidth:0,display:'grid',gap:8,padding:12,overflowWrap:'anywhere'} satisfies CSSProperties;
const usd=(v:number)=>(v/100).toLocaleString('en-US',{style:'currency',currency:'USD'});
const tipAmount=(raw:string)=>{if(!raw.trim())return 0;const m=/^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(raw.trim());return m?Number(m[1])*100+Number((m[2]??'').padEnd(2,'0')):null;};
export default function FoodTruckHeldCorrection({tenant,station,drawer,ticket,menu,disabled,onCommit}:{tenant:string;station:string;drawer:string;ticket:FoodRegisterOrder;menu:FoodRegisterMenu|null;disabled:boolean;onCommit:(input:FoodHeldCorrectionInput)=>void}){
  const [original,setOriginal]=useState<FoodRegisterOrderInput|null>(null),[draft,setDraft]=useState<FoodRegisterOrderInput|null>(null),[tip,setTip]=useState(''),[reason,setReason]=useState('');
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  const lock=useRef(false);
  const load=async()=>{if(disabled||lock.current||getActiveTenantId()!==tenant)return;lock.current=true;setBusy(true);setError('');
    try{const value=await api.heldCorrection(tenant,drawer,ticket.id);
      if(getActiveTenantId()!==tenant)return;
      if(value.state!=='ready'||value.originalId!==ticket.id||value.drawerId!==drawer||value.stationId!==station||value.version!==ticket.version||
        value.quote.totalCents!==ticket.quote.totalCents||value.input.expectedMenuId!==menu?.id){setDraft(null);setOriginal(null);throw Error('The original ticket is no longer an exact unpaid editable ticket on the current menu. Refresh it.');}
      setOriginal(value.input);setDraft(value.input);setTip(value.input.tipCents?(value.input.tipCents/100).toFixed(2):'');setReason('');
    }catch(e){setError(e instanceof Error?e.message:'Could not load the original correction basis.');}finally{lock.current=false;setBusy(false);}};
  const update=(i:number,line:FoodRegisterSelection)=>setDraft(d=>d?{...d,lines:d.lines.map((l,j)=>j===i?line:l)}:d);
  const add=()=>{const item=menu?.definition.items.find(i=>!menu.availability.some(a=>a.itemId===i.id&&a.soldOut));if(item)setDraft(d=>d&&d.lines.length<50?{...d,lines:[...d.lines,{itemId:item.id,variantId:item.variants[0].id,quantity:1,modifierIds:[]}]}:d);};
  let quote:ReturnType<typeof quoteRegisterMenuSelection>|null=null;
  const amount=tipAmount(tip);
  const corrected=draft&&amount!==null?{...draft,tipCents:amount}:null;
  if(menu&&corrected&&corrected.expectedMenuId===menu.id&&corrected.lines.length&&corrected.lines.every(l=>!menu.availability.some(a=>a.itemId===l.itemId&&a.soldOut))){
    try{quote=quoteRegisterMenuSelection(menu.definition,corrected);}catch{quote=null;}
  }
  const changed=corrected&&original&&JSON.stringify(corrected)!==JSON.stringify(original);
  const submit=(e:FormEvent<HTMLFormElement>)=>{e.preventDefault();if(disabled||!quote||!corrected||!changed||!reason.trim()||getActiveTenantId()!==tenant)return;
    onCommit({expectedVersion:ticket.version,reason:reason.trim(),expectedTotalCents:quote.totalCents,replacement:corrected});};
  return <details><summary>Correct unpaid held ticket</summary>
    <section aria-label="Correct original held ticket" style={panel}>
      <p>Only an exact unpaid ticket on its same active menu and stop can be edited. No funds move: the original is preserved as superseded only if the corrected held ticket is saved in the same transaction. Its new price must be reviewed before taking cash.</p>
      <button type="button" style={button} disabled={disabled||busy} onClick={()=>void load()}>{draft?'Reload original ticket (discard edits)':'Load original choices for correction'}</button>
      {error&&<p role="alert">{error}</p>}
      {draft&&menu&&<form aria-label="Correct held order choices" onSubmit={submit} style={{display:'grid',gap:8,minWidth:0}}>
        <label>Corrected order channel<select style={field} value={draft.channel} onChange={e=>setDraft({...draft,channel:e.target.value==='pickup'?'pickup':'walk-up'})}><option value="walk-up">Walk-up</option><option value="pickup">Pickup</option></select></label>
        <label>Corrected ticket note<input style={field} value={draft.note} maxLength={300} onChange={e=>setDraft({...draft,note:e.target.value})}/></label>
        <label>Corrected customer-requested cash tip (dollars)<input style={field} inputMode="decimal" value={tip} onChange={e=>setTip(e.target.value)}/></label>
        {draft.lines.map((l,i)=>{const item=menu.definition.items.find(it=>it.id===l.itemId);return <fieldset key={i} style={panel}><legend>Corrected line {i+1}</legend>
          <label>Item<select value={l.itemId} style={field} onChange={e=>{const found=menu.definition.items.find(it=>it.id===e.target.value);if(found)update(i,{itemId:found.id,variantId:found.variants[0].id,quantity:l.quantity,modifierIds:[]});}}>
            {menu.definition.items.map(it=><option key={it.id} value={it.id} disabled={menu.availability.some(a=>a.itemId===it.id&&a.soldOut)}>{it.name}</option>)}
          </select></label>
          {item&&<><label>Variant<select value={l.variantId} style={field} onChange={e=>update(i,{...l,variantId:e.target.value})}>{item.variants.map(v=><option key={v.id} value={v.id}>{v.name} · {usd(v.priceCents)}</option>)}</select></label>
            <label>Quantity<input type="number" style={field} min={1} max={100} value={l.quantity} onChange={e=>update(i,{...l,quantity:Number(e.target.value)})}/></label>
            {item.allergyNotes&&<p>Allergy note: {item.allergyNotes}</p>}
            {item.modifierGroups.map(g=><fieldset key={g.id} style={{minWidth:0}}><legend>{g.name} ({g.minimum}–{g.maximum})</legend>
              {g.options.map(o=><label key={o.id} style={{display:'block',minHeight:44,padding:6}}><input type="checkbox" checked={l.modifierIds.includes(o.id)} onChange={e=>{
                const other=g.maximum===1?l.modifierIds.filter(x=>!g.options.some(opt=>opt.id===x)):l.modifierIds;
                update(i,{...l,modifierIds:e.currentTarget.checked?[...other.filter(x=>x!==o.id),o.id]:l.modifierIds.filter(x=>x!==o.id)});
              }}/>{o.name} · {usd(o.cents)}</label>)}
            </fieldset>)}
          </>}
          <button type="button" style={button} disabled={draft.lines.length===1} onClick={()=>setDraft({...draft,lines:draft.lines.filter((_,j)=>j!==i)})}>Remove line {i+1}</button>
        </fieldset>;})}
        <button style={button} type="button" disabled={draft.lines.length>=50} onClick={add}>Add another item</button>
        {quote?<p role="status">Original {usd(ticket.quote.totalCents)} · Corrected {usd(quote.totalCents)} · Tax {usd(quote.taxCents)} · Tip {usd(quote.tipCents)}</p>:<p role="alert">Review all required item options, quantity and tip. A valid corrected price is required.</p>}
        <label>Why is this held ticket being corrected?<input style={field} value={reason} maxLength={150} required onChange={e=>setReason(e.target.value)}/></label>
        <label><input type="checkbox" required/> I reviewed the corrected total and confirm that no cash or other payment has been received.</label>
        <button style={button} disabled={disabled||busy||!quote||!changed||!reason.trim()}>Replace unpaid held ticket</button>
      </form>}
    </section>
  </details>;
}
