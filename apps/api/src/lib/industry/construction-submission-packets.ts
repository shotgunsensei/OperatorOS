import {createHash} from 'node:crypto';
import {and,desc,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';

const slug='permit-warranty';
const draftType='construction_submission_draft_v1';
const readyType='construction_submission_ready_v1';
const receiptType='construction_submission_receipt_v1';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
type Scope={tenantId:string;projectId:string;permitId:string;actorId:string};
export type Requirement={label:string;reference:string};
type ReadyInput={requestId:string;reviewToken:string};
type ReceiptInput={requestId:string;externalReference:string;submittedOn:string;method:string};
export class SubmissionPacketError extends Error{
  constructor(readonly status:404|409,message:string){super(message);}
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
    const results=await Promise.all(rows.slice(0,20).map(async row=>{
      const [receipt]=await tx.select().from(items).where(and(scoped(s,receiptType),sql`${items.data}->>'packetId'=${row.id}`)).limit(1);
      return {...packet(row),receipt:receipt?metaReceipt(receipt):null};
    }));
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
