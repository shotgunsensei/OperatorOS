type Scope={tenantId:string;userId:string};
type Claim=Scope & {kind:string;active:boolean;sourceVersion:number};
type Binding=Scope & {consignorId:unknown;status:string;subjectVersion:unknown};
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export function authorizeSelfStockRead(session:Scope,claim:Claim|null,bindings:readonly Binding[]){
  if(!uuid.test(session.tenantId)||!uuid.test(session.userId)||!claim||claim.kind!=='consignment_external'||claim.active!==true||
    claim.tenantId!==session.tenantId||claim.userId!==session.userId||!Number.isSafeInteger(claim.sourceVersion)||
    claim.sourceVersion<1||claim.sourceVersion>2147483647||bindings.length!==1)return null;
  const b=bindings[0];
  return b.tenantId===session.tenantId&&b.userId===session.userId&&b.status==='active'&&b.subjectVersion===claim.sourceVersion&&
    typeof b.consignorId==='string'&&uuid.test(b.consignorId)?b.consignorId:null;
}
export function summarizeSelfStock(rows:ReadonlyArray<{status:string;count?:number}>){
  const out={received:0,inStore:0,saleRecorded:0,awaitingPickup:0,returned:0,closedCustody:0,unclassified:0,total:0};
  for(const r of rows){
    const n=r.count??1;
    if(!Number.isSafeInteger(n)||n<1||!Number.isSafeInteger(out.total+n))throw new Error('Invalid exact inventory count');
    const key=r.status==='received'?'received':r.status==='held'||r.status==='on_floor'?'inStore':
      r.status==='sold'||r.status==='settled'?'saleRecorded':r.status==='withdrawn'?'awaitingPickup':
      r.status==='returned'||r.status==='sale_returned'?'returned':
      r.status==='picked_up'||r.status==='donated'?'closedCustody':'unclassified';
    out[key]+=n;out.total+=n;
  }
  return out;
}
