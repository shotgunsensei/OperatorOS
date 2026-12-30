'use client';
import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodRegisterMenu,type FoodRegisterStation,type FoodFleetAvailabilityInput} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
type Entry=FoodFleetAvailabilityInput['entries'][number];
type Marker={id:string;input:FoodFleetAvailabilityInput};
const panel={...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
const uuid=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
const validEntry=(r:Entry)=>uuid(r.stationId)&&uuid(r.expectedMenuId)&&/^[A-Za-z0-9_-]{1,48}$/.test(r.itemId)&&Number.isSafeInteger(r.revision)&&r.revision>=0&&r.revision<2147483647&&typeof r.soldOut==='boolean';
const entryKey=(e:Pick<Entry,'stationId'|'itemId'>)=>JSON.stringify([e.stationId,e.itemId]);
const sort=(rows:Entry[])=>[...rows].sort((a,b)=>a.stationId.localeCompare(b.stationId)||a.itemId.localeCompare(b.itemId));
export default function FoodTruckFleetAvailability({tenant,stations,refresh}:{tenant:string;stations:FoodRegisterStation[];refresh:()=>void}){
 const [stationIds,setStationIds]=useState<string[]>([]),[menus,setMenus]=useState<{stationId:string;menu:FoodRegisterMenu}[]>([]),[choices,setChoices]=useState<Entry[]>([]);
 const [query,setQuery]=useState(''),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[ready,setReady]=useState(false),[blocked,setBlocked]=useState(false),[notice,setNotice]=useState(''),[pending,setPending]=useState<Marker|null>(null);
 const operation=useRef(false),key='food-fleet-availability:'+tenant;
 useEffect(()=>{try{const raw=sessionStorage.getItem(key);if(raw){const m=JSON.parse(raw) as Marker;
   if(!uuid(m.id)||m.input?.reviewed!==true||!Array.isArray(m.input.entries)||m.input.entries.length<2||m.input.entries.length>20||!m.input.entries.every(validEntry))throw Error();setPending(m);}
  }catch{setBlocked(true);}finally{setReady(true);}},[key]);
 const current=()=>getActiveTenantId()===tenant;
 async function load(){
  if(operation.current||pending||blocked||!ready||!current()||stationIds.length<2)return;operation.current=true;setBusy(true);setNotice('');setChoices([]);setMenus([]);setConfirmed(false);
  try{const result=await Promise.all(stationIds.map(async stationId=>({stationId,menu:await api.menu(tenant,stationId)})));
   if(!current()||result.some(r=>!('stationId' in r.menu)||r.menu.stationId!==r.stationId||!uuid(r.menu.id)))throw Error('Exact station menus could not be verified.');
   setMenus(result);
  }catch{setNotice('Could not verify all selected active station menus. No change was made.');}
  finally{operation.current=false;setBusy(false);}
 }
 async function persist(m:Marker){
  if(operation.current||blocked||!current()||!navigator.onLine)return;operation.current=true;setBusy(true);setNotice('');
  try{const v=await api.setFleetAvailability(tenant,m.id,m.input);
   if(!current()||v.commandId!==m.id||v.items.length!==m.input.entries.length||v.items.some((r,i)=>{const e=m.input.entries[i];return r.stationId!==e.stationId||r.expectedMenuId!==e.expectedMenuId||r.itemId!==e.itemId||r.revision!==e.revision+1||r.soldOut!==e.soldOut;}))throw Error('Original fleet change could not be confirmed.');
   sessionStorage.removeItem(key);setPending(null);setChoices([]);setMenus([]);setConfirmed(false);
   setNotice(v.items.length+' availability changes saved at '+new Set(v.items.map(e=>e.stationId)).size+' stations. Existing held tickets remain unchanged.');refresh();
  }catch(e){const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';
   if(['REGISTER_AVAILABILITY_CHANGED','REGISTER_AVAILABILITY_MENU_CHANGED','REGISTER_DRAWER_OFFLINE_PENDING'].includes(code)){sessionStorage.removeItem(key);setPending(null);setChoices([]);setMenus([]);setConfirmed(false);setNotice('No fleet change was recorded. A station menu, item, or offline hold changed. Review every station again.');}
   else setNotice('Original fleet operation unconfirmed. Retry its exact saved reference; do not repeat from a new command.');
  }finally{operation.current=false;setBusy(false);}
 }
 function submit(){
  if(pending||blocked||!ready||!confirmed||choices.length<2||new Set(choices.map(e=>e.stationId)).size<2)return;
  const m={id:crypto.randomUUID(),input:{reviewed:true as const,entries:sort(choices)}};
  try{sessionStorage.setItem(key,JSON.stringify(m));setPending(m);}catch{setBlocked(true);return;}void persist(m);
 }
 const label=(id:string)=>stations.find(s=>s.id===id)?.label??id;
 return <details><summary>Fleet sold-out and restock</summary><section aria-label="Fleet sold-out and restock" style={panel}>
  <h3 style={{margin:0}}>Fleet sold-out and restock</h3><p style={{color:semantic.textMuted,margin:0}}>Change explicitly selected menu items across two to four trucks together. Useful if supplies are unavailable or replenished. Every station is reviewed separately; no shared count, payment, or existing ticket changes.</p>
  {notice&&<p role="status">{notice}</p>}{blocked&&<p role="alert">Saved fleet operation storage is unavailable. Reconcile existing station availability before another action.</p>}
  {pending?<button type="button" style={button} disabled={busy||blocked} onClick={()=>void persist(pending)}>Retry original fleet availability</button>:<>
   <fieldset style={{minWidth:0}}><legend>Select two to four stations</legend>{stations.map(s=><label key={s.id} style={{display:'block',minHeight:44}}><input type="checkbox" checked={stationIds.includes(s.id)} disabled={!ready||busy||blocked||(!stationIds.includes(s.id)&&stationIds.length>=4)} onChange={e=>{const yes=e.currentTarget.checked;setStationIds(old=>yes?[...old,s.id]:old.filter(x=>x!==s.id));setMenus([]);setChoices([]);setConfirmed(false);}}/> {s.label}</label>)}</fieldset>
   <button type="button" style={button} disabled={stationIds.length<2||busy||blocked||!ready} onClick={()=>void load()}>Load exact station menus</button>
   {menus.length>0&&<><label>Find menu items across selected stations<input style={{display:'block',minHeight:44,width:'100%',boxSizing:'border-box'}} type="search" value={query} onChange={e=>setQuery(e.target.value)}/></label>
    {menus.map(({stationId,menu})=><fieldset key={stationId} style={{minWidth:0}}><legend>{label(stationId)} — {menu.definition.label}</legend>
     {menu.definition.items.filter(i=>i.name.toLowerCase().includes(query.trim().toLowerCase())||choices.some(c=>c.stationId===stationId&&c.itemId===i.id)).map(i=>{
      const status=menu.availability.find(r=>r.itemId===i.id),e={stationId,expectedMenuId:menu.id,itemId:i.id,revision:status?.revision??0,soldOut:!(status?.soldOut??false)},chosen=choices.some(x=>entryKey(x)===entryKey(e));
      return <label key={i.id} style={{display:'block',minHeight:44}}><input type="checkbox" checked={chosen} disabled={busy||blocked||(!chosen&&choices.length>=20)} onChange={event=>{const yes=event.currentTarget.checked;setChoices(old=>yes?[...old,e]:old.filter(x=>entryKey(x)!==entryKey(e)));setConfirmed(false);}}/> {e.soldOut?'Mark sold out':'Restock'} {i.name}</label>;
     })}</fieldset>)}
    <p>{choices.length}/20 selected across {new Set(choices.map(e=>e.stationId)).size} stations.</p>
    {choices.length>0&&<><ul>{choices.map(e=><li key={entryKey(e)}>{label(e.stationId)}: {e.soldOut?'mark sold out':'restock'} {menus.find(m=>m.stationId===e.stationId)?.menu.definition.items.find(i=>i.id===e.itemId)?.name??e.itemId}</li>)}</ul>
    <label><input type="checkbox" checked={confirmed} disabled={busy||blocked} onChange={e=>setConfirmed(e.currentTarget.checked)}/> I reviewed every selected station and item for new tickets.</label>
    <button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={busy||blocked||!confirmed||new Set(choices.map(e=>e.stationId)).size<2} onClick={submit}>Record reviewed fleet availability</button></>}</>}
  </>}
 </section></details>;
}
