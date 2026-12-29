import {createHash,randomUUID} from 'node:crypto';
import {and,desc,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {resolveTenantModuleAccess} from '../tenant-entitlements.js';
import {z} from 'zod';

const slug='permit-warranty';
const draftType='construction_submission_draft_v1';
const readyType='construction_submission_ready_v1';
const receiptType='construction_submission_receipt_v1';
const deficiencyType='construction_submission_deficiency_v1';
const responseType='construction_submission_deficiency_response_v1';
const verificationType='construction_submission_deficiency_verification_v1';
const templateType='construction_jurisdiction_checklist_template_v1',applicationType='construction_jurisdiction_checklist_application_v1',sourceReviewType='construction_submission_source_review_v1';
type VerificationInput={requestId:string;digest:string;receiptId:string;responseId:string;successorDigest:string;successorReceiptId:string};
type DeficiencyCommand={requestId:string;digest:string;receiptId:string}&(
  {action:'report';requirementIndex:number;reportedOn:string;deficiency:'missing'|'unusable';reference:string}|
  {action:'record_response';findingId:string;successorId:string;successorDigest:string;successorReceiptId:string});
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
type Scope={tenantId:string;projectId:string;permitId:string;actorId:string};
export type Requirement={label:string;reference:string};
type ReadyInput={requestId:string;reviewToken:string};
type ReceiptInput={requestId:string;externalReference:string;submittedOn:string;method:string};
export class SubmissionPacketError extends Error{
  constructor(readonly status:403|404|409,message:string){super(message);}
}
const missing=()=>new SubmissionPacketError(404,'Permit or submission packet not found.');
const blocked=(message:string)=>new SubmissionPacketError(409,message);
const checksum=(input:string)=>createHash('sha256').update(input,'utf8').digest('hex');
const base=(s:Scope)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt));
const scoped=(s:Scope,type:string)=>and(base(s),eq(items.itemType,type),
  sql`${items.data}->>'permitId'=${s.permitId}`,sql`${items.data}->>'projectId'=${s.projectId}`);
const lock=(tx:Tx,s:Scope)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
const strand=(s:Scope)=>({projectId:s.projectId,permitId:s.permitId});
const revision=sql`(${items.data}->>'serial')::bigint`;

async function permit(tx:Tx,s:Scope){
  const [record]=await tx.select().from(items).where(and(base(s),eq(items.itemType,'industry_v1:permit'),eq(items.id,s.permitId),
    sql`${items.data}->>'projectId'=${s.projectId}`)).limit(1);
  const [project]=await tx.select({id:items.id}).from(items).where(and(base(s),eq(items.itemType,'industry_v1:project'),eq(items.id,s.projectId))).limit(1);
  if(!record||!project)throw missing();
  return record;
}
async function latest(tx:Tx,s:Scope){
  const [draft]=await tx.select().from(items).where(scoped(s,draftType)).limit(1);
  const [last]=await tx.select().from(items).where(scoped(s,readyType)).orderBy(desc(revision)).limit(1);
  return {draft,last};
}
function requirements(row?:Row):Requirement[]{
  if(!row)return [];
  let data:unknown;
  try{data=JSON.parse(String(row.data.requirements));}catch{throw blocked('The stored checklist could not be verified.');}
  if(!Array.isArray(data)||data.length>14||data.some(v=>!v||typeof v.label!=='string'||typeof v.reference!=='string'))
    throw blocked('The stored checklist could not be verified.');
  return data as Requirement[];
}
const metaReceipt=(r:Row)=>({id:r.id,recordedAt:r.createdAt.toISOString(),recordedBy:r.createdByUserId,
  packetId:r.data.packetId,packetDigest:r.data.packetDigest,externalReference:r.data.externalReference,submittedOn:r.data.submittedOn,method:r.data.method});
function packet(r:Row){
  const raw=String(r.data.manifest);
  const digest=String(r.data.digest);
  let manifest;
  try{manifest=JSON.parse(raw);}catch{throw blocked('The stored packet could not be verified.');}
  if(!manifest||typeof manifest!=='object'||checksum(raw)!==digest||manifest.tenantId!==r.tenantId||manifest.permitId!==r.data.permitId||manifest.projectId!==r.data.projectId||
     manifest.recordedBy!==r.createdByUserId||manifest.serial!==r.data.serial||manifest.previousDigest!==r.data.previousDigest){
    throw blocked('The stored packet could not be verified.');
  }
  return {id:r.id,serial:manifest.serial as number,digest,previousDigest:manifest.previousDigest as string|null,
    recordedAt:r.createdAt.toISOString(),manifest};
}
function review(s:Scope,p:Row,draft?:Row,last?:Row){
  const docs=requirements(draft);
  const fingerprint=JSON.stringify({...strand(s),permitVersion:p.version,draftVersion:draft?.version??0,requirements:docs,
    previousDigest:last?.data.digest??null,...(draft?.data.templateDigest?{templateDigest:draft.data.templateDigest}: {})});
  return {requirements:docs,draftVersion:draft?.version??0,missing:docs.filter(d=>!d.reference).map(d=>d.label),
    reviewToken:draft?checksum(fingerprint):null,alreadyReady:!!last&&last.data.draftVersion===draft?.version&&last.data.permitVersion===p.version,authority:String(p.data.authority??''),permitTitle:p.title,readyForReview:!!docs.length&&docs.every(d=>!!d.reference),...(draft?.data.templateDigest?{template:{id:draft.data.templateId,version:draft.data.templateVersion,digest:draft.data.templateDigest,title:draft.data.templateTitle,authority:draft.data.templateAuthority},sourceReviewRequired:true}:{})};
}
async function audit(tx:Tx,s:Scope,row:Row,activity:string){
  await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:row.itemType,entityId:row.id,
    action:'permit_submission_'+activity,metadata:{...strand(s),version:row.version}});
}
export async function getSubmissionDesk(s:Scope,before?:number){
  return db.transaction(async tx=>{
    await lock(tx,s);
    const p=await permit(tx,s),{draft,last}=await latest(tx,s);
    const rows=await tx.select().from(items).where(and(scoped(s,readyType),before===undefined?undefined:sql`${revision}<${before}`))
      .orderBy(desc(revision)).limit(21);
    const results=[];
    for(const row of rows.slice(0,20)){
      const [receipt]=await tx.select().from(items).where(and(scoped(s,receiptType),sql`${items.data}->>'packetId'=${row.id}`)).limit(1);
      results.push({...packet(row),receipt:receipt?metaReceipt(receipt):null,
        ...(receipt?{deficiencies:await listDeficiencies(tx,s,row.id)}:{})});
    }
    const current=review(s,p,draft,last);
    const sourceReview=draft?.data.templateDigest?await currentSourceReview(tx,s,p,draft,last):null;
    return {review:{...current,...(draft?.data.templateDigest?{sourceReview,readyForReview:current.readyForReview&&!!sourceReview}:{})},packets:results,nextBefore:rows.length>20?results.at(-1)?.serial??null:null};
  });
}
export async function saveSubmissionDraft(s:Scope,c:{expectedVersion:number;requirements:Requirement[]}){
 return db.transaction(async tx=>{await lock(tx,s);return saveSubmissionDraftLocked(tx,s,c);});
}
async function saveSubmissionDraftLocked(tx:Tx,s:Scope,c:{expectedVersion:number;requirements:Requirement[]}){
 const unique=new Set(c.requirements.map(d=>d.label.normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim()));
 if(unique.size!==c.requirements.length)throw blocked('Each required document must have a distinct checklist label.');
    const p=await permit(tx,s),{draft,last}=await latest(tx,s);
    if((draft?.version??0)!==c.expectedVersion)throw blocked('This checklist changed. Reload before replacing it.');
    if(draft?.data.templateDigest){
      const required=await boundTemplate(tx,s,draft,p);
      if(required.labels.some(label=>!c.requirements.some(d=>normalized(d.label)===normalized(label))))throw blocked('Keep every bound jurisdiction template requirement. Apply a newer reviewed edition to change the template.');
    }
    const docs=JSON.stringify(c.requirements);
    if(draft?.data.requirements===docs)return review(s,p,draft,last);
    const [saved]=draft?
      await tx.update(items).set({version:draft.version+1,updatedAt:new Date(),data:{...draft.data,...strand(s),requirements:docs}})
        .where(and(scoped(s,draftType),eq(items.id,draft.id),eq(items.version,draft.version))).returning():
      await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:draftType,createdByUserId:s.actorId,
        title:'Internal jurisdiction checklist',status:'draft',data:{...strand(s),requirements:docs}}).returning();
    if(!saved)throw blocked('This checklist changed. Reload before replacing it.');
    await audit(tx,s,saved,'checklist_saved');
    return review(s,p,saved,last);
}
export async function freezeSubmissionReadiness(s:Scope,c:ReadyInput){
  return db.transaction(async tx=>{await lock(tx,s);return freezeSubmissionLocked(tx,s,c);});
}
async function freezeSubmissionLocked(tx:Tx,s:Scope,c:ReadyInput){
    const p=await permit(tx,s);
    const [prior]=await tx.select().from(items).where(and(scoped(s,readyType),sql`${items.data}->>'requestId'=${c.requestId}`)).limit(1);
    if(prior){
      if(prior.createdByUserId!==s.actorId||prior.data.reviewToken!==c.reviewToken)throw blocked('That readiness request was already used.');
      return {packet:packet(prior),replayed:true};
    }
    const {draft,last}=await latest(tx,s);
    const current=review(s,p,draft,last);
    if(!current.readyForReview)throw blocked('Add the required document references before marking a packet ready.');
    if(current.reviewToken!==c.reviewToken)throw blocked('The permit or checklist changed. Review the exact packet again.');
    const verifiedSource=draft?.data.templateDigest?await currentSourceReview(tx,s,p,draft,last):null;
    if(draft?.data.templateDigest&&!verifiedSource)throw blocked('Record the exact source-document review for every checklist requirement before marking this template packet ready.');
    if(last?.data.draftVersion===draft?.version&&last?.data.permitVersion===p.version)throw blocked('This exact checklist version is already marked ready.');
    const previous=last?packet(last):undefined;
    const serial=(previous?.serial??0)+1;
    if(!Number.isSafeInteger(serial))throw blocked('No additional packet versions can be issued.');
    const record={format:'operatoros-permit-submission-readiness-v1',tenantId:s.tenantId,...strand(s),serial,authority:current.authority,
      permitTitle:p.title,permitVersion:p.version,checklistVersion:current.draftVersion,previousDigest:previous?.digest??null,
      recordedBy:s.actorId,recordedAt:new Date().toISOString(),requirements:current.requirements,
      ...(verifiedSource?{jurisdictionTemplate:current.template,sourceDocumentReview:verifiedSource}:{}),
      scope:'Internal readiness only. References are not attachments; no authority submission or permit decision is implied.'};
    const raw=JSON.stringify(record),digest=checksum(raw);
    const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:readyType,createdByUserId:s.actorId,
      title:'Manager-reviewed jurisdiction packet',status:'ready',data:{...strand(s),requestId:c.requestId,reviewToken:c.reviewToken,
        serial,previousDigest:record.previousDigest,permitVersion:p.version,draftVersion:current.draftVersion,digest,manifest:raw}}).returning();
    await audit(tx,s,saved,'ready');
    return {packet:packet(saved),replayed:false};
}
export async function logActualSubmission(s:Scope,id:string,c:ReceiptInput){
  return db.transaction(async tx=>{
    await lock(tx,s);
    await permit(tx,s);
    const [target]=await tx.select().from(items).where(and(scoped(s,readyType),eq(items.id,id))).limit(1);
    if(!target)throw missing();
    const snapshot=packet(target);
    const [prior]=await tx.select().from(items).where(and(scoped(s,receiptType),sql`${items.data}->>'packetId'=${id}`)).limit(1);
    if(prior){
      if(prior.createdByUserId===s.actorId&&prior.data.requestId===c.requestId&&prior.data.externalReference===c.externalReference&&
        prior.data.submittedOn===c.submittedOn&&prior.data.method===c.method)return {receipt:metaReceipt(prior),replayed:true};
      throw blocked('This packet already has a submission receipt.');
    }
    const [used]=await tx.select({id:items.id}).from(items).where(and(scoped(s,receiptType),
      sql`(${items.data}->>'requestId'=${c.requestId} OR lower(${items.data}->>'externalReference')=lower(${c.externalReference}))`)).limit(1);
    if(used)throw blocked('That receipt or request is already linked to a packet for this permit.');
    if(c.submittedOn<snapshot.recordedAt.slice(0,10)||c.submittedOn>new Date().toISOString().slice(0,10))
      throw blocked('Record an actual submission date between this readiness review and today.');
    const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:receiptType,createdByUserId:s.actorId,
      title:'Recorded external submission receipt',status:'recorded',data:{...strand(s),packetId:id,packetDigest:snapshot.digest,...c}}).returning();
    await audit(tx,s,saved,'receipt_logged');
    return {receipt:metaReceipt(saved),replayed:false};
  });
}


