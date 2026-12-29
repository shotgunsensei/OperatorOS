type Data=Record<string,string|number|boolean|null>;

// Run only after the existing qualification/active-account checks validate the
// authenticated worker on this visit. Never trust actor or timestamp from the client.
export function attestPetCareChecklist({next,current,actorId,assignedWorkerId,badState}:{
  next:{status:string;data:Data};current?:{status:string};actorId:string;assignedWorkerId?:unknown;badState(message:string):Error;
}){
  const care=!!next.data.careWater,handback=!!next.data.returnPet;
  if(!care&&!handback)return;
  if(current?.status!=='arrived'||next.status!=='completed'||actorId!==assignedWorkerId)
    throw badState('Only the assigned account can attest to care while completing a checked-in visit.');
  if(next.data.careRecordedAt!==undefined||next.data.careRecordedBy!==undefined||next.data.returnRecordedAt!==undefined||next.data.returnRecordedBy!==undefined)
    throw badState('Care timestamp and attesting account are recorded by the server.');
  const at=new Date().toISOString();
  if(care){next.data.careRecordedAt=at;next.data.careRecordedBy=actorId;}
  if(handback){next.data.returnRecordedAt=at;next.data.returnRecordedBy=actorId;}
}
