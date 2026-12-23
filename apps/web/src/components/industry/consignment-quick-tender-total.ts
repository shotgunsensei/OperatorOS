export type CheckoutTenderDraft={quote:string;method:string;tax:string;reference:string;tender:string;attach:boolean;verified:boolean};
export function emptyTenderDraft(quote:string):CheckoutTenderDraft{
  return {quote,method:'',tax:'0.00',reference:'',tender:'',attach:false,verified:false};
}
type Editable=Exclude<keyof CheckoutTenderDraft,'quote'|'verified'>;
export function changeTenderDraft<K extends Editable>(draft:CheckoutTenderDraft,field:K,value:CheckoutTenderDraft[K]):CheckoutTenderDraft{
  if(draft[field]===value)return draft;
  return {...draft,[field]:value,verified:false,
    ...(field==='method'||field==='tax'?{tender:''}:{}),...(field==='method'?{attach:false}:{})};
}
export function reviewedTenderTotal(proceeds:number,tax:string,method:string):number|null{
  if(!['cash','external_card'].includes(method)||!Number.isSafeInteger(proceeds)||proceeds<1||proceeds>799999992)return null;
  const match=/^(\d{1,8})(?:\.(\d{1,2}))?$/.exec(tax.trim());
  if(!match)return null;
  const taxCents=Number(match[1])*100+Number((match[2]??'').padEnd(2,'0'));
  return taxCents<=99999999?proceeds+taxCents:null;
}
