const max=99_999_999;
export function creditDelta(balance:number,action:'issue'|'redeem'|'reverse',cents:number,debit:number|null):number|null{
  if(!Number.isSafeInteger(balance)||balance<0||balance>max||!Number.isSafeInteger(cents)||cents<1||cents>max)return null;
  if(action==='redeem')return debit===null&&balance>=cents?-cents:null;
  if(action==='issue')return debit===null&&balance+cents<=max?cents:null;
  if(action==='reverse')return cents===debit&&balance+cents<=max?cents:null;
  return null;
}
