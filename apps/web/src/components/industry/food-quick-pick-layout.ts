import type {FoodQuickPickBadge} from '@/lib/auth';
export type LayoutItem={id:string;name:string;badge?:FoodQuickPickBadge};
export const badgeKey=(badge:FoodQuickPickBadge|undefined)=>badge?badge.kind+':'+badge.value:'';
export function quickPickOwner<T extends LayoutItem>(items:readonly T[],badge:FoodQuickPickBadge|undefined,exclude:string){
 return badge&&badge.kind!=='icon'?items.filter(t=>t.id!==exclude&&badgeKey(t.badge)===badgeKey(badge)):[];
}
/** Change or swap exact draft markers; icons are reusable, keyboard markers unique. */
export function applyFoodQuickPick<T extends LayoutItem>(items:T[],id:string,expected:string,proposed:FoodQuickPickBadge|undefined,expectedOwner:string|null):T[]{
 const item=items.find(x=>x.id===id),owners=quickPickOwner(items,proposed,id);
 if(!item||badgeKey(item.badge)!==expected||owners.length>1||(owners[0]?.id??null)!==expectedOwner)return items;
 if(proposed&&badgeKey(proposed)===expected)return items;
 if(owners.length&&quickPickOwner(items,item.badge,id).some(x=>x.id!==owners[0].id))return items;
 return items.map(x=>x.id===id?{...x,badge:proposed}:x.id===expectedOwner?{...x,badge:item.badge}:x);
}

export type QuickPickBatchMode = 'number' | 'letter' | 'icon';
export type QuickPickBatch = {id:string;expected:string;badge:FoodQuickPickBadge}[];
/** Assign explicitly ordered selected items to unused keys; never displace an unselected item. */
export function planFoodQuickPickBatch(items:readonly LayoutItem[],ids:readonly string[],mode:QuickPickBatchMode,start:string):QuickPickBatch|null {
 if(ids.length<2||ids.length>60||new Set(ids).size!==ids.length)return null;
 const chosen=ids.map(id=>items.find(item=>item.id===id));
 if(chosen.some(item=>!item))return null;
 const occupied=new Set(items.filter(item=>!ids.includes(item.id)&&item.badge?.kind!=='icon').map(item=>badgeKey(item.badge)));
 const n=mode==='number'?Number(start):mode==='letter'?start.charCodeAt(0)-65:0;
 if(mode==='number'&&(!/^[1-9][0-9]?$/.test(start)||n>99)||mode==='letter'&&!/^[A-Z]$/.test(start))return null;
 const candidates:FoodQuickPickBadge[]=mode==='number'?Array.from({length:100-n},(_,i)=>({kind:'number',value:n+i})):
  mode==='letter'?Array.from({length:26-n},(_,i)=>({kind:'letter',value:String.fromCharCode(65+n+i)})):
  (['meal','drink','coffee','dessert'] as const).includes(start as 'meal'|'drink'|'coffee'|'dessert')?
   ids.map(()=>({kind:'icon',value:start as 'meal'|'drink'|'coffee'|'dessert'})):[];
 const free=candidates.filter(b=>!occupied.has(badgeKey(b)));
 if(free.length<ids.length)return null;
 return chosen.map((item,i)=>({id:item!.id,expected:badgeKey(item!.badge),badge:free[i]}));
}
/** Recheck exact selection and unselected ownership against latest draft before applying any. */
export function applyFoodQuickPickBatch<T extends LayoutItem>(items:T[],batch:QuickPickBatch):T[]{
 const ids=batch.map(x=>x.id);
 if(ids.length<2||ids.length>60||new Set(ids).size!==ids.length)return items;
 const keyboard=batch.filter(x=>x.badge.kind!=='icon').map(x=>badgeKey(x.badge));
 if(new Set(keyboard).size!==keyboard.length||batch.some(x=>{
  const item=items.find(i=>i.id===x.id);
  return !item||badgeKey(item.badge)!==x.expected||items.some(i=>!ids.includes(i.id)&&x.badge.kind!=='icon'&&badgeKey(i.badge)===badgeKey(x.badge));
 }))return items;
 return items.map(item=>{const row=batch.find(x=>x.id===item.id);return row?{...item,badge:row.badge}:item;});
}
