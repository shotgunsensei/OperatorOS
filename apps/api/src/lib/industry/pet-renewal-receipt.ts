type Row={id:string;title:string;version:number;status:string;data:Record<string,unknown>};
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const date=(value:unknown):value is string=>{
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const time=Date.parse(value+'T00:00:00Z');
  return Number.isFinite(time)&&new Date(time).toISOString().slice(0,10)===value;
};
export function petRenewalReceipt(original:Row,renewal:Row,issued:Row|undefined,expectedVersion:number,expectedStatus:'draft'|'approved'){
  const d=renewal.data,p=original.data;
  if(original.status!=='issued'||d.packageId!==original.id||!uuid.test(String(p.petId))||d.petId!==p.petId||
    typeof d.serviceType!=='string'||!d.serviceType||
    d.serviceType!==p.serviceType||!['consume','release'].includes(String(d.noShowPolicy))||d.noShowPolicy!==p.noShowPolicy||
    d.previousValidThrough!==p.validThrough||!date(p.validThrough)||!date(d.validFrom)||!date(d.validThrough)||
    d.validFrom<=p.validThrough||d.validThrough<d.validFrom||typeof d.credits!=='number'||
    !Number.isSafeInteger(d.credits)||d.credits<1||d.credits>1000||typeof d.successorLabel!=='string'||!d.successorLabel.trim())return null;
  const link={packageId:original.id,renewalId:renewal.id,renewalVersion:renewal.version};
  if(expectedStatus==='draft'&&renewal.version===expectedVersion&&renewal.status==='draft'&&d.successorPackageId===undefined)
    return {...link,state:'not_issued' as const};
  if(renewal.status!=='approved'||renewal.version!==expectedVersion+(expectedStatus==='draft'?1:0)||
    !issued||issued.id===original.id||issued.id!==d.successorPackageId||issued.status!=='issued'||issued.version!==1||
    issued.title!==d.successorLabel||Object.keys(issued.data).length!==6||
    !['petId','serviceType','noShowPolicy','credits','validFrom','validThrough'].every(key=>issued.data[key]===d[key]))return null;
  return {...link,state:'issued' as const,successorPackageId:issued.id,credits:d.credits,validFrom:d.validFrom,validThrough:d.validThrough};
}
