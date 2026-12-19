export type ArchivePin={id:string;consignorId:string;month:string;sourceDigest:string;closingCents:number};
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const monthPattern=/^20\d{2}-(?:0[1-9]|1[0-2])$/;
export function pinArchive(row:{id:string;status:string;data:Record<string,unknown>}):ArchivePin|null{
  const {consignorId,month,sourceDigest,closingCents}=row.data;
  if(row.status!=='closed'||!uuid.test(row.id)||typeof consignorId!=='string'||!uuid.test(consignorId)||
    typeof month!=='string'||!monthPattern.test(month)||typeof sourceDigest!=='string'||!/^[a-f0-9]{64}$/.test(sourceDigest)||
    typeof closingCents!=='number'||!Number.isSafeInteger(closingCents))return null;
  return {id:row.id,consignorId,month,sourceDigest,closingCents};
}
export function verifyPin(pin:ArchivePin,payload:unknown):boolean{
  if(!payload||typeof payload!=='object')return false;
  const {archive,proof}=payload as {archive?:Partial<ArchivePin>;proof?:{verified?:boolean}};
  return proof?.verified===true&&archive?.id===pin.id&&archive.month===pin.month&&
    archive.sourceDigest===pin.sourceDigest&&archive.closingCents===pin.closingCents;
}
export function closeCoverage(pins:ArchivePin[],verified:boolean[]){
  if(pins.length<2||pins.length>8||verified.length!==pins.length||new Set(pins.map(p=>p.month)).size!==1||
    new Set(pins.map(p=>p.id)).size!==pins.length||new Set(pins.map(p=>p.consignorId)).size!==pins.length)return null;
  const known=verified.filter(v=>v===true).length;
  const positive=pins.reduce((total,p)=>total+BigInt(Math.max(0,p.closingCents)),BigInt(0));
  const negative=pins.reduce((total,p)=>total+BigInt(Math.min(0,p.closingCents)),BigInt(0));
  const limit=BigInt(Number.MAX_SAFE_INTEGER);
  return {known,unknown:pins.length-known,totals:known===pins.length&&positive<=limit&&negative>=-limit?
    {positive:Number(positive),negative:Number(negative)}:null};
}

type ArchiveCheck='verified'|'unknown'|'denied';
export async function recheckArchiveCoverage<T>(
  pins:readonly T[],prior:readonly boolean[]|undefined,check:(pin:T)=>Promise<ArchiveCheck>,
){
  const statuses=await Promise.all(pins.map((pin,index)=>prior?.length===pins.length&&prior[index]===true?'verified':check(pin)));
  return statuses.includes('denied')?{denied:true,verified:[]}:
    {denied:false,verified:statuses.map(status=>status==='verified')};
}