function displayFinding(row:Row){
  const {requirementIndex,requirementLabel,reportedOn,deficiency,reference}=row.data;
  return {id:row.id,requirementIndex,requirementLabel,reportedOn,deficiency,reference};
}
function displayResponse(row:Row){
  const {findingId,successorSerial,submittedOn}=row.data;
  return {id:row.id,findingId,successorSerial,submittedOn};
}
const displayVerification=(row:Row)=>({id:row.id,verifiedAt:row.createdAt.toISOString()});
async function listDeficiencies(tx:Tx,s:Scope,packetId:string){
  const records=await tx.select().from(items).where(and(base(s),
    sql`${items.itemType} in (${deficiencyType},${responseType},${verificationType}) AND ${items.data}->>'projectId'=${s.projectId}
      AND ${items.data}->>'permitId'=${s.permitId} AND ${items.data}->>'packetId'=${packetId}`)).orderBy(items.createdAt,items.id).limit(43);
  if(records.length>42)throw blocked('The exact deficiency archive cannot be verified.');
  return Promise.all(records.filter(row=>row.itemType===deficiencyType).map(async row=>{
    const answers=records.filter(answer=>answer.itemType===responseType&&answer.data.findingId===row.id);
    const verifications=records.filter(entry=>entry.itemType===verificationType&&entry.data.findingId===row.id);
    if(answers.length>1||verifications.length>1)throw blocked('The exact deficiency response cannot be verified.');
    const response=answers[0],verified=verifications[0];
    const item={...displayFinding(row),response:response?displayResponse(response):null};
    if(verified){
      if(!response||verified.data.responseId!==response.id)
        throw blocked('The exact verification receipt could not be matched to the recorded response.');
      return {...item,verification:displayVerification(verified)};
    }
    if(!response||response.createdByUserId===s.actorId)return item;
    const {successorId,successorDigest,successorReceiptId}=response.data;
    if(typeof successorId!=='string'||typeof successorDigest!=='string'||typeof successorReceiptId!=='string')return item;
    const [actual]=await tx.select({actorId:items.createdByUserId}).from(items).where(and(scoped(s,receiptType),
      eq(items.id,successorReceiptId),sql`${items.data}->>'packetId'=${successorId} AND ${items.data}->>'packetDigest'=${successorDigest}`)).limit(1);
    if(!actual?.actorId||actual.actorId===s.actorId)return item;
    return {...item,reviewBinding:{responseId:response.id,successorDigest,successorReceiptId}};
  }));
}
const normalized=(value:string)=>value.normalize('NFKC').toLowerCase().trim().replace(/\s+/g,' ');
function frozenDocs(value:unknown):Requirement[]{
  if(!Array.isArray(value)||value.length>14||!value.length||value.some(r=>!r||typeof r.label!=='string'||typeof r.reference!=='string'||!r.reference.trim()))
    throw blocked('The exact frozen checklist could not be verified.');
  return value as Requirement[];
}
async function filedVersion(tx:Tx,s:Scope,id:string,digest:string,receiptId:string){
  const [row]=await tx.select().from(items).where(and(scoped(s,readyType),eq(items.id,id))).limit(1);
  if(!row)throw missing();
  const snap=packet(row);
  if(snap.digest!==digest)throw blocked('The selected exact packet fingerprint changed.');
  const [receipt]=await tx.select().from(items).where(and(scoped(s,receiptType),eq(items.id,receiptId),
    sql`${items.data}->>'packetId'=${id} AND ${items.data}->>'packetDigest'=${digest}`)).limit(1);
  if(!receipt||typeof receipt.data.submittedOn!=='string')throw blocked('Choose the exact packet with its recorded actual-submission receipt.');
  return {snap,receipt,submittedOn:receipt.data.submittedOn,docs:frozenDocs(snap.manifest.requirements)};
}
function requireCorrectedReference(original:Awaited<ReturnType<typeof filedVersion>>,next:Awaited<ReturnType<typeof filedVersion>>,finding:Row){
  const old=original.docs[Number(finding.data.requirementIndex)];
  const label=typeof finding.data.requirementLabel==='string'?normalized(finding.data.requirementLabel):'';
  const matches=next.docs.filter(r=>normalized(r.label)===label);
  if(next.snap.serial<=original.snap.serial||typeof finding.data.reportedOn!=='string'||next.submittedOn<finding.data.reportedOn||
    !old||old.label!==finding.data.requirementLabel||old.reference!==finding.data.frozenReference||
    matches.length!==1||normalized(matches[0].reference)===normalized(old.reference))
    throw blocked('Choose a newer actually submitted packet with a corrected reference for this same requirement.');
}
export async function recordSubmissionDeficiency(s:Scope,packetId:string,c:DeficiencyCommand){
  return db.transaction(async tx=>{
    await lock(tx,s);
    await permit(tx,s);
    const original=await filedVersion(tx,s,packetId,c.digest,c.receiptId);
    const kind=c.action==='report'?deficiencyType:responseType,inputDigest=checksum(JSON.stringify(c));
    const [retry]=await tx.select().from(items).where(and(scoped(s,kind),
      sql`${items.data}->>'requestId'=${c.requestId}`)).limit(1);
    const display=c.action==='report'?displayFinding:displayResponse;
    if(retry){
      if(retry.createdByUserId!==s.actorId||retry.data.inputDigest!==inputDigest||retry.data.packetId!==packetId)
        throw blocked('This request already recorded different deficiency evidence.');
      return {record:display(retry),replayed:true};
    }
    let data:Row['data'];
    if(c.action==='report'){
      const requirement=original.docs[c.requirementIndex];
      if(!requirement||c.reportedOn<original.submittedOn||c.reportedOn>new Date().toISOString().slice(0,10))
        throw blocked('Select a frozen requirement and an observed deficiency date on or after actual submission.');
      const [prior]=await tx.select().from(items).where(and(scoped(s,deficiencyType),
        sql`${items.data}->>'packetId'=${packetId} AND ${items.data}->>'requirementIndex'=${String(c.requirementIndex)}`)).limit(1);
      if(prior)throw blocked('This frozen requirement already has a discrepancy record.');
      data={...c,requirementLabel:requirement.label,frozenReference:requirement.reference};
    }else{
      const [finding]=await tx.select().from(items).where(and(scoped(s,deficiencyType),eq(items.id,c.findingId),
        sql`${items.data}->>'packetId'=${packetId} AND ${items.data}->>'digest'=${c.digest} AND ${items.data}->>'receiptId'=${c.receiptId}`)).limit(1);
      if(!finding)throw missing();
      const [closed]=await tx.select().from(items).where(and(scoped(s,responseType),sql`${items.data}->>'findingId'=${finding.id}`)).limit(1);
      if(closed)throw blocked('This deficiency already has a recorded response.');
      const next=await filedVersion(tx,s,c.successorId,c.successorDigest,c.successorReceiptId);
      requireCorrectedReference(original,next,finding);
      data={...c,successorSerial:next.snap.serial,submittedOn:next.submittedOn};
    }
    const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:kind,createdByUserId:s.actorId,
      title:c.action==='report'?'Recorded packet deficiency':'Recorded packet deficiency response',status:'recorded',
      data:{...strand(s),...data,packetId,inputDigest}}).returning();
    await audit(tx,s,saved,c.action==='report'?'deficiency_recorded':'deficiency_response_recorded');
    return {record:display(saved),replayed:false};
  });
}

export async function verifySubmissionResponse(s:Scope,packetId:string,findingId:string,c:VerificationInput){
  return db.transaction(async tx=>{
    await lock(tx,s);
    await permit(tx,s);
    const original=await filedVersion(tx,s,packetId,c.digest,c.receiptId);
    const [finding]=await tx.select().from(items).where(and(scoped(s,deficiencyType),eq(items.id,findingId),
      sql`${items.data}->>'packetId'=${packetId} AND ${items.data}->>'digest'=${c.digest} AND ${items.data}->>'receiptId'=${c.receiptId}`)).limit(1);
    if(!finding)throw missing();
    const [response]=await tx.select().from(items).where(and(scoped(s,responseType),eq(items.id,c.responseId),
      sql`${items.data}->>'findingId'=${findingId} AND ${items.data}->>'packetId'=${packetId}
        AND ${items.data}->>'digest'=${c.digest} AND ${items.data}->>'receiptId'=${c.receiptId}`)).limit(1);
    if(!response||typeof response.data.successorId!=='string')throw blocked('Reload the exact recorded response evidence.');
    if(!response.createdByUserId||response.createdByUserId===s.actorId)
      throw new SubmissionPacketError(403,'A different manager must verify this response evidence.');
    if(response.data.successorDigest!==c.successorDigest||response.data.successorReceiptId!==c.successorReceiptId)
      throw blocked('Reload the exact recorded response evidence.');
    const next=await filedVersion(tx,s,response.data.successorId,c.successorDigest,c.successorReceiptId);
    if(!next.receipt.createdByUserId||next.receipt.createdByUserId===s.actorId)
      throw new SubmissionPacketError(403,'A different manager must verify this response evidence.');
    requireCorrectedReference(original,next,finding);
    if(response.data.successorSerial!==next.snap.serial||response.data.submittedOn!==next.submittedOn)
      throw blocked('The reported response no longer matches the exact corrected filing.');
    const evidence={...strand(s),packetId,findingId,...c,successorId:next.snap.id,successorSerial:next.snap.serial};
    const evidenceDigest=checksum(JSON.stringify({...evidence,tenantId:s.tenantId,actorId:s.actorId}));
    const retries=await tx.select().from(items).where(and(scoped(s,verificationType),
      sql`(${items.data}->>'findingId'=${findingId} OR ${items.data}->>'requestId'=${c.requestId})`)).limit(2);
    if(retries.length){
      if(retries.length!==1||retries[0].createdByUserId!==s.actorId||retries[0].data.evidenceDigest!==evidenceDigest)
        throw blocked('This exact response already has independent verification evidence.');
      return {receipt:displayVerification(retries[0]),replayed:true};
    }
    const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:verificationType,createdByUserId:s.actorId,
      title:'Verified filed deficiency response evidence',status:'recorded',data:{...evidence,evidenceDigest}}).returning();
    await audit(tx,s,saved,'deficiency_response_evidence_verified');
    return {receipt:displayVerification(saved),replayed:false};
  });
}

