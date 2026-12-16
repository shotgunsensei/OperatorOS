export type PetRescheduleRoomSelection={visitId:string;expectedVersion:number;roomId:string;date:string;startTime:string;duration:number};
export const petRoomProofLabels={
  fits_recorded_capacity:'The selected managed room fits recorded capacity, including turnaround. This is not a reservation or a staff, service or package check.',
  at_capacity:'The selected managed room is at recorded capacity during the visit or its turnaround.',
  does_not_fit_day:'The visit and this room’s turnaround must fit on one local calendar day.',
  unverified_room:'Recorded room evidence could not be verified. No reservation was made.',
};
export function exactPetRoomProof(selection:PetRescheduleRoomSelection,result:unknown){
  if(!result||typeof result!=='object')return null;
  const row=result as Record<string,unknown>;
  return Object.entries(selection).every(([key,value])=>row[key]===value)&&typeof row.state==='string'&&
    Object.hasOwn(petRoomProofLabels,row.state)?petRoomProofLabels[row.state as keyof typeof petRoomProofLabels]:null;
}
