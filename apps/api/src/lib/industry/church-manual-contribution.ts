type Json=Record<string,unknown>;
type Allocation={code:string;cents:number};
type Entry={entryRef:string;occurredOn:string;grossCents:number;feeCents:number;netCents:number;allocations:Allocation[]};
export type ChurchContributionBatch={
  batchRef:string;currency:'USD';entries:Entry[];totals:{grossCents:number;feeCents:number;netCents:number;allocatedCents:number};
};
export type ChurchContributionPilot={tenantId:string;recorders:string[];reviewers:string[]};
const hexUuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
const invalid=()=>new Error('CHURCH_MANUAL_CONTRIBUTION_INVALID');

function exact(value:unknown,keys:string[]):Json {
  if(!value||typeof value!=='object'||Array.isArray(value))throw invalid();
  const row=value as Json;
  if(Object.keys(row).length!==keys.length||keys.some(key=>!Object.hasOwn(row,key)))throw invalid();
  return row;
}
function actualDate(input:unknown):input is string {
  if(typeof input!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(input))return false;
  const parsed=new Date(input+'T00:00:00Z');
  return Number.isFinite(parsed.getTime())&&parsed.toISOString().slice(0,10)===input;
}
function token(value:unknown,pattern:RegExp){
  if(typeof value!=='string'||!pattern.test(value))throw invalid();
  return value;
}
function cents(value:unknown){
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<0||value>1_000_000_000)throw invalid();
  return value;
}
function unique(values:string[]) {
  if(new Set(values).size!==values.length)throw invalid();
}
function totals(entries:Entry[]):ChurchContributionBatch['totals']{
  return entries.reduce((total,row)=>({
    grossCents:total.grossCents+row.grossCents,feeCents:total.feeCents+row.feeCents,netCents:total.netCents+row.netCents,
    allocatedCents:total.allocatedCents+row.allocations.reduce((count,allocation)=>count+allocation.cents,0),
  }),{grossCents:0,feeCents:0,netCents:0,allocatedCents:0});
}

/** Historic USD evidence only. Allocations reconcile gross; fees and net are retained separately.
 * No provider integration, payer identity, tax treatment, or money movement is modeled. */
