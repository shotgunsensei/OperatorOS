export const petReadinessReasonLabels={
 eligibility_not_clear:'Eligibility or required intake',
 prior_attendance_missing:'Missing prior attendance',
 prior_class_unverified:'Prior class unverified',
 pet_record_unverified:'Pet record unverified',
} as const;
export type ReadinessReason=keyof typeof petReadinessReasonLabels;
export type ReadinessVerdict='blocked'|'unknown'|'checks_passed';
export type ReadinessEntry={reservationId:string;reservationVersion:number;pet:string;verdict:ReadinessVerdict;reasons:ReadinessReason[]};

const normalize=(value:string)=>value.normalize('NFKD').replace(/\p{M}+/gu,'').toLowerCase().trim();

export function filterPetReadiness(entries:ReadinessEntry[],verdict:ReadinessVerdict|'all',reason:ReadinessReason|'all',query:string){
 const words=normalize(query).split(/\s+/).filter(Boolean);
 return entries.filter(entry=>{
  const pet=normalize(entry.pet);
  return (verdict==='all'||entry.verdict===verdict)&&(reason==='all'||entry.reasons.includes(reason))&&
   words.every(word=>pet.includes(word));
 });
}

export function petReadinessReasonCounts(entries:ReadinessEntry[]):Record<ReadinessReason,number>{
 const counts={eligibility_not_clear:0,prior_attendance_missing:0,prior_class_unverified:0,pet_record_unverified:0};
 for(const entry of entries)for(const reason of new Set(entry.reasons))counts[reason]++;
 return counts;
}
