'use client';

import {Coffee,CupSoda,IceCreamCone,Utensils} from 'lucide-react';
import {semantic} from '@/lib/design-tokens';
import type {FoodQuickPickBadge} from '@/lib/auth';

export const foodQuickPickIcons={meal:{label:'Meal',Icon:Utensils},drink:{label:'Cold drink',Icon:CupSoda},
  coffee:{label:'Coffee',Icon:Coffee},dessert:{label:'Dessert',Icon:IceCreamCone}};
export const quickPickName=(badge:FoodQuickPickBadge)=>badge.kind==='icon'?foodQuickPickIcons[badge.value]?.label??'':String(badge.value);

export default function FoodTruckQuickPick({badge,counter=false}:{badge:FoodQuickPickBadge;counter?:boolean}){
  const Icon=badge.kind==='icon'?foodQuickPickIcons[badge.value]?.Icon:undefined;
  const label=quickPickName(badge);
  if(!label)return null;
  return <span aria-hidden="true" data-quick-pick-mark={label} style={{display:'inline-flex',alignItems:'center',justifyContent:'center',
    minWidth:counter?'2.35em':'1.8em',minHeight:counter?'2.35em':'1.8em',marginInlineEnd:6,paddingInline:4,border:'1px solid '+(counter?'#ffc06d':semantic.border),borderRadius:7,background:counter?'#ffbf6b':undefined,color:counter?'#18212b':undefined,
    fontVariantNumeric:'tabular-nums',verticalAlign:'middle',fontWeight:700}}>
    {Icon?<Icon focusable="false" width={counter?26:19} height={counter?26:19}/>:label}
  </span>;
}