// Tenant-authored reusable jurisdiction checklists are internal templates, not government-authoritative requirements.
type TemplateInput={requestId:string;templateId:string|null;expectedVersion:number;title:string;labels:string[]};
type SourceCheck={label:string;reference:string;kind:'recorded_job_reference'|'reviewed_external_reference';evidenceId:string|null;evidenceVersion:number|null;reviewed:true};
const libraryScope=(s:Scope)=>and(base(s),eq(items.itemType,templateType));
function templateView(row:Row){let labels:string[];try{labels=JSON.parse(String(row.data.labels));}catch{throw blocked('Stored checklist template could not be verified.');}
 const data={id:String(row.data.templateId),version:Number(row.data.serial),title:row.title,authority:String(row.data.authority),labels};
 if(!Array.isArray(labels)||labels.length<1||labels.length>14||labels.some(x=>typeof x!=='string'||!x.trim())||checksum(JSON.stringify(data))!==row.data.digest)throw blocked('Stored checklist template could not be verified.');
 return {...data,digest:String(row.data.digest)};}
async function findTemplate(tx:Tx,s:Scope,id:string,version:number){const [row]=await tx.select().from(items).where(and(libraryScope(s),sql`${items.data}->>'templateId'=${id}`,sql`${items.data}->>'serial'=${String(version)}`)).limit(1);if(!row)throw missing();return templateView(row);}
async function boundTemplate(tx:Tx,s:Scope,draft:Row,p:Row){const template=await findTemplate(tx,s,String(draft.data.templateId),Number(draft.data.templateVersion));
 if(template.digest!==draft.data.templateDigest||normalized(template.authority)!==normalized(String(p.data.authority)))throw blocked('The bound jurisdiction checklist does not match this exact permit authority. Apply a matching reviewed template.');return template;}
async function jobEvidence(tx:Tx,s:Scope){const result=await tx.execute<{id:string;version:number;title:string;reference:string}>(sql`
 SELECT proof.id,proof.version,proof.title,proof.data->>'reference' AS reference FROM module_workflow_items proof
 JOIN module_workflow_items inspection ON inspection.id=proof.data->>'inspectionId' AND inspection.tenant_id=proof.tenant_id AND inspection.module_slug=proof.module_slug AND inspection.item_type='industry_v1:inspection' AND inspection.deleted_at IS NULL
 WHERE proof.tenant_id=${s.tenantId} AND proof.module_slug=${slug} AND proof.item_type='industry_v1:inspection_evidence' AND proof.status='recorded' AND proof.deleted_at IS NULL
 AND inspection.data->>'permitId'=${s.permitId} AND proof.data->>'category' IN ('photo_reference','report_reference','correction') AND nullif(btrim(proof.data->>'reference'),'') IS NOT NULL
 ORDER BY proof.created_at DESC,proof.id LIMIT 201`);if(result.rows.length>200)throw blocked('This permit exceeds the source-reference review limit.');return result.rows;}
export async function getJurisdictionLibrary(s:Scope){return db.transaction(async tx=>{await lock(tx,s);const p=await permit(tx,s);const {draft,last}=await latest(tx,s);
 const rows=await tx.select().from(items).where(libraryScope(s)).orderBy(desc(items.createdAt),items.id).limit(301);if(rows.length>300)throw blocked('Checklist template library capacity exceeded.');
 return {authority:String(p.data.authority),templates:rows.map(templateView).filter(t=>normalized(t.authority)===normalized(String(p.data.authority))),evidence:await jobEvidence(tx,s),review:review(s,p,draft,last),sourceReview:draft?.data.templateDigest?await currentSourceReview(tx,s,p,draft,last):null};});}
export async function saveJurisdictionTemplate(s:Scope,c:TemplateInput){if(new Set(c.labels.map(normalized)).size!==c.labels.length)throw blocked('Checklist labels must be distinct.');return db.transaction(async tx=>{
 await lock(tx,s);const p=await permit(tx,s),authority=String(p.data.authority),commandHash=checksum(JSON.stringify({...c,authority}));
 const rows=await tx.select().from(items).where(libraryScope(s)).limit(301);if(rows.length>300)throw blocked('Checklist template library capacity exceeded.');
 const prior=rows.find(r=>r.data.requestId===c.requestId);if(prior){if(prior.createdByUserId!==s.actorId||prior.data.commandHash!==commandHash)throw blocked('This template request was already used.');return {template:templateView(prior),replayed:true};}
 if(rows.length>=300)throw blocked('Checklist template library capacity exceeded.');
 const compared=rows.filter(r=>r.data.templateId===c.templateId).map(templateView).sort((a,b)=>b.version-a.version);
 if(c.templateId){if(!compared[0]||compared[0].version!==c.expectedVersion||normalized(compared[0].authority)!==normalized(authority)||compared[0].title!==c.title)throw blocked('Review the latest exact template edition for this jurisdiction.');}
 else if(c.expectedVersion!==0||rows.map(templateView).some(t=>normalized(t.authority)===normalized(authority)&&normalized(t.title)===normalized(c.title)))throw blocked('Choose the existing template before creating a successor.');
 const template={id:c.templateId??randomUUID(),version:c.expectedVersion+1,title:c.title,authority,labels:c.labels};
 const digest=checksum(JSON.stringify(template));const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:templateType,title:c.title,status:'recorded',createdByUserId:s.actorId,data:{templateId:template.id,serial:template.version,authority,labels:JSON.stringify(c.labels),digest,requestId:c.requestId,commandHash}}).returning();
 await audit(tx,s,saved,'template_saved');return {template:templateView(saved),replayed:false};});}
type Application={requestId:string;templateId:string;templateVersion:number;templateDigest:string;expectedDraftVersion:number};
export async function applyJurisdictionTemplate(s:Scope,c:Application){return db.transaction(async tx=>{await lock(tx,s);return applyTemplateLocked(tx,s,c);});}
async function applyTemplateLocked(tx:Tx,s:Scope,c:Application){
 const p=await permit(tx,s),{draft,last}=await latest(tx,s),commandHash=checksum(JSON.stringify(c));
 const [prior]=await tx.select().from(items).where(and(scoped(s,applicationType),sql`${items.data}->>'requestId'=${c.requestId}`)).limit(1);
 if(prior){if(prior.createdByUserId!==s.actorId||prior.data.commandHash!==commandHash)throw blocked('This template application request was already used.');return {applicationId:prior.id,appliedDraftVersion:prior.data.appliedDraftVersion,replayed:true};}
 const template=await findTemplate(tx,s,c.templateId,c.templateVersion);if(template.digest!==c.templateDigest||normalized(template.authority)!==normalized(String(p.data.authority)))throw blocked('Choose a reviewed checklist edition for this permit jurisdiction.');
 if((draft?.version??0)!==c.expectedDraftVersion)throw blocked('The permit checklist changed. Reload before applying the selected template.');
 if(draft?.data.templateDigest===template.digest)throw blocked('This exact template edition is already applied to the current checklist.');
 const existing=requirements(draft),labels=new Set(template.labels.map(normalized));
 const merged=[...template.labels.map(label=>({label,reference:existing.find(d=>normalized(d.label)===normalized(label))?.reference??''})),...existing.filter(d=>!labels.has(normalized(d.label)))];
 if(merged.length>14)throw blocked('The merged checklist would exceed fourteen requirements. No existing reference was removed.');
 const data={...strand(s),requirements:JSON.stringify(merged),templateId:template.id,templateVersion:template.version,templateDigest:template.digest,templateTitle:template.title,templateAuthority:template.authority};
 const [saved]=draft?await tx.update(items).set({data,version:draft.version+1,updatedAt:new Date()}).where(and(scoped(s,draftType),eq(items.id,draft.id),eq(items.version,draft.version))).returning():await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:draftType,createdByUserId:s.actorId,title:'Internal jurisdiction checklist',status:'draft',data}).returning();
 if(!saved)throw blocked('The checklist changed.');
 const [application]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:applicationType,title:'Applied exact jurisdiction checklist template',status:'recorded',createdByUserId:s.actorId,data:{...strand(s),requestId:c.requestId,commandHash,templateId:template.id,templateVersion:template.version,templateDigest:template.digest,priorDraftVersion:c.expectedDraftVersion,appliedDraftVersion:saved.version,requirements:JSON.stringify(merged)}}).returning();
 await audit(tx,s,application,'template_applied');return {applicationId:application.id,appliedDraftVersion:saved.version,replayed:false,review:review(s,p,saved,last)};}
async function verifyChecks(tx:Tx,s:Scope,p:Row,draft:Row,last:Row|undefined,checks:SourceCheck[]){
 const template=await boundTemplate(tx,s,draft,p),current=review(s,p,draft,last);if(!current.readyForReview||checks.length!==current.requirements.length||new Set(checks.map(x=>normalized(x.label))).size!==checks.length)throw blocked('Check every exact nonempty checklist requirement.');
 if(template.labels.some(label=>!current.requirements.some(d=>normalized(d.label)===normalized(label))))throw blocked('A required template row is missing.');
 const evidence=await jobEvidence(tx,s);
 for(const d of current.requirements){const c=checks.find(x=>x.label===d.label&&x.reference===d.reference);if(!c||c.reviewed!==true)throw blocked('The exact checklist reference changed. Review every requirement.');
   if(c.kind==='recorded_job_reference'){const source=evidence.find(e=>e.id===c.evidenceId&&e.version===c.evidenceVersion&&e.reference===d.reference);if(!source)throw blocked('A selected same-permit source reference changed or is unavailable.');}
   else if(c.evidenceId!==null||c.evidenceVersion!==null)throw blocked('An external reference review cannot claim a native evidence binding.');
 }return current;
}
function sourceReceipt(row:Row){let facts;try{facts=JSON.parse(String(row.data.facts));}catch{throw blocked('Stored source-document review could not be verified.');}if(checksum(JSON.stringify(facts))!==row.data.digest||facts.projectId!==row.data.projectId||facts.permitId!==row.data.permitId||facts.reviewToken!==row.data.reviewToken)throw blocked('Stored source-document review could not be verified.');return {id:row.id,requestId:String(row.data.requestId),digest:String(row.data.digest),recordedAt:row.createdAt.toISOString(),facts};}
async function currentSourceReview(tx:Tx,s:Scope,p:Row,draft:Row,last?:Row){const current=review(s,p,draft,last);const [row]=await tx.select().from(items).where(and(scoped(s,sourceReviewType),sql`${items.data}->>'reviewToken'=${current.reviewToken}`)).orderBy(desc(items.createdAt),items.id).limit(1);if(!row)return null;const saved=sourceReceipt(row);
 if(saved.facts.draftVersion!==draft.version||saved.facts.permitVersion!==p.version||saved.facts.templateDigest!==draft.data.templateDigest||saved.facts.reviewToken!==current.reviewToken)return null;
 try{await verifyChecks(tx,s,p,draft,last,saved.facts.checks);}catch(e){if(e instanceof SubmissionPacketError)return null;throw e;}return saved;}
