'use client';

import {useRef,useState,type CSSProperties} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodCateringLine,type FoodRegisterMenu,type FoodRegisterStation} from '@/lib/auth';
import {quoteRegisterMenuSelection,registerMenuDefinition} from '@operatoros/sdk/food-register-pricing';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
const panel={...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
const field={minHeight:44,width:'100%',boxSizing:'border-box',background:semantic.bg,color:semantic.text,border:'1px solid '+semantic.border,borderRadius:6,padding:8} satisfies CSSProperties;
const label={display:'grid',gap:4,minWidth:0} satisfies CSSProperties;
const money=(cents:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(cents/100);
export default function FoodTruckCateringMenuDraft({tenant,headcount,disabled,addLines}:{tenant:string;headcount:number;disabled:boolean;addLines:(lines:FoodCateringLine[])=>boolean}){
  const [shown,setShown]=useState(false),[stations,setStations]=useState<FoodRegisterStation[]>([]),[station,setStation]=useState(''),[menu,setMenu]=useState<FoodRegisterMenu|null>(null),[pick,setPick]=useState('');
  const [modifiers,setModifiers]=useState<string[]>([]),[quantity,setQuantity]=useState(''),[lane,setLane]=useState<FoodCateringLine['lane']>('pack'),[reviewed,setReviewed]=useState(false),[staged,setStaged]=useState<FoodCateringLine[]>([]),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  const lock=useRef(false),current=()=>getActiveTenantId()===tenant&&navigator.onLine;
  const selected=menu?.definition.items.flatMap(i=>i.variants.map(v=>({item:i,variant:v,key:JSON.stringify([i.id,v.id])}))).find(x=>x.key===pick);
  const units=/^\d{1,4}$/.test(quantity)?Number(quantity):0;
  let line:FoodCateringLine|null=null,referenceError='';
  if(selected&&menu){
    try{
      const definition=registerMenuDefinition.parse(menu.definition);
      const exact=quoteRegisterMenuSelection(definition,{tipCents:0,lines:[{itemId:selected.item.id,variantId:selected.variant.id,modifierIds:modifiers,quantity:1}]}).lines[0];
      const name=[exact.name,exact.variantName,...exact.modifiers.map(m=>{const group=selected.item.modifierGroups.find(g=>g.options.some(o=>o.id===m.id));if(!group)throw Error('Unmatched modifier.');return group.name+': '+m.name;})].join(' / ');
      if(name.length>60||/[\x00-\x1f\x7f@]/.test(name)||exact.unitCents>999999)referenceError='This configured description or unit price is outside the catering line limit. Enter a reviewed custom quote line instead; no choices will be silently truncated.';
      else if(units>=1&&units<=5000)line={item:name,quantity:units,lane,unitCents:exact.unitCents};
    }catch{referenceError='Select the required choices before using this configuration.';}
  }
  async function run(fn:()=>Promise<void>){if(lock.current||disabled||!current())return;lock.current=true;setBusy(true);setNotice('');try{await fn();}catch{setNotice('Could not verify the current station menu. No catering line was copied.');}finally{lock.current=false;setBusy(false);}}
  function clearPick(){setPick('');setModifiers([]);setQuantity('');setReviewed(false);}
  async function loadStations(){const all:FoodRegisterStation[]=[],seen=new Set<string>();let next:string|undefined;do{const r=await api.stations(tenant,next);all.push(...r.stations);next=r.nextCursor??undefined;if(next&&seen.has(next))throw Error();if(next)seen.add(next);}while(next);if(!current())throw Error();setStations(all);}
  async function loadMenu(){const r=await api.menu(tenant,station);if(!current()||!r.id||!registerMenuDefinition.safeParse(r.definition).success)throw Error();setMenu(r);clearPick();}
  async function stage(){if(!menu||!line||!reviewed||staged.length>=20)return;const original=menu.id,copy=line;await run(async()=>{
    const fresh=await api.menu(tenant,station);if(!current()||fresh.id!==original){setMenu(null);clearPick();throw Error();}
    const a=registerMenuDefinition.parse(menu.definition),b=registerMenuDefinition.parse(fresh.definition);if(JSON.stringify(a)!==JSON.stringify(b))throw Error();
    setStaged(old=>[...old,copy]);clearPick();setNotice('Reviewed menu reference added to the unsaved quote staging list. It does not reserve inventory or confirm catering availability.');});}
  if(!shown)return <button type="button" style={button} disabled={disabled} onClick={()=>{setShown(true);void run(loadStations);}}>Build quote lines from station menu</button>;
  return <section aria-label="Catering menu reference builder" style={panel}>
    <h4 style={{margin:0}}>Build quote lines from a station menu</h4><p>Use current published products and choices as a starting price before catering-specific review. No retail tax, stock reservation, customer acceptance or dispatch is copied. The final quote remains an explicit internal approval.</p>
    <button type="button" style={button} disabled={busy||disabled} onClick={()=>void run(loadStations)}>Refresh available stations</button>
    <label style={label}>Source catering menu station<select style={field} disabled={busy||disabled} value={station} onChange={e=>{setStation(e.target.value);setMenu(null);clearPick();}}><option value="">Choose station</option>{stations.map(s=><option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
    <button type="button" style={button} disabled={busy||disabled||!station} onClick={()=>void run(loadMenu)}>Load current station menu for quote</button>
    {menu&&<><strong>{menu.definition.label} — retail reference, not catering availability</strong>
      <label style={label}>Menu item and variant<select style={field} disabled={busy||disabled} value={pick} onChange={e=>{setPick(e.target.value);setModifiers([]);setReviewed(false);const item=menu.definition.items.find(i=>i.variants.some(v=>JSON.stringify([i.id,v.id])===e.target.value));setLane(item?.prepLane??'pack');}}><option value="">Choose item and variant</option>{menu.definition.items.flatMap(i=>i.variants.map(v=><option key={JSON.stringify([i.id,v.id])} value={JSON.stringify([i.id,v.id])}>{i.name} / {v.name} · {money(v.priceCents)}</option>))}</select></label>
      {selected&&<>{selected.item.modifierGroups.map(g=><fieldset key={g.id} style={{minWidth:0}}><legend>{g.name} ({g.minimum}–{g.maximum})</legend>{g.options.map(o=><label key={o.id} style={{display:'block',minHeight:44}}><input type="checkbox" checked={modifiers.includes(o.id)} disabled={busy||disabled} onChange={e=>{setReviewed(false);setModifiers(v=>e.target.checked?[...v,o.id]:v.filter(x=>x!==o.id));}}/> {o.name} · {money(o.cents)}</label>)}</fieldset>)}
      {selected.item.allergyNotes&&<p>Recorded menu note: {selected.item.allergyNotes}. Verify catering ingredients and allergen handling separately; this note is not a guarantee or copied into the quote.</p>}
      <label style={label}>Catering portions<input style={field} inputMode="numeric" value={quantity} maxLength={4} disabled={busy||disabled} onChange={e=>{setQuantity(e.target.value);setReviewed(false);}}/></label><button type="button" style={button} disabled={busy||disabled} onClick={()=>{setQuantity(String(headcount));setReviewed(false);}}>Use inquiry guest count ({headcount})</button>
      <label style={label}>Catering preparation lane<select style={field} value={lane} disabled={busy||disabled} onChange={e=>{setLane(e.target.value as FoodCateringLine['lane']);setReviewed(false);}}><option value="hot">Hot prep</option><option value="cold">Cold prep</option><option value="pack">Packing</option></select></label>
      {referenceError&&<p role="status">{referenceError}</p>}{line&&<article style={panel}><strong>{line.item}</strong><p>{line.quantity} × {money(line.unitCents)} = {money(line.quantity*line.unitCents)} before catering review, taxes or fees.</p>
      <label><input type="checkbox" checked={reviewed} disabled={busy||disabled} onChange={e=>setReviewed(e.target.checked)}/> I reviewed the exact choices, planned portions, lane and reference price.</label>
      <button type="button" style={button} disabled={busy||disabled||!reviewed||staged.length>=20} onClick={()=>void stage()}>Stage reviewed catering menu line</button></article>}</>}
    </>}
    {staged.length>0&&<><strong>{staged.length} staged quote line(s)</strong>{staged.map((l,i)=><article key={i} style={panel}><span>{l.quantity} × {l.item} · {money(l.unitCents)} each</span><button type="button" style={button} disabled={busy||disabled} onClick={()=>setStaged(old=>old.filter((_,j)=>j!==i))}>Remove staged line {i+1}</button></article>)}
      <button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={busy||disabled} onClick={()=>{if(addLines(staged)){setStaged([]);setNotice('Staged lines added to quote draft; review final catering amounts and prep deadline.');}else setNotice('Quote capacity reached. Remove a staged or draft line before retrying.');}}>Add staged lines to catering quote draft</button></>}
    {notice&&<p role="status">{notice}</p>}
  </section>;
}
