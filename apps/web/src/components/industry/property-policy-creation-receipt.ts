export type PolicyVersionInput={title:string;expectedRevision:number|null;sourceRef:string;note:string};
export type PolicyRequestInput={documentId:string;revision:number;digest:string;officerId:string;purpose:string};
const isReceipt=(value:unknown):value is Record<string,unknown>=>Boolean(value)&&typeof value==='object';

export function matchesIndexedPolicyVersion(value:unknown,id:string,versionId:string,body:PolicyVersionInput){
 return isReceipt(value)&&value.id===id&&value.versionId===versionId&&value.revision===(body.expectedRevision??0)+1&&
  value.title===body.title&&value.sourceRef===body.sourceRef&&value.note===body.note&&typeof value.digest==='string'&&/^[a-f0-9]{64}$/.test(value.digest);
}
export function matchesOpenedPolicyRequest(value:unknown,id:string,body:PolicyRequestInput){
 // Assigned officer is validated by the signed endpoint, but not returned in this receipt.
 return isReceipt(value)&&value.id===id&&value.documentId===body.documentId&&value.requestedRevision===body.revision&&
  value.requestedDigest===body.digest&&value.purpose===body.purpose&&value.version===1&&value.state==='open';
}

export type PolicyBatchInput={documents:Array<{documentId:string;revision:number;digest:string}>;officerId:string;purpose:string};
export function matchesPolicyBatch(value:unknown,id:string,body:PolicyBatchInput){
 if(!isReceipt(value)||value.batchId!==id||value.officerId!==body.officerId||value.purpose!==body.purpose||!Array.isArray(value.requests)||value.requests.length!==body.documents.length)return false;
 const rows:unknown[]=value.requests;
 return rows.every(row=>isReceipt(row)&&typeof row.requestId==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-8[a-f0-9]{3}-8[a-f0-9]{3}-[a-f0-9]{12}$/.test(row.requestId))&&
   new Set(rows.map(row=>(row as Record<string,unknown>).requestId)).size===rows.length&&
   body.documents.every(source=>rows.filter(row=>isReceipt(row)&&row.documentId===source.documentId&&row.revision===source.revision&&row.digest===source.digest).length===1);
}