export async function recordSubmissionSourceReview(s:Scope,c:{requestId:string;reviewToken:string;checks:SourceCheck[]}){return db.transaction(async tx=>{await lock(tx,s);const p=await permit(tx,s),{draft,last}=await latest(tx,s),commandHash=checksum(JSON.stringify(c));
 const [prior]=await tx.select().from(items).where(and(scoped(s,sourceReviewType),sql`${items.data}->>'requestId'=${c.requestId}`)).limit(1);
 if(prior){if(prior.createdByUserId!==s.actorId||prior.data.commandHash!==commandHash)throw blocked('This document review request was already used.');return {sourceReview:sourceReceipt(prior),replayed:true};}
 if(!draft?.data.templateDigest)throw blocked('Apply a reviewed jurisdiction template before recording source checks.');
 const current=await verifyChecks(tx,s,p,draft,last,c.checks);if(current.reviewToken!==c.reviewToken)throw blocked('The exact checklist changed. Review again.');
 if(current.alreadyReady)throw blocked('This exact checklist has already been frozen. Review a changed checklist for a successor packet.');
 if(await currentSourceReview(tx,s,p,draft,last))throw blocked('This exact checklist already has a current source review.');
 const facts={...strand(s),draftVersion:draft.version,permitVersion:p.version,templateDigest:draft.data.templateDigest,reviewToken:c.reviewToken,checks:c.checks,statement:'Recorded references and internal manager checks only. No original bytes or external acceptance verified.'};
 const digest=checksum(JSON.stringify(facts));const [row]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:sourceReviewType,title:'Reviewed checklist document references',status:'recorded',createdByUserId:s.actorId,data:{...strand(s),requestId:c.requestId,commandHash,reviewToken:c.reviewToken,facts:JSON.stringify(facts),digest}}).returning();
 await audit(tx,s,row,'source_reviewed');return {sourceReview:sourceReceipt(row),replayed:false};});}

type MissingReferenceInput={requestId:string;permits:{projectId:string;permitId:string;permitVersion:number;draftVersion:number;bindings:{label:string;evidenceId:string;evidenceVersion:number}[]}[]};
const missingBatchType='construction_submission_missing_reference_batch_v1';
export async function listMissingReferenceWork(s:Scope){return db.transaction(async tx=>{
 await lock(tx,s);
 const rows=await tx.execute<{projectId:string;projectTitle:string;permitId:string}>(sql`
 SELECT p.id AS "projectId",p.title AS "projectTitle",permit.id AS "permitId"
 FROM module_workflow_items draft JOIN module_workflow_items permit ON permit.id::text=draft.data->>'permitId'
 JOIN module_workflow_items p ON p.id::text=permit.data->>'projectId'
 WHERE draft.tenant_id=${s.tenantId} AND draft.module_slug=${slug} AND draft.item_type=${draftType} AND draft.deleted_at IS NULL
  AND permit.tenant_id=draft.tenant_id AND permit.module_slug=draft.module_slug AND permit.item_type='industry_v1:permit' AND permit.deleted_at IS NULL AND permit.status IN ('pending','denied')
  AND p.tenant_id=draft.tenant_id AND p.module_slug=draft.module_slug AND p.item_type='industry_v1:project' AND p.deleted_at IS NULL AND p.id::text=draft.data->>'projectId'
 ORDER BY permit.data->>'nextDate',permit.id LIMIT 101`);
 const work=[];let unverified=0;
 for(const row of rows.rows.slice(0,100)){try{
  const scope={...s,projectId:row.projectId,permitId:row.permitId},p=await permit(tx,scope),{draft,last}=await latest(tx,scope);
  if(!draft||!['pending','denied'].includes(p.status))continue;
  if(draft.data.templateDigest)await boundTemplate(tx,scope,draft,p);
  const current=review(scope,p,draft,last);if(!current.missing.length||current.alreadyReady)continue;
  const evidence=await jobEvidence(tx,scope);
  work.push({...row,permitTitle:p.title,permitVersion:p.version,draftVersion:draft.version,authority:current.authority,due:p.data.nextDate,
   requirements:current.requirements,evidence:evidence.map(e=>({id:e.id,version:e.version,reference:e.reference}))});
 }catch(e){if(!(e instanceof SubmissionPacketError))throw e;unverified++;}}
 return {work,truncated:rows.rows.length>100,unverified};
});}
async function missingReferenceFacts(tx:Tx,s:Scope,input:MissingReferenceInput){
 if(input.permits.length<1||input.permits.length>20||new Set(input.permits.map(r=>r.permitId)).size!==input.permits.length)throw blocked('Choose one to twenty distinct incomplete permit drafts.');
 const selected=[];
 for(const x of input.permits){
  const scope={...s,permitId:x.permitId,projectId:x.projectId},p=await permit(tx,scope),{draft,last}=await latest(tx,scope);
  if(!draft||!['pending','denied'].includes(p.status)||p.version!==x.permitVersion||draft.version!==x.draftVersion)throw blocked('One current permit or draft version changed.');
  if(draft.data.templateDigest)await boundTemplate(tx,scope,draft,p);
  const current=review(scope,p,draft,last);
  if(current.alreadyReady||!x.bindings.length||x.bindings.length>14||new Set(x.bindings.map(b=>b.label)).size!==x.bindings.length||
   new Set(x.bindings.map(b=>b.evidenceId)).size!==x.bindings.length)throw blocked('Choose distinct actual same-permit sources for currently missing checklist rows.');
  const evidence=await jobEvidence(tx,scope),bindings:(MissingReferenceInput['permits'][number]['bindings'][number]&{reference:string})[]=[];
  for(const b of x.bindings){
   const target=current.requirements.find(d=>d.label===b.label&&!d.reference);
   const source=evidence.find(e=>e.id===b.evidenceId&&e.version===b.evidenceVersion);
   if(!target||!source||!source.reference)throw blocked('A selected requirement or exact same-permit recorded source changed.');
   bindings.push({...b,reference:source.reference});
  }
  const requirements=current.requirements.map(r=>({...r,reference:bindings.find(b=>b.label===r.label)?.reference??r.reference}));
  selected.push({projectId:x.projectId,permitId:x.permitId,permitVersion:p.version,draftVersion:draft.version,permitTitle:p.title,reviewToken:current.reviewToken,
   priorRequirements:current.requirements,requirements,bindings,templateDigest:draft.data.templateDigest??null});
 }
 return {selected,sha256:checksum(JSON.stringify({input,selected}))};
}
export async function reviewMissingReferences(s:Scope,input:MissingReferenceInput){return db.transaction(async tx=>{await lock(tx,s);return missingReferenceFacts(tx,s,input);});}
export async function applyMissingReferences(s:Scope,input:MissingReferenceInput,expectedSha256:string){return db.transaction(async tx=>{
 await lock(tx,s);const inputSha256=checksum(JSON.stringify({input,expectedSha256}));
 const prior=await tx.select().from(items).where(and(base(s),eq(items.itemType,missingBatchType),sql`${items.data}->>'requestId'=${input.requestId}`)).limit(2);
 if(prior.length){
  const r=prior[0],payload=r.data.payload;
  if(prior.length!==1||r.createdByUserId!==s.actorId||r.data.inputSha256!==inputSha256||typeof payload!=='string'||checksum(payload)!==r.data.sha256)throw blocked('The exact original reference batch could not be verified.');
  const receipt=JSON.parse(payload);
  if(receipt.requestId!==input.requestId||receipt.expectedSha256!==expectedSha256||receipt.inputSha256!==inputSha256||!Array.isArray(receipt.items)||receipt.items.length!==input.permits.length)throw blocked('The exact original reference batch could not be verified.');
  return {receipt:{...receipt,id:r.id},replayed:true};
 }
 const current=await missingReferenceFacts(tx,s,input);if(current.sha256!==expectedSha256)throw blocked('The exact reviewed missing references changed.');
 const applied=[];
 for(const item of current.selected){
  const result=await saveSubmissionDraftLocked(tx,{...s,projectId:item.projectId,permitId:item.permitId},{expectedVersion:item.draftVersion,requirements:item.requirements});
  if(result.draftVersion!==item.draftVersion+1||JSON.stringify(result.requirements)!==JSON.stringify(item.requirements))throw blocked('The exact saved reference changes could not be verified.');
  applied.push({projectId:item.projectId,permitId:item.permitId,priorDraftVersion:item.draftVersion,draftVersion:result.draftVersion,bindings:item.bindings,requirements:result.requirements,missing:result.missing});
 }
 const receipt={requestId:input.requestId,inputSha256,expectedSha256,items:applied},payload=JSON.stringify(receipt);
 const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:missingBatchType,status:'recorded',title:'Native missing checklist reference completion',createdByUserId:s.actorId,
  data:{requestId:input.requestId,inputSha256,payload,sha256:checksum(payload)}}).returning();
 if(!saved)throw blocked('The exact checklist reference receipt could not be verified.');
 return {receipt:{...receipt,id:saved.id},replayed:false};
});}

