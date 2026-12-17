import {churchReservationNextDate,churchResourceWindow} from '@operatoros/sdk/church-resource-window';
import type {IndustryRecord} from './useIndustryRecords';

export function churchFollowOnResourceRequest({tenantId,source,resource,campus,targetDate,today}:{
  tenantId:string;source:IndustryRecord;resource:IndustryRecord;campus?:IndustryRecord;targetDate:string;today:string;
}){
  if(source.tenantId!==tenantId||resource.tenantId!==tenantId||source.kind!=='resource_reservation'||
    !['requested','approved','completed'].includes(source.status)||resource.kind!=='church_resource'||resource.status!=='active'||
    source.data.resourceId!==resource.id||!Number.isSafeInteger(source.version)||source.version<1)
    throw new Error('Refresh this exact reservation and active resource before preparing another date.');
  if(!churchReservationNextDate(targetDate)||!churchReservationNextDate(today)||targetDate<today||targetDate===source.data.date)
    throw new Error('Choose a different valid booking date that is not in the past.');
  const zone=typeof resource.data.campusTimeZone==='string'?resource.data.campusTimeZone:undefined;
  if(zone||resource.data.campusId){
    if(!zone||!campus||campus.tenantId!==tenantId||campus.kind!=='church_campus'||campus.status!=='active'||
      campus.id!==resource.data.campusId||campus.data.timeZone!==zone)
      throw new Error('The current resource campus clock could not be verified.');
  }
  const old=churchResourceWindow(source.data,zone),next=churchReservationNextDate(targetDate);
  const phases:Partial<Record<'useDate'|'useEndDate'|'resetDate',string>>={};
  for(const key of ['useDate','useEndDate','resetDate'] as const){
    if(source.data[key]===churchReservationNextDate(old.date))phases[key]=next;
  }
  const data={resourceId:resource.id,date:targetDate,setupStart:String(source.data.setupStart),useStart:String(source.data.useStart),
    useEnd:String(source.data.useEnd),resetEnd:String(source.data.resetEnd),...phases};
  churchResourceWindow(data,zone); // refuse missing/duplicate local endpoint and elapsed-window violations on new date
  return {kind:'resource_reservation' as const,status:'requested' as const,title:source.title,data};
}
