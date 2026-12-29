'use client';
import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodRegisterAvailabilityBatchInput,type FoodRegisterMenu} from '@/lib/auth';
import type {FoodPrepAvailabilityHandoff} from './food-prep-availability-handoff';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
type Marker={id:string;input:FoodRegisterAvailabilityBatchInput};
type Selection=FoodRegisterAvailabilityBatchInput['entries'][number]&{menuId:string;name:string};
const panel={...cardStyle,minWidth:0,display:'grid',gap:8,overflowWrap:'anywhere'} satisfies CSSProperties;
const btn={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
const field={minHeight:44,width:'100%',boxSizing:'border-box',background:semantic.bg,color:semantic.text} satisfies CSSProperties;
export default function FoodTruckAvailabilityBatch({tenant,station,menu,disabled,onBusy,refresh,prepHandoff}:{tenant:string;station:string;menu:FoodRegisterMenu|undefined;disabled:boolean;onBusy:(busy:boolean)=>void;refresh:()=>void;prepHandoff?:FoodPrepAvailabilityHandoff}){
  const [selected,setSelected]=useState<Selection[]>([]),[search,setSearch]=useState(''),[confirmed,setConfirmed]=useState(false),[prepSelection,setPrepSelection]=useState(false);
  const [pending,setPending]=useState<Marker|null>(null),[busy,setBusy]=useState(false),[blocked,setBlocked]=useState(false),[message,setMessage]=useState('');
  const detailsRef=useRef<HTMLDetailsElement>(null);
  useEffect(()=>{if(prepHandoff&&detailsRef.current){detailsRef.current.open=true;setConfirmed(false);}},[prepHandoff?.requestId]);
  const lock=useRef(false),key='food-availability-batch:'+tenant+':'+station;
  useEffect(()=>{try{const raw=sessionStorage.getItem(key);if(raw){const m=JSON.parse(raw) as Marker;if(!/^[a-f0-9-]{36}$/i.test(m.id)||!Array.isArray(m.input?.entries)||m.input.entries.length<2||m.input.entries.length>20)throw Error('Invalid recovery marker');setPending(m);}}catch{setBlocked(true);}},[key]);
  useEffect(()=>onBusy(busy||!!pending||blocked),[busy,pending,blocked,onBusy]);
  const status=new Map(menu?.availability.map(r=>[r.itemId,r]));
  const stale=selected.some(row=>!menu||row.menuId!==menu.id||!menu.definition.items.some(i=>i.id===row.itemId)||(status.get(row.itemId)?.revision??0)!==row.revision||(status.get(row.itemId)?.soldOut??false)===row.soldOut);
  const fromPrep=prepHandoff&&menu?.id===prepHandoff.menuId?prepHandoff.items.filter(i=>status.get(i.itemId)?.soldOut!==true):[];
  function selectFromPrep(){
    if(!menu||disabled||busy||pending||blocked||selected.length||fromPrep.length<2||fromPrep.length>20)return;
    setPrepSelection(true);setConfirmed(false);setSelected(fromPrep.map(i=>({itemId:i.itemId,menuId:menu.id,name:i.name,revision:status.get(i.itemId)?.revision??0,soldOut:true})));
  }
  const displayed=menu?.definition.items.filter(i=>selected.some(r=>r.itemId===i.id)||i.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))??[];
  function toggle(item:{id:string;name:string}){
    if(!menu||disabled||busy||pending)return;
    const existing=selected.some(r=>r.itemId===item.id);
    if(prepSelection&&selected.length>0&&!existing&&!fromPrep.some(i=>i.itemId===item.id))return;
    if(!selected.length||existing&&selected.length===1)setPrepSelection(false);
    const current=status.get(item.id);setConfirmed(false);
    setSelected(old=>old.some(r=>r.itemId===item.id)?old.filter(r=>r.itemId!==item.id):
      [...old,{itemId:item.id,name:item.name,menuId:menu.id,revision:current?.revision??0,soldOut:!(current?.soldOut??false)}]);
  }
  async function persist(m:Marker){
    if(lock.current||getActiveTenantId()!==tenant||!navigator.onLine)return;lock.current=true;setBusy(true);setMessage('');
    try{
      const saved=await api.setAvailabilityBatch(tenant,station,m.id,m.input);
      if(getActiveTenantId()!==tenant||saved.commandId!==m.id||saved.stationId!==station||saved.items.length!==m.input.entries.length||
        saved.items.some((r,i)=>{const e=m.input.entries[i];return r.itemId!==e.itemId||r.soldOut!==e.soldOut||r.revision!==e.revision+1;}))throw Error('Original availability batch is not confirmed. Retry the saved reference.');
      sessionStorage.removeItem(key);setPending(null);setSelected([]);setConfirmed(false);setPrepSelection(false);refresh();
      setMessage(saved.items.length+' menu availability changes saved together. Existing held tickets and stock limits were not changed.');
    }catch(e){
      const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';
      if(['REGISTER_AVAILABILITY_CHANGED','REGISTER_AVAILABILITY_MENU_CHANGED','REGISTER_AVAILABILITY_NOT_FOUND','REGISTER_AVAILABILITY_COMMAND_CONFLICT','REGISTER_DRAWER_OFFLINE_PENDING','REGISTER_MANAGER_REQUIRED'].includes(code)){
        sessionStorage.removeItem(key);setPending(null);setSelected([]);setConfirmed(false);setPrepSelection(false);refresh();setMessage('No batch confirmed: menu, permissions, offline hold or availability changed. Reopen current menu before retrying.');
      }else setMessage(e instanceof Error?e.message:'Could not confirm the batch. Retry the original reference.');
    }finally{lock.current=false;setBusy(false);}
  }
  function submit(){
    if(!menu||selected.length<2||selected.length>20||stale||!confirmed||disabled||busy||pending||blocked)return;
    const m={id:crypto.randomUUID(),input:{expectedMenuId:menu.id,reviewed:true as const,entries:selected.map(({itemId,revision,soldOut})=>({itemId,revision,soldOut})).sort((a,b)=>a.itemId.localeCompare(b.itemId))}};
    try{sessionStorage.setItem(key,JSON.stringify(m));setPending(m);}catch{setBlocked(true);return;}void persist(m);
  }
  return <details ref={detailsRef}><summary>Batch sold-out and restock controls</summary><section aria-label="Batch sold-out and restock controls" style={panel}>
    <p>Choose two to twenty menu items. Each selected item reverses its displayed availability. One stale item, changed menu or offline hold rejects every change. Existing held quotes, physical counts as history, and native stock allowances remain separate.</p>
    {message&&<p role="status">{message}</p>}{blocked&&<p role="alert">Saved availability recovery storage unavailable. Check the current menu before further changes.</p>}
    {pending&&<button type="button" style={btn} disabled={busy||blocked} onClick={()=>void persist(pending)}>Retry original availability batch</button>}
    {!pending&&menu&&<><label>Find items for batch<input type="search" style={field} value={search} disabled={disabled||busy||blocked} onChange={e=>setSearch(e.currentTarget.value)}/></label>
      {fromPrep.length>0&&<div style={panel}><strong>Recorded prep candidates</strong><p>Only select this shortcut if you physically checked every affected item in all sellable sizes and choices. Remove any item that can still be served. This changes new-ticket availability only.</p><button type="button" style={btn} disabled={disabled||busy||blocked||selected.length>0||fromPrep.length<2||fromPrep.length>20} onClick={selectFromPrep}>Select affected items for sold-out review</button>{fromPrep.length===1&&<small>Use the individual item control for one candidate.</small>}</div>}
      <fieldset style={{minWidth:0}}><legend>Selected menu changes ({selected.length}/20)</legend>{displayed.map(i=>{const chosen=selected.find(r=>r.itemId===i.id),sold=chosen?!chosen.soldOut:status.get(i.id)?.soldOut??false;return <label key={i.id} style={{display:'block',minHeight:44}}><input type="checkbox" checked={!!chosen} disabled={disabled||busy||blocked||(!chosen&&selected.length>=20)||(!chosen&&prepSelection&&selected.length>0&&!fromPrep.some(candidate=>candidate.itemId===i.id))} onChange={()=>toggle(i)}/> {sold?'Restock':'Mark sold out'} {i.name}</label>;})}</fieldset>
      {stale&&<p role="alert">Menu availability changed after selection. Clear and review the current menu.</p>}
      {selected.length>0&&<><ul>{selected.map(r=><li key={r.itemId}>{r.name}: {r.soldOut?'mark sold out':'restock'}</li>)}</ul>
        <label><input type="checkbox" checked={confirmed} disabled={disabled||busy||stale} onChange={e=>setConfirmed(e.currentTarget.checked)}/> {prepSelection?'I physically confirmed every selected item cannot be served in any offered size or choice and reviewed the new-ticket availability decision.':'I reviewed every selected availability change for new tickets.'}</label>
        <button type="button" style={btn} disabled={disabled||busy||blocked||stale||!confirmed||selected.length<2} onClick={submit}>Record reviewed availability batch</button>
        <button type="button" style={btn} disabled={disabled||busy} onClick={()=>{setSelected([]);setConfirmed(false);setPrepSelection(false);}}>Clear batch choices</button></>}
    </>}
  </section></details>;
}
