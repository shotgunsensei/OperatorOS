type DraftLine={fund:string;label:string;amount:string};
function cents(value:string){
 if(!/^\d{1,7}(?:\.\d{1,2})?$/.test(value))return null;
 const [whole,middle='']=value.split('.');const n=Number(whole)*100+Number(middle.padEnd(2,'0'));return n>0?n:null;
}
export function checkJournalDraft(debit:DraftLine,credit:DraftLine){
 if(!['operating','reserve'].includes(debit.fund)||debit.fund!==credit.fund)return {ok:false,error:'Use the same operating or reserve fund for both sides.'} as const;
 const names=[debit.label.trim(),credit.label.trim()];
 if(names.some(x=>!x||x.length>60||/[\x00-\x1f\x7f]/.test(x))||names[0].toLowerCase()===names[1].toLowerCase())
  return {ok:false,error:'Enter two distinct account labels.'} as const;
 const a=cents(debit.amount.trim()),b=cents(credit.amount.trim());
 if(a===null||b===null)return {ok:false,error:'Both amounts must be positive USD with at most two decimals.'} as const;
 if(a!==b)return {ok:false,error:'Debits and credits differ by '+Math.abs(a-b)+' cents.'} as const;
 return {ok:true,fund:debit.fund,amountCents:a} as const;
}
