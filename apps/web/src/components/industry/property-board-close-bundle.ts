export const boardCloseStates={'no-signed-action':'No action in signed minutes','not-routed':'Not routed',
 'source-unverified':'Related evidence could not be verified','routed-unacknowledged':'Routed, not acknowledged',
 'acknowledged-not-verified-complete':'Acknowledged; completion not verified',
 'internal-completion-review-pending':'Internal completion evidence awaiting review',
 'internally-reviewed-completion':'Completion evidence reviewed for internal tracking'} as const;
export const boardCloseDecisions={none:'No recorded decision',recorded:'Decision recorded',deferred:'Deferred'} as const;
type Item={ordinal:number;decision:keyof typeof boardCloseDecisions;followthrough:keyof typeof boardCloseStates;dueOn?:string};
type Bundle={signedStatus:'current-signed-version'|'historical-signed-version';revision:number;bundleFingerprint:string;items:Item[]};
const record=(value:unknown):Record<string,unknown>|null=>
 value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
const digestShape=/^[a-f0-9]{64}$/u;
function validDueDay(value:unknown):value is string{
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/u.test(value))return false;
 const time=Date.parse(value+'T00:00:00Z');
 return Number.isFinite(time)&&new Date(time).toISOString().slice(0,10)===value;
}
const hasKey=<T extends object>(map:T,key:unknown):key is keyof T=>typeof key==='string'&&Object.hasOwn(map,key);

export function readExactBoardCloseBundle(value:unknown,revision:number,digest:string):Bundle|null{
 const row=record(value);
 if(!row||!Number.isSafeInteger(revision)||revision<1||!digestShape.test(digest)||
   row.revision!==revision||row.sourceDigest!==digest||row.internalAuditOnly!==true||
   row.noCompletionOrLegalCertification!==true||typeof row.bundleFingerprint!=='string'||!digestShape.test(row.bundleFingerprint)||
   (row.signedStatus!=='current-signed-version'&&row.signedStatus!=='historical-signed-version')||
   !Array.isArray(row.items)||row.items.length<1||row.items.length>20)return null;
 const items:Item[]=[];
 for(const [index,value] of row.items.entries()){
  const item=record(value);
  if(!item||item.ordinal!==index+1||!hasKey(boardCloseDecisions,item.decision)||!hasKey(boardCloseStates,item.followthrough)||
    (item.dueOn!==undefined&&!validDueDay(item.dueOn)))return null;
  items.push({ordinal:item.ordinal,decision:item.decision,followthrough:item.followthrough,
    ...(typeof item.dueOn==='string'?{dueOn:item.dueOn}:{})});
 }
 return {revision,signedStatus:row.signedStatus,bundleFingerprint:row.bundleFingerprint,items};
}
