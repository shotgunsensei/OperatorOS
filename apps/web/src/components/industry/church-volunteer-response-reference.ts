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