// Manager's actual pre-filing setup across projects sharing a recorded jurisdiction.
const batchType='construction_jurisdiction_checklist_batch_v1';
type TemplateBasis={templateId:string;templateVersion:number;templateDigest:string};
type BatchSelection={projectId:string;permitId:string;permitVersion:number;draftVersion:number};
type TemplateBatch=TemplateBasis&{permits:BatchSelection[]};
const bulkScope=(s:Scope)=>and(base(s),eq(items.itemType,batchType));
const stable=(c:TemplateBatch)=>({...c,permits:[...c.permits].sort((a,b)=>a.permitId.localeCompare(b.permitId))});
async function exactTemplate(tx:Tx,s:Scope,c:TemplateBasis){
 const anchor=await permit(tx,s),template=await findTemplate(tx,s,c.templateId,c.templateVersion);
 if(template.digest!==c.templateDigest||normalized(template.authority)!==normalized(String(anchor.data.authority)))throw blocked('The selected template does not match the anchor jurisdiction.');
 return template;
}
export async function listTemplateBatchCandidates(s:Scope,c:TemplateBasis){return db.transaction(async tx=>{
 await lock(tx,s);const template=await exactTemplate(tx,s,c);
 const result=await tx.execute<{projectId:string;projectTitle:string;permitId:string;permitTitle:string;permitVersion:number;status:string;authority:string}>(sql`
  SELECT project.id AS "projectId",project.title AS "projectTitle",p.id AS "permitId",p.title AS "permitTitle",p.version AS "permitVersion",p.status,p.data->>'authority' AS authority
  FROM module_workflow_items p JOIN module_workflow_items project ON project.id::text=p.data->>'projectId'
  WHERE p.tenant_id=${s.tenantId} AND p.module_slug=${slug} AND p.item_type='industry_v1:permit' AND p.deleted_at IS NULL AND p.status IN ('pending','denied')
  AND project.tenant_id=p.tenant_id AND project.module_slug=p.module_slug AND project.item_type='industry_v1:project' AND project.deleted_at IS NULL
  ORDER BY project.title,p.title,p.id LIMIT 501`);
 const candidates=[];
 for(const p of result.rows.slice(0,500)){
  if(typeof p.authority!=='string'||normalized(p.authority)!==normalized(template.authority))continue;
  const target={...s,projectId:p.projectId,permitId:p.permitId},{draft}=await latest(tx,target);
  if(draft?.data.templateDigest===template.digest)continue;
  const existing=requirements(draft),labels=new Set(template.labels.map(normalized));
  const additions=template.labels.filter(label=>!existing.some(d=>normalized(d.label)===normalized(label))).length;
  if(template.labels.length+existing.filter(d=>!labels.has(normalized(d.label))).length>14)continue;
  candidates.push({...p,draftVersion:draft?.version??0,existingReferenceCount:existing.filter(d=>!!d.reference).length,additions});
 }
 return {template,candidates,truncated:result.rows.length>500};
});}
async function batchPreview(tx:Tx,s:Scope,raw:TemplateBatch){
 const c=stable(raw),template=await exactTemplate(tx,s,c);
 if(c.permits.length<2||c.permits.length>20||new Set(c.permits.map(p=>p.permitId)).size!==c.permits.length)throw blocked('Choose two to twenty distinct pre-filing permits.');
 const selected=[];
 for(const selection of c.permits){
  const target={...s,projectId:selection.projectId,permitId:selection.permitId},p=await permit(tx,target),{draft,last}=await latest(tx,target);
  if(!['pending','denied'].includes(p.status)||p.version!==selection.permitVersion||(draft?.version??0)!==selection.draftVersion||draft?.data.templateDigest===template.digest||normalized(String(p.data.authority))!==normalized(template.authority))throw blocked('A permit or its draft changed or no longer belongs to the selected jurisdiction. Review the whole batch.');
  const existing=requirements(draft),keys=new Set(template.labels.map(normalized));
  const merged=[...template.labels.map(label=>({label,reference:existing.find(d=>normalized(d.label)===normalized(label))?.reference??''})),...existing.filter(d=>!keys.has(normalized(d.label)))];
  if(merged.length>14)throw blocked('A merged checklist exceeds fourteen requirements. No references were removed.');
  selected.push({...selection,title:p.title,authority:String(p.data.authority),previousDigest:last?.data.digest??null,priorTemplateDigest:draft?.data.templateDigest??null,existing,merged,missing:merged.filter(d=>!d.reference).map(d=>d.label)});
 }
 const facts={anchorProjectId:s.projectId,anchorPermitId:s.permitId,template,selected};
 return {...facts,sha256:checksum(JSON.stringify(facts))};
}
export async function previewTemplateBatch(s:Scope,c:TemplateBatch){return db.transaction(async tx=>{await lock(tx,s);return {review:await batchPreview(tx,s,c)};});}
function bulkReceipt(row:Row,s:Scope){
 if(row.createdByUserId!==s.actorId||row.data.anchorProjectId!==s.projectId||row.data.anchorPermitId!==s.permitId)throw missing();
 let applied;try{applied=JSON.parse(String(row.data.applied));}catch{throw blocked('Stored template batch receipt could not be verified.');}
 if(!Array.isArray(applied)||checksum(JSON.stringify(applied))!==row.data.receiptDigest)throw blocked('Stored template batch receipt could not be verified.');
 return {id:row.id,requestId:String(row.data.requestId),templateDigest:String(row.data.templateDigest),applied};
}
export async function applyTemplateBatch(s:Scope,input:TemplateBatch,requestId:string,expectedSha256:string){return db.transaction(async tx=>{
 await lock(tx,s);await permit(tx,s);const c=stable(input),commandHash=checksum(JSON.stringify({c,expectedSha256}));
 const [prior]=await tx.select().from(items).where(and(bulkScope(s),sql`${items.data}->>'requestId'=${requestId}`)).limit(1);
 if(prior){if(prior.data.commandHash!==commandHash)throw blocked('That checklist batch request was already used.');return {receipt:bulkReceipt(prior,s),replayed:true};}
 const review=await batchPreview(tx,s,c);if(review.sha256!==expectedSha256)throw blocked('A selected permit or checklist changed. Review all requirements again.');
 const applied=[];
 for(const selection of c.permits){
  const target={...s,projectId:selection.projectId,permitId:selection.permitId};
  const result=await applyTemplateLocked(tx,target,{requestId:randomUUID(),templateId:c.templateId,templateVersion:c.templateVersion,templateDigest:c.templateDigest,expectedDraftVersion:selection.draftVersion});
  applied.push({projectId:selection.projectId,permitId:selection.permitId,applicationId:result.applicationId,draftVersion:result.appliedDraftVersion});
 }
 const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:batchType,title:'Reviewed jurisdiction checklist batch',status:'recorded',createdByUserId:s.actorId,
 data:{anchorProjectId:s.projectId,anchorPermitId:s.permitId,requestId,commandHash,templateDigest:c.templateDigest,applied:JSON.stringify(applied),receiptDigest:checksum(JSON.stringify(applied))}}).returning();
 return {receipt:bulkReceipt(saved,s),replayed:false};
});}
export async function readTemplateBatch(s:Scope,requestId:string){return db.transaction(async tx=>{
 await permit(tx,s);const [row]=await tx.select().from(items).where(and(bulkScope(s),sql`${items.data}->>'requestId'=${requestId}`)).limit(1);if(!row)throw missing();return {receipt:bulkReceipt(row,s)};
});}

// Freeze a manager-reviewed batch only when every permit already possesses its
// own current verified source-review receipt. No actual filing is recorded.
const readyBatchType='construction_submission_readiness_batch_v1';
type ReadySelection=BatchSelection&{reviewToken:string;sourceReviewId:string;sourceDigest:string};
type ReadyBatch=TemplateBasis&{permits:ReadySelection[]};
const readyBatchScope=(s:Scope)=>and(base(s),eq(items.itemType,readyBatchType));
async function readyFacts(tx:Tx,s:Scope,template:Awaited<ReturnType<typeof exactTemplate>>,target:BatchSelection){
 const scope={...s,projectId:target.projectId,permitId:target.permitId};
 const p=await permit(tx,scope),{draft,last}=await latest(tx,scope);
 if(!draft||draft.data.templateDigest!==template.digest||normalized(String(p.data.authority))!==normalized(template.authority)||!['pending','denied'].includes(p.status)||p.version!==target.permitVersion||draft.version!==target.draftVersion)return null;
 const current=review(scope,p,draft,last);
 if(!current.readyForReview||current.alreadyReady||!current.reviewToken)return null;
 const checked=await currentSourceReview(tx,scope,p,draft,last);
 if(!checked)return null;
 return {...target,title:p.title,authority:current.authority,reviewToken:current.reviewToken,sourceReviewId:checked.id,sourceDigest:checked.digest,sourceReviewedAt:checked.recordedAt,requirements:current.requirements,previousDigest:last?.data.digest??null};
}
export async function listReadyTemplateCandidates(s:Scope,c:TemplateBasis){return db.transaction(async tx=>{
 await lock(tx,s);const template=await exactTemplate(tx,s,c);
 const result=await tx.execute<{projectId:string;projectTitle:string;permitId:string;permitVersion:number;draftVersion:number}>(sql`
 SELECT project.id AS "projectId",project.title AS "projectTitle",permit.id AS "permitId",permit.version AS "permitVersion",draft.version AS "draftVersion"
 FROM module_workflow_items draft JOIN module_workflow_items permit ON permit.id::text=draft.data->>'permitId'
 JOIN module_workflow_items project ON project.id::text=permit.data->>'projectId'
 WHERE draft.tenant_id=${s.tenantId} AND draft.module_slug=${slug} AND draft.item_type=${draftType} AND draft.deleted_at IS NULL
 AND draft.data->>'templateDigest'=${template.digest}
 AND permit.tenant_id=draft.tenant_id AND permit.module_slug=draft.module_slug AND permit.item_type='industry_v1:permit' AND permit.deleted_at IS NULL AND permit.status IN ('pending','denied')
 AND project.tenant_id=draft.tenant_id AND project.module_slug=draft.module_slug AND project.item_type='industry_v1:project' AND project.deleted_at IS NULL AND project.id::text=draft.data->>'projectId'
 ORDER BY project.title,permit.title,permit.id LIMIT 201`);
 const candidates=[];
 for(const row of result.rows.slice(0,200)){
  const {projectTitle,...selection}=row;
  const current=await readyFacts(tx,s,template,selection);if(current)candidates.push({...current,projectTitle});
 }
 return {template,candidates,truncated:result.rows.length>200};
});}
async function readyBatchPreview(tx:Tx,s:Scope,raw:ReadyBatch){
 const template=await exactTemplate(tx,s,raw);
 if(raw.permits.length<2||raw.permits.length>20||new Set(raw.permits.map(p=>p.permitId)).size!==raw.permits.length)throw blocked('Select two to twenty distinct source-reviewed permit drafts.');
 const selected=[];
 for(const choice of [...raw.permits].sort((a,b)=>a.permitId.localeCompare(b.permitId))){
  const {reviewToken,sourceReviewId,sourceDigest,...target}=choice;
  const current=await readyFacts(tx,s,template,target);
  if(!current||current.reviewToken!==reviewToken||current.sourceReviewId!==sourceReviewId||current.sourceDigest!==sourceDigest)throw blocked('A permit, checklist or exact reviewed source changed. Review the entire readiness batch.');
  selected.push(current);
 }
 const facts={anchorProjectId:s.projectId,anchorPermitId:s.permitId,template,selected};
 return {...facts,sha256:checksum(JSON.stringify(facts))};
}
export async function previewReadyTemplateBatch(s:Scope,c:ReadyBatch){return db.transaction(async tx=>{await lock(tx,s);return {review:await readyBatchPreview(tx,s,c)};});}
function readyBatchReceipt(row:Row,s:Scope){
 if(row.createdByUserId!==s.actorId||row.data.anchorProjectId!==s.projectId||row.data.anchorPermitId!==s.permitId)throw missing();
 let packets;try{packets=JSON.parse(String(row.data.packets));}catch{throw blocked('Stored readiness batch could not be verified.');}
 if(!Array.isArray(packets)||checksum(JSON.stringify(packets))!==row.data.receiptDigest)throw blocked('Stored readiness batch could not be verified.');
 return {id:row.id,requestId:String(row.data.requestId),templateDigest:String(row.data.templateDigest),packets};
}
export async function freezeReadyTemplateBatch(s:Scope,input:ReadyBatch,requestId:string,expectedSha256:string){return db.transaction(async tx=>{
 await lock(tx,s);await permit(tx,s);
 const c={...input,permits:[...input.permits].sort((a,b)=>a.permitId.localeCompare(b.permitId))},commandHash=checksum(JSON.stringify({c,expectedSha256}));
 const [prior]=await tx.select().from(items).where(and(readyBatchScope(s),sql`${items.data}->>'requestId'=${requestId}`)).limit(1);
 if(prior){if(prior.data.commandHash!==commandHash)throw blocked('That readiness request was already used.');return {receipt:readyBatchReceipt(prior,s),replayed:true};}
 const reviewed=await readyBatchPreview(tx,s,c);if(reviewed.sha256!==expectedSha256)throw blocked('The exact source-reviewed readiness batch changed.');
 const packets=[];
 for(const sel of c.permits){
  const result=await freezeSubmissionLocked(tx,{...s,projectId:sel.projectId,permitId:sel.permitId},{requestId:randomUUID(),reviewToken:sel.reviewToken});
  packets.push({projectId:sel.projectId,permitId:sel.permitId,packetId:result.packet.id,digest:result.packet.digest,serial:result.packet.serial,sourceReviewId:sel.sourceReviewId});
 }
 const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:readyBatchType,status:'recorded',title:'Reviewed internal permit readiness batch',createdByUserId:s.actorId,
 data:{anchorProjectId:s.projectId,anchorPermitId:s.permitId,requestId,commandHash,templateDigest:c.templateDigest,packets:JSON.stringify(packets),receiptDigest:checksum(JSON.stringify(packets))}}).returning();
 return {receipt:readyBatchReceipt(saved,s),replayed:false};
});}
export async function readReadyTemplateBatch(s:Scope,requestId:string){return db.transaction(async tx=>{await permit(tx,s);const [row]=await tx.select().from(items).where(and(readyBatchScope(s),sql`${items.data}->>'requestId'=${requestId}`)).limit(1);if(!row)throw missing();return {receipt:readyBatchReceipt(row,s)};});}

