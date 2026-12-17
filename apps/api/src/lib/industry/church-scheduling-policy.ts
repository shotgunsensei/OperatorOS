export type ChurchState={status:string;data:Record<string,string|number|boolean|null>};

export function isChurchCoverageAdmission(next:ChurchState,current?:ChurchState) {
  return (next.status==='assigned'||next.status==='confirmed') && (
    next.status!==current?.status || next.data.assignment!==current?.data.assignment ||
    (next.data.volunteerId||null)!==(current?.data.volunteerId||null));
}

export function isChurchServiceReschedule(next:ChurchState,current?:ChurchState) {
  return next.status==='planned' && current?.status==='planned' &&
    (next.data.date!==current.data.date || next.data.time!==current.data.time ||
      (next.data.durationMinutes||'')!==(current.data.durationMinutes||''));
}
