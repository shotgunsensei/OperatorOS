import type {FoodQuickPickBadge} from '@/lib/auth';

const kinds={number:0,letter:1,icon:2};
const icons={meal:0,drink:1,coffee:2,dessert:3};

export function orderedFoodQuickPicks<T extends {badge:FoodQuickPickBadge}>(picks:readonly T[]):T[]{
 return [...picks].sort(({badge:left},{badge:right})=>{
  if(left.kind==='number'&&right.kind==='number')return left.value-right.value;
  if(left.kind==='letter'&&right.kind==='letter')return left.value.localeCompare(right.value,'en-US');
  if(left.kind==='icon'&&right.kind==='icon')return icons[left.value]-icons[right.value];
  return kinds[left.kind]-kinds[right.kind];
 });
}
