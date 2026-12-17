'use client';

import {Coffee,CupSoda,IceCreamCone,Utensils} from 'lucide-react';
import {semantic} from '@/lib/design-tokens';
import type {FoodQuickPickBadge} from '@/lib/auth';

export const foodQuickPickIcons={meal:{label:'Meal',Icon:Utensils},drink:{label:'Cold drink',Icon:CupSoda},
  coffee:{label:'Coffee',Icon:Coffee},dessert:{label:'Dessert',Icon:IceCreamCone}};
export const quickPickName=(badge:FoodQuickPickBadge)=>badge.kind==='icon'?foodQuickPickIcons[badge.value]?.label??'':String(badge.value);

export default function FoodTruckQuickPick({badge}:{badge:FoodQuickPickBadge}){
  const Icon=badge.kind==='icon'?foodQuickPickIcons[badge.value]?.Icon:undefined;
  const label=quickPickName(badge);
  if(!label)return null;
  return <span aria-hidden="true" data-quick-pick-mark={label} style={{display:'inline-flex',alignItems:'center',justifyContent:'center',
    minWidth:'1.8em',minHeight:'1.8em',marginInlineEnd:6,paddingInline:4,border:'1px solid '+semantic.border,borderRadius:7,
    fontVariantNumeric:'tabular-nums',verticalAlign:'middle',fontWeight:700}}>
    {Icon?<Icon focusable="false" width={19} height={19}/>:label}
  </span>;
}
