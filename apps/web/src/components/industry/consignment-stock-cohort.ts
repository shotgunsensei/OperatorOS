export const cohortOutcomeLabels={
  verifiedSold:'Verified sold',reversed:'Fully reversed',unsoldActive:'Unsold and active',
  unsoldExited:'Unsold exits',unresolved:'Unresolved cohort records',unknownCohort:'Unknown cohort membership',
} as const;
const actualOutcome={verifiedSold:'Verified sold',reversed:'Reversed',unsoldActive:'Unsold active',
  unsoldExited:'Unsold exit',unresolved:'Unresolved'} as const;
export type ConsignmentCohortOutcome=keyof typeof cohortOutcomeLabels;
export function matchesCohortOutcome(row:{intake:string|null;inCohort:boolean;outcome:string},selected:ConsignmentCohortOutcome){
 return selected==='unknownCohort'?row.intake===null&&!row.inCohort&&row.outcome==='Unresolved':
   row.inCohort&&row.intake!==null&&row.outcome===actualOutcome[selected];
}
