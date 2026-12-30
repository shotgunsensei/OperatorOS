'use client';
import {useState} from 'react';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
type Choice={id:string;name:string;price:string};
type Group={id:string;name:string;minimum:number;maximum:number;options:Choice[]};
type Item={id:string;name:string;groups:Group[]};
export type ModifierWithdrawal={choices:string[];basis:string};
const choiceKey=(i:Item,g:Group,o:Choice)=>JSON.stringify([i.id,g.id,o.id]);
export const modifierWithdrawalBasis=(items:Item[])=>JSON.stringify(items);
const panel={...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere' as const};
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
/** Withdraw only explicit original choice IDs. Keep every unchanged item/group/option identity and price. */
export function planModifierWithdrawal<T extends Item>(items:T[],request:ModifierWithdrawal):{items:T[];impacts:{item:string;group:string;removed:Choice[];minimum:number;oldMaximum:number;newMaximum:number;removedGroup:boolean}[]}|null{
 if(request.basis!==modifierWithdrawalBasis(items)||request.choices.length<1||request.choices.length>30||new Set(request.choices).size!==request.choices.length||new Set(items.map(i=>i.id)).size!==items.length)return null;
 const remove=new Set(request.choices),matched=new Set<string>(),impacts:{item:string;group:string;removed:Choice[];minimum:number;oldMaximum:number;newMaximum:number;removedGroup:boolean}[]=[];
 let invalid=false;
 const next=items.map(item=>{
  const groups=item.groups.flatMap(g=>{
   const selected=g.options.filter(o=>remove.has(choiceKey(item,g,o)));if(!selected.length)return [g];
   if(new Set(item.groups.map(x=>x.id)).size!==item.groups.length||new Set(g.options.map(o=>o.id)).size!==g.options.length||!Number.isInteger(g.minimum)||!Number.isInteger(g.maximum)||g.minimum<0||g.maximum<1||g.maximum>8||g.minimum>g.maximum||g.maximum>g.options.length){invalid=true;return [g];}
   for(const o of selected){const key=choiceKey(item,g,o);if(matched.has(key))invalid=true;matched.add(key);}
   const options=g.options.filter(o=>!remove.has(choiceKey(item,g,o))),maximum=Math.min(g.maximum,options.length);
   if(options.length<g.minimum){invalid=true;return [g];}
   impacts.push({item:item.name,group:g.name,removed:selected,minimum:g.minimum,oldMaximum:g.maximum,newMaximum:maximum,removedGroup:options.length===0});
   return options.length?[{...g,maximum,options}]:[];
  });
  return groups.length===item.groups.length&&groups.every((g,i)=>g===item.groups[i])?item:{...item,groups};
 });
 if(invalid||matched.size!==request.choices.length)return null;
 return {items:next,impacts};
}
export default function FoodTruckModifierWithdrawalDraft({items,disabled,onApply}:{items:Item[];disabled:boolean;onApply:(request:ModifierWithdrawal)=>boolean}){
 const [selected,setSelected]=useState<string[]>([]),[reviewed,setReviewed]=useState(''),[notice,setNotice]=useState('');
 const candidates=items.flatMap(i=>i.groups.flatMap(g=>g.options.map(o=>({key:choiceKey(i,g,o),item:i,group:g,choice:o}))));
 const basis=modifierWithdrawalBasis(items),plan=selected.length?planModifierWithdrawal(items,{choices:selected,basis}):null;
 const reviewKey=JSON.stringify({basis,selected});
 if(!candidates.length)return null;
 function apply(){if(disabled||!plan||reviewed!==reviewKey)return;const ok=onApply({choices:selected,basis});setSelected([]);setReviewed('');setNotice(ok?'Reviewed unavailable choices removed from the unsaved draft. Publish the exact reviewed menu before future orders use it.':'The draft changed. Review the current choices again.');}
 return <details><summary>Withdraw unavailable modifier choices</summary><section aria-label="Withdraw unavailable modifier choices" style={panel}>
   <p>When a topping or side runs out, choose its exact affected choices across the menu. This removes them from a new draft only. Required minimums never decrease; optional empty groups can be removed, and maximums only decrease to the remaining choices. Review recipe and allergy implications separately. No existing ticket, price or physical stock changes.</p>
   {candidates.map(c=><label key={c.key} style={{...panel,display:'flex',alignItems:'center',minHeight:44}}><input type="checkbox" checked={selected.includes(c.key)} disabled={disabled||selected.length>=30&&!selected.includes(c.key)} onChange={e=>{const checked=e.currentTarget.checked;setSelected(v=>checked?[...v,c.key]:v.filter(k=>k!==c.key));setReviewed('');setNotice('');}}/> Withdraw {c.choice.name} from {c.item.name||'Unnamed item'} / {c.group.name||'Unnamed group'} · ${c.choice.price}</label>)}
   {selected.length>0&&!plan&&<p role="alert">The selected withdrawal would break a required choice minimum or the exact draft is invalid. Leave sufficient required choices or resolve that product separately.</p>}
   {plan&&<section aria-label="Review modifier withdrawal effects" style={panel}><strong>{selected.length} unavailable choices across {plan.impacts.length} groups</strong>{plan.impacts.map((r,i)=><article key={i}><strong>{r.item} · {r.group}</strong><p>Remove {r.removed.map(o=>o.name).join(', ')}. {r.removedGroup?'Remove the empty optional group.':'Keep minimum '+r.minimum+'; maximum '+r.oldMaximum+' → '+r.newMaximum+'.'}</p></article>)}
    <label><input type="checkbox" disabled={disabled} checked={reviewed===reviewKey} onChange={e=>setReviewed(e.currentTarget.checked?reviewKey:'')}/> I reviewed these exact unavailable choices and the resulting limits; no substitute or allergen change is assumed.</label></section>}
   <button type="button" style={button} disabled={disabled||!plan||reviewed!==reviewKey} onClick={apply}>Apply reviewed choice withdrawal to draft</button>
   {selected.length>0&&<button type="button" style={button} disabled={disabled} onClick={()=>{setSelected([]);setReviewed('');}}>Clear choice withdrawals</button>}{notice&&<p role="status">{notice}</p>}
 </section></details>;
}
