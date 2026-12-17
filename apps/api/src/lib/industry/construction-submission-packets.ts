import {createHash} from 'node:crypto';
import {and,desc,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';

const slug='permit-warranty';
const draftType='construction_submission_draft_v1';
const readyType='construction_submission_ready_v1';
const receiptType='construction_submission_receipt_v1';
const deficiencyType='construction_submission_deficiency_v1';
const responseType='construction_submission_deficiency_response_v1';
const verificationType='construction_submission_deficiency_verification_v1';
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
    previousDigest:last?.data.digest??null});
  return {requirements:docs,draftVersion:draft?.version??0,missing:docs.filter(d=>!d.reference).map(d=>d.label),
    reviewToken:draft?checksum(fingerprint):null,alreadyReady:!!last&&last.data.draftVersion===draft?.version&&last.data.permitVersion===p.version,authority:String(p.data.authority??''),permitTitle:p.title,readyForReview:!!docs.length&&docs.every(d=>!!d.reference)};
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
    return {review:review(s,p,draft,last),packets:results,nextBefore:rows.length>20?results.at(-1)?.serial??null:null};
  });
}
export async function saveSubmissionDraft(s:Scope,c:{expectedVersion:number;requirements:Requirement[]}){
  const unique=new Set(c.requirements.map(d=>d.label.normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim()));
  if(unique.size!==c.requirements.length)throw blocked('Each required document must have a distinct checklist label.');
  return db.transaction(async tx=>{
    await lock(tx,s);
    const p=await permit(tx,s),{draft,last}=await latest(tx,s);
    if((draft?.version??0)!==c.expectedVersion)throw blocked('This checklist changed. Reload before replacing it.');
    const docs=JSON.stringify(c.requirements);
    if(draft?.data.requirements===docs)return review(s,p,draft,last);
    const [saved]=draft?
      await tx.update(items).set({version:draft.version+1,updatedAt:new Date(),data:{...strand(s),requirements:docs}})
        .where(and(scoped(s,draftType),eq(items.id,draft.id),eq(items.version,draft.version))).returning():
      await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:draftType,createdByUserId:s.actorId,
        title:'Internal jurisdiction checklist',status:'draft',data:{...strand(s),requirements:docs}}).returning();
    if(!saved)throw blocked('This checklist changed. Reload before replacing it.');
    await audit(tx,s,saved,'checklist_saved');
    return review(s,p,saved,last);
  });
}
export async function freezeSubmissionReadiness(s:Scope,c:ReadyInput){
  return db.transaction(async tx=>{
    await lock(tx,s);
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
    if(last?.data.draftVersion===draft?.version&&last?.data.permitVersion===p.version)throw blocked('This exact checklist version is already marked ready.');
    const previous=last?packet(last):undefined;
    const serial=(previous?.serial??0)+1;
    if(!Number.isSafeInteger(serial))throw blocked('No additional packet versions can be issued.');
    const record={format:'operatoros-permit-submission-readiness-v1',tenantId:s.tenantId,...strand(s),serial,authority:current.authority,
      permitTitle:p.title,permitVersion:p.version,checklistVersion:current.draftVersion,previousDigest:previous?.digest??null,
      recordedBy:s.actorId,recordedAt:new Date().toISOString(),requirements:current.requirements,
      scope:'Internal readiness only. References are not attachments; no authority submission or permit decision is implied.'};
    const raw=JSON.stringify(record),digest=checksum(raw);
    const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:readyType,createdByUserId:s.actorId,
      title:'Manager-reviewed jurisdiction packet',status:'ready',data:{...strand(s),requestId:c.requestId,reviewToken:c.reviewToken,
        serial,previousDigest:record.previousDigest,permitVersion:p.version,draftVersion:current.draftVersion,digest,manifest:raw}}).returning();
    await audit(tx,s,saved,'ready');
    return {packet:packet(saved),replayed:false};
  });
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
