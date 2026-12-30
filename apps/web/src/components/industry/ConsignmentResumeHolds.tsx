'use client';
import {useEffect,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {makeUnpaidBasket,matchUnpaidBasket,type UnpaidBasketMarker} from './consignment-unpaid-basket';
import {matchConsignmentTag} from './consignment-label';
import type {IndustryRecord} from './useIndustryRecords';
type Pin={marker:UnpaidBasketMarker;sku:string;title:string};
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
function pin(records:IndustryRecord[],tenantId:string,r:IndustryRecord,now:number):Pin|null{
 const marker=makeUnpaidBasket(tenantId,[r],now);
 if(!marker||typeof r.data.sku!=='string'||!r.data.sku.trim()||!r.title.trim())return null;
 const matches=matchConsignmentTag(records.filter(x=>x.kind==='stock_item'||x.kind==='owned_stock_item'),r.data.sku);
 if(matches.length!==1||matches[0].id!==r.id)return null;
 return {marker,sku:r.data.sku,title:r.title};
}
function stillCurrent(records:IndustryRecord[],tenantId:string,p:Pin,now:number){const id=p.marker.items[0].id,rows=records.filter(r=>r.id===id);
 return rows.length===1&&rows[0].data.sku===p.sku&&rows[0].title===p.title&&Boolean(pin(records,tenantId,rows[0],now))&&Boolean(matchUnpaidBasket(p.marker,tenantId,records,false,now));
}
export default function ConsignmentResumeHolds({tenantId,records,canEdit,onResume}:{tenantId:string;records:IndustryRecord[];canEdit:boolean;onResume:(ids:string[])=>void}){
 const [selected,setSelected]=useState<Pin[]>([]),[reviewed,setReviewed]=useState(false),[query,setQuery]=useState(''),[notice,setNotice]=useState(''),[,tick]=useState(0);
 const now=Date.now(),available=records.flatMap(r=>{const p=pin(records,tenantId,r,now);return p?[p]:[]}).sort((a,b)=>Date.parse(a.marker.items[0].holdUntil)-Date.parse(b.marker.items[0].holdUntil));
 const nextExpiry=available[0]?.marker.items[0].holdUntil;
 useEffect(()=>{if(!nextExpiry)return;const timer=setTimeout(()=>tick(v=>v+1),Math.max(1,Date.parse(nextExpiry)-Date.now()+1));return ()=>clearTimeout(timer)},[nextExpiry]);
 const exact=selected.every(p=>stillCurrent(records,tenantId,p,now));
 const normalized=query.trim().toLowerCase(),matched=available.filter(p=>!normalized||p.sku.toLowerCase().includes(normalized)||p.title.toLowerCase().includes(normalized));
 const enabled=canEdit&&getActiveTenantId()===tenantId;
 function toggle(p:Pin){if(!enabled)return;const id=p.marker.items[0].id;
  setSelected(old=>old.some(x=>x.marker.items[0].id===id)?old.filter(x=>x.marker.items[0].id!==id):old.length<8?[...old,p]:old);setReviewed(false);setNotice('');
 }
 function resume(){const now=Date.now();if(!enabled||!reviewed||!selected.length||selected.length>8||!selected.every(p=>stillCurrent(records,tenantId,p,now))){setNotice('Selected holds changed or expired. Review the physical tags again.');setReviewed(false);return;}
  onResume(selected.map(p=>p.marker.items[0].id));setSelected([]);setReviewed(false);
 }
 if(!available.length&&!selected.length)return null;
 return <details style={panel}><summary>Resume my existing unpaid holds ({available.length})</summary><div style={{display:'grid',gap:space.sm,minWidth:0}}>
  <p>Recover items from a previous interrupted checkout, even on another browser. Select only physical tags for this customer. Other holds stay separate; no hold is extended and no tender is restored or recorded.</p>
  <label>Find my held tag<input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Tag or item title"/></label>
  <div style={panel}>{matched.slice(0,40).map(p=>{const b=p.marker.items[0],checked=selected.some(x=>x.marker.items[0].id===b.id);
   return <label key={b.id} style={{display:'grid',gridTemplateColumns:'auto 1fr',gap:space.sm,alignItems:'start'}}><input type="checkbox" checked={checked} disabled={!enabled||(!checked&&selected.length>=8)} onChange={()=>toggle(p)}/><span><strong>{p.sku} · {p.title}</strong><br/>{usd.format(b.askingCents/100)} · hold ends {new Date(b.holdUntil).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'})}</span></label>})}
   {matched.length>40&&<small>Showing first 40 matching current holds; search exact tag to narrow.</small>}{!matched.length&&<small>No matching eligible holds.</small>}
  </div>
  {selected.length>0&&<div style={panel}><strong>Review {selected.length} physical tag(s) · {usd.format(selected.reduce((sum,p)=>sum+p.marker.items[0].askingCents,0)/100)} listed total</strong>
   {selected.map(p=><div key={p.marker.items[0].id}>{p.sku} · {p.title} <button type="button" style={buttonStyles.secondary} disabled={!enabled} onClick={()=>toggle(p)}>Remove {p.sku}</button></div>)}
  </div>}
  {!exact&&<p role="alert">An original selected hold changed or expired. Remove it and review again.</p>}
  <label><input type="checkbox" checked={reviewed} disabled={!enabled||!selected.length||!exact} onChange={e=>setReviewed(e.target.checked)}/> I checked the physical items and confirmed these exact holds belong to this unpaid customer basket.</label>
  <button type="button" style={buttonStyles.primary} disabled={!enabled||!reviewed||!selected.length||!exact} onClick={resume}>Resume reviewed unpaid holds</button>
  {notice&&<p role="alert">{notice}</p>}
 </div></details>;
}
