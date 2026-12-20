// HOA-19 period arithmetic foundation. No persistence or statements. The caller
// must load the complete authorized, immutable period and chart in one snapshot.
type PeriodScope={tenantId:string;fundId:string;periodId:string;chartVersion:number};
type Account={id:string;normalSide:'debit'|'credit'};
type JournalLine={accountId:string;side:'debit'|'credit';cents:number};
type Entry=PeriodScope&{entryId:string;lines:readonly JournalLine[]};
type PeriodResult={state:'incomplete'|'scope-mismatch'|'chart-invalid'|'entry-invalid'}|{
  state:'movement-totals';entryCount:number;debits:number;credits:number;
  accounts:Array<{id:string;debits:number;credits:number;netOnNormalSide:number}>;
};
const validId=(value:unknown):value is string=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(value);
const cap=999_999_999;
const validScope=(scope:PeriodScope)=>[scope.tenantId,scope.fundId,scope.periodId].every(validId)&&
  Number.isSafeInteger(scope.chartVersion)&&scope.chartVersion>0;
export function calculatePropertyPeriodMovement(scope:PeriodScope,chart:readonly Account[],
  rows:readonly Entry[],expectedEntryCount:number):PeriodResult{
  if(!validScope(scope))return {state:'scope-mismatch'};
  if(!Number.isSafeInteger(expectedEntryCount)||expectedEntryCount<0||expectedEntryCount>10_000||
    rows.length!==expectedEntryCount)return {state:'incomplete'};
  if(!chart.length||chart.length>500)return {state:'chart-invalid'};
  const accounts=new Map<string,{id:string;normalSide:Account['normalSide'];debits:number;credits:number}>();
  for(const account of chart){
    if(!validId(account.id)||accounts.has(account.id)||!['debit','credit'].includes(account.normalSide))
      return {state:'chart-invalid'};
    accounts.set(account.id,{id:account.id,normalSide:account.normalSide,debits:0,credits:0});
  }
  const entries=new Set<string>();
  let debits=0,credits=0;
  for(const row of rows){
    if(scope.tenantId!==row.tenantId||scope.fundId!==row.fundId||
      scope.periodId!==row.periodId||scope.chartVersion!==row.chartVersion)return {state:'scope-mismatch'};
    if(!validId(row.entryId)||entries.has(row.entryId)||row.lines.length<2||row.lines.length>8)return {state:'entry-invalid'};
    entries.add(row.entryId);
    const used=new Set<string>();
    let debit=0,credit=0;
    for(const line of row.lines){
      const account=accounts.get(line.accountId);
      if(!account||used.has(line.accountId)||!Number.isSafeInteger(line.cents)||line.cents<=0||line.cents>cap||
        (line.side!=='debit'&&line.side!=='credit'))return {state:'entry-invalid'};
      used.add(line.accountId);
      if(line.side==='debit'){debit+=line.cents;account.debits+=line.cents;}
      else{credit+=line.cents;account.credits+=line.cents;}
    }
    if(debit!==credit||debit>cap)return {state:'entry-invalid'};
    debits+=debit;credits+=credit;
  }
  // 10k bounded entries at <= 999,999,999 cents, safely below MAX_SAFE_INTEGER.
  return {state:'movement-totals',entryCount:entries.size,debits,credits,accounts:[...accounts.values()].map(account=>({
    id:account.id,debits:account.debits,credits:account.credits,
    netOnNormalSide:account.normalSide==='debit'?account.debits-account.credits:account.credits-account.debits,
  }))};
}
