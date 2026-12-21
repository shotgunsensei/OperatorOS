type Selection={seriesId:string;campusId:string;campus:string;timeZone:string;date:string};
export type CampusReview=Selection&{time:string;location:string;title:string;versionId:string;
  versionEffectiveFrom:string;durationMinutes?:string;exceptionId:string|null;digest:string};
type MaterializedSource=Pick<CampusReview,'campusId'|'seriesId'|'versionId'|'exceptionId'|'digest'|'date'|'time'>;
type ServiceReceipt=MaterializedSource&{serviceId:string};
const hasText=(value:unknown):value is string=>typeof value==='string'&&Boolean(value.trim());
// Match the series writer's optional whole-minute range before showing a reviewed window.
const validDuration=(value:unknown)=>value===undefined||value===''||
  (typeof value==='string'&&/^[1-9]\d{0,2}$/.test(value)&&Number(value)<=720);
function exactDay(day:unknown):day is string{
  if(typeof day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(day))return false;
  const at=Date.parse(day+'T00:00:00Z');
  return Number.isFinite(at)&&new Date(at).toISOString().slice(0,10)===day;
}
export function matchesCampusReview(value:unknown,expected:Selection):value is CampusReview{
  if(!value||typeof value!=='object')return false;
  const v=value as CampusReview;
  return hasText(expected.campusId)&&hasText(expected.seriesId)&&hasText(expected.campus)&&hasText(expected.timeZone)&&exactDay(expected.date)&&
    v.campusId===expected.campusId&&v.seriesId===expected.seriesId&&v.campus===expected.campus&&
    v.timeZone===expected.timeZone&&v.date===expected.date&&hasText(v.versionId)&&
    exactDay(v.versionEffectiveFrom)&&v.versionEffectiveFrom<=expected.date&&validDuration(v.durationMinutes)&&
    typeof v.time==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v.time)&&hasText(v.title)&&hasText(v.location)&&
    (v.exceptionId===null||hasText(v.exceptionId))&&typeof v.digest==='string'&&/^[a-f0-9]{64}$/.test(v.digest);
}
export function matchesCampusService(value:unknown,review:MaterializedSource):value is ServiceReceipt{
  if(!value||typeof value!=='object')return false;
  const v=value as ServiceReceipt;
  return hasText(v.serviceId)&&v.date===review.date&&v.time===review.time&&v.campusId===review.campusId&&
    v.seriesId===review.seriesId&&v.versionId===review.versionId&&v.exceptionId===review.exceptionId&&v.digest===review.digest;
}
