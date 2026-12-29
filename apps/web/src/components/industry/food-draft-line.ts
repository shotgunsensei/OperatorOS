import type {FoodRegisterSelection} from '@/lib/auth';

type MenuItem={id:string;name:string;variants:{id:string;name:string}[];
 modifierGroups:{name:string;minimum:number;maximum:number;options:{id:string;name:string}[]}[]};
export type FoodDraftEntry={line:FoodRegisterSelection;label:string;choiceLabel:string};
const validQuantity=(quantity:number)=>Number.isSafeInteger(quantity)&&quantity>=1&&quantity<=100;

/** Store exact display choices beside the local draft; only line IDs go to the server quote. */
export function foodDraftEntry(item:MenuItem,line:FoodRegisterSelection):FoodDraftEntry|null{
 if(item.id!==line.itemId||!validQuantity(line.quantity))return null;
 const variants=item.variants.filter(v=>v.id===line.variantId);
 if(variants.length!==1||new Set(line.modifierIds).size!==line.modifierIds.length)return null;
 const choices:string[]=[];
 if(item.variants.length>1)choices.push(variants[0].name);
 const selected=new Set(line.modifierIds);
 const matched=new Set<string>();
 for(const group of item.modifierGroups){
  const options=group.options.filter(option=>selected.has(option.id));
  if(options.length<group.minimum||options.length>group.maximum)return null;
  for(const option of options){if(matched.has(option.id))return null;matched.add(option.id); }
  if(options.length)choices.push(group.name+': '+options.map(option=>option.name).join(', '));
 }
 if(matched.size!==selected.size)return null;
 return {label:item.name,choiceLabel:choices.join(' · '),line:{...line,modifierIds:[...line.modifierIds]}};
}

/** An edit originating from an old rendered row must never change a replacement row. */
export function changeFoodDraftQuantity(entries:FoodDraftEntry[],entry:FoodDraftEntry,quantity:number):FoodDraftEntry[]{
 if(!validQuantity(quantity)||!entries.includes(entry)||entry.line.quantity===quantity)return entries;
 return entries.map(value=>value===entry?{...value,line:{...value.line,quantity}}:value);
}


/** Change unsent selections in place, or split one unit into its own reviewed choices. */
export function reviseFoodDraftEntry(entries:FoodDraftEntry[],original:FoodDraftEntry,item:MenuItem,line:FoodRegisterSelection,oneOnly:boolean):FoodDraftEntry[]{
 if(!entries.includes(original)||original.line.itemId!==item.id)return entries;
 const replacement=foodDraftEntry(item,line);
 if(!replacement)return entries;
 if(!oneOnly)return entries.map(entry=>entry===original?replacement:entry);
 if(original.line.quantity<=1||line.quantity!==1||entries.length>=50)return entries;
 const remaining=foodDraftEntry(item,{...original.line,quantity:original.line.quantity-1});
 if(!remaining)return entries;
 return entries.flatMap(entry=>entry===original?[remaining,replacement]:[entry]);
}
