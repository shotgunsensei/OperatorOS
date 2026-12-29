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
