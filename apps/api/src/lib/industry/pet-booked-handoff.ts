export function petBookedHandoff(text:unknown,status:string,version:number,expectedVersion:number){
  return status==='booked'&&version===expectedVersion&&typeof text==='string'&&text.trim()&&text.length<=600?text:null;
}
export function petBookedHandoffActor(actorId:string,workerId:string,qualified:boolean,manager:boolean,write:boolean){
  return qualified&&actorId===workerId||(!write&&manager);
}
