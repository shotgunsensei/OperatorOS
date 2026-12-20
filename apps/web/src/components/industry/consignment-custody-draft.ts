type Scope={tenantId:string;returnId:string};
type Basis={returnId:string;returnVersion:number;stockVersion:number};
type Attempt=Basis&{tenantId:string;reference:FormDataEntryValue|null;handoffOn:FormDataEntryValue|null};
type Review=Basis&{canRecord:boolean;handoff:unknown};

export function recoverUnsavedCustodyDraft(review:Review,original:Attempt,scope:Scope){
  if(scope.tenantId!==original.tenantId||scope.returnId!==original.returnId||
    review.returnId!==original.returnId||review.returnVersion!==original.returnVersion||review.stockVersion!==original.stockVersion||
    review.canRecord!==true||review.handoff!==null)return null;
  const {reference,handoffOn}=original;
  if(typeof reference!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(reference)||
    typeof handoffOn!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(handoffOn))return null;
  return {reference,handoffOn};
}
