const moneyFields=['openingCents','salePayableCents','recordedPaidCents','recordedReturnCents','adjustmentCents','closingCents'] as const;
export const payableSourceKinds={sale:'Sale payable',paid:'Recorded external payout',refund:'Recorded reversal',adjustment:'Signed correction'} as const;
type Kind=keyof typeof payableSourceKinds;
type Archive=Record<typeof moneyFields[number],number|null>&{id:string;month:string;consignorTitle:string;sourceDigest:string|null};
type Line={id:string;sourceType:'stock_item'|'period_adjustment';kind:Kind;on:string;scope:'opening'|'movement';signedCents:number};
type Basis={kind:'prior_statement';id:string}|{kind:'retained_preperiod_facts';id?:never};
export type PayableProof={archive:Archive;proof:{verified:boolean;reason:string|null;basis:Basis|null;totalSources:number;nextOffset:number|null;lines:Line[]}};
type Pin={id:string;data:Record<string,unknown>};
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const safe=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v);
const day=(v:unknown)=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const text=(v:unknown)=>typeof v==='string'&&v.trim()!=='';
const hash=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);

export function matchesPayableProof(v:unknown,pin:Pin,offset:number,previous?:PayableProof):v is PayableProof{
 if(!object(v)||!object(v.archive)||!object(v.proof)||!safe(offset)||offset<0||offset%50!==0)return false;
 const {archive,proof}=v;
 if(archive.id!==pin.id||archive.month!==pin.data.month||typeof archive.month!=='string'||!/^20\d{2}-(?:0[1-9]|1[0-2])$/.test(archive.month)||
  !text(archive.consignorTitle)||(text(pin.data.consignorTitle)&&archive.consignorTitle!==pin.data.consignorTitle)||
  (archive.sourceDigest!==null&&!hash(archive.sourceDigest))||(hash(pin.data.sourceDigest)&&archive.sourceDigest!==pin.data.sourceDigest)||
  !moneyFields.every(key=>(archive[key]===null||safe(archive[key]))&&(!safe(pin.data[key])||archive[key]===pin.data[key]))||
  !Array.isArray(proof.lines))return false;
 if(previous&&(!moneyFields.every(key=>archive[key]===previous.archive[key])||archive.sourceDigest!==previous.archive.sourceDigest))return false;
 if(proof.verified===false)return proof.basis===null&&text(proof.reason)&&proof.totalSources===0&&proof.nextOffset===null&&proof.lines.length===0;
 const count=proof.totalSources;
 if(proof.verified!==true||proof.reason!==null||!hash(archive.sourceDigest)||!object(proof.basis)||
  !(proof.basis.kind==='retained_preperiod_facts'||(proof.basis.kind==='prior_statement'&&text(proof.basis.id)))||
  !safe(count)||count<0||count>20_000||(offset!==0&&offset>=count)||
  proof.lines.length!==Math.min(50,count-offset)||proof.nextOffset!==(count>offset+50?offset+50:null))return false;
 if(previous&&(count!==previous.proof.totalSources||proof.basis.kind!==previous.proof.basis?.kind||
  proof.basis.id!==previous.proof.basis?.id))return false;
 const seen=new Set<string>();
 return proof.lines.every(line=>{
  if(!object(line)||!text(line.id)||typeof line.kind!=='string'||!Object.hasOwn(payableSourceKinds,line.kind)||!day(line.on)||
   (line.scope!=='opening'&&line.scope!=='movement')||!safe(line.signedCents)||
   line.sourceType!==(line.kind==='adjustment'?'period_adjustment':'stock_item'))return false;
  const key=JSON.stringify([line.kind,line.id]);
  if(seen.has(key))return false;
  seen.add(key);return true;
 });
}
