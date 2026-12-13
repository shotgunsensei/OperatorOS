// Dormant, process-only CH-16 test model. No database adapter and no product
// imports. Expiry/retention use the server clock supplied by the harness.
export type CareActor={tenantId:string;userId:string};
type ExactRole='coordinator'|'reviewer'|'adult';
export type CareOptIn={tenantId:string;coordinators:readonly string[];reviewers:readonly string[];adults:readonly string[]};
export const careDispositionCodes=['staff-reviewed','internal-handoff-completed','closed-no-action'] as const;
type Decision=typeof careDispositionCodes[number];
type Consent='invited'|'granted'|'declined'|'withdrawn';
type Receipt={code:Decision;reviewVersion:number;recordedAt:string};
type Envelope={id:string;version:number;consent:Consent;reviewEndsAt:number;eraseAt:number;adultId:string;reviewerId:string;receipt?:Receipt};

export class CareRehearsalRefusal extends Error{constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new CareRehearsalRefusal(404,'No private rehearsal envelope is available.');
const stale=()=>new CareRehearsalRefusal(409,'The envelope changed. Use the exact current review version.');
const validWindow=(now:number,end:number,erase:number)=>Number.isFinite(now)&&Number.isInteger(end)&&Number.isInteger(erase)&&
  now<end&&end<erase&&erase-now<=72*3_600_000;
export function createCareInvitationRehearsal(config:CareOptIn,now:()=>number,makeId:()=>string) {
  const opted=new Map<string,ExactRole>();
  const groups=[['coordinator',config.coordinators],['reviewer',config.reviewers],['adult',config.adults]] as const;
  for(const [role,ids] of groups){
    if(!ids.length||ids.length>20)throw new Error('Expected explicit bounded synthetic roles.');
    for(const id of ids){
      if(opted.has(id))throw new Error('Synthetic care roles must not overlap.');
      opted.set(id,role);
    }
  }
  const records=new Map<string,Envelope>(),tenantId=config.tenantId;
  function sweep(at=now()){
    let removed=0;
    for(const [key,record] of records)if(!Number.isFinite(at)||at>=record.eraseAt){records.delete(key);removed++;}
    return removed;
  }
  function requireRole(who:CareActor,role:ExactRole){
    if(who.tenantId!==tenantId||opted.get(who.userId)!==role)throw missing();
  }
  function lookup(id:string,at:number){
    sweep(at);
    const record=records.get(id);
    if(!record)throw missing();
    return record;
  }
  function version(record:Envelope,expected:number){
    if(record.version!==expected)throw stale();
  }
  function reviewerEnvelope(who:CareActor,id:string,at:number){
    requireRole(who,'reviewer');
    const record=lookup(id,at);
    if(record.reviewerId!==who.userId||record.consent!=='granted'||at>=record.reviewEndsAt)throw missing();
    return record;
  }
  function adultEnvelope(who:CareActor,id:string,at:number){
    requireRole(who,'adult');
    const record=lookup(id,at);
    if(record.adultId!==who.userId)throw missing();
    return record;
  }
  const adultView=(e:Envelope)=>({id:e.id,version:e.version,consent:e.consent,
    reviewEndsAt:new Date(e.reviewEndsAt).toISOString(),eraseAt:new Date(e.eraseAt).toISOString()});
  const reviewerView=(e:Envelope)=>({id:e.id,version:e.version,reviewEndsAt:new Date(e.reviewEndsAt).toISOString(),
    receipt:e.receipt?{...e.receipt}:null});
  return {
    invite(who:CareActor,input:{adultId:string;reviewerId:string;reviewEndsAt:number;eraseAt:number}){
      requireRole(who,'coordinator');
      if(opted.get(input.adultId)!=='adult'||opted.get(input.reviewerId)!=='reviewer')throw missing();
      const at=now();
      if(!validWindow(at,input.reviewEndsAt,input.eraseAt))
        throw new CareRehearsalRefusal(409,'Choose an explicit review deadline before the synthetic erase deadline, within 72 hours.');
      sweep(at);
      if(records.size>=100)throw new CareRehearsalRefusal(409,'The bounded rehearsal capacity was reached.');
      const id=makeId();
      if(records.has(id))throw stale();
      const record:Envelope={id,version:1,consent:'invited',...input};
      records.set(id,record);
      return {id,version:1,state:'waiting-for-invited-adult'};
    },
    readAdult(who:CareActor,id:string){return adultView(adultEnvelope(who,id,now()));},
    consent(who:CareActor,id:string,expected:number,choice:'grant'|'decline'|'withdraw'){
      const at=now(),record=adultEnvelope(who,id,at);
      version(record,expected);
      if(choice==='withdraw'){
        if(record.consent!=='granted')throw stale();
        // Cut off review atomically; a later consent may not revive this envelope.
        record.consent='withdrawn';
      }else{
        if(record.consent!=='invited'||at>=record.reviewEndsAt)throw stale();
        record.consent=choice==='grant'?'granted':'declined';
      }
      record.version++;
      return adultView(record);
    },
    readReviewer(who:CareActor,id:string){return reviewerView(reviewerEnvelope(who,id,now()));},
    recordReview(who:CareActor,id:string,expected:number,code:Decision){
      const at=now(),record=reviewerEnvelope(who,id,at);
      version(record,expected);
      if(record.receipt)throw stale();
      record.version++;
      record.receipt={code,reviewVersion:record.version,recordedAt:new Date(at).toISOString()};
      return reviewerView(record);
    },
    // Test-only process erasure, no public/list/export/sweep endpoint.
    sweep,
    count:()=>records.size,
  };
}
