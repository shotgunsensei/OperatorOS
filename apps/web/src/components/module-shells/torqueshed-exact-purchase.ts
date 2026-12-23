type Quote = {key:string;units:number;amountMinor:number;currency:string};
type Readiness = {providerMode:string;catalogVersion:string|null};
export type TorquePurchaseIntent = {diagnosticSessionId:string;packageKey:string;units:number;amountMinor:number;currency:string;providerMode:'test'|'live';catalogVersion:string;key:string;purchaseId?:string};
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const keyPattern=/^[A-Za-z0-9._:-]{8,200}$/;
const terminalStates=new Set(['credited','cancelled','expired','failed','refunded','disputed']);
const activeStates=new Set(['creating_checkout','checkout_open','payment_pending','paid_pending_credit']);
const isRecord=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const integer=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)?v:typeof v==='string'&&/^\d+$/.test(v)&&Number.isSafeInteger(Number(v))?Number(v):null;
const currency=(v:unknown)=>typeof v==='string'&&/^[a-z]{3}$/i.test(v)?v.toLowerCase():null;
export function newPurchaseIntent(diagnosticSessionId:string,quote:Quote,readiness:Readiness,key:string):TorquePurchaseIntent|null {
  if(!uuid.test(diagnosticSessionId)||!quote.key||!keyPattern.test(key)||!Number.isSafeInteger(quote.units)||quote.units<=0||
    !Number.isSafeInteger(quote.amountMinor)||quote.amountMinor<=0||!currency(quote.currency)||
    (readiness.providerMode!=='test'&&readiness.providerMode!=='live')||!readiness.catalogVersion) return null;
  return {diagnosticSessionId,packageKey:quote.key,units:quote.units,amountMinor:quote.amountMinor,currency:currency(quote.currency)!,
    providerMode:readiness.providerMode,catalogVersion:readiness.catalogVersion,key};
}
export function readPurchaseIntent(serialized:string|null):TorquePurchaseIntent|null {
  if(serialized===null)return null;
  const value:unknown=JSON.parse(serialized);
  if(!isRecord(value)||typeof value.diagnosticSessionId!=='string'||typeof value.packageKey!=='string'||typeof value.units!=='number'||
    typeof value.amountMinor!=='number'||typeof value.currency!=='string'||typeof value.providerMode!=='string'||
    typeof value.catalogVersion!=='string'||typeof value.key!=='string')throw Error('The saved checkout reference is invalid.');
  const parsed=newPurchaseIntent(value.diagnosticSessionId,{key:value.packageKey,units:value.units,amountMinor:value.amountMinor,currency:value.currency},
    {providerMode:value.providerMode,catalogVersion:value.catalogVersion},value.key);
  if(!parsed||(value.purchaseId!==undefined&&(typeof value.purchaseId!=='string'||!uuid.test(value.purchaseId))))throw Error('The saved checkout reference is invalid.');
  return {...parsed,...(typeof value.purchaseId==='string'?{purchaseId:value.purchaseId}:{})};
}
export function matchesPurchaseQuote(intent:TorquePurchaseIntent,diagnostic:string,quote:Quote,readiness:Readiness):boolean {
  return intent.diagnosticSessionId===diagnostic&&intent.packageKey===quote.key&&intent.units===quote.units&&
    intent.amountMinor===quote.amountMinor&&intent.currency===currency(quote.currency)&&intent.providerMode===readiness.providerMode&&intent.catalogVersion===readiness.catalogVersion;
}
function matchesReceiptFields(intent:TorquePurchaseIntent,receipt:Record<string,unknown>):boolean {
  return receipt.diagnosticSessionId===intent.diagnosticSessionId&&receipt.packageKey===intent.packageKey&&
    integer(receipt.units)===intent.units&&integer(receipt.amountMinor)===intent.amountMinor&&currency(receipt.currency)===intent.currency&&
    receipt.providerMode===intent.providerMode&&receipt.catalogVersion===intent.catalogVersion;
}
export function exactCheckoutPurchase(intent:TorquePurchaseIntent,value:unknown):boolean {
  if(!isRecord(value)||typeof value.id!=='string'||!uuid.test(value.id)||(intent.purchaseId&&intent.purchaseId!==value.id))return false;
  return matchesReceiptFields(intent,value)&&typeof value.status==='string'&&
    (activeStates.has(value.status)||terminalStates.has(value.status)||['pending','checkout_created','partially_refunded'].includes(value.status));
}
export function exactPurchaseStatus(purchaseId:string,value:unknown,intent?:TorquePurchaseIntent|null):boolean {
  if(!uuid.test(purchaseId)||!isRecord(value)||value.purchaseId!==purchaseId||value.authority!=='operatoros_ledger'||
    typeof value.state!=='string'||(!activeStates.has(value.state)&&!terminalStates.has(value.state))||
    value.terminal!==terminalStates.has(value.state)||value.credited!==(value.state==='credited')||
    typeof value.packageKey!=='string'||integer(value.units)===null||integer(value.amountMinor)===null||!currency(value.currency)||
    !isRecord(value.settlementPolicy)||typeof value.settlementPolicy.state!=='string'||integer(value.settlementPolicy.units)===null)return false;
  if(!intent)return true;
  if(!matchesReceiptFields(intent,value))return false;
  // A return can arrive before the checkout response was bound in storage.
  // A matching quote alone is not proof: a distinct purchase can share it.
  if(!intent.purchaseId)return value.idempotencyKey===intent.key;
  return intent.purchaseId===purchaseId&&(value.idempotencyKey===undefined||value.idempotencyKey===intent.key);
}
