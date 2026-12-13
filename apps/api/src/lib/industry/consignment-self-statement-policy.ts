export function redactReleasedStatement(data:Record<string,unknown>){
  const {month,periodStart,periodThrough,closingCents,sourceDigest}=data;
  if(typeof month!=='string'||! /^(?:19|20|21)\d{2}-(?:0[1-9]|1[0-2])$/.test(month)||periodStart!==month+'-01'||
    typeof sourceDigest!=='string'||!/^[a-f0-9]{64}$/.test(sourceDigest)||typeof closingCents!=='number'||
    !Number.isSafeInteger(closingCents))return null;
  const [year,monthNumber]=month.split('-').map(Number);
  if(periodThrough!==new Date(Date.UTC(year,monthNumber,0)).toISOString().slice(0,10))return null;
  return {month,periodStart,periodThrough,closingCents};
}