// Fix the reported missing/unusable reference directly in the current native
// draft without disturbing the other checklist lines or either frozen version.
const deficiencyDraftType='construction_submission_deficiency_draft_v1';
const correctionId=z.string().uuid(),correctionSha=z.string().regex(/^[a-f0-9]{64}$/),correctionVersion=z.number().int().positive();
export const deficiencyDraftBasis=z.object({digest:correctionSha,receiptId:correctionId}).strict();
export const deficiencyDraftCommand=deficiencyDraftBasis.extend({requestId:correctionId,expectedSha256:correctionSha,draftVersion:correctionVersion,source:z.discriminatedUnion('kind',[
 z.object({kind:z.literal('recorded_job_reference'),evidenceId:correctionId,evidenceVersion:correctionVersion,reference:z.string().trim().min(3).max(240)}).strict(),
 z.object({kind:z.literal('reviewed_external_reference'),reference:z.string().trim().min(3).max(240)}).strict(),
]),reason:z.string().trim().min(6).max(400),confirmedActualCorrectedReference:z.literal(true)}).strict();
type DeficiencyDraftBasis=z.infer<typeof deficiencyDraftBasis>;type DeficiencyDraftCommand=z.infer<typeof deficiencyDraftCommand>;
const correctionRows=(s:Scope,packetId:string,findingId:string)=>and(scoped(s,deficiencyDraftType),sql`${items.data}->>'packetId'=${packetId} AND ${items.data}->>'findingId'=${findingId}`);
async function exactDeficiencyManager(tx:Tx,s:Scope){
 const roster=await tx.execute<{role:string}>(sql`SELECT m.role FROM tenant_users m JOIN users u ON u.id=m.user_id WHERE m.tenant_id=${s.tenantId} AND m.user_id=${s.actorId} AND m.role IN ('owner','admin','member') AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user' FOR SHARE OF m,u`);
 if(roster.rows.length!==1)throw missing();await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a JOIN modules m ON m.id=a.module_id WHERE a.tenant_id=${s.tenantId} AND a.user_id=${s.actorId} AND m.slug=${slug} FOR SHARE OF a`);
 const access=await resolveTenantModuleAccess(s.actorId,s.tenantId,slug,{requireTenantGrants:true});if(!access.hasAccess||access.viaPlatformRole||!(access.accessLevel==='manager'||access.accessLevel==='user'&&['owner','admin'].includes(roster.rows[0].role)))throw missing();
}
async function deficiencyDraftFacts(tx:Tx,s:Scope,packetId:string,findingId:string,c:DeficiencyDraftBasis){
 const p=await permit(tx,s),{draft,last}=await latest(tx,s),original=await filedVersion(tx,s,packetId,c.digest,c.receiptId);
 if(!draft||!last||last.id!==packetId||!['pending','submitted','denied'].includes(p.status))throw blocked('The latest current draft must still descend from this exact filed packet. Use the checklist desk for a newer packet.');
 const [finding]=await tx.select().from(items).where(and(scoped(s,deficiencyType),eq(items.id,findingId),sql`${items.data}->>'packetId'=${packetId} AND ${items.data}->>'digest'=${c.digest} AND ${items.data}->>'receiptId'=${c.receiptId}`)).limit(1);
 if(!finding)throw missing();const [response]=await tx.select({id:items.id}).from(items).where(and(scoped(s,responseType),sql`${items.data}->>'findingId'=${findingId}`)).limit(1);if(response)throw blocked('A corrected submission has already been recorded for this deficiency.');
 const originalLine=original.docs[Number(finding.data.requirementIndex)],docs=requirements(draft);
 if(!originalLine||originalLine.label!==finding.data.requirementLabel||originalLine.reference!==finding.data.frozenReference||!['missing','unusable'].includes(String(finding.data.deficiency)))throw blocked('The original reported deficiency could not be verified.');
 const matching=docs.map((r,index)=>({r,index})).filter(x=>normalized(x.r.label)===normalized(originalLine.label));
 if(matching.length!==1||matching[0].r.reference&&normalized(matching[0].r.reference)!==normalized(originalLine.reference))throw blocked('The affected checklist line has already changed. Review the current draft rather than overwrite later work.');
 if(draft.data.templateDigest)await boundTemplate(tx,s,draft,p);
 const evidence=(await jobEvidence(tx,s)).filter(e=>normalized(e.reference)!==normalized(originalLine.reference)&&e.reference.length>=3&&e.reference.length<=240);
 const facts={...strand(s),packetId,packetDigest:c.digest,receiptId:c.receiptId,findingId,findingVersion:finding.version,permitVersion:p.version,draftId:draft.id,draftVersion:draft.version,templateDigest:draft.data.templateDigest??null,label:matching[0].r.label,lineIndex:matching[0].index,originalReference:originalLine.reference,currentReference:matching[0].r.reference,reportedOn:String(finding.data.reportedOn),reportedReason:String(finding.data.deficiency),reportedReference:String(finding.data.reference),requirements:docs,evidence};
 return {facts,sha256:checksum(JSON.stringify(facts))};
}
export async function reviewDeficiencyDraftCorrection(s:Scope,packetId:string,findingId:string,c:DeficiencyDraftBasis){return db.transaction(async tx=>{await lock(tx,s);await exactDeficiencyManager(tx,s);return deficiencyDraftFacts(tx,s,packetId,findingId,c);});}
function deficiencyCorrectionReceipt(r:Row,s:Scope,packetId:string,findingId:string){
 const raw=r.data.payload;if(typeof raw!=='string'||checksum(raw)!==r.data.sha256||r.createdByUserId!==s.actorId)throw blocked('The original corrected draft could not be verified.');let p;try{p=JSON.parse(raw);}catch{throw blocked('The original corrected draft could not be verified.');}
 if(p?.projectId!==s.projectId||p.permitId!==s.permitId||p.packetId!==packetId||p.findingId!==findingId||p.requestId!==r.data.requestId||p.actorId!==s.actorId||p.nextDraftVersion!==p.previousDraftVersion+1||!Array.isArray(p.requirements)||p.requirements.length>14||p.requirements[p.lineIndex]?.reference!==p.source?.reference)throw blocked('The original corrected draft could not be verified.');return {id:r.id,...p};
}
export async function readDeficiencyDraftCorrection(s:Scope,packetId:string,findingId:string,requestId:string){return db.transaction(async tx=>{
 await lock(tx,s);await exactDeficiencyManager(tx,s);await permit(tx,s);const [r]=await tx.select().from(items).where(and(correctionRows(s,packetId,findingId),eq(items.createdByUserId,s.actorId),sql`${items.data}->>'requestId'=${requestId}`)).limit(1);if(!r)throw missing();return {receipt:deficiencyCorrectionReceipt(r,s,packetId,findingId)};
});}
export async function applyDeficiencyDraftCorrection(s:Scope,packetId:string,findingId:string,c:DeficiencyDraftCommand){return db.transaction(async tx=>{
 await lock(tx,s);await exactDeficiencyManager(tx,s);await permit(tx,s);const commandSha256=checksum(JSON.stringify(c));const [prior]=await tx.select().from(items).where(and(correctionRows(s,packetId,findingId),sql`${items.data}->>'requestId'=${c.requestId}`)).limit(1);
 if(prior){if(prior.data.commandSha256!==commandSha256)throw blocked('The original corrected draft request changed.');return {receipt:deficiencyCorrectionReceipt(prior,s,packetId,findingId),replayed:true};}
 const {facts,sha256}=await deficiencyDraftFacts(tx,s,packetId,findingId,c);if(sha256!==c.expectedSha256||facts.draftVersion!==c.draftVersion||normalized(c.source.reference)===normalized(facts.originalReference))throw blocked('The exact reported deficiency or native checklist changed, or the corrected reference is not distinct.');
 if(c.source.kind==='recorded_job_reference'){const source=c.source;if(!facts.evidence.some(e=>e.id===source.evidenceId&&e.version===source.evidenceVersion&&e.reference===source.reference))throw blocked('The selected same-permit recorded source changed.');}
 const next=facts.requirements.map((d,index)=>index===facts.lineIndex?{...d,reference:c.source.reference}:d);
 const review=await saveSubmissionDraftLocked(tx,s,{expectedVersion:facts.draftVersion,requirements:next});if(review.draftVersion!==facts.draftVersion+1||JSON.stringify(review.requirements)!==JSON.stringify(next))throw blocked('The exact corrected checklist could not be verified.');
 const payload={...strand(s),packetId,findingId,packetDigest:c.digest,receiptId:c.receiptId,actorId:s.actorId,requestId:c.requestId,previousDraftVersion:facts.draftVersion,nextDraftVersion:review.draftVersion,lineIndex:facts.lineIndex,label:facts.label,originalReference:facts.originalReference,source:c.source,reason:c.reason,reviewSha256:sha256,requirements:next,sourceReviewStillRequired:!!facts.templateDigest,statement:'Internal corrected draft only. No submission, approval or authority outcome recorded.'};
 const raw=JSON.stringify(payload);const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:deficiencyDraftType,title:'Actual corrected native permit draft reference',status:'recorded',createdByUserId:s.actorId,data:{...strand(s),packetId,findingId,requestId:c.requestId,commandSha256,payload:raw,sha256:checksum(raw)}}).returning();await audit(tx,s,saved,'deficiency_draft_corrected');return {receipt:deficiencyCorrectionReceipt(saved,s,packetId,findingId),replayed:false};
});}

// Actual internal collection of one missing native packet reference. Assigned
// worker sees only their own requested line and their own same-permit references.
const collectionType='construction_permit_reference_collection_v1';
type CollectionScope=Scope&{manager:boolean};
const collectId=z.string().uuid(),collectVersion=z.number().int().positive(),collectSha=z.string().regex(/^[a-f0-9]{64}$/);
const collectBase=z.object({requestId:collectId,previousId:collectId.nullable()});
export const collectionCommand=z.discriminatedUnion('action',[
 collectBase.extend({action:z.literal('assign'),draftVersion:collectVersion,reviewToken:collectSha,label:z.string().trim().min(1).max(160),dispatchId:collectId,dispatchVersion:collectVersion,instructions:z.string().trim().min(4).max(400)}).strict(),
 collectBase.extend({action:z.literal('submit'),evidenceId:collectId,evidenceVersion:collectVersion,reference:z.string().trim().min(1).max(240),note:z.string().trim().min(4).max(400),confirmedActual:z.literal(true)}).strict(),
 collectBase.extend({action:z.literal('review'),decision:z.enum(['accept','return']),note:z.string().trim().min(4).max(400),confirmedInternal:z.literal(true)}).strict(),
 collectBase.extend({action:z.literal('withdraw'),note:z.string().trim().min(4).max(400)}).strict()
]);
type CollectionCommand=z.infer<typeof collectionCommand>;
type CollectionFacts={projectId:string;permitId:string;actorId:string;workerId:string;workerName:string;dispatchId:string;dispatchVersion:number;permitVersion:number;draftId:string;draftToken:string;label:string;command:CollectionCommand;nativeVersion:number|null};
async function collectionMember(tx:Tx,s:Scope,id:string,manager=false){
 const m=await tx.execute<{role:string}>(sql`SELECT roster.role FROM tenant_users roster JOIN users u ON u.id=roster.user_id WHERE roster.tenant_id=${s.tenantId} AND roster.user_id=${id} AND roster.role IN ('owner','admin','member') AND u.platform_role='user' AND u.status='active' AND u.deleted_at IS NULL FOR SHARE OF roster,u`);
 if(m.rows.length!==1)return false;await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a JOIN modules m ON m.id=a.module_id WHERE a.tenant_id=${s.tenantId} AND a.user_id=${id} AND m.slug=${slug} FOR SHARE OF a`);
 const a=await resolveTenantModuleAccess(id,s.tenantId,slug,{requireTenantGrants:true});return a.hasAccess&&!a.viaPlatformRole&&['user','manager'].includes(a.accessLevel)&&(!manager||a.accessLevel==='manager'||['owner','admin'].includes(m.rows[0].role));
}
async function collectionDispatches(tx:Tx,s:Scope){
 const r=await tx.execute<{id:string;version:number;workerId:string;workerName:string;title:string;startsAt:string;endsAt:string}>(sql`
 SELECT d.id,d.version,u.id AS "workerId",u.name AS "workerName",d.title,d.data->>'startsAt' AS "startsAt",d.data->>'endsAt' AS "endsAt"
 FROM module_workflow_items d JOIN module_workflow_items m ON m.id=d.data->>'milestoneId' AND m.tenant_id=d.tenant_id AND m.module_slug=d.module_slug AND m.item_type='industry_v1:crew_milestone' AND m.deleted_at IS NULL AND m.status IN ('scheduled','in_progress') AND m.data->>'projectId'=${s.projectId}
 JOIN users u ON u.id=d.data->>'assigneeId' AND u.status='active' AND u.deleted_at IS NULL
 WHERE d.tenant_id=${s.tenantId} AND d.module_slug=${slug} AND d.item_type='construction_crew_dispatch_v1' AND d.status='acknowledged' AND d.deleted_at IS NULL AND d.data->>'projectId'=${s.projectId} ORDER BY u.name,d.id LIMIT 51`);
 if(r.rows.length>50)throw blocked('Current crew assignment review limit exceeded.');const result=[];for(const d of r.rows)if(Number.isFinite(Date.parse(d.startsAt))&&Date.parse(d.endsAt)>Date.parse(d.startsAt)&&await collectionMember(tx,s,d.workerId))result.push(d);return result;
}
async function ownCollectionEvidence(tx:Tx,s:Scope,workerId:string){
 const r=await tx.execute<{id:string;version:number;title:string;reference:string;category:string;observed:string}>(sql`
 SELECT proof.id,proof.version,proof.title,proof.data->>'reference' AS reference,proof.data->>'category' AS category,proof.data->>'observed' AS observed FROM module_workflow_items proof
 JOIN module_workflow_items inspection ON inspection.id=proof.data->>'inspectionId' AND inspection.tenant_id=proof.tenant_id AND inspection.module_slug=proof.module_slug AND inspection.item_type='industry_v1:inspection' AND inspection.deleted_at IS NULL
 WHERE proof.tenant_id=${s.tenantId} AND proof.module_slug=${slug} AND proof.item_type='industry_v1:inspection_evidence' AND proof.status='recorded' AND proof.deleted_at IS NULL AND proof.created_by_user_id=${workerId}
 AND inspection.data->>'permitId'=${s.permitId} AND proof.data->>'category' IN ('photo_reference','report_reference','correction') AND nullif(btrim(proof.data->>'reference'),'') IS NOT NULL
 ORDER BY proof.created_at DESC,proof.id LIMIT 101`);if(r.rows.length>100)throw blocked('Assigned reference review limit exceeded.');return r.rows;
}
async function collectionContext(tx:Tx,s:CollectionScope){
 if(!await collectionMember(tx,s,s.actorId,s.manager))throw missing();const p=await permit(tx,s),{draft,last}=await latest(tx,s),current=review(s,p,draft,last);
 const rows=await tx.select().from(items).where(scoped(s,collectionType)).limit(81);if(rows.length>80)throw blocked('Packet reference collection history limit reached.');
 const raw=rows.map(r=>{const payload=r.data.payload;if(typeof payload!=='string'||checksum(payload)!==r.data.sha256||r.version!==1)throw blocked('Stored reference collection invalid.');let f:CollectionFacts;try{f=JSON.parse(payload);}catch{throw blocked('Stored reference collection invalid.');}const parsed=collectionCommand.safeParse(f?.command);
  if(!parsed.success||f.projectId!==s.projectId||f.permitId!==s.permitId||f.actorId!==r.createdByUserId||f.workerId!==r.data.workerId||parsed.data.action!==r.status||parsed.data.requestId!==r.data.requestId)throw blocked('Stored reference collection invalid.');return {id:r.id,at:r.createdAt.toISOString(),f:{...f,command:parsed.data}};});
 const chain:typeof raw=[];while(chain.length<raw.length){const next=raw.filter(e=>e.f.command.previousId===(chain.at(-1)?.id??null));if(next.length!==1||chain.includes(next[0]))throw blocked('Stored reference collection sequence invalid.');chain.push(next[0]);}
 if(new Set(chain.map(e=>e.f.command.requestId)).size!==chain.length)throw blocked('Stored collection request repeated.');
 let assignment:typeof raw[number]|undefined;
 for(const [i,e] of chain.entries()){const f=e.f,c=f.command,prior=chain[i-1]?.f.command;if(c.action==='assign'){
  if(f.actorId===f.workerId||prior&&!(prior.action==='withdraw'||prior.action==='review'&&prior.decision==='accept')||c.label!==f.label||c.dispatchId!==f.dispatchId||c.dispatchVersion!==f.dispatchVersion||c.reviewToken!==f.draftToken||f.nativeVersion!==null)throw blocked('Stored reference collection invalid.');assignment=e;
 }else{
  if(!assignment||['workerId','workerName','dispatchId','dispatchVersion','permitVersion','draftId','draftToken','label'].some(k=>f[k as keyof CollectionFacts]!==assignment!.f[k as keyof CollectionFacts]))throw blocked('Stored reference collection invalid.');
  const allowed=c.action==='submit'?f.actorId===f.workerId&&(prior?.action==='assign'||prior?.action==='review'&&prior.decision==='return'):c.action==='review'?f.actorId!==f.workerId&&prior?.action==='submit':f.actorId!==f.workerId&&prior?.action!=='withdraw'&&!(prior?.action==='review'&&prior.decision==='accept');
  if(!allowed||(c.action==='review'&&c.decision==='accept'?f.nativeVersion!==((assignment.f.command as Extract<CollectionCommand,{action:'assign'}>).draftVersion+1):f.nativeVersion!==null))throw blocked('Stored reference collection invalid.');
 }}
 const tail=chain.at(-1),c=tail?.f.command,active=!!assignment&&c?.action!=='withdraw'&&!(c?.action==='review'&&c.decision==='accept');
 const usable=!!draft&&['pending','denied'].includes(p.status)&&!current.alreadyReady,exact=active&&usable&&assignment?.f.draftId===draft?.id&&assignment?.f.permitVersion===p.version&&assignment?.f.draftToken===current.reviewToken&&current.requirements.some(r=>r.label===assignment?.f.label&&!r.reference);
 if(!s.manager&&(!active||!exact||assignment?.f.workerId!==s.actorId))throw missing();
 if(usable&&draft?.data.templateDigest)await boundTemplate(tx,s,draft,p);
 const roster=await collectionDispatches(tx,s),worker=roster.find(r=>r.id===assignment?.f.dispatchId&&r.version===assignment?.f.dispatchVersion&&r.workerId===assignment?.f.workerId),inWindow=!!worker&&Date.parse(worker.startsAt)<=Date.now()&&Date.parse(worker.endsAt)>=Date.now();
 const own=!!assignment&&assignment.f.workerId===s.actorId,canAssign=s.manager&&usable&&!active&&current.missing.length>0,canSubmit=own&&exact&&inWindow&&(c?.action==='assign'||c?.action==='review'&&c.decision==='return'),canReview=s.manager&&exact&&!!worker&&assignment?.f.workerId!==s.actorId&&c?.action==='submit',canWithdraw=s.manager&&active&&assignment?.f.workerId!==s.actorId;
 const evidence=canSubmit||canReview?await ownCollectionEvidence(tx,s,assignment!.f.workerId):[];
 return {p,draft,current,chain,tail,assignment,active,exact,canAssign,canSubmit,canReview,canWithdraw,candidates:canAssign?roster.filter(r=>r.workerId!==s.actorId&&Date.parse(r.endsAt)>=Date.now()):[],evidence};
}
function collectionView(s:CollectionScope,b:Awaited<ReturnType<typeof collectionContext>>){
 const events=s.manager?b.chain:b.chain.slice(b.chain.findIndex(e=>e.id===b.assignment?.id));return {projectId:s.projectId,permitId:s.permitId,permitTitle:b.p.title,draftVersion:s.manager?b.current.draftVersion:null,reviewToken:s.manager?b.current.reviewToken:null,missing:s.manager?b.current.missing:[],canAssign:b.canAssign,canSubmit:b.canSubmit,canReview:b.canReview,canWithdraw:b.canWithdraw,exact:b.exact,candidates:b.candidates,evidence:b.evidence,events:events.map(e=>({id:e.id,at:e.at,own:e.f.actorId===s.actorId,label:e.f.label,workerName:e.f.workerName,nativeVersion:e.f.nativeVersion,command:{...e.f.command,requestId:e.f.actorId===s.actorId?e.f.command.requestId:null}}))};
}
export function readPacketCollection(s:CollectionScope){return db.transaction(async tx=>{await lock(tx,s);return collectionView(s,await collectionContext(tx,s));});}
export function writePacketCollection(s:CollectionScope,c:CollectionCommand){return db.transaction(async tx=>{await lock(tx,s);return writeCollectionLocked(tx,s,c);});}
async function writeCollectionLocked(tx:Tx,s:CollectionScope,c:CollectionCommand,requireNew=false){const b=await collectionContext(tx,s),prior=b.chain.find(e=>e.f.command.requestId===c.requestId);
 if(prior){if(requireNew||prior.f.actorId!==s.actorId||checksum(JSON.stringify(prior.f.command))!==checksum(JSON.stringify(c)))throw blocked('Original collection request differs.');return collectionView(s,b);}
 if(c.previousId!==(b.tail?.id??null)||b.chain.length>=80||!(c.action==='assign'?b.canAssign:c.action==='submit'?b.canSubmit:c.action==='review'?b.canReview:b.canWithdraw))throw blocked('The exact packet collection changed. Reload before continuing.');
 let facts:Omit<CollectionFacts,'command'|'actorId'|'nativeVersion'>;
 if(c.action==='assign'){const worker=b.candidates.find(r=>r.id===c.dispatchId&&r.version===c.dispatchVersion);if(!worker||!b.draft||b.draft.version!==c.draftVersion||c.reviewToken!==b.current.reviewToken||!b.current.missing.includes(c.label))throw blocked('Choose an exact missing checklist row and current acknowledged crew visit.');
  facts={...strand(s),workerId:worker.workerId,workerName:worker.workerName,dispatchId:worker.id,dispatchVersion:worker.version,permitVersion:b.p.version,draftId:b.draft.id,draftToken:c.reviewToken,label:c.label};}
 else{const {command:_,actorId:__,nativeVersion:___,...binding}=b.assignment!.f;facts=binding;}
 let nativeVersion:number|null=null;
 if(c.action==='submit'){
  if(!b.evidence.some(e=>e.id===c.evidenceId&&e.version===c.evidenceVersion&&e.reference===c.reference))throw blocked('Choose an exact current own recorded same-permit evidence reference.');
  if(b.tail?.f.command.action==='review'&&b.tail.f.command.decision==='return'){const returned=b.chain.at(-2)?.f.command;if(returned?.action!=='submit'||returned.evidenceId===c.evidenceId||normalized(returned.reference)===normalized(c.reference))throw blocked('A returned collection needs a distinct corrected actual reference.');}
 }
 if(c.action==='review'&&c.decision==='accept'){
  const supplied=b.tail?.f.command;if(supplied?.action!=='submit'||!b.evidence.some(e=>e.id===supplied.evidenceId&&e.version===supplied.evidenceVersion&&e.reference===supplied.reference))throw blocked('The submitted actual native source is no longer current.');
  if(b.current.requirements.some(l=>l.label!==facts.label&&normalized(l.reference)===normalized(supplied.reference)))throw blocked('This source already fills another requirement; use a distinct actual reference.');
  const next=b.current.requirements.map(r=>r.label===facts.label?{...r,reference:supplied.reference}:r),result=await saveSubmissionDraftLocked(tx,s,{expectedVersion:b.draft!.version,requirements:next});
  if(result.draftVersion!==b.draft!.version+1||JSON.stringify(result.requirements)!==JSON.stringify(next))throw blocked('The exact draft update could not be verified.');nativeVersion=result.draftVersion;
 }
 const f:CollectionFacts={...facts,actorId:s.actorId,command:c,nativeVersion},payload=JSON.stringify(f);
 const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:collectionType,title:'Assigned permit packet reference collection',status:c.action,createdByUserId:s.actorId,data:{...strand(s),workerId:f.workerId,requestId:c.requestId,payload,sha256:checksum(payload)}}).returning();
 await audit(tx,s,saved,'collection_'+c.action);return collectionView(s,await collectionContext(tx,s));
}
export function listMyPacketCollection(s:Scope){return db.transaction(async tx=>{await lock(tx,s);if(!await collectionMember(tx,s,s.actorId))throw missing();const r=await tx.execute<{projectId:string;permitId:string}>(sql`SELECT DISTINCT data->>'projectId' AS "projectId",data->>'permitId' AS "permitId" FROM module_workflow_items WHERE tenant_id=${s.tenantId} AND module_slug=${slug} AND item_type=${collectionType} AND deleted_at IS NULL AND data->>'workerId'=${s.actorId} ORDER BY "projectId","permitId" LIMIT 51`);const work=[];for(const x of r.rows.slice(0,50))try{const scoped={...s,...x,manager:false};work.push(collectionView(scoped,await collectionContext(tx,scoped)));}catch(e){if(!(e instanceof SubmissionPacketError))throw e;}return {work,truncated:r.rows.length>50};});}

