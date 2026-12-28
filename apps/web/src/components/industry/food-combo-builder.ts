type SourceItem={id:string;name:string;allergyNotes:string;variants:readonly {id:string;name:string;price:string}[]};
type ComboChoice={itemId:string;variantId:string;upgrade:string};
export type ComboCourse={key:string;name:string;choices:ComboChoice[]};
export type ComboInput={name:string;price:string;courses:ComboCourse[];prepLane?:'hot'|'cold'};
export type ComboDraft={
  id:string;name:string;allergyNotes:string;prepLane?:'hot'|'cold';
  variants:{id:string;name:string;price:string}[];
  groups:{id:string;name:string;minimum:number;maximum:number;options:{id:string;name:string;price:string}[]}[];
};
function cents(text:string,positive=false){
  const m=/^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(text.trim());
  const value=m?Number(m[1])*100+Number((m[2]??'').padEnd(2,'0')):NaN;
  if(!Number.isSafeInteger(value)||value<(positive?1:0)||value>999_999_999)throw new Error(positive?'Enter a positive combo base price.':'Enter a non-negative upgrade price.');
  return value;
}
export function comboSources(items:readonly SourceItem[]){
  return items.flatMap(item=>item.variants.flatMap(variant=>{
    if(!item.name.trim()||!variant.name.trim())return [];
    try{cents(variant.price,true);}catch{return [];}
    return [{itemId:item.id,variantId:variant.id,label:item.name.trim()+' / '+variant.name.trim(),
      allergyNotes:item.allergyNotes.trim(),standalonePrice:variant.price}];
  }));
}
/**
 * An independently priced menu item. Each course becomes one ordinary required
 * modifier group with one selected option. This is deliberately a snapshot of
 * the selected menu labels, not a reference to mutable catalog prices, stock,
 * preparation lanes or source modifier policies.
 */
export function compileFoodCombo(input:ComboInput,items:readonly SourceItem[],fresh:()=>string):ComboDraft{
  const name=input.name.trim(),base=cents(input.price,true);
  if(!name||name.length>100)throw new Error('Name the combo (up to 100 characters).');
  if(input.courses.length<2||input.courses.length>8)throw new Error('Choose between two and eight combo courses.');
  const sources=comboSources(items);
  const seenGroups=new Set<string>(),notes=new Set<string>();
  let maximum=base;
  const groups=input.courses.map(course=>{
    const title=course.name.trim();
    if(!title||title.length>100||seenGroups.has(title.toLowerCase()))throw new Error('Give every course a distinct name.');
    seenGroups.add(title.toLowerCase());
    if(course.choices.length<1||course.choices.length>12)throw new Error('Select one to twelve options for each course.');
    const seen=new Set<string>(),labels=new Set<string>();
    let maxUpgrade=0;
    const options=course.choices.map(choice=>{
      const source=sources.find(s=>s.itemId===choice.itemId&&s.variantId===choice.variantId);
      if(!source)throw new Error('A selected menu variant changed or is incomplete. Choose it again.');
      const key=choice.itemId+'|'+choice.variantId,normalized=source.label.toLowerCase();
      if(seen.has(key)||labels.has(normalized))throw new Error('Use distinct, unambiguous options within each course.');
      const optionName=title+': '+source.label;
      if(optionName.length>100)throw new Error('Shorten the course, item or variant name before composing the combo.');
      seen.add(key);labels.add(normalized);
      if(source.allergyNotes)notes.add(source.allergyNotes);
      const upgrade=cents(choice.upgrade);
      maxUpgrade=Math.max(maxUpgrade,upgrade);
      return {id:fresh(),name:optionName,price:(upgrade/100).toFixed(2)};
    });
    maximum+=maxUpgrade;
    return {id:fresh(),name:title,minimum:1,maximum:1,options};
  });
  const allergyNotes=[...notes].join('; ');
  if(allergyNotes.length>300)throw new Error('Combined source allergy notes exceed the menu limit. Review and shorten the source notes before composing.');
  if(maximum>999_999_999)throw new Error('The highest possible combo price exceeds the allowed amount.');
  return {id:fresh(),name,allergyNotes,...(input.prepLane?{prepLane:input.prepLane}:{}),
    variants:[{id:fresh(),name:'Combo',price:(base/100).toFixed(2)}],groups};
}