export function validateChurchContributionBatch(input:unknown,today:string):ChurchContributionBatch {
  const batch=exact(input,['batchRef','entries']);
  const batchRef=token(batch.batchRef,/^BATCH-[A-Z0-9]{6,24}$/);
  if(!actualDate(today)||!Array.isArray(batch.entries)||batch.entries.length<1||batch.entries.length>50)throw invalid();
  const entries=batch.entries.map((raw:unknown):Entry=>{
    const row=exact(raw,['entryRef','occurredOn','grossCents','feeCents','netCents','allocations']);
    const entryRef=token(row.entryRef,/^ENTRY-[A-Z0-9]{6,24}$/),occurredOn=row.occurredOn;
    if(!actualDate(occurredOn)||occurredOn>=today)throw invalid();
    const grossCents=cents(row.grossCents),feeCents=cents(row.feeCents),netCents=cents(row.netCents);
    if(grossCents<1||feeCents>grossCents||grossCents-feeCents!==netCents||!Array.isArray(row.allocations)||
      row.allocations.length<1||row.allocations.length>20)throw invalid();
    const allocations=row.allocations.map((raw:unknown):Allocation=>{
      const allocation=exact(raw,['code','cents']),code=token(allocation.code,/^[A-Z][A-Z0-9_-]{1,23}$/),amount=cents(allocation.cents);
      if(!amount)throw invalid();
      return {code,cents:amount};
    }).sort((a,b)=>compare(a.code,b.code));
    unique(allocations.map(row=>row.code));
    if(allocations.reduce((sum,item)=>sum+item.cents,0)!==grossCents)throw invalid();
    return {entryRef,occurredOn,grossCents,feeCents,netCents,allocations};
  }).sort((a,b)=>compare(a.entryRef,b.entryRef));
  unique(entries.map(row=>row.entryRef));
  return {batchRef,currency:'USD',entries,totals:totals(entries)};
}
const negate=(n:number)=>n?-n:0;
export function buildChurchContributionReversal(original:ChurchContributionBatch):ChurchContributionBatch {
  const entries=original.entries.map(row=>({...row,grossCents:negate(row.grossCents),feeCents:negate(row.feeCents),netCents:negate(row.netCents),
    allocations:row.allocations.map(allocation=>({code:allocation.code,cents:negate(allocation.cents)}))}));
  return {batchRef:original.batchRef,currency:'USD',entries,totals:totals(entries)};
}
function signed(value:unknown){
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value>0)throw invalid();
  return negate(value);
}
export function parseStoredChurchContributionBatch(payload:unknown,today:string,reversal:boolean) {
  if(typeof payload!=='string'||payload.length>100_000)throw invalid();
  const stored=exact(JSON.parse(payload),['batchRef','currency','entries','totals']);
  let raw=stored.entries;
  if(reversal){
    if(!Array.isArray(raw))throw invalid();
    raw=raw.map((item:unknown)=>{
      const row=exact(item,['entryRef','occurredOn','grossCents','feeCents','netCents','allocations']);
      if(!Array.isArray(row.allocations))throw invalid();
      return {...row,grossCents:signed(row.grossCents),feeCents:signed(row.feeCents),netCents:signed(row.netCents),
        allocations:row.allocations.map((item:unknown)=>{const allocation=exact(item,['code','cents']);return {...allocation,cents:signed(allocation.cents)};})};
    });
  }
  const positive=validateChurchContributionBatch({batchRef:stored.batchRef,entries:raw},today);
  const canonical=reversal?buildChurchContributionReversal(positive):positive;
  if(JSON.stringify(canonical)!==payload)throw invalid();
  return canonical;
}

/** An explicit, single-tenant allowlist; absent or invalid config mounts nothing. No default privilege. */
export function parseChurchContributionPilot(value:string|undefined):ChurchContributionPilot|null {
  if(!value||value.length>4096)return null;
  try {
    const raw=exact(JSON.parse(value),['tenantId','recorders','reviewers']);
    const tenantId=token(raw.tenantId,hexUuid);
    if(!Array.isArray(raw.recorders)||!Array.isArray(raw.reviewers)||!raw.recorders.length||!raw.reviewers.length||
      raw.recorders.length>20||raw.reviewers.length>20)return null;
    const recorders=raw.recorders.map(item=>token(item,hexUuid)),reviewers=raw.reviewers.map(item=>token(item,hexUuid));
    unique([...recorders,...reviewers]);
    return {tenantId,recorders,reviewers};
  } catch{return null;}
}

export type ChurchContributionFundWitness={code:string;originalCents:number;reversalCents:number;netCents:number};
/** Fund review is about stored allocation cents. It is not a bank or payout reconciliation. */
export function churchContributionReversalFunds(original:ChurchContributionBatch,reversal:ChurchContributionBatch):ChurchContributionFundWitness[]{
  if(JSON.stringify(buildChurchContributionReversal(original))!==JSON.stringify(reversal))throw invalid();
  const funds=new Map<string,ChurchContributionFundWitness>();
  for(const [batch,field] of [[original,'originalCents'],[reversal,'reversalCents']] as const){
    for(const entry of batch.entries)for(const allocation of entry.allocations){
      const value=funds.get(allocation.code)??{code:allocation.code,originalCents:0,reversalCents:0,netCents:0};
      value[field]+=allocation.cents;
      funds.set(allocation.code,value);
    }
  }
  return [...funds.values()].sort((a,b)=>compare(a.code,b.code)).map(row=>{
    const netCents=row.originalCents+row.reversalCents;
    if(row.originalCents<1||row.reversalCents!==-row.originalCents||netCents!==0)throw invalid();
    return {...row,netCents};
  });
}
