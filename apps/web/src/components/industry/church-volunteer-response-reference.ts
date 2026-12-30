/** Preserve only the exact command identity; no volunteer/role names or notes
 * in browser storage. Read-only recovery is explicitly requested by the user. */
export type VolunteerResponseCommand={coverageId:string;coverageVersion:number;serviceVersion:number;response:'accept'|'decline';requestId:string};
export type VolunteerResponseReceipt=VolunteerResponseCommand&{receiptId:string;recordedAt:string;resultingCoverageVersion:number};
const uuid=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
const version=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0&&value<=2_147_483_646;
const markerKey=(tenant:string)=>'operatoros:church-volunteer-response:'+tenant;
function commandOf(value:unknown):VolunteerResponseCommand{
 if(!value||typeof value!=='object')throw Error('The local response reference is unreadable.');
 const v=value as VolunteerResponseCommand;
 if(Object.keys(v).sort().join(',')!=='coverageId,coverageVersion,requestId,response,serviceVersion'||
    !uuid(v.coverageId)||!uuid(v.requestId)||!version(v.coverageVersion)||!version(v.serviceVersion)||!['accept','decline'].includes(v.response))
  throw Error('The local response reference is unreadable.');
 return {coverageId:v.coverageId,coverageVersion:v.coverageVersion,serviceVersion:v.serviceVersion,response:v.response,requestId:v.requestId};
}
export const sameVolunteerResponse=(a:VolunteerResponseCommand,b:VolunteerResponseCommand)=>
 a.coverageId===b.coverageId&&a.coverageVersion===b.coverageVersion&&a.serviceVersion===b.serviceVersion&&a.response===b.response&&a.requestId===b.requestId;
export function readVolunteerResponseReference(tenant:string):VolunteerResponseCommand|null{
 const raw=sessionStorage.getItem(markerKey(tenant));if(raw===null)return null;
 return commandOf(JSON.parse(raw));
}
export function saveVolunteerResponseReference(tenant:string,command:VolunteerResponseCommand){
 const exact=commandOf(command),prior=readVolunteerResponseReference(tenant);
 if(prior&&!sameVolunteerResponse(prior,exact))throw Error('Confirm the previous response before sending another.');
 sessionStorage.setItem(markerKey(tenant),JSON.stringify(exact));
 const saved=readVolunteerResponseReference(tenant);
 if(!saved||!sameVolunteerResponse(saved,exact))throw Error('Could not preserve the exact response reference.');
}
export function clearVolunteerResponseReference(tenant:string,command?:VolunteerResponseCommand){
 if(command){
  const saved=readVolunteerResponseReference(tenant);
  if(!saved||!sameVolunteerResponse(saved,command))throw Error('The local response reference changed.');
 }
 sessionStorage.removeItem(markerKey(tenant));
 if(sessionStorage.getItem(markerKey(tenant))!==null)throw Error('Could not clear the local response reference.');
}
export function volunteerResponseReceiptPath(command:VolunteerResponseCommand){
 const q=new URLSearchParams({coverageId:command.coverageId,coverageVersion:String(command.coverageVersion),
  serviceVersion:String(command.serviceVersion),response:command.response});
 return '/response-receipts/'+encodeURIComponent(command.requestId)+'?'+q;
}
export function exactVolunteerResponseReceipt(value:unknown,expected:VolunteerResponseCommand):VolunteerResponseReceipt|null{
 if(!value||typeof value!=='object')return null;const v=value as VolunteerResponseReceipt;
 if(!sameVolunteerResponse(v,expected)||!uuid(v.receiptId)||v.resultingCoverageVersion!==expected.coverageVersion+1||
    typeof v.recordedAt!=='string'||!Number.isFinite(Date.parse(v.recordedAt)))return null;
 return {...expected,receiptId:v.receiptId,resultingCoverageVersion:v.resultingCoverageVersion,recordedAt:v.recordedAt};
}

export type VolunteerBatchCommand={batchId:string;confirmed:true;responses:VolunteerResponseCommand[]};
function exactBatch(value:unknown):VolunteerBatchCommand{
 if(!value||typeof value!=='object')throw Error('The local batch reference is unreadable.');const v=value as VolunteerBatchCommand;
 if(!uuid(v.batchId)||v.confirmed!==true||!Array.isArray(v.responses)||v.responses.length<2||v.responses.length>12||Object.keys(v).sort().join(',')!=='batchId,confirmed,responses')throw Error('The local batch reference is unreadable.');
 const responses=v.responses.map(commandOf);if(new Set(responses.map(r=>r.coverageId)).size!==responses.length||new Set(responses.map(r=>r.requestId)).size!==responses.length)throw Error('Duplicate response in local batch reference.');
 return {batchId:v.batchId,confirmed:true,responses};
}
const batchMarker=(tenant:string)=>'operatoros:church-volunteer-response-batch:'+tenant;
export function readVolunteerBatchReference(tenant:string):VolunteerBatchCommand|null{const raw=sessionStorage.getItem(batchMarker(tenant));return raw===null?null:exactBatch(JSON.parse(raw));}
export function saveVolunteerBatchReference(tenant:string,command:VolunteerBatchCommand){const exact=exactBatch(command),prior=readVolunteerBatchReference(tenant);
 if(prior&&JSON.stringify(prior)!==JSON.stringify(exact))throw Error('Confirm your previous batch first.');sessionStorage.setItem(batchMarker(tenant),JSON.stringify(exact));
 if(JSON.stringify(readVolunteerBatchReference(tenant))!==JSON.stringify(exact))throw Error('Could not preserve the reviewed batch reference.');}
export function clearVolunteerBatchReference(tenant:string,command:VolunteerBatchCommand){if(JSON.stringify(readVolunteerBatchReference(tenant))!==JSON.stringify(exactBatch(command)))throw Error('Original batch reference changed.');sessionStorage.removeItem(batchMarker(tenant));if(readVolunteerBatchReference(tenant)!==null)throw Error('Could not clear batch reference.');}
export function exactVolunteerBatchReceipt(value:unknown,command:VolunteerBatchCommand){if(!value||typeof value!=='object')return null;const v=value as {batchId:string;receiptId:string;results:unknown[]};
 if(v.batchId!==command.batchId||!uuid(v.receiptId)||!Array.isArray(v.results)||v.results.length!==command.responses.length)return null;
 const results=v.results.map((r,i)=>exactVolunteerResponseReceipt(r,command.responses[i]));if(results.some(r=>!r))return null;return {receiptId:v.receiptId,results};}
