type Link = {id:string;status:string;version:number;data:Record<string,unknown>};
export function matchesPetSafetyRenewalScope(expectedVersion:number,request:Link,visit:Link,pet:Link,household:Link){
  const d=request.data;
  return request.status==='pending'&&request.version===expectedVersion&&d.requestType==='previsit_safety_review'&&
    d.staffVerified===true&&visit.status==='booked'&&d.visitId===visit.id&&d.visitVersion===visit.version&&
    d.originalDate===visit.data.date&&d.originalTime===visit.data.startTime&&pet.status==='active'&&
    d.petId===pet.id&&visit.data.petId===pet.id&&household.status==='active'&&d.householdId===household.id&&
    pet.data.householdId===household.id;
}
