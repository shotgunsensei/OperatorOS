type RecordBasis={id:string;tenantId:string;kind:string;title:string;version:number;status:string;data:Record<string,unknown>};
const stableFields=['petId','date','startTime','duration','staff','location','roomId','workerQualificationId','packageId','serviceType','visitSeriesId','seriesOriginalDate'] as const;
const shareFields=['careOutcome','ownerSummary','homeworkEditionId','trainingGoalId','observedAttempts','observedSuccesses','shareProgress','shareCareChecklist','careWater','careActivity','careCondition','returnPet','returnEntry','returnEquipment','returnFollowup'] as const;
export function confirmsPetCompletion(before:RecordBasis,entered:Record<string,unknown>,saved:RecordBasis):boolean{
  if(!saved||!saved.data||before.kind!=='service_booking'||before.status!=='arrived'||
    saved.id!==before.id||saved.tenantId!==before.tenantId||saved.kind!==before.kind||
    saved.title!==before.title||saved.version!==before.version+1||saved.status!=='completed')return false;
  if(!stableFields.every(key=>(saved.data[key]??null)===(before.data[key]??null)))return false;
  if(!Object.entries(entered).every(([key,value])=>saved.data[key]===value))return false;
  if(Object.hasOwn(entered,'returnPet')?(typeof saved.data.returnRecordedAt!=='string'||!Number.isFinite(Date.parse(saved.data.returnRecordedAt))||saved.data.returnRecordedBy!==before.data.actualArrivalWorkerId||saved.data.returnRecordedBy!==saved.data.actualCompletionWorkerId):(saved.data.returnRecordedAt!=null||saved.data.returnRecordedBy!=null))return false;
  // Missing optional sharing fields may not silently become a report,
  // training selection or observation. Null/false are non-sharing defaults.
  if(shareFields.some(key=>!Object.hasOwn(entered,key)&&saved.data[key]!=null&&saved.data[key]!==false&&saved.data[key]!==''))return false;
  return true;
}
