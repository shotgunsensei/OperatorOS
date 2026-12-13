import {assertNoVisitPracticeCorrection} from './pet-homework-correction.js';
import {and,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';

type Data=Record<string,string|number|boolean|null>;
type Item=typeof items.$inferSelect;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const scope=(tenantId:string,kind:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,'pet-service-manager'),
  eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt));

export async function enforcePetHomeworkHandoff({tx,tenantId,next,current,actorId,badState,notFound}:{
  tx:Tx;tenantId:string;next:{status:string;data:Data};current?:Item;actorId:string;
  badState(message:string):Error;notFound():Error;
}){
  const data=next.data;
  const protectedFields=['reviewRevision','visitVersion','petLabel','visitDate','homeworkEditionId','homeworkRevision','homeworkLabel',
    'practiceInstructions','publicVideo','acknowledgedBy','acknowledgedAt','withdrawnBy','withdrawnAt'];
  if(protectedFields.some(key=>data[key]!==current?.data[key]))
    throw badState('The original approved practice and review receipts are assigned by the server.');
  if(current&&next.status==='voided')return;
  if(current&&current.status==='acknowledged'&&next.status==='withdrawn'){
    data.withdrawnBy=actorId;
    data.withdrawnAt=new Date().toISOString();
    return;
  }

  const [visit]=await tx.select().from(items).where(and(scope(tenantId,'service_booking'),eq(items.id,String(data.visitId)))).limit(1);
  if(!visit)throw notFound();
  if(visit.status!=='completed'||!visit.data.ownerSummary||!visit.data.homeworkEditionId||!visit.data.homeworkInstructionsSnapshot)
    throw badState('Choose a completed owner report that includes an approved practice edition.');
  const [pet]=await tx.select({title:items.title}).from(items)
    .where(and(scope(tenantId,'pet_profile'),eq(items.id,String(visit.data.petId)))).limit(1);
  if(!pet)throw notFound();
  const snapshot={
    visitVersion:visit.version,petLabel:pet.title.replace(/[\x00-\x1f\x7f]+/g,' ').trim()||'Pet',visitDate:visit.data.date,
    homeworkEditionId:visit.data.homeworkEditionId,homeworkRevision:visit.data.homeworkRevisionSnapshot,
    homeworkLabel:visit.data.homeworkLabelSnapshot,practiceInstructions:visit.data.homeworkInstructionsSnapshot,
    publicVideo:visit.data.homeworkVideoSnapshot,
  };
  if(!current){
    await assertNoVisitPracticeCorrection(tx,tenantId,visit.id,badState);
    const [prior]=await tx.select({status:items.status,data:items.data}).from(items).where(and(scope(tenantId,'homework_handoff'),
      sql`${items.data}->>'visitId'=${visit.id}`)).orderBy(sql`(${items.data}->>'reviewRevision')::int desc`).limit(1);
    if(prior&&['draft','acknowledged'].includes(prior.status))
      throw badState('This visit already has an open or acknowledged handoff review.');
    Object.assign(data,{...snapshot,reviewRevision:Number(prior?.data.reviewRevision??0)+1});
    return;
  }
  if(current.status==='draft'&&next.status==='acknowledged'){
    if(Object.entries(snapshot).some(([field,value])=>current.data[field]!==value))
      throw badState('The reviewed visit evidence changed. Void the draft and review the current snapshot.');
    data.acknowledgedBy=actorId;
    data.acknowledgedAt=new Date().toISOString();
  }
}
