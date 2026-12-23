type Choice={id:string;name:string;price:string};
type Group={id:string;name:string;minimum:number;maximum:number;options:Choice[]};
type MenuDraft={id:string;name:string;allergyNotes:string;prepLane?:'hot'|'cold';variants:Choice[];groups:Group[]};
export function copyFoodMenuItem(source:MenuDraft,fresh:()=>string):MenuDraft {
 return {id:fresh(),name:source.name.trim()?source.name.slice(0,95)+' copy':'',allergyNotes:source.allergyNotes,
  ...(source.prepLane?{prepLane:source.prepLane}:{}),
  variants:source.variants.map(v=>({id:fresh(),name:v.name,price:v.price})),
  groups:source.groups.map(g=>({id:fresh(),name:g.name,minimum:g.minimum,maximum:g.maximum,
   options:g.options.map(o=>({id:fresh(),name:o.name,price:o.price}))}))};
}
