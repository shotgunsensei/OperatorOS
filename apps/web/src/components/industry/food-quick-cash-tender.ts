type TenderPick={cents:number;kind:'exact'|'bill'};
type TenderEstimate={kind:'remaining'|'change'|'exact';cents:number};
// Same cents limit as the register's existing seven-dollar-digit input.
const valid=(amount:unknown):amount is number=>typeof amount==='number'&&Number.isSafeInteger(amount)&&amount>0&&amount<=999999999;
export function quickCashTenders(balance:number,fullOnly:boolean):TenderPick[]{
  if(!valid(balance))return [];
  const bills=[100,500,1000,2000,5000,10000];
  return [{cents:balance,kind:'exact'},...bills.filter(amount=>amount!==balance&&(!fullOnly||amount>=balance))
    .map(cents=>({cents,kind:'bill' as const}))];
}
export function cashTenderEstimate(balance:number,received:number|null,fullOnly:boolean):TenderEstimate|null{
  if(!valid(balance)||!valid(received)||(fullOnly&&received<balance))return null;
  return received===balance?{kind:'exact',cents:0}:received<balance?
    {kind:'remaining',cents:balance-received}:{kind:'change',cents:received-balance};
}
