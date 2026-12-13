/** Test-only observations. These are not instruments, redeemable balances, or customer accounts. */
export type SyntheticCreditEntry={
  id:string;customerKey:string;action:'observed_issue'|'observed_void';cents:number;reference:string;
  originalId:string|null;reason:'fixture_issue_evidence'|'fixture_duplicate_reversal'|'fixture_clerical_reversal';actorId:string;
};
export type SyntheticCreditCommand=Omit<SyntheticCreditEntry,'id'|'actorId'>;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const syntheticBuyer=(v:unknown):v is string=>typeof v==='string'&&v.startsWith('fixture-buyer-')&&uuid.test(v.slice('fixture-buyer-'.length));
export const syntheticId=(v:unknown):v is string=>typeof v==='string'&&uuid.test(v);
const ref=(v:unknown):v is string=>typeof v==='string'&&/^SYNTH-[A-Z0-9][A-Z0-9_.-]{3,67}$/.test(v);
const positive=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=1&&v<=99_999_999;
const validReason=(action:unknown,v:unknown):v is SyntheticCreditEntry['reason']=>action==='observed_issue'?v==='fixture_issue_evidence':
  v==='fixture_duplicate_reversal'||v==='fixture_clerical_reversal';
const validAction=(action:unknown,originalId:unknown)=>action==='observed_issue'&&originalId===null||
  action==='observed_void'&&syntheticId(originalId);
export function parseSyntheticCredit(raw:unknown):SyntheticCreditCommand|null{
  const keys=['customerKey','action','cents','reference','originalId','reason','verified'];
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==keys.length||keys.some(key=>!Object.hasOwn(raw,key)))return null;
  const r=raw as Record<string,unknown>,reference=typeof r.reference==='string'?r.reference.trim().toUpperCase():'';
  if(!syntheticBuyer(r.customerKey)||!validAction(r.action,r.originalId)||!positive(r.cents)||!ref(reference)||
    !validReason(r.action,r.reason)||r.verified!==true)return null;
  return {customerKey:r.customerKey,action:r.action as SyntheticCreditCommand['action'],cents:r.cents,reference,
    originalId:r.originalId as string|null,reason:r.reason};
}
export function observeSyntheticBalance(entries:readonly SyntheticCreditEntry[],customerKey:string){
  if(!syntheticBuyer(customerKey)||entries.length>5000)return null;
  const byId=new Map<string,SyntheticCreditEntry>(),refs=new Set<string>(),voided=new Set<string>();
  let balance=0;
  for(const row of entries){
    if(!syntheticId(row.id)||!syntheticId(row.actorId)||!syntheticBuyer(row.customerKey)||!positive(row.cents)||
      !validAction(row.action,row.originalId)||!ref(row.reference)||!validReason(row.action,row.reason)||byId.has(row.id)||refs.has(row.reference))return null;
    byId.set(row.id,row);refs.add(row.reference);
    if(row.action==='observed_issue'&&row.customerKey===customerKey)balance+=row.cents;
  }
  for(const row of entries){
    if(row.action!=='observed_void')continue;
    const parent=byId.get(String(row.originalId));
    if(!parent||parent.action!=='observed_issue'||parent.customerKey!==row.customerKey||
      parent.cents!==row.cents||voided.has(parent.id))return null;
    voided.add(parent.id);
    if(row.customerKey===customerKey)balance-=row.cents;
  }
  return Number.isSafeInteger(balance)&&balance>=0?{observedBalanceCents:balance,voided}:null;
}
export function decideSyntheticCredit(entries:readonly SyntheticCreditEntry[],command:SyntheticCreditCommand,actorId:string,id:string){
  if(!syntheticId(actorId)||!syntheticId(id)||!observeSyntheticBalance(entries,command.customerKey))
    return {ok:false as const,error:'Synthetic ledger evidence is inconsistent.'};
  const previous=entries.find(row=>row.reference===command.reference);
  if(previous){
    if(previous.actorId===actorId&&Object.entries(command).every(([key,value])=>previous[key as keyof SyntheticCreditEntry]===value))
      return {ok:true as const,replay:true,entry:previous};
    return {ok:false as const,error:'Synthetic external reference already used.'};
  }
  if(entries.length>=5000)return {ok:false as const,error:'Synthetic ledger proof limit reached.'};
  if(command.action==='observed_void'){
    const issue=entries.find(row=>row.id===command.originalId&&row.customerKey===command.customerKey&&row.action==='observed_issue');
    if(!issue||issue.cents!==command.cents||entries.some(row=>row.action==='observed_void'&&row.originalId===issue.id))
      return {ok:false as const,error:'Only one exact reversal of that original recorded observation is allowed.'};
  }
  const entry={...command,id,actorId};
  if(!observeSyntheticBalance([...entries,entry],command.customerKey))return {ok:false as const,error:'Synthetic observation is not valid.'};
  return {ok:true as const,replay:false,entry};
}
