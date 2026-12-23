type Evidence={id:string;sha256:string;reference:string};
type Callback={id:string;version:number;reported:string;previousEvidenceId:string|null;evidence:Evidence|null};
type Candidate={id:string;reference:string;reported:string;callbacks:Callback[]};
export function callbackConsentKey(row:Callback){
 return JSON.stringify([row.id,row.version,row.reported,row.previousEvidenceId,row.evidence?.id,row.evidence?.sha256,row.evidence?.reference]);
}
export function candidateConsentKey(group:Candidate){
 return JSON.stringify([group.id,group.reference,group.reported,group.callbacks.map(callbackConsentKey).sort()]);
}
export const confirmationFieldChanged=(name:string)=>['reference','canonical','duplicate','reason'].includes(name);