const collectionReviewGroupType='construction_permit_reference_review_group_v1';
const collectionReviewEntry=collectBase.extend({action:z.literal('review'),decision:z.enum(['accept','return']),note:z.string().trim().min(4).max(400),confirmedInternal:z.literal(true)}).strict();
export const collectionReviewGroupCommand=z.object({requestId:collectId,confirmedActualReview:z.literal(true),reviews:z.array(z.object({projectId:collectId,permitId:collectId,command:collectionReviewEntry}).strict()).min(2).max(8)}).strict();
type CollectionReviewGroup=z.infer<typeof collectionReviewGroupCommand>;
const collectionReviewGroupFact=z.object({actorId:collectId,command:collectionReviewGroupCommand,reviews:z.array(z.object({projectId:collectId,permitId:collectId,reviewId:collectId,nativeVersion:collectVersion.nullable(),command:collectionReviewEntry}).strict()).min(2).max(8)}).strict();
const collectionGroupScope=(s:Scope)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,collectionReviewGroupType),isNull(items.deletedAt));
const groupDigest=(v:unknown)=>checksum(JSON.stringify(v));
export function listPacketCollectionReview(s:Scope){return db.transaction(async tx=>{
 await lock(tx,s);if(!await collectionMember(tx,s,s.actorId,true))throw missing();
 const cap=60,r=await tx.execute<{projectId:string;permitId:string}>(sql`SELECT DISTINCT data->>'projectId' AS "projectId",data->>'permitId' AS "permitId" FROM module_workflow_items WHERE tenant_id=${s.tenantId} AND module_slug=${slug} AND item_type=${collectionType} AND status='submit' AND deleted_at IS NULL ORDER BY "projectId","permitId" LIMIT ${cap+1}`),work=[];let withheld=0;
 for(const x of r.rows.slice(0,cap)){if(!collectId.safeParse(x.projectId).success||!collectId.safeParse(x.permitId).success){withheld++;continue;}try{const b=await collectionContext(tx,{...s,...x,manager:true}),c=b.tail?.f.command;if(!b.canReview||c?.action!=='submit'||!b.tail)continue;const evidence=b.evidence.find(e=>e.id===c.evidenceId&&e.version===c.evidenceVersion&&e.reference===c.reference);if(!evidence){withheld++;continue;}const [project]=await tx.select({title:items.title}).from(items).where(and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:project'),eq(items.id,x.projectId),isNull(items.deletedAt))).limit(1);if(!project){withheld++;continue;}work.push({...x,projectTitle:project.title,permitTitle:b.p.title,label:b.tail.f.label,workerName:b.tail.f.workerName,previousId:b.tail.id,draftVersion:b.current.draftVersion,reference:c.reference,actualNote:c.note,evidenceTitle:evidence.title,observed:evidence.observed});}catch(e){if(!(e instanceof SubmissionPacketError))throw e;withheld++;}}
 return {work,truncated:r.rows.length>cap,withheld};
});}
export function applyPacketCollectionReview(s:Scope,c:CollectionReviewGroup){return db.transaction(async tx=>{
 await lock(tx,s);if(!await collectionMember(tx,s,s.actorId,true))throw missing();
 if(new Set(c.reviews.map(x=>x.permitId)).size!==c.reviews.length||new Set(c.reviews.map(x=>x.command.requestId)).size!==c.reviews.length||c.reviews.some(x=>x.command.requestId===c.requestId||!x.command.previousId))throw blocked('Choose distinct current permits and exact review requests.');
 const prior=await tx.select().from(items).where(and(collectionGroupScope(s),sql`${items.data}->>'requestId'=${c.requestId}`)).limit(2);
 if(prior.length){if(prior.length!==1)throw blocked('Original permit collection review group invalid.');const row=prior[0];let f;try{f=collectionReviewGroupFact.parse(JSON.parse(String(row.data.payload)));}catch{throw blocked('Original permit collection review group invalid.');}if(row.createdByUserId!==s.actorId||row.version!==1||row.status!=='reviewed'||groupDigest(f)!==row.data.sha256||f.actorId!==s.actorId||groupDigest(f.command)!==groupDigest(c)||f.reviews.length!==c.reviews.length||new Set(f.reviews.map(x=>x.reviewId)).size!==c.reviews.length)throw blocked('Original permit collection review group invalid.');
  for(const [i,a] of c.reviews.entries()){const b=await collectionContext(tx,{...s,projectId:a.projectId,permitId:a.permitId,manager:true}),r=f.reviews[i],e=b.chain.find(x=>x.id===r.reviewId);if(r.projectId!==a.projectId||r.permitId!==a.permitId||groupDigest(r.command)!==groupDigest(a.command)||!e||e.f.actorId!==s.actorId||e.f.nativeVersion!==r.nativeVersion||groupDigest(e.f.command)!==groupDigest(a.command))throw blocked('Original exact collection review could not be verified.');}return {receipt:{id:row.id,requestId:c.requestId,reviews:f.reviews},replayed:true};
 }
 const recorded=[];for(const a of c.reviews){const v=await writeCollectionLocked(tx,{...s,projectId:a.projectId,permitId:a.permitId,manager:true},a.command,true),r=v.events.at(-1);if(!r||!r.own||r.command.action!=='review'||r.command.requestId!==a.command.requestId||groupDigest(r.command)!==groupDigest(a.command)||a.command.decision==='accept'&&r.nativeVersion!==v.draftVersion||a.command.decision==='return'&&r.nativeVersion!==null)throw blocked('Exact native collection review could not be verified.');recorded.push({projectId:a.projectId,permitId:a.permitId,reviewId:r.id,nativeVersion:r.nativeVersion,command:a.command});}
 const f={actorId:s.actorId,command:c,reviews:recorded},[row]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:collectionReviewGroupType,title:'Actual independent permit reference reviews',status:'reviewed',createdByUserId:s.actorId,data:{requestId:c.requestId,payload:JSON.stringify(f),sha256:groupDigest(f)}}).returning();return {receipt:{id:row.id,requestId:c.requestId,reviews:recorded},replayed:false};
});}
