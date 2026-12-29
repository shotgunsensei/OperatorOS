'use client';
import {useState,type CSSProperties} from 'react';
import type {FoodQuickPickBadge} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import FoodTruckQuickPick,{foodQuickPickIcons,quickPickName} from './FoodTruckQuickPick';
import {orderedFoodQuickPicks} from './food-quick-pick-order';
import {badgeKey,quickPickOwner,planFoodQuickPickBatch,type QuickPickBatch,type QuickPickBatchMode,type LayoutItem} from './food-quick-pick-layout';
const panel={...cardStyle,display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
const field={display:'block',minHeight:44,width:'100%',boxSizing:'border-box',color:semantic.text,background:semantic.bg} satisfies CSSProperties;
const options:FoodQuickPickBadge[]=[...Array.from({length:99},(_,i)=>({kind:'number' as const,value:i+1})),
 ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map(value=>({kind:'letter' as const,value})),
 ...Object.keys(foodQuickPickIcons).map(value=>({kind:'icon' as const,value:value as keyof typeof foodQuickPickIcons}))];
export default function FoodTruckQuickPickLayout({items,apply,applyBatch}:{items:LayoutItem[];applyBatch:(batch:QuickPickBatch)=>void;apply:(id:string,expected:string,badge:FoodQuickPickBadge|undefined,owner:string|null)=>void}){
 const [selected,setSelected]=useState(''),[proposed,setProposed]=useState(''),[notice,setNotice]=useState('');
 const [batchIds,setBatchIds]=useState<string[]>([]),[batchMode,setBatchMode]=useState<QuickPickBatchMode>('number'),[batchStart,setBatchStart]=useState('1');
 const batch=planFoodQuickPickBatch(items,batchIds,batchMode,batchStart);
 const item=items.find(x=>x.id===selected),badge=options.find(x=>badgeKey(x)===proposed);
 const owners=quickPickOwner(items,badge,selected),owner=owners.length===1?owners[0]:null;
 const sorted=orderedFoodQuickPicks(items.flatMap(x=>x.badge?[{badge:x.badge,item:x}]:[]));
 function choose(id:string){const row=items.find(x=>x.id===id);if(!row)return;setSelected(id);setProposed(badgeKey(row.badge));setNotice('');}
 function commit(){if(!item||owners.length>1||badgeKey(item.badge)===proposed)return;
  const old=item.badge;
  if(owner&&quickPickOwner(items,old,item.id).some(x=>x.id!==owner.id)){setNotice('Resolve duplicate existing keyboard markers before swapping.');return;}
  apply(item.id,badgeKey(old),badge,owner?.id??null);setNotice(owner?'Draft markers exchanged. Publish the menu revision to apply.':'Draft marker updated. Publish the menu revision to apply.');
 }
 return <details><summary>Program quick-pick layout</summary><section aria-label="Program quick-pick layout" style={panel}>
  <h3 style={{margin:0}}>Program quick-pick layout</h3><p>Choose any menu item and assign a number, letter or food/drink icon. Swap occupied keyboard markers in one step. This is the draft preview, not a live register.</p>
  <div role="group" aria-label="Draft quick-pick pad" style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,108px),1fr))',gap:8}}>
   {sorted.map(({item:x,badge:b})=><button type="button" key={x.id} style={selected===x.id?{...buttonStyles.primary,minHeight:54}:button} aria-pressed={selected===x.id} onClick={()=>choose(x.id)}>
    <FoodTruckQuickPick badge={b}/>{x.name||'Unnamed item'}</button>)}
  </div>
  <label>Menu item to program<select style={field} value={selected} onChange={e=>choose(e.target.value)}><option value="">Choose item</option>{items.map((x,i)=><option key={x.id} value={x.id}>{x.name||'Item '+(i+1)} - {x.badge?quickPickName(x.badge):'No marker'}</option>)}</select></label>
  {item&&<><div style={{display:'flex',alignItems:'center',gap:8}}>{badge&&<FoodTruckQuickPick badge={badge}/>}<strong>{item.name||'Unnamed item'}</strong></div>
   <label>Program marker<select style={field} value={proposed} onChange={e=>{setProposed(e.target.value);setNotice('');}}><option value="">Name and price only</option>
    {(['number','letter','icon'] as const).map(kind=><optgroup key={kind} label={kind==='number'?'Numbers':kind==='letter'?'Letters':'Food and drink icons'}>{options.filter(b=>b.kind===kind).map(b=>{
     const used=quickPickOwner(items,b,item.id);return <option key={badgeKey(b)} value={badgeKey(b)}>{quickPickName(b)}{used.length===1?' - used by '+(used[0].name||'Unnamed item'):used.length>1?' - duplicate markers':''}</option>;
    })}</optgroup>)}</select></label>
   {owner&&<p>Swap: {item.name||'Selected item'} gets {badge&&quickPickName(badge)}; {owner.name||'Other item'} gets {item.badge?quickPickName(item.badge):'no marker'}.</p>}
   {owners.length>1&&<p role="alert">Multiple items already use this marker. Clear the duplicates before assigning it.</p>}
   <button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={owners.length>1||badgeKey(item.badge)===proposed} onClick={commit}>{owner?'Swap draft quick picks':'Apply draft quick pick'}</button>
  </>}
  <details><summary>Program several quick picks together</summary><section aria-label="Program several quick picks together" style={{display:'grid',gap:8}}>
   <p>Tap items in the order you ring them. Numbers and letters skip occupied keys on unselected items; a generic icon may be shared. Only the selected draft markers change.</p>
   <div style={{display:'flex',flexWrap:'wrap',gap:8}}>{items.map(x=><button type="button" key={x.id} style={{...button,minHeight:44}} aria-pressed={batchIds.includes(x.id)} onClick={()=>{setNotice('');setBatchIds(old=>old.includes(x.id)?old.filter(id=>id!==x.id):[...old,x.id]);}}>
    {batchIds.includes(x.id)?(batchIds.indexOf(x.id)+1)+'. ':''}{x.name||'Unnamed item'}{x.badge?' · '+quickPickName(x.badge):''}</button>)}</div>
   <label>Marker series<select style={field} value={batchMode} onChange={e=>{const mode=e.target.value as QuickPickBatchMode;setBatchMode(mode);setBatchStart(mode==='number'?'1':mode==='letter'?'A':'meal');setNotice('');}}>
    <option value="number">Sequential numbers</option><option value="letter">Sequential letters</option><option value="icon">Shared food or drink icon</option></select></label>
   <label>{batchMode==='icon'?'Shared icon':'First available marker'}<select style={field} value={batchStart} onChange={e=>{setBatchStart(e.target.value);setNotice('');}}>
    {options.filter(x=>x.kind===batchMode).map(x=><option key={badgeKey(x)} value={String(x.value)}>{quickPickName(x)}</option>)}</select></label>
   {batch?<div role="group" aria-label="Reviewed batch marker assignments">{batch.map(row=><div key={row.id}><FoodTruckQuickPick badge={row.badge}/>{items.find(x=>x.id===row.id)?.name||'Unnamed item'}</div>)}</div>:
    <p>{batchIds.length<2?'Select at least two items.':'Not enough available markers from that start. Choose another series or fewer items.'}</p>}
   <button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={!batch} onClick={()=>{if(!batch)return;applyBatch(batch);setBatchIds([]);}}>Apply reviewed marker series to draft</button>
  </section></details>
  {notice&&<p role="status">{notice}</p>}
 </section></details>;
}
