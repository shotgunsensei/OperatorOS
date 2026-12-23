type Source={date:string;cents:number;receipt:string};
type ReviewPacket={id:string;proposalHash:string;reviewHash:string|null;sourceCurrent:boolean;canReview:boolean;vendorSourceId:string|null;
 evidence:{assessment:Source;vendor:Source};reviewedByCurrentActor:boolean};
const object=(value:unknown):value is Record<string,unknown>=>typeof value==='object'&&value!==null&&!Array.isArray(value);
const hash=(value:unknown)=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
function sameSource(original:unknown,latest:unknown){
 return object(original)&&object(latest)&&typeof original.date==='string'&&Number.isSafeInteger(original.cents)&&hash(original.receipt)&&
  latest.date===original.date&&latest.cents===original.cents&&latest.receipt===original.receipt;
}
/** Classify only a fresh server read of precisely the proposal that was reviewed. */
export function classifyExactPropertyPeriodReview(original:ReviewPacket,latest:unknown){
 if(!original.sourceCurrent||!original.canReview||original.reviewHash!==null||original.reviewedByCurrentActor!==false||!original.vendorSourceId||!object(original.evidence)||
    !hash(original.proposalHash)||!object(latest)||latest.id!==original.id||latest.proposalHash!==original.proposalHash||
    latest.sourceCurrent!==true||latest.vendorSourceId!==original.vendorSourceId||!object(latest.evidence)||
    !sameSource(original.evidence.assessment,latest.evidence.assessment)||!sameSource(original.evidence.vendor,latest.evidence.vendor)||
    typeof latest.canReview!=='boolean'||typeof latest.reviewedByCurrentActor!=='boolean')return 'unconfirmed' as const;
 if(latest.reviewHash===null&&latest.reviewedByCurrentActor===false&&latest.canReview===true)return 'not-recorded' as const;
 if(!hash(latest.reviewHash)||latest.canReview!==false)return 'unconfirmed' as const;
 return latest.reviewedByCurrentActor?'reviewed-by-you' as const:'reviewed-by-other' as const;
}
