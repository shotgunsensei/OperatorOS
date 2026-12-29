'use client';
import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodRegisterMenu,type FoodRegisterPriceRevisionInput} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
type Change=FoodRegisterPriceRevisionInput['changes'][number];
type Marker={id:string;input:FoodRegisterPriceRevisionInput};
const panel={...cardStyle,display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
const field={display:'block',width:'100%',minHeight:44,boxSizing:'border-box',padding:8,color:semantic.text,background:semantic.bg} satisfies CSSProperties;
const usd=(cents:number)=>(cents/100).toLocaleString('en-US',{style:'currency',currency:'USD'});
const cents=(s:string)=>{const m=/^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(s.trim());return m?Number(m[1])*100+Number((m[2]??'').padEnd(2,'0')):null;};
const valid=(v:unknown)=>typeof v==='string'&&/^[0-9a-f-]{36}$/i.test(v);
const keyOf=(i:string,v:string)=>JSON.stringify([i,v]);
const same=(a:Change[],b:Change[])=>a.length===b.length&&a.every((r,i)=>r.itemId===b[i].itemId&&r.variantId===b[i].variantId&&r.previousCents===b[i].previousCents&&r.priceCents===b[i].priceCents);
export default function FoodTruckQuickPriceRevision({tenant,station,refresh}:{tenant:string;station:string;refresh:()=>void}){
 const [menu,setMenu]=useState<FoodRegisterMenu|null>(null),[draft,setDraft]=useState<Record<string,string>>({}),[query,setQuery]=useState(''),[confirmed,setConfirmed]=useState(false);
 const [pending,setPending]=useState<Marker|null>(null),[ready,setReady]=useState(false),[blocked,setBlocked]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const lock=useRef(false),key='food-quick-price:'+JSON.stringify([tenant,station]),current=()=>getActiveTenantId()===tenant;
 useEffect(()=>{try{const raw=sessionStorage.getItem(key);if(raw){const m=JSON.parse(raw) as Marker;
   if(!valid(m.id)||!valid(m.input?.baseMenuId)||m.input.reviewed!==true||!Array.isArray(m.input.changes)||m.input.changes.length<1||m.input.changes.length>30)throw Error();setPending(m);}
  }catch{setBlocked(true);}finally{setReady(true);}},[key]);
 async function load(){
  if(lock.current||pending||blocked||!ready||!current())return;lock.current=true;setBusy(true);setMenu(null);setDraft({});setConfirmed(false);setNotice('');
  try{const m=await api.menu(tenant,station);if(!current()||!('stationId' in m)||m.stationId!==station||!valid(m.id))throw Error();setMenu(m);}
  catch{setNotice('Could not verify this station’s current menu. No price was changed.');}
  finally{lock.current=false;setBusy(false);}
 }
 const rows=menu?.definition.items.flatMap(i=>i.variants.map(v=>({itemId:i.id,variantId:v.id,item:i.name,variant:v.name,previousCents:v.priceCents})))??[];
 const changes:Change[]=rows.flatMap(r=>{
  const value=draft[keyOf(r.itemId,r.variantId)],priceCents=value===undefined?null:cents(value);
  return priceCents!==null&&priceCents>0&&priceCents<=999999999&&priceCents!==r.previousCents?[{itemId:r.itemId,variantId:r.variantId,previousCents:r.previousCents,priceCents}]:[];
 }).sort((a,b)=>a.itemId.localeCompare(b.itemId)||a.variantId.localeCompare(b.variantId));
 const invalid=Object.values(draft).some(s=>{const n=cents(s);return n===null||n<1||n>999999999;});
 async function persist(m:Marker){
  if(lock.current||blocked||!current()||!navigator.onLine)return;lock.current=true;setBusy(true);setNotice('');
  try{const v=await api.reviseMenuPrices(tenant,station,m.id,m.input);
   if(!current()||v.commandId!==m.id||v.stationId!==station||v.baseMenuId!==m.input.baseMenuId||!same(v.changes,m.input.changes)||v.menu.id!==m.id||
     v.changes.some(c=>v.menu.definition.items.find(i=>i.id===c.itemId)?.variants.find(x=>x.id===c.variantId)?.priceCents!==c.priceCents))throw Error();
   sessionStorage.removeItem(key);setPending(null);setMenu(null);setDraft({});setConfirmed(false);refresh();
   setNotice('New menu edition published: '+v.changes.length+' variant price changes. Existing held and paid tickets keep their original prices.');
  }catch(e){const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';
   if(['REGISTER_MENU_BASE_CHANGED','REGISTER_PRICE_REVISION_INVALID','REGISTER_MENU_QUICK_PICK_READ_ONLY','REGISTER_MENU_TIME_TAKEN'].includes(code)){
    sessionStorage.removeItem(key);setPending(null);setMenu(null);setDraft({});setConfirmed(false);setNotice('No new menu edition confirmed. Reload the current menu and review prices or marker permissions.');
   }else setNotice('Original price revision is unconfirmed. Retry only the saved reference; do not publish another edition.');
  }finally{lock.current=false;setBusy(false);}
 }
 function submit(){
  if(!menu||!confirmed||invalid||!changes.length||changes.length>30||pending||blocked||busy)return;
  const m={id:crypto.randomUUID(),input:{baseMenuId:menu.id,reviewed:true as const,changes}};
  try{sessionStorage.setItem(key,JSON.stringify(m));setPending(m);}catch{setBlocked(true);return;}void persist(m);
 }
 return <details><summary>Quick menu price changes</summary><section aria-label="Quick menu price changes" style={panel}>
   <h3 style={{margin:0}}>Quick menu price changes</h3><p style={{margin:0,color:semantic.textMuted}}>Adjust selling prices without rebuilding a menu. Only the selected variant prices change. Existing modifiers, favorites, tax settings and original held/paid prices stay intact.</p>
   {notice&&<p role="status">{notice}</p>}{blocked&&<p role="alert">Price revision recovery storage is unavailable. Reconcile the current menu before another price revision.</p>}
   {pending?<button type="button" style={button} disabled={busy||blocked} onClick={()=>void persist(pending)}>Retry original menu price revision</button>:<>
    <button type="button" style={button} disabled={!ready||busy||blocked} onClick={()=>void load()}>{menu?'Reload current prices':'Load current selling prices'}</button>
    {menu&&<><label>Find item or variant<input type="search" value={query} style={field} onChange={e=>setQuery(e.target.value)}/></label>
     {rows.filter(r=>(r.item+' '+r.variant).toLowerCase().includes(query.trim().toLowerCase())||keyOf(r.itemId,r.variantId) in draft).map(r=>{
      const id=keyOf(r.itemId,r.variantId);return <label key={id} style={{display:'grid',gap:4}}>{r.item} / {r.variant} — current {usd(r.previousCents)}
       <input aria-label={'New price '+r.item+' '+r.variant} inputMode="decimal" style={field} value={draft[id]??(r.previousCents/100).toFixed(2)} disabled={busy||blocked}
        onChange={e=>{const v=e.currentTarget.value;setDraft(old=>({...old,[id]:v}));setConfirmed(false);}}/></label>;
     })}
     {changes.length>0&&<><h4>Review new selling prices ({changes.length}/30)</h4><ul>{changes.map(c=>{const r=rows.find(r=>r.itemId===c.itemId&&r.variantId===c.variantId);return <li key={keyOf(c.itemId,c.variantId)}>{r?.item} / {r?.variant}: {usd(c.previousCents)} → {usd(c.priceCents)} ({c.priceCents>c.previousCents?'+':''}{usd(c.priceCents-c.previousCents)})</li>;})}</ul>
      <p>A new menu edition can require fresh stop-menu and stock-allowance reviews. Prices are not profit estimates; taxes, fees and costs are not inferred.</p>
      <label><input type="checkbox" checked={confirmed} disabled={busy||blocked} onChange={e=>setConfirmed(e.currentTarget.checked)}/> I reviewed every new price and will recheck any affected stop and stock controls.</label>
      <button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={busy||blocked||invalid||!confirmed||changes.length>30} onClick={submit}>Publish reviewed price revision</button></>}{invalid&&<p role="alert">Enter a positive price with no more than two decimal digits.</p>}</>}
   </>}
 </section></details>;
}
