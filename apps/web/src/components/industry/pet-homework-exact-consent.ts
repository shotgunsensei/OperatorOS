type Revision={id:string;version:number};
export function practiceConsentKey(tenant:string,actor:string,canReview:boolean,visit:Revision,handoff:Revision,edition:Revision):string{
 return JSON.stringify([tenant,actor,canReview,visit.id,visit.version,handoff.id,handoff.version,edition.id,edition.version]);
}
