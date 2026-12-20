export const churchGivingDenominations=[
 [10000,'$100'],[5000,'$50'],[2000,'$20'],[1000,'$10'],[500,'$5'],[200,'$2'],[100,'$1'],
 [50,'50¢'],[25,'25¢'],[10,'10¢'],[5,'5¢'],[1,'1¢'],
] as const;
const maxCents=999999999;

export function churchGivingCents(raw:string):number|null{
 const parts=/^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(raw.trim());
 return parts?Number(parts[1])*100+Number((parts[2]??'').padEnd(2,'0')):null;
}

export function churchGivingCount(quantities:Record<string,string>,checkTotal:string){
 const checks=churchGivingCents(checkTotal);
 if(checks===null)return null;
 let cash=0;
 for(const [key,value] of Object.entries(quantities)){
  const denomination=churchGivingDenominations.find(([amount])=>String(amount)===key);
  if(!denomination)return null;
  if(value==='')continue;
  if(!/^\d{1,5}$/.test(value)||value.trim()!==value)return null;
  cash+=denomination[0]*Number(value);
 }
 const total=cash+checks;
 return total<=maxCents?{cash,checks,total}:null;
}

export type ChurchGivingTenderVariance={status:'matched'|'different';cashVariance:number;checkVariance:number};

export function churchGivingTenderComparison(allocated:number,sourceCash:string,sourceChecks:string,
 counted:{cash:number;checks:number}):{status:'invalid'}|{status:'source-mismatch'}|ChurchGivingTenderVariance{
 const cash=churchGivingCents(sourceCash),checks=churchGivingCents(sourceChecks);
 if(cash===null||checks===null)return {status:'invalid'};
 if(cash+checks!==allocated)return {status:'source-mismatch'};
 const cashVariance=counted.cash-cash,checkVariance=counted.checks-checks;
 return {status:cashVariance||checkVariance?'different':'matched',cashVariance,checkVariance};
}
