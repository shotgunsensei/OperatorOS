'use client';
import {useRef,useState,type CSSProperties} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodRegisterMenu,type FoodRegisterItem,type FoodRegisterStation} from '@/lib/auth';
import {registerMenuDefinition} from '@operatoros/sdk/food-register-pricing';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';

const panel={...cardStyle,display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
const field={width:'100%',minHeight:46,boxSizing:'border-box',background:semantic.bg,color:semantic.text,border:'1px solid '+semantic.border,borderRadius:6,padding:8} satisfies CSSProperties;
const cash=(cents:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(cents/100);
type DestinationItem={id:string;name:string};
const normalized=(name:string)=>name.trim().normalize('NFKC').toLocaleLowerCase();
export const destinationMenuImportBasis=(items:DestinationItem[])=>JSON.stringify(items.map(i=>[i.id,i.name]));
export default function FoodTruckStationMenuImport({tenant,station,items,disabled,apply}:{tenant:string;station:string;items:DestinationItem[];disabled:boolean;apply:(source:FoodRegisterItem[],basis:string)=>boolean}){
  const [open,setOpen]=useState(false),[stations,setStations]=useState<FoodRegisterStation[]>([]),[sourceStation,setSourceStation]=useState(''),[menu,setMenu]=useState<FoodRegisterMenu|null>(null),[selected,setSelected]=useState<string[]>([]),[reviewed,setReviewed]=useState(''),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  const lock=useRef(false),current=()=>getActiveTenantId()===tenant&&navigator.onLine;
  const destNames=new Set(items.map(i=>normalized(i.name)));
  const eligible=(menu?.definition.items??[]).filter(i=>!destNames.has(normalized(i.name)));
  const chosen=eligible.filter(i=>selected.includes(i.id));
  const basis=destinationMenuImportBasis(items);
  const sourceBasis=JSON.stringify([sourceStation,menu?.id,chosen]);
  const reviewKey=JSON.stringify([basis,sourceBasis]);
  const capacity=60-items.length;
  const valid=chosen.length>0&&chosen.length===selected.length&&chosen.length<=capacity&&new Set(chosen.map(i=>normalized(i.name))).size===chosen.length;
  async function run(fn:()=>Promise<void>){if(disabled||lock.current||!current())return;lock.current=true;setBusy(true);setNotice('');try{await fn();}catch(e){setNotice(e instanceof Error?e.message:'Could not verify the source menu. Nothing was imported.');}finally{lock.current=false;setBusy(false);}}
  async function loadStations(){
    const all:FoodRegisterStation[]=[],seen=new Set<string>();let next:string|undefined;
    do{const p=await api.stations(tenant,next);all.push(...p.stations);next=p.nextCursor??undefined;if(next&&seen.has(next))throw Error('Could not verify the available source stations.');if(next)seen.add(next);}while(next);
    if(!current())throw Error('Organization changed. Reopen the destination menu.');
    setStations(all.filter(s=>s.id!==station));
  }
  function reset(){setSelected([]);setReviewed('');setNotice('');}
  async function loadSource(){
    if(!sourceStation||sourceStation===station)return;
    const actual=await api.menu(tenant,sourceStation);
    if(!current()||!actual.id||!registerMenuDefinition.safeParse(actual.definition).success)throw Error('The active source menu could not be verified.');
    setMenu(actual);reset();
  }
  async function importSelected(){
    if(!valid||reviewed!==reviewKey||!menu)return;
    const exact=menu,source=sourceStation,original=chosen,originalBasis=basis;
    await run(async()=>{
      const latest=await api.menu(tenant,source);
      if(!current()||latest.id!==exact.id||JSON.stringify(registerMenuDefinition.parse(latest.definition))!==JSON.stringify(registerMenuDefinition.parse(exact.definition))){
        setMenu(null);reset();throw Error('The published source menu changed. Load and review its new current edition.');
      }
      if(!apply(original,originalBasis))throw Error('The destination draft changed or is full. Review its current products before importing.');
      reset();setNotice('Reviewed source products copied to this unsaved menu. Publish the destination’s exact new edition to make them available.');
    });
  }
  if(!open)return <button type="button" style={button} disabled={disabled||!capacity} onClick={()=>{setOpen(true);void run(loadStations);}}>Import products from another station menu</button>;
  return <section aria-label="Import reviewed products from another station" style={panel}>
    <h4 style={{margin:0}}>Import products from another station</h4>
    <p>Reuse published products with their variants, exact prices, choices and source allergy notes, then review the destination’s recipe, allergens and prep requirements. New independent item/variant/choice identities are assigned. Existing destination items, tax, favorites, quick-pick markers, recipes, inventory and held tickets are not overwritten or copied.</p>
    <button type="button" style={button} disabled={disabled||busy} onClick={()=>void run(loadStations)}>Refresh source stations</button>
    <label>Source menu station<select style={field} value={sourceStation} disabled={disabled||busy} onChange={e=>{setSourceStation(e.target.value);setMenu(null);reset();}}><option value="">Choose a different station</option>{stations.map(s=><option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
    <button type="button" style={button} disabled={disabled||busy||!sourceStation} onClick={()=>void run(loadSource)}>Load published source menu</button>
    {menu&&<><strong>{menu.definition.label} · {chosen.length} source products selected, {capacity} available destination slots</strong>
      {!eligible.length&&<p>No products without a matching destination name are available to import.</p>}
      {menu.definition.items.map(i=>{const excluded=destNames.has(normalized(i.name));return <article key={i.id} style={panel}>
        <label style={{display:'flex',gap:8,alignItems:'center',minHeight:44}}><input type="checkbox" checked={chosen.some(x=>x.id===i.id)} disabled={disabled||busy||excluded||(!selected.includes(i.id)&&selected.length>=capacity)} onChange={e=>{setSelected(v=>e.target.checked?[...v,i.id]:v.filter(id=>id!==i.id));setReviewed('');}}/> {i.name}</label>
        {excluded?<small>Matching destination name; not imported.</small>:<><span>{i.variants.map(v=>v.name+' '+cash(v.priceCents)).join(' · ')}</span><small>{i.prepLane??'No'} prep lane · {i.modifierGroups.length} option groups</small>
          {i.modifierGroups.map(g=><small key={g.id}>{g.name}: select {g.minimum}–{g.maximum} · {g.options.map(o=>o.name+' '+cash(o.cents)).join(', ')}</small>)}
          {i.allergyNotes&&<small>Source recorded allergy note: {i.allergyNotes}. Verify independently for this station.</small>}</>}
      </article>;})}
      {selected.length!==chosen.length&&<p role="alert">One selected name now exists in the destination. Clear the selection and review again.</p>}
      <button type="button" style={button} disabled={disabled||busy} onClick={reset}>Clear source product selection</button>
      {valid&&<label><input type="checkbox" checked={reviewed===reviewKey} disabled={disabled||busy} onChange={e=>setReviewed(e.target.checked?reviewKey:'')}/> I reviewed all selected variants, prices, choices, allergy notes and destination prep/recipe requirements.</label>}
      <button type="button" style={{...buttonStyles.primary,minHeight:46}} disabled={disabled||busy||!valid||reviewed!==reviewKey} onClick={()=>void importSelected()}>Copy reviewed products into menu draft</button>
    </>}
    <button type="button" style={button} disabled={busy} onClick={()=>{setOpen(false);setMenu(null);reset();}}>Close station menu import</button>
    {notice&&<p role="status">{notice}</p>}
  </section>;
}
