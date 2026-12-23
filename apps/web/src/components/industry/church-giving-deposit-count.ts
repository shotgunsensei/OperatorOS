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

export const churchGivingMaxFundLines=6;
export type ChurchGivingFundComparison={status:'matched'|'different';variance:number[]}|{
 status:'allocation-mismatch';variance:number[];designated:number;sourceTotal:number;reviewedTotal:number;
};
export function churchGivingFundComparison(designated:number,lines:readonly {source:string;reviewed:string}[]):
 {status:'invalid'}|ChurchGivingFundComparison{
 if(!Number.isSafeInteger(designated)||designated<0||designated>maxCents||
   lines.length<1||lines.length>churchGivingMaxFundLines)return {status:'invalid'};
 const parsed=lines.map(line=>({source:churchGivingCents(line.source),reviewed:churchGivingCents(line.reviewed)}));
 if(parsed.some(line=>line.source===null||line.reviewed===null))return {status:'invalid'};
 const amounts=parsed as {source:number;reviewed:number}[];
 const sourceTotal=amounts.reduce((sum,line)=>sum+line.source,0);
 const reviewedTotal=amounts.reduce((sum,line)=>sum+line.reviewed,0);
 if(sourceTotal>maxCents||reviewedTotal>maxCents)return {status:'invalid'};
 const variance=amounts.map(({source,reviewed})=>reviewed-source);
 // Preserve valid discrepancies for the manager to resolve, never treat an
 // incomplete list as a reconciled allocation even if every line matches.
 if(sourceTotal!==designated||reviewedTotal!==designated)
  return {status:'allocation-mismatch',variance,designated,sourceTotal,reviewedTotal};
 return {status:variance.some(value=>value!==0)?'different':'matched',variance};
}


export type ChurchGivingWorksheetResult={
 allocated:number;counted:number;parts?:{cash:number;checks:number};
 tender?:ChurchGivingTenderVariance;funds?:ChurchGivingFundComparison;
};

export function churchGivingHandoff(result:ChurchGivingWorksheetResult):string{
 const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
 const dollars=(cents:number)=>usd.format(cents/100);
 const variance=(cents:number)=>cents===0?'matches source':
  dollars(Math.abs(cents))+(cents<0?' below source':' above source');
 const {allocated,counted,parts,tender,funds}=result;
 const discrepancy=counted!==allocated||tender?.status==='different'||(funds!==undefined&&funds.status!=='matched');
 const designatedVariance=(amount:number,designated:number)=>amount===designated?'matches designated total':
  dollars(Math.abs(amount-designated))+(amount<designated?' below designated total':' above designated total');
 return [
  'Giving count worksheet — unofficial handoff',
  'Amounts entered in this worksheet only. Not a ledger entry, bank reconciliation, approval, or proof of independent review.',
  '',
  'Source giving total: '+dollars(allocated),
  'Counted deposit: '+dollars(counted),
  'Combined total: '+variance(counted-allocated),
  ...(parts?['Counted cash: '+dollars(parts.cash),'Counted checks: '+dollars(parts.checks)]:[]),
  ...(tender?['Cash comparison: '+variance(tender.cashVariance),'Checks comparison: '+variance(tender.checkVariance)]:
    ['Cash/check comparison: not performed.']),
  ...(funds?.status==='allocation-mismatch'?[
   'Designated giving total: '+dollars(funds.designated),
   'Source fund subtotal: '+dollars(funds.sourceTotal)+' ('+designatedVariance(funds.sourceTotal,funds.designated)+')',
   'Independently reviewed fund subtotal: '+dollars(funds.reviewedTotal)+' ('+designatedVariance(funds.reviewedTotal,funds.designated)+')',
  ]:[]),
  ...(funds?funds.variance.map((cents,i)=>'Fund '+(i+1)+': '+variance(cents)):
    ['Numbered fund comparison: not performed.']),
  '',
  discrepancy?'Open discrepancy: recheck before handing over the deposit.':
   'The comparisons performed match; any unperformed checks remain unverified.',
  '',
 ].join('\n');
}
