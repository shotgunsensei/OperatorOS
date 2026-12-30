export type CreditEntry={id:string;kind:'issue'|'redeem'|'reverse';reference:string;cents:number;delta:number;revision:number;reason:string;recordedAt:string;originalId:string|null};
export type CreditLedger={accountCode:string;balance:number;revision:number;entries:CreditEntry[]};
export type CreditCommand=Pick<CreditEntry,'kind'|'reference'|'cents'|'revision'|'reason'|'originalId'>&{reviewed:true};
const uuid=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const reasons={issue:'approved_adjustment',redeem:'external_credit_use',reverse:'recording_error'};
const object=(input:unknown):Record<string,unknown>|null=>input&&typeof input==='object'&&!Array.isArray(input)?input as Record<string,unknown>:null;

export function readCreditLedger(input:unknown,account:string):CreditLedger|null{
 const data=object(input);
 if(data?.accountCode!==account||!Array.isArray(data.entries)||data.entries.length>250||data.revision!==data.entries.length)return null;
 const ids=new Map<string,CreditEntry>(),references=new Set<string>(),reversed=new Set<string>();
 let balance=0;
 for(const [i,row] of data.entries.entries()){
  const e=object(row);
  if(!e||e.revision!==i+1||!uuid(e.id)||!uuid(e.reference)||ids.has(e.id)||references.has(e.reference)||
   (e.kind!=='issue'&&e.kind!=='redeem'&&e.kind!=='reverse')||e.reason!==reasons[e.kind]||
   typeof e.recordedAt!=='string'||!/^\d{4}-\d\d-\d\dT/.test(e.recordedAt)||!Number.isFinite(Date.parse(e.recordedAt))||
   typeof e.cents!=='number'||!Number.isInteger(e.cents)||e.cents<1||e.cents>1000000)return null;
  if(e.kind==='reverse'){
   const original=uuid(e.originalId)?ids.get(e.originalId):undefined;
   if(!original||original.kind==='reverse'||e.cents!==original.cents||e.delta!==-original.delta||reversed.has(original.id)||
    (original.kind==='issue'&&original.revision!==i))return null;
   reversed.add(original.id);
  }else if(e.originalId!==null||e.delta!==(e.kind==='redeem'?-e.cents:e.cents))return null;
  balance+=e.delta as number;
  if(balance<0||balance>1000000)return null;
  ids.set(e.id,row as CreditEntry);references.add(e.reference);
 }
 return data.balance===balance?data as CreditLedger:null;
}

export function exactCreditEntry(ledger:CreditLedger,command:CreditCommand,receipt?:unknown){
 const entry=ledger.entries[command.revision];
 if(!entry||entry.kind!==command.kind||entry.reference!==command.reference||entry.cents!==command.cents||
  entry.reason!==command.reason||entry.originalId!==command.originalId)return false;
 if(receipt===undefined)return true;
 const sent=object(receipt);
 return sent!==null&&Object.keys(entry).every(key=>entry[key as keyof CreditEntry]===sent[key]);
}

/** Compare immutable native ledger data, ignoring no fields used by the signed ledger proof. */
export function sameCreditLedger(a:CreditLedger,b:CreditLedger){
 const pins=(v:CreditLedger)=>[v.accountCode,v.balance,v.revision,v.entries.map(e=>[e.id,e.revision,e.kind,e.reference,e.cents,e.delta,e.originalId,e.reason,e.recordedAt])];
 return JSON.stringify(pins(a))===JSON.stringify(pins(b));
}
export function creditPeriodEvidence(ledger:CreditLedger,from:string,through:string){
 const amounts={entryCount:0,openingCents:0,issueCents:0,useCents:0,reverseIssueCents:0,reverseUseCents:0,closingCents:0};
 const entries:CreditEntry[]=[];
 for(const entry of ledger.entries){const day=entry.recordedAt.slice(0,10);if(!/^20\d{2}-\d{2}-\d{2}$/.test(day)||!Number.isFinite(Date.parse(day+'T00:00:00Z'))||new Date(day+'T00:00:00Z').toISOString().slice(0,10)!==day)return null;
  if(day<from){amounts.openingCents+=entry.delta;continue;}if(day>through)continue;
  entries.push(entry);amounts.entryCount++;if(entry.kind==='issue')amounts.issueCents+=entry.cents;else if(entry.kind==='redeem')amounts.useCents+=entry.cents;else if(entry.delta<0)amounts.reverseIssueCents+=entry.cents;else amounts.reverseUseCents+=entry.cents;
 }
 amounts.closingCents=amounts.openingCents+amounts.issueCents-amounts.useCents-amounts.reverseIssueCents+amounts.reverseUseCents;
 if(!Object.values(amounts).every(Number.isSafeInteger)||amounts.closingCents<0||amounts.closingCents!==ledger.entries.filter(e=>e.recordedAt.slice(0,10)<=through).reduce((n,e)=>n+e.delta,0))return null;
 return {amounts,entries};
}