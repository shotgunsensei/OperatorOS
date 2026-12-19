type ItemText={name:string;variants:readonly {name:string}[]};
type BadgeText={kind:'number'|'letter'|'icon';label:string};
const normal=(value:string)=>value.normalize('NFD').replace(/\p{M}/gu,'').trim().toLowerCase();

/** Visible menu discovery only; never chooses a variant, authorizes checkout or resolves a keypad shortcut. */
export function foodRegisterMenuMatcher(search:string){
 const term=normal(search),tokens=term?term.split(/\s+/u):[];
 return (item:ItemText,badge?:BadgeText)=>{
  if(!tokens.length)return true;
  if(badge&&badge.kind!=='icon'&&normal(badge.label)===term)return true;
  const label=normal(item.name)+' '+(badge?.kind==='icon'?normal(badge.label):'');
  const matches=(text:string)=>tokens.every(token=>text.includes(token));
  return matches(label)||item.variants.some(variant=>matches(label+' '+normal(variant.name)));
 };
}
