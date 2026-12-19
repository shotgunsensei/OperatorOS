const normalized=(value:string)=>value.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().trim();

export function matchesCloseoutSearch(query:string,title:string,category:string):boolean{
  const words=normalized(query);
  if(!words)return true;
  const label=normalized(title+' '+category);
  return words.split(/\s+/).every(term=>label.includes(term));
}
