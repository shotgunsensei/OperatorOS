import {churchResourceWindow,churchResourceWindowsOverlap} from '@operatoros/sdk/church-resource-window';
import type {IndustryRecord} from './useIndustryRecords';

export function churchLoadedApprovalConflict(tenantId:string,request:IndustryRecord,resource:IndustryRecord|undefined,records:readonly IndustryRecord[]){
  if(request.tenantId!==tenantId||request.kind!=='resource_reservation'||request.status!=='requested'||
    !resource||resource.tenantId!==tenantId||resource.kind!=='church_resource'||resource.status!=='active'||
    request.data.resourceId!==resource.id)return null;
  const zone=typeof resource.data.campusTimeZone==='string'?resource.data.campusTimeZone:undefined;
  if(zone||resource.data.campusId){
    if(!zone||typeof resource.data.campusId!=='string')return null;
    const campuses=records.filter(row=>row.tenantId===tenantId&&row.kind==='church_campus'&&row.id===resource.data.campusId);
    if(campuses.length!==1||campuses[0].status!=='active'||campuses[0].data.timeZone!==zone)return null;
  }
  let schedule;
  try{schedule=churchResourceWindow(request.data,zone);}catch{return null;}
  const approved=records.filter(row=>row.tenantId===tenantId&&row.kind==='resource_reservation'&&row.id!==request.id&&
    row.status==='approved'&&row.data.resourceId===resource.id&&String(row.data.date)<=schedule.resetDate&&
    String(row.data.resetDate||row.data.date)>=schedule.date);
  if(approved.length>1000||new Set(approved.map(row=>row.id)).size!==approved.length)return null;
  for(const row of approved.sort((a,b)=>a.id.localeCompare(b.id))){
    if(!Number.isSafeInteger(row.version)||row.version<1)continue;
    try{
      const held=churchResourceWindow(row.data,zone);
      if(churchResourceWindowsOverlap(schedule,held))return {id:row.id,version:row.version,
        setupDate:held.date,setupStart:String(row.data.setupStart),resetDate:held.resetDate,resetEnd:String(row.data.resetEnd)};
    }catch{/* Do not present incomplete timing as verified. The server still refuses unsafe approvals. */}
  }
  return null;
}
