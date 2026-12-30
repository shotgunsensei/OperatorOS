'use client';

import {useMemo,useState,type CSSProperties} from 'react';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';

type Choice={id:string;name:string;price:string};
type Group={id:string;name:string;minimum:number;maximum:number;options:Choice[]};
type MenuItem={id:string;name:string;prepLane?:'hot'|'cold';groups:Group[]};
export type FoodMenuBatch={mode:'routing';targets:string[];lane:'hot'|'cold'|null;basis:string}|{mode:'modifier';targets:string[];sourceItem:string;sourceGroup:string;basis:string};
const panel={...cardStyle,display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
const field={width:'100%',minHeight:44,boxSizing:'border-box',padding:8,background:semantic.bg,color:semantic.text,border:'1px solid '+semantic.border,borderRadius:6} satisfies CSSProperties;
const validMoney=(v:string)=>/^(\d{1,7})(?:\.(\d{1,2}))?$/.test(v.trim());
const validGroup=(g:Group|undefined):g is Group=>!!g&&!!g.name.trim()&&g.name.trim().length<=100&&Number.isInteger(g.minimum)&&Number.isInteger(g.maximum)&&g.minimum>=0&&g.maximum>=1&&g.maximum<=8&&g.minimum<=g.maximum&&g.maximum<=g.options.length&&g.options.length<=12&&g.options.every(o=>o.name.trim().length>0&&o.name.trim().length<=100&&validMoney(o.price));
const normalized=(name:string)=>name.trim().toLocaleLowerCase();
const eligible=(item:MenuItem,source:string,group:Group)=>item.id!==source&&item.groups.length<8&&!item.groups.some(g=>normalized(g.name)===normalized(group.name));
/** Pin exact selected draft records, not labels or guesses. This does not change persisted menus. */
function basis(items:MenuItem[],targets:string[],sourceItem?:string,sourceGroup?:string){
  const source=items.find(i=>i.id===sourceItem)?.groups.find(g=>g.id===sourceGroup);
  return JSON.stringify({source,selected:targets.map(id=>items.find(i=>i.id===id))});
}
export function applyFoodMenuBatch<T extends MenuItem>(items:T[],command:FoodMenuBatch,fresh:()=>string):T[]|null {
  if(command.targets.length<2||command.targets.length>60||new Set(command.targets).size!==command.targets.length)return null;
  const targets=command.targets.map(id=>items.find(i=>i.id===id));
  if(targets.some(i=>!i))return null;
  if(command.mode==='routing'){
    if(command.basis!==basis(items,command.targets)||targets.some(i=>(i?.prepLane??null)===command.lane))return null;
    return items.map(item=>command.targets.includes(item.id)?{...item,prepLane:command.lane??undefined}:item);
  }
  const group=items.find(i=>i.id===command.sourceItem)?.groups.find(g=>g.id===command.sourceGroup);
  if(!validGroup(group)||command.basis!==basis(items,command.targets,command.sourceItem,command.sourceGroup)||targets.some(i=>!i||!eligible(i,command.sourceItem,group)))return null;
  const used=new Set(items.flatMap(i=>i.groups.flatMap(g=>[g.id,...g.options.map(o=>o.id)])));
  function newId(){const id=fresh();if(used.has(id))throw Error('Repeated modifier identity.');used.add(id);return id;}
  return items.map(item=>command.targets.includes(item.id)?{...item,groups:[...item.groups,{...group,id:newId(),options:group.options.map(o=>({...o,id:newId()}))}]}:item);
}
export default function FoodTruckMenuBatch({items,disabled,onApply}:{items:MenuItem[];disabled:boolean;onApply:(command:FoodMenuBatch)=>boolean}){
  const [shown,setShown]=useState(false),[mode,setMode]=useState<'routing'|'modifier'>('routing'),[lane,setLane]=useState<'hot'|'cold'|null>('hot');
  const [sourceItem,setSourceItem]=useState(''),[sourceGroup,setSourceGroup]=useState(''),[targets,setTargets]=useState<string[]>([]),[reviewed,setReviewed]=useState(''),[notice,setNotice]=useState('');
  const group=items.find(i=>i.id===sourceItem)?.groups.find(g=>g.id===sourceGroup);
  const allowed=useMemo(()=>items.filter(i=>mode==='routing'?(i.prepLane??null)!==lane:validGroup(group)&&eligible(i,sourceItem,group)),[items,mode,lane,group,sourceItem]);
  const chosen=targets.filter(id=>allowed.some(i=>i.id===id));
  const currentBasis=mode==='routing'?basis(items,chosen):basis(items,chosen,sourceItem,sourceGroup);
  const reviewKey=JSON.stringify({mode,lane,currentBasis,chosen});
  function reset(){setTargets([]);setReviewed('');setNotice('');}
  const canApply=!disabled&&chosen.length>=2&&targets.length===chosen.length&&reviewed===reviewKey&&(mode==='routing'||validGroup(group));
  function apply(){
    if(!canApply)return;
    const command:FoodMenuBatch=mode==='routing'?{mode,lane,targets:chosen,basis:currentBasis}:{mode,targets:chosen,sourceItem,sourceGroup,basis:currentBasis};
    const ok=onApply(command);reset();setNotice(ok?'Selected items updated in the unsaved menu draft. Review and publish the edition when ready.':'The selected draft changed. Refresh your choices before applying.');
  }
  if(!shown)return <button type="button" style={button} disabled={disabled} onClick={()=>setShown(true)}>Edit multiple menu items</button>;
  return <section aria-label="Batch menu item editor" style={panel}>
    <h4 style={{margin:0}}>Edit multiple menu items</h4>
    <p style={{margin:0}}>Apply a reviewed kitchen route or copy an exact set of choices to two or more items in this draft. Existing published and held tickets are unchanged. New routing and prices require the existing menu publication workflow.</p>
    <label>Batch operation<select style={field} value={mode} disabled={disabled} onChange={e=>{setMode(e.target.value as typeof mode);reset();}}><option value="routing">Assign kitchen routing</option><option value="modifier">Copy modifier choices</option></select></label>
    {mode==='routing'?<label>New route for selected items<select style={field} value={lane??''} disabled={disabled} onChange={e=>{setLane(e.target.value==='hot'||e.target.value==='cold'?e.target.value:null);reset();}}><option value="hot">Hot preparation</option><option value="cold">Cold preparation</option><option value="">No preparation lane</option></select></label>:<>
      <label>Source item<select style={field} value={sourceItem} disabled={disabled} onChange={e=>{setSourceItem(e.target.value);setSourceGroup('');reset();}}><option value="">Choose source item</option>{items.filter(i=>i.groups.some(validGroup)).map(i=><option key={i.id} value={i.id}>{i.name||'Unnamed item'}</option>)}</select></label>
      <label>Source modifier group<select style={field} value={sourceGroup} disabled={disabled} onChange={e=>{setSourceGroup(e.target.value);reset();}}><option value="">Choose exact group</option>{items.find(i=>i.id===sourceItem)?.groups.filter(validGroup).map(g=><option key={g.id} value={g.id}>{g.name}</option>)}</select></label>
      {validGroup(group)&&<div style={panel}><strong>{group.name} · select {group.minimum}–{group.maximum}</strong>{group.options.map(o=><span key={o.id}>{o.name} · ${o.price}</span>)}<small>Copied groups and options get independent identities. Ingredient recipes, allergy notes, price of the base item and stock associations are not copied. Review applicable allergen and ingredient configuration separately before publication.</small></div>}
    </>}
    <strong>Choose destination items ({chosen.length} selected)</strong>
    {allowed.length<2&&<p>At least two eligible changed destinations are needed. Existing same-name groups, full group slots and unchanged routes are excluded.</p>}
    <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,180px),1fr))',gap:8}}>{allowed.map(i=><label key={i.id} style={{...panel,minHeight:44,display:'flex',alignItems:'center',gap:8}}><input type="checkbox" disabled={disabled} checked={chosen.includes(i.id)} onChange={e=>{setTargets(v=>e.target.checked?[...v,i.id]:v.filter(id=>id!==i.id));setReviewed('');setNotice('');}}/> <span>{i.name||'Unnamed item'}<small style={{display:'block',color:semantic.textMuted}}>{mode==='routing'?'Current route: '+(i.prepLane??'none'):i.groups.length+' existing groups'}</small></span></label>)}</div>
    {chosen.length>=2&&<label style={{display:'flex',alignItems:'center',gap:8,minHeight:44}}><input type="checkbox" disabled={disabled} checked={reviewed===reviewKey} onChange={e=>setReviewed(e.target.checked?reviewKey:'')}/> {mode==='routing'?'I reviewed the selected items and their new preparation responsibility.':'I reviewed every destination, the choice limits, add-on prices, and separate recipe/allergy configuration needed.'}</label>}
    <button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={!canApply} onClick={apply}>Apply reviewed batch to menu draft</button>
    <button type="button" style={button} onClick={()=>{reset();setShown(false);}}>Close batch editor</button>
    {notice&&<p role="status">{notice}</p>}
  </section>;
}
