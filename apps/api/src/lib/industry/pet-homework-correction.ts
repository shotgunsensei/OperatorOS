import {and,desc,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {moduleWorkflowItems as rows} from '../../schema.js';
import {canonicalPetHomeworkVideo} from './pet-homework-policy.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof rows.$inferSelect;
type Data=Record<string,string|number|boolean|null>;
const slug='pet-service-manager',prefix='industry_v1:';
const scope=(tenantId:string,kind:string)=>and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,slug),
  eq(rows.itemType,prefix+kind),isNull(rows.deletedAt));
const instant=(value:unknown)=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)&&
  Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
export async function assertNoVisitPracticeCorrection(tx:Tx,tenantId:string,visitId:string,badState:(text:string)=>Error){
  const [prior]=await tx.select({id:rows.id}).from(rows).where(and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,slug),
    eq(rows.itemType,prefix+'homework_correction'),sql`${rows.data}->>'visitId'=${visitId}`)).limit(1);
  if(prior)throw badState('This completed visit already has a separate practice correction. Keep the original handoff as history.');
}
export async function enforcePetHomeworkCorrection({tx,tenantId,data,current,actorId,badState,notFound}:{
  tx:Tx;tenantId:string;data:Data;current?:Row;actorId:string;badState:(text:string)=>Error;notFound:()=>Error;
}){
  if(current)throw badState('A recorded practice correction cannot be edited.');
  async function record(kind:string,id:unknown){
    const [value]=await tx.select().from(rows).where(and(scope(tenantId,kind),eq(rows.id,String(id)))).limit(1);
    if(!value)throw notFound();
    return value;
  }
  const visit=await record('service_booking',data.visitId),original=await record('homework_handoff',data.handoffId);
  const source=original.data;
  await assertNoVisitPracticeCorrection(tx,tenantId,visit.id,badState);
  if(visit.status!=='completed'||!visit.data.ownerSummary||visit.version!==data.visitVersion||
    original.status!=='withdrawn'||original.version!==data.handoffVersion||source.visitId!==visit.id||
    source.visitVersion!==visit.version||source.withdrawalReason!=='record_error'||!instant(source.acknowledgedAt)||
    !instant(source.withdrawnAt)||String(source.withdrawnAt)<String(source.acknowledgedAt)||
    typeof source.acknowledgedBy!=='string'||typeof source.withdrawnBy!=='string')
    throw badState('Choose the exact completed visit and its acknowledged handoff withdrawn for a recording error.');
  const revisions=await tx.select({id:rows.id,data:rows.data}).from(rows).where(and(scope(tenantId,'homework_handoff'),
    sql`${rows.data}->>'visitId'=${visit.id}`)).orderBy(desc(sql`${rows.data}->>'reviewRevision'`)).limit(51);
  if(revisions.length>50||revisions.some(row=>!Number.isSafeInteger(row.data.reviewRevision)||Number(row.data.reviewRevision)<1)||
    new Set(revisions.map(row=>row.data.reviewRevision)).size!==revisions.length||
    revisions.some(row=>Number(row.data.reviewRevision)>Number(source.reviewRevision)))
    throw badState('A different handoff revision needs review before correcting this visit.');
  const old=await record('homework_edition',source.homeworkEditionId),replacement=await record('homework_edition',data.editionId);
  const checks=[['homeworkEditionId','homeworkEditionId',old.id],['homeworkRevision','homeworkRevisionSnapshot',old.data.revision],
    ['homeworkLabel','homeworkLabelSnapshot',old.data.label],['practiceInstructions','homeworkInstructionsSnapshot',old.data.instructions],
    ['publicVideo','homeworkVideoSnapshot',old.data.video]] as const;
  if(checks.some(([handoff,booking,canonical])=>source[handoff]!==canonical||visit.data[booking]!==canonical)||
    source.visitDate!==visit.data.date||typeof source.petLabel!=='string'||!source.petLabel)
    throw badState('The original approved practice could not be verified against this visit.');
  const topic=old.data.topic;
  if(typeof topic!=='string'||replacement.data.topic!==topic||replacement.version!==data.editionVersion||replacement.status!=='approved'||
    !Number.isSafeInteger(replacement.data.revision)||Number(replacement.data.revision)<=Number(old.data.revision)||
    ['label','instructions','video'].every(key=>old.data[key]===replacement.data[key]))
    throw badState('Choose a materially corrected newer approved edition from the same practice topic.');
  const [latest]=await tx.select({id:rows.id,status:rows.status}).from(rows).where(and(scope(tenantId,'homework_edition'),
    sql`${rows.data}->>'topic'=${topic}`)).orderBy(desc(sql`(${rows.data}->>'revision')::int`)).limit(1);
  if(latest?.id!==replacement.id||latest.status!=='approved')
    throw badState('A newer edition exists. Review the current approved edition before recording the correction.');
  const {label,instructions,video}=replacement.data;
  if(typeof label!=='string'||!label||typeof instructions!=='string'||!instructions||
    typeof video!=='string'||canonicalPetHomeworkVideo(video)!==video)
    throw badState('The corrected edition could not be verified.');
  Object.assign(data,{petLabel:source.petLabel,visitDate:source.visitDate,originalEdition:old.data.revision,
    correctedEdition:replacement.data.revision,homeworkLabel:label,practiceInstructions:instructions,publicVideo:video,
    recordedAt:new Date().toISOString(),recordedBy:actorId});
}
