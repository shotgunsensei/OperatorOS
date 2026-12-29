type TenderPick={cents:number;kind:'exact'|'bill'};
type TenderEstimate={kind:'remaining'|'change'|'exact';cents:number};
// Same cents limit as the register's existing seven-dollar-digit input.
const valid=(amount:unknown):amount is number=>typeof amount==='number'&&Number.isSafeInteger(amount)&&amount>0&&amount<=999999999;
export const defaultQuickCashPresets=[100,500,1000,2000,5000,10000] as const;
export function validCashPresets(value:unknown):value is number[]{return Array.isArray(value)&&value.length>=1&&value.length<=8&&value.every(valid)&&new Set(value).size===value.length;}
export function quickCashTenders(balance:number,fullOnly:boolean,presets?:number[]):TenderPick[]{
  if(!valid(balance))return [];
  const bills=validCashPresets(presets)?presets:defaultQuickCashPresets;
  return [{cents:balance,kind:'exact'},...bills.filter(amount=>amount!==balance&&(!fullOnly||amount>=balance))
    .map(cents=>({cents,kind:'bill' as const}))];
}
export function cashTenderEstimate(balance:number,received:number|null,fullOnly:boolean):TenderEstimate|null{
  if(!valid(balance)||!valid(received)||(fullOnly&&received<balance))return null;
  return received===balance?{kind:'exact',cents:0}:received<balance?
    {kind:'remaining',cents:balance-received}:{kind:'change',cents:received-balance};
}
