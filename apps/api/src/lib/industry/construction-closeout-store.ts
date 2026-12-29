import { createHash } from 'node:crypto';
import {createSnapProofPdf} from '../snapproofos-exports.js';
import {createDeterministicZip} from '../techdeck-compliance-export.js';
import {CorrectionError,readVerifiedCorrectionFileForCloseout} from './construction-correction-store.js';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { db } from '../../db.js';
import { resolveTenantModuleAccess } from '../tenant-entitlements.js';
import { constructionContract } from './construction.js';
import { z } from 'zod';
import { activityFeed, moduleWorkflowItems as items } from '../../schema.js';
import { buildConstructionCloseout, inspectConstructionCloseoutReadiness, verifyConstructionCloseoutV2, type ConstructionPacketRow } from './construction-closeout-manifest.js';

const slug='permit-warranty';
const type='construction_closeout_manifest_v1'; // Not a generic industry kind; no generic write registration.
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Scope={tenantId:string;projectId:string;actorId:string};
type Snapshot=typeof items.$inferSelect;
const scope=(tenantId:string,projectId:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),
  eq(items.itemType,type),eq(items.status,'attested'),isNull(items.deletedAt),sql`${items.data}->>'projectId'=${projectId}`);
export class ConstructionCloseoutError extends Error {
  constructor(readonly code:'PROJECT_NOT_FOUND'|'VERSION_CONFLICT'|'BAD_PACKET'|'NOT_READY'|'INDEPENDENT_MANAGER_REQUIRED',message:string){super(message);}
}
const missing=()=>new ConstructionCloseoutError('PROJECT_NOT_FOUND','Project or packet not found.');
async function lock(tx:Tx,s:Scope) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
}
const serialSort=sql`(${items.data}->>'serial')::bigint`;

function fields(row:Snapshot) {
  const {digest,manifest,attestedBy,serial,previousDigest}=row.data;
  if(typeof digest!=='string'||!/^[0-9a-f]{64}$/.test(digest)||typeof manifest!=='string'||
    typeof attestedBy!=='string'||typeof serial!=='number'||!Number.isSafeInteger(serial)||serial<1||
    (previousDigest!==null&&(typeof previousDigest!=='string'||!/^[0-9a-f]{64}$/.test(previousDigest)))) {
    throw new ConstructionCloseoutError('BAD_PACKET','The stored packet could not be verified.');
  }
  let payload;
  try {payload=JSON.parse(manifest);}
  catch{throw new ConstructionCloseoutError('BAD_PACKET','The stored packet could not be verified.');}
  if(createHash('sha256').update(manifest,'utf8').digest('hex')!==digest||!payload||payload.tenantId!==row.tenantId||
    payload.projectId!==row.data.projectId||payload.attestedBy!==attestedBy||payload.version!==serial||
    payload.previousSha256!==previousDigest||attestedBy!==row.createdByUserId||!verifyConstructionCloseoutV2(payload)) {
    throw new ConstructionCloseoutError('BAD_PACKET','The stored packet could not be verified.');
  }
  return {id:row.id,digest,manifest,attestedBy,serial,previousDigest,attestedAt:row.createdAt.toISOString(),format:payload.format as string};
}

async function readOwnedProject(tx:Pick<Tx,'execute'>,s:Scope) {
  const found=await tx.execute(sql`SELECT 1 FROM module_workflow_items
    WHERE tenant_id=${s.tenantId} AND module_slug=${slug} AND item_type='industry_v1:project'
      AND id=${s.projectId} AND deleted_at IS NULL`);
  if(!found.rows.length)throw missing();
}

async function latestPacket(tx:Tx,s:Scope) {
  const [latest]=await tx.select().from(items).where(scope(s.tenantId,s.projectId)).orderBy(desc(serialSort)).limit(1);
  return latest?fields(latest):undefined;
}
function metadata(p:ReturnType<typeof fields>) {
  return {id:p.id,digest:p.digest,attestedBy:p.attestedBy,attestedAt:p.attestedAt,serial:p.serial,previousDigest:p.previousDigest,format:p.format};
}

async function records(tx:Tx,s:Scope) {
  const result=await tx.execute<ConstructionPacketRow>(sql`
    WITH scoped AS (
      SELECT * FROM module_workflow_items WHERE tenant_id=${s.tenantId}
        AND module_slug=${slug} AND deleted_at IS NULL
    ), job_permits AS (
      SELECT id FROM scoped WHERE item_type='industry_v1:permit' AND data->>'projectId'=${s.projectId}
    ), job_inspections AS (
      SELECT id FROM scoped WHERE item_type='industry_v1:inspection' AND data->>'permitId' IN (SELECT id FROM job_permits)
    )
    SELECT id, tenant_id AS "tenantId", CASE WHEN item_type='construction_inspection_correction_v1' THEN 'assigned_correction' WHEN item_type='construction_field_punch_v1' THEN 'field_punch' WHEN item_type='construction_punch_review_v1' THEN 'field_punch_review' ELSE substring(item_type from 13) END AS kind, title,status,version,
      to_char(updated_at,'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "updatedAt",created_by_user_id AS "createdBy",data
    FROM scoped WHERE
      (item_type='industry_v1:project' AND id=${s.projectId}) OR
      (item_type='industry_v1:permit' AND id IN (SELECT id FROM job_permits)) OR
      (item_type='industry_v1:inspection' AND id IN (SELECT id FROM job_inspections)) OR
      (item_type IN ('industry_v1:inspection_attempt','industry_v1:inspection_evidence')
        AND data->>'inspectionId' IN (SELECT id FROM job_inspections)) OR
      (item_type IN ('industry_v1:closeout','industry_v1:crew_milestone','construction_inspection_correction_v1','construction_field_punch_v1','construction_punch_review_v1') AND data->>'projectId'=${s.projectId})
    ORDER BY id LIMIT 801`);
  if(result.rows.length>800)throw new ConstructionCloseoutError('NOT_READY','This job has too many rows for one closeout packet.');
  return result.rows;
}

function preview(s:Scope,at:Date,source:ConstructionPacketRow[],last?:ReturnType<typeof fields>) {
  try{
    return buildConstructionCloseout({...s,attestedBy:s.actorId,attestedAt:at.toISOString()},source,
      last?{tenantId:s.tenantId,projectId:s.projectId,version:last.serial,sha256:last.digest}:undefined);
  }catch(error){
    throw new ConstructionCloseoutError('NOT_READY',error instanceof Error?error.message:'Closeout not ready.');
  }
}

type Proposal=ReturnType<typeof preview>;
type Delta={id:string;title:string;entryKind:string;kind:'added'|'changed'|'removed';beforeSha256:string|null;afterSha256:string|null};
type Comparison={state:'none'|'matches'|'changed'|'legacy_unverified';projectChanged:boolean;changes:Delta[]};
function compareCloseout(last:ReturnType<typeof fields>|undefined,next:Proposal):Comparison{
  if(!last)return {state:'none',projectChanged:false,changes:[]};
  if(last.format!=='operatoros-permit-closeout-v2')return {state:'legacy_unverified',projectChanged:false,changes:[]};
  const saved=JSON.parse(last.manifest) as Proposal['packet'];
  if(saved.sourceSha256===next.sourceSha256)return {state:'matches',projectChanged:false,changes:[]};
  const key=(entry:Proposal['packet']['entries'][number])=>entry.kind+':'+entry.id;
  const before=new Map(saved.entries.map(e=>[key(e),e])),after=new Map(next.packet.entries.map(e=>[key(e),e]));
  const changes:Delta[]=[];
  for(const id of [...new Set([...before.keys(),...after.keys()])].sort()){
    const old=before.get(id),current=after.get(id);
    if(old?.entrySha256===current?.entrySha256)continue;
    const entry=current??old;if(!entry)continue;
    changes.push({id:entry.id,title:entry.title,entryKind:entry.kind,kind:old?current?'changed':'removed':'added',
      beforeSha256:old?.entrySha256??null,afterSha256:current?.entrySha256??null});
  }
  return {state:'changed',projectChanged:saved.projectVersion!==next.packet.projectVersion||saved.projectTitle!==next.packet.projectTitle,changes};
}
async function verifiedLatest(tx:Tx,s:Scope){
  const current=await latestPacket(tx,s);
  return current?readConstructionCloseout(s,current.id,tx):undefined;
}
export async function closeoutReadinessChecklist(s:Scope){
  return db.transaction(async tx=>{
    await lock(tx,s);await readOwnedProject(tx,s);
    const source=await records(tx,s),result=inspectConstructionCloseoutReadiness(s.tenantId,s.projectId,source);
    const count=result.requirements.filter(row=>row.state==='blocked').length;
    let packetIssue:string|null=null,sourceSha256:string|null=null;
    if(!count){
      try{sourceSha256=preview(s,new Date(),source,await verifiedLatest(tx,s)).sourceSha256;}
      catch(error){
        if(!(error instanceof ConstructionCloseoutError)||error.code!=='NOT_READY')throw error;
        packetIssue=error.message;
      }
    }
    return {...result,counts:{ready:result.requirements.length-count,blocked:count},
      packetReady:!count&&!packetIssue,packetIssue,sourceSha256,externalAuthorityVerified:false,originalFilesIncluded:0};
  });
}
export async function assessConstructionCloseout(s:Scope){
  return db.transaction(async tx=>{
    await lock(tx,s);
    await readOwnedProject(tx,s);
    const latest=await verifiedLatest(tx,s);
    const meta=latest?metadata(latest):null;
    try{
      const proposal=preview(s,new Date(),await records(tx,s),latest);
      return {...compareCloseout(latest,proposal),latest:meta};
    }catch(error){
      if(error instanceof ConstructionCloseoutError&&error.code==='NOT_READY')
        return {state:'blocked' as const,latest:meta,reason:error.message,projectChanged:false,changes:[] as Delta[]};
      throw error;
    }
  });
}
export async function reviewConstructionCloseout(s:Scope) {
  return db.transaction(async tx=>{
    await lock(tx,s);
    await readOwnedProject(tx,s);
    const last=await verifiedLatest(tx,s);
    const proposal=preview(s,new Date(),await records(tx,s),last);
    return {expectedVersion:last?.serial??0,sourceSha256:proposal.sourceSha256,
      expectedPreviousSha256:last?.digest??null,reconciliation:compareCloseout(last,proposal),
      projectTitle:proposal.packet.projectTitle,entries:proposal.packet.entries,coverage:proposal.packet.coverage};
  });
}

export async function listConstructionCloseout(s:Scope,beforeVersion?:number) {
  await readOwnedProject(db,s);
  const rows=await db.select().from(items).where(and(scope(s.tenantId,s.projectId),
    beforeVersion===undefined?undefined:sql`${serialSort}<${beforeVersion}`)).orderBy(desc(serialSort)).limit(21);
  const packets=rows.slice(0,20).map(row=>metadata(fields(row)));
  return {packets,nextBefore:rows.length>20?packets.at(-1)?.serial??null:null};
}

/** Caller must enforce manager access using current tenant authorization. This is not an HTTP surface. */
export async function attestConstructionCloseout(s:Scope,command:{expectedVersion:number;expectedSourceSha256:string;expectedPreviousSha256?:string|null;requestId:string}) {
  if(!Number.isSafeInteger(command.expectedVersion)||command.expectedVersion<0||!/^[a-f0-9]{64}$/.test(command.expectedSourceSha256)||
    (command.expectedPreviousSha256!=null&&!/^[a-f0-9]{64}$/.test(command.expectedPreviousSha256))||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(command.requestId)) {
    throw new ConstructionCloseoutError('BAD_PACKET','Check the closeout request.');
  }
  return db.transaction(async tx=>{
    await lock(tx,s);
    await readOwnedProject(tx,s);
    const [retry]=await tx.select().from(items).where(and(scope(s.tenantId,s.projectId),
      sql`${items.data}->>'requestId'=${command.requestId}`)).limit(1);
    if(retry){
      if(retry.data.expectedVersion!==command.expectedVersion||retry.data.expectedSourceSha256!==command.expectedSourceSha256||
        (retry.data.expectedPreviousSha256??null)!==(command.expectedPreviousSha256??null)||retry.createdByUserId!==s.actorId)
        throw new ConstructionCloseoutError('VERSION_CONFLICT','This closeout request does not match its original.');
      return {packet:fields(retry),replayed:true};
    }
    const last=await verifiedLatest(tx,s);
    if((last?.serial??0)!==command.expectedVersion||(last?.digest??null)!==(command.expectedPreviousSha256??null))
      throw new ConstructionCloseoutError('VERSION_CONFLICT','Reload the latest closeout packet before attesting.');
    const at=new Date();
    const snapshot=preview(s,at,await records(tx,s),last);
    if(snapshot.sourceSha256!==command.expectedSourceSha256)
      throw new ConstructionCloseoutError('VERSION_CONFLICT','Job records changed. Review the current evidence before attesting.');
    if(compareCloseout(last,snapshot).state==='matches')
      throw new ConstructionCloseoutError('VERSION_CONFLICT','These exact internal records are already attested. Download the existing packet.');
    const [packet]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:type,
      createdByUserId:s.actorId,title:'Attested job closeout',status:'attested',createdAt:at,updatedAt:at,
      data:{projectId:s.projectId,requestId:command.requestId,expectedVersion:command.expectedVersion,expectedSourceSha256:command.expectedSourceSha256,
        expectedPreviousSha256:command.expectedPreviousSha256??null,digest:snapshot.sha256,manifest:snapshot.canonical,attestedBy:s.actorId,
        serial:snapshot.packet.version,previousDigest:snapshot.packet.previousSha256},
    }).returning();
    await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,action:'permit-warranty_closeout_attested',
      entityType:type,entityId:packet.id,metadata:{projectId:s.projectId,sha256:snapshot.sha256,serial:snapshot.packet.version}});
    return {packet:fields(packet),replayed:false};
  });
}

/** Manager guard and session revalidation are mandatory at the caller. */
export async function readConstructionCloseout(s:Scope,packetId:string,reader:Pick<Tx,'select'|'execute'>=db) {
  await readOwnedProject(reader,s);
  const [packet]=await reader.select().from(items).where(and(scope(s.tenantId,s.projectId),eq(items.id,packetId))).limit(1);
  if(!packet)throw missing();
  const result=fields(packet);
  if(result.format==='operatoros-permit-closeout-v2'&&result.serial>1){
    const [older]=await reader.select().from(items).where(and(scope(s.tenantId,s.projectId),sql`${serialSort}=${result.serial-1}`)).limit(1);
    if(!older||fields(older).digest!==result.previousDigest)
      throw new ConstructionCloseoutError('BAD_PACKET','The packet predecessor could not be verified.');
  }
  return result;
}

/** Private manager selection gate. No stored text, original files, contacts or delivery action leave this view. */
const handoffReviewType='construction_closeout_internal_handoff_review_v1';
const handoffReviewScope=(s:Scope,packetId:string)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),
  eq(items.itemType,handoffReviewType),eq(items.status,'recorded'),isNull(items.deletedAt),
  sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'packetId'=${packetId}`);
type StoredPacket=ReturnType<typeof fields>;
function handoffReceipt(row:Snapshot,selected:StoredPacket){
  const payload=JSON.stringify({projectId:row.data.projectId,packetId:selected.id,digest:selected.digest,version:selected.serial,
    reviewer:row.createdByUserId,requestId:row.data.requestId,...(row.data.batchBinding?{batchBinding:row.data.batchBinding}:{})});
  if(row.createdByUserId===selected.attestedBy||row.data.binding!==createHash('sha256').update(payload).digest('hex'))
    throw new ConstructionCloseoutError('BAD_PACKET','The internal review could not be verified.');
  return {id:row.id,digest:selected.digest,version:selected.serial,reviewedAt:row.createdAt.toISOString()};
}
async function currentHandoff(tx:Tx,s:Scope,packetId:string,expectedDigest:string){
    const selected=await readConstructionCloseout(s,packetId,tx);
    if(selected.digest!==expectedDigest)throw new ConstructionCloseoutError('VERSION_CONFLICT','The selected fingerprint changed. Refresh saved versions.');
    const latest=await verifiedLatest(tx,s);
    const meta={version:selected.serial,attestedAt:selected.attestedAt,digest:selected.digest};
    const withheld=(state:'legacy'|'superseded'|'blocked'|'changed')=>({state,...meta,summary:null,reviewReceipt:null,canRecordInternalReview:false});
    if(selected.format!=='operatoros-permit-closeout-v2')return withheld('legacy');
    if(latest?.id!==selected.id)return withheld('superseded');
    let proposed:Proposal;
    try{proposed=preview(s,new Date(),await records(tx,s),selected);}
    catch(e){if(e instanceof ConstructionCloseoutError&&e.code==='NOT_READY')return withheld('blocked');throw e;}
    if(compareCloseout(selected,proposed).state!=='matches')return withheld('changed');
    const kinds=['permit','inspection','assigned_correction','field_punch','crew_milestone','closeout'] as const;
    const saved=JSON.parse(selected.manifest) as Proposal['packet'];
    const requirements=kinds.map(kind=>({kind,count:new Set(saved.entries.filter(entry=>entry.source.kind===kind).map(entry=>entry.source.id)).size}));
    const reviews=await tx.select().from(items).where(handoffReviewScope(s,selected.id)).limit(2);
    if(reviews.length>1)throw new ConstructionCloseoutError('BAD_PACKET','The internal review could not be verified.');
    const prior=reviews[0];
    const reviewReceipt=prior?handoffReceipt(prior,selected):null;
    return {state:'current' as const,...meta,summary:{requirements,internalRecordCount:new Set(saved.entries.map(entry=>entry.source.id)).size,
      originalFilesIncluded:0,externalSignaturesVerified:false,deliveryRecorded:false},reviewReceipt,canRecordInternalReview:!prior&&s.actorId!==selected.attestedBy};
}
/** A Permit writer already holding the tenant lock can check the same source within its own transaction. */
export async function acceptedCloseoutHandoffInTransaction(tx:Tx,s:Scope,packetId:string,digest:string){
  const handoff=await currentHandoff(tx,s,packetId,digest);
  if(handoff.state!== 'current'||!handoff.reviewReceipt)throw new ConstructionCloseoutError('NOT_READY','Record the independent review of the current exact turnover packet first.');
  return {packet:await readConstructionCloseout(s,packetId,tx),receipt:handoff.reviewReceipt};
}
export async function isCurrentCloseoutInTransaction(tx:Tx,s:Scope,packetId:string,expectedDigest:string){
  return (await currentHandoff(tx,s,packetId,expectedDigest)).state==='current';
}
export async function reviewSelectedCloseoutHandoff(s:Scope,packetId:string,expectedDigest:string){
  return db.transaction(async tx=>{
    await lock(tx,s);
    return currentHandoff(tx,s,packetId,expectedDigest);
  });
}
export async function recordCloseoutHandoffReview(s:Scope,packetId:string,command:{digest:string;requestId:string}){
  return db.transaction(async tx=>{
    await lock(tx,s);
    return recordCloseoutHandoffReviewLocked(tx,s,packetId,command);
  });
}
async function recordCloseoutHandoffReviewLocked(tx:Tx,s:Scope,packetId:string,command:{digest:string;requestId:string},batchBinding?:string){
    const selected=await readConstructionCloseout(s,packetId,tx);
    if(selected.attestedBy===s.actorId)throw new ConstructionCloseoutError('INDEPENDENT_MANAGER_REQUIRED','A different manager must review this packet.');
    const verified=await currentHandoff(tx,s,packetId,command.digest);
    if(verified.state!=='current')throw new ConstructionCloseoutError('VERSION_CONFLICT','Review the current exact handoff before recording a receipt.');
    if(verified.reviewReceipt){
      const [original]=await tx.select().from(items).where(and(handoffReviewScope(s,packetId),eq(items.id,verified.reviewReceipt.id))).limit(1);
      if(!original||original.createdByUserId!==s.actorId||original.data.requestId!==command.requestId||(original.data.batchBinding??null)!==(batchBinding??null))
        throw new ConstructionCloseoutError('VERSION_CONFLICT','This exact handoff already has an independent review.');
      return {receipt:verified.reviewReceipt,replayed:true};
    }
    const payload={projectId:s.projectId,packetId,digest:selected.digest,version:selected.serial,reviewer:s.actorId,requestId:command.requestId,...(batchBinding?{batchBinding}:{})};
    const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:handoffReviewType,status:'recorded',
      title:'Internal closeout handoff review',createdByUserId:s.actorId,
      data:{projectId:s.projectId,packetId,requestId:command.requestId,...(batchBinding?{batchBinding}:{}),binding:createHash('sha256').update(JSON.stringify(payload)).digest('hex')}}).returning();
    await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:handoffReviewType,entityId:saved.id,
      action:'permit_closeout_handoff_reviewed',metadata:{projectId:s.projectId,packetId,version:selected.serial}});
    return {receipt:handoffReceipt(saved,selected),replayed:false};
}

/** Manager-only work over existing current attested packets. No manifest text or private bytes. */
export async function listCloseoutReviewWork(tenantId:string,actorId:string){
  return db.transaction(async tx=>{
    const scope={tenantId,actorId,projectId:''};
    await lock(tx,scope);
    // Prefer jobs with a recent packet, rather than letting unrelated active projects crowd out the desk.
    const found=await tx.execute<{projectId:string;title:string}>(sql`
      SELECT p.id AS "projectId",p.title FROM module_workflow_items p
      JOIN LATERAL (SELECT m.created_at FROM module_workflow_items m
        WHERE m.tenant_id=p.tenant_id AND m.module_slug=p.module_slug AND m.item_type=${type}
          AND m.status='attested' AND m.deleted_at IS NULL AND m.data->>'projectId'=p.id::text
        ORDER BY m.created_at DESC LIMIT 1) latest ON true
      WHERE p.tenant_id=${tenantId} AND p.module_slug=${slug} AND p.item_type='industry_v1:project' AND p.deleted_at IS NULL
      ORDER BY latest.created_at DESC,p.id LIMIT 101`);
    const work=[];let withheld=0;
    for(const project of found.rows.slice(0,100)){
      const s={tenantId,actorId,projectId:project.projectId};
      try{
        const packet=await verifiedLatest(tx,s);
        if(!packet||packet.attestedBy===actorId)continue;
        const state=await currentHandoff(tx,s,packet.id,packet.digest);
        if(state.state!=='current'){withheld++;continue;}
        if(!state.canRecordInternalReview)continue;
        work.push({projectId:s.projectId,projectTitle:project.title,packetId:packet.id,digest:packet.digest,
          version:packet.serial,attestedAt:packet.attestedAt,summary:state.summary});
      }catch(error){if(!(error instanceof ConstructionCloseoutError))throw error;withheld++;}
    }
    return {work,truncated:found.rows.length>100,withheld};
  });
}
type CloseoutReviewInput={projectId:string;packetId:string;digest:string;requestId:string};
export async function batchCloseoutHandoffReview(tenantId:string,actorId:string,commands:CloseoutReviewInput[]){
  if(new Set(commands.map(c=>c.projectId)).size!==commands.length||new Set(commands.map(c=>c.requestId)).size!==commands.length)
    throw new ConstructionCloseoutError('VERSION_CONFLICT','Select a distinct packet and request per project.');
  return db.transaction(async tx=>{
    await lock(tx,{tenantId,actorId,projectId:''});
    const results=[];
    const batchBinding=createHash('sha256').update(JSON.stringify([tenantId,actorId,commands])).digest('hex');
    for(const command of commands){
      const result=await recordCloseoutHandoffReviewLocked(tx,{tenantId,actorId,projectId:command.projectId},command.packetId,command,batchBinding);
      results.push({projectId:command.projectId,packetId:command.packetId,requestId:command.requestId,...result});
    }
    // A recovered batch must be the exact original set, not a mixture of new and previously completed actions.
    if(results.some(r=>r.replayed)&&results.some(r=>!r.replayed))
      throw new ConstructionCloseoutError('VERSION_CONFLICT','Recover the original reviewed packets separately from new work.');
    return {results,replayed:results.every(r=>r.replayed)};
  });
}

/** Use the caller's exact job transaction under the Permit lock. No manifest text, title or raw reference is returned. */
export async function getHomeownerStageDocumentCandidates(tx:Tx,s:Scope){
  const last=await verifiedLatest(tx,s);
  if(last?.format!=='operatoros-permit-closeout-v2')return null;
  try{
    const proposal=preview(s,new Date(),await records(tx,s),last);
    if(compareCloseout(last,proposal).state!=='matches')return null;
    const saved=JSON.parse(last.manifest) as Proposal['packet'];
    const choices=saved.entries.filter(e=>e.kind==='turnover_signoff'||(e.kind==='inspection_evidence'&&e.fileContent==='no_original_file'));
    if(choices.length>40)return null;
    return {id:last.id,digest:last.digest,entries:choices.map(e=>({id:e.id,kind:e.kind,sourceVersion:e.source.version,sha256:e.entrySha256}))};
  }catch(e){if(e instanceof ConstructionCloseoutError&&e.code==='NOT_READY')return null;throw e;}
}

/** An internal copy of the exact retained private correction evidence; never an external acceptance. */
export async function exportVerifiedCloseoutZip(s:Scope,packetId:string,digest:string){
  const blocked=(reason:string)=>new ConstructionCloseoutError('NOT_READY',reason);
  return db.transaction(async tx=>{
    await lock(tx,s);
    const handoff=await currentHandoff(tx,s,packetId,digest);
    if(handoff.state!=='current'||!handoff.reviewReceipt)
      throw blocked('Select the current attested packet and record independent internal review first.');
    const selected=await readConstructionCloseout(s,packetId,tx);
    const saved=JSON.parse(selected.manifest) as Proposal['packet'];
    const required=saved.entries.filter(entry=>entry.fileContent==='no_original_file');
    if(!required.length)throw blocked('No retained file evidence is referenced in this packet. Download the attested manifest instead.');
    if(required.length>10)throw blocked('This packet exceeds the ten-file limit for a complete internal ZIP.');
    const source=await records(tx,s);
    const archive=[{name:'manifest.json',content:Buffer.from(selected.manifest,'utf8')}];
    const files:Array<{name:string;entryId:string;entrySha256:string;evidenceId:string;evidenceVersion:number;correctionId:string;correctionVersion:number;attachmentVersion:number;sha256:string;sizeBytes:number}>=[];
    const names:Record<string,string>={'application/pdf':'pdf','image/png':'png','image/jpeg':'jpg'};
    let total=0;
    for(const entry of required){
      if(entry.kind!=='inspection_evidence'||entry.source.kind!=='inspection_evidence')
        throw blocked('A referenced punch or crew proof has no authorized private-file custody. Download the manifest or resolve the missing originals.');
      const candidates=saved.entries.filter(c=>c.kind==='verified_correction'&&c.source.kind==='assigned_correction'&&
        c.relatedSources.some(r=>r.kind==='inspection_evidence'&&r.id===entry.source.id&&r.version===entry.source.version));
      if(candidates.length!==1)throw blocked('A referenced inspection proof must belong to exactly one verified correction with retained private bytes.');
      const correction=candidates[0];
      const row=source.find(r=>r.kind==='assigned_correction'&&r.id===correction.source.id&&r.version===correction.source.version);
      if(!row||row.status!=='verified'||row.data.evidenceId!==entry.source.id||row.data.privateEvidenceVersion!==entry.source.version)
        throw blocked('The exact verified correction proof is missing or changed. Check current job evidence.');
      let proof;
      try{proof=await readVerifiedCorrectionFileForCloseout(tx,{...s,manager:true},row.id,row.version,entry.source.id,entry.source.version);}
      catch(error){if(error instanceof CorrectionError)throw blocked('A required correction file is unavailable, expired, changed or not clean. No ZIP was generated.');throw error;}
      const {file,content}=proof;
      const suffix=names[file.mimeType];
      if(!content||!suffix||file.scanStatus!=='clean'||content.length!==file.sizeBytes||content.length>2*1024*1024||
        createHash('sha256').update(content).digest('hex')!==file.sha256)
        throw blocked('A required correction file failed exact byte verification. No ZIP was generated.');
      total+=content.length;
      if(total>10*1024*1024)throw blocked('This packet exceeds the ten MiB file limit for a complete internal ZIP.');
      const name='proof-'+String(files.length+1).padStart(3,'0')+'.'+suffix;
      archive.push({name,content});
      files.push({name,entryId:entry.id,entrySha256:entry.entrySha256,evidenceId:entry.source.id,evidenceVersion:entry.source.version,
        correctionId:row.id,correctionVersion:row.version,attachmentVersion:file.attachmentVersion,sha256:file.sha256,sizeBytes:file.sizeBytes});
    }
    archive.push({name:'proof-index.json',content:Buffer.from(JSON.stringify({
      format:'operatoros-permit-internal-proof-bundle-v1',packetId,packetDigest:digest,version:selected.serial,
      internalReviewReceiptId:handoff.reviewReceipt.id,documentPolicy:'Internal copy of retained checked bytes. Original manifest unchanged.',
      externalSignaturesVerified:false,deliveryRecorded:false,files
    }),'utf8')});
    const content=createDeterministicZip(archive);
    return {content,zipDigest:createHash('sha256').update(content).digest('hex'),digest,serial:selected.serial};
  });
}
/** Portable internal reference index; no original file contents or source free text. */
export async function exportReviewedCloseoutPdf(s:Scope,packetId:string,digest:string,receiptId:string){
 return db.transaction(async tx=>{
  await lock(tx,s);
  const handoff=await currentHandoff(tx,s,packetId,digest);
  if(handoff.state!=='current'||!handoff.summary||!handoff.reviewReceipt||handoff.reviewReceipt.id!==receiptId)
   throw new ConstructionCloseoutError('NOT_READY','Select the exact current independently reviewed closeout before downloading the internal PDF.');
  const selected=await readConstructionCloseout(s,packetId,tx),saved=JSON.parse(selected.manifest) as Proposal['packet'];
  const lines=['OPERATOROS | PERMIT & WARRANTY','INTERNAL TURNOVER REVIEW - REFERENCE INDEX',
   'Current exact independently reviewed packet v'+selected.serial,'Packet ID: '+selected.id,'Packet SHA-256: '+selected.digest,
   'Attested UTC: '+selected.attestedAt,'Independent internal review receipt: '+handoff.reviewReceipt.id,'Reviewed UTC: '+handoff.reviewReceipt.reviewedAt,
   'Predecessor SHA-256: '+(selected.previousDigest??'None - first version'),'',
   'This is an internal reference index, not an external signature, authority acceptance or delivery.',
   'Original files included: 0. Source reference text and names are intentionally omitted.',
   'Reference-only entries require separate original-file custody; this PDF does not establish it.','',
   'CURRENT REVIEWED REQUIREMENTS',...handoff.summary.requirements.map(r=>r.kind.replaceAll('_',' ').toUpperCase()+': '+r.count),
   'Distinct internal source records: '+handoff.summary.internalRecordCount,
   'Verified internal entries: '+saved.coverage.verifiedInternalEntries,'Reference-only entries without original bytes: '+saved.coverage.referenceOnlyEntries,'',
   'EXACT MANIFEST ENTRY INDEX (same ordering as attested JSON)'];
  for(const [index,e] of saved.entries.entries()){
   lines.push('',String(index+1)+'. '+e.kind.replaceAll('_',' ').toUpperCase()+' | source '+e.source.kind+' v'+e.source.version,
    'Entry ID: '+e.id,'Source ID: '+e.source.id,'Entry SHA-256: '+e.entrySha256,
    'File policy: '+(e.fileContent==='no_original_file'?'REFERENCE ONLY - original bytes not included':'Internal record - no file content asserted'),
    'Linked exact source records: '+e.relatedSources.length);
  }
  const content=createSnapProofPdf(lines);
  if(content.length>2*1024*1024)throw new ConstructionCloseoutError('NOT_READY','This reviewed index exceeds the supported PDF size. Use the existing attested JSON manifest.');
  return {content,pdfDigest:createHash('sha256').update(content).digest('hex'),digest,receiptId,serial:selected.serial};
 });
}

// Real native open turnover requirements, not completed evidence or customer acceptance.
const turnoverSetupType='construction_turnover_requirement_setup_v1';
type TurnoverRequirement={title:string;due:string;note:string};
type TurnoverSetup={requestId:string;expectedProjectVersion:number;expectedSha256:string;requirements:TurnoverRequirement[]};
const nativeTurnover=(s:Scope)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:closeout'),isNull(items.deletedAt),sql`${items.data}->>'projectId'=${s.projectId}`);
const turnoverSetupScope=(s:Scope)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,turnoverSetupType),isNull(items.deletedAt),sql`${items.data}->>'projectId'=${s.projectId}`);
const setupHash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v),'utf8').digest('hex');
const canonicalTitle=(v:string)=>v.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');
async function turnoverSetupSource(tx:Tx,s:Scope){
 const [job]=await tx.select().from(items).where(and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:project'),eq(items.id,s.projectId),isNull(items.deletedAt))).limit(1);
 if(!job)throw missing();
 if(!['active','on_hold'].includes(job.status))throw new ConstructionCloseoutError('NOT_READY','This job is not available for internal turnover planning.');
 const rows=await tx.select().from(items).where(nativeTurnover(s)).orderBy(items.id).limit(201);
 if(rows.length>200)throw new ConstructionCloseoutError('NOT_READY','The turnover requirement list is too large for a reviewed group.');
 const current=rows.map(r=>({id:r.id,title:r.title,version:r.version,status:r.status,due:r.data.due,note:r.data.note}));
 return {projectId:job.id,projectTitle:job.title,projectVersion:job.version,targetDate:job.data.targetDate,current,sha256:setupHash({projectId:job.id,version:job.version,current})};
}
export async function reviewTurnoverSetup(s:Scope){return db.transaction(async tx=>{await lock(tx,s);return turnoverSetupSource(tx,s);});}
function setupReceipt(r:Snapshot,s:Scope){
 const payload=r.data.payload;
 if(r.createdByUserId!==s.actorId||typeof payload!=='string'||createHash('sha256').update(payload,'utf8').digest('hex')!==r.data.sha256)throw new ConstructionCloseoutError('BAD_PACKET','The original turnover setup could not be verified.');
 let facts;try{facts=JSON.parse(payload);}catch{throw new ConstructionCloseoutError('BAD_PACKET','The original turnover setup could not be verified.');}
 if(!facts||facts.projectId!==s.projectId||facts.requestId!==r.data.requestId||facts.actorId!==s.actorId||!Array.isArray(facts.requirements)||facts.requirements.length<1||facts.requirements.length>12)throw new ConstructionCloseoutError('BAD_PACKET','The original turnover setup could not be verified.');
 return {id:r.id,recordedAt:r.createdAt.toISOString(),...facts};
}
export async function applyTurnoverSetup(s:Scope,c:TurnoverSetup){return db.transaction(async tx=>{await lock(tx,s);return applyTurnoverSetupLocked(tx,s,c);});}
async function applyTurnoverSetupLocked(tx:Tx,s:Scope,c:TurnoverSetup,groupBinding?:string){
 const commandSha256=groupBinding?setupHash({command:c,groupBinding}):setupHash(c);
 await readOwnedProject(tx,s);
 const prior=await tx.select().from(items).where(and(turnoverSetupScope(s),sql`${items.data}->>'requestId'=${c.requestId}`)).limit(2);
 if(prior.length){
  if(prior.length!==1||prior[0].createdByUserId!==s.actorId||prior[0].data.commandSha256!==commandSha256)throw new ConstructionCloseoutError('VERSION_CONFLICT','The original request was already used. Review current turnover requirements.');
  return {receipt:setupReceipt(prior[0],s),replayed:true};
 }
 const view=await turnoverSetupSource(tx,s);
 if(view.projectVersion!==c.expectedProjectVersion||view.sha256!==c.expectedSha256)throw new ConstructionCloseoutError('VERSION_CONFLICT','The exact job or native turnover checklist changed. Review again.');
 const names=c.requirements.map(r=>canonicalTitle(r.title));
 if(c.requirements.length<1||c.requirements.length>12||new Set(names).size!==names.length||view.current.length+c.requirements.length>200||
  view.current.some(r=>names.includes(canonicalTitle(r.title))))throw new ConstructionCloseoutError('NOT_READY','Select distinct missing contract requirements, not an already recorded item.');
 const created=[];
 for(const r of c.requirements){
  const [row]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:'industry_v1:closeout',status:'open',title:r.title,createdByUserId:s.actorId,
   data:{projectId:s.projectId,due:r.due,signedBy:'',note:r.note}}).returning();
  await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:row.itemType,entityId:row.id,action:'permit-warranty_industry_created',metadata:{moduleSlug:slug,status:'open'}});
  created.push({id:row.id,title:r.title,due:r.due,note:r.note,status:'open',version:row.version});
 }
 const facts={projectId:s.projectId,projectVersion:view.projectVersion,actorId:s.actorId,requestId:c.requestId,sourceSha256:c.expectedSha256,requirements:created};
 const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:turnoverSetupType,status:'recorded',title:'Native open turnover requirements created',createdByUserId:s.actorId,
  data:{projectId:s.projectId,requestId:c.requestId,commandSha256,payload:JSON.stringify(facts),sha256:setupHash(facts)}}).returning();
 return {receipt:setupReceipt(saved,s),replayed:false};
}

// A let-through batch only creates explicitly requested native OPEN requirements.
type TurnoverBatch={projectId:string;command:TurnoverSetup}[];
export async function listTurnoverSetupWork(s:Omit<Scope,'projectId'>){return db.transaction(async tx=>{
 const root={...s,projectId:''};await lock(tx,root);
 const candidates=await tx.select({id:items.id}).from(items).where(and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:project'),isNull(items.deletedAt),sql`${items.status} IN ('active','on_hold')`)).orderBy(items.title,items.id).limit(101);
 const work=[];let withheld=0;for(const row of candidates.slice(0,100)){
  try{const view=await turnoverSetupSource(tx,{...s,projectId:row.id});if(view.current.length>=200){withheld++;continue;}work.push({...view,current:view.current.map(({note:_,...r})=>r)});}
  catch(e){if(!(e instanceof ConstructionCloseoutError))throw e;withheld++;}
 }
 return {work,withheld,truncated:candidates.length>100};
});}
export async function applyTurnoverSetupWork(s:Omit<Scope,'projectId'>,selections:TurnoverBatch){return db.transaction(async tx=>{
 const root={...s,projectId:''};await lock(tx,root);
 if(selections.length<2||selections.length>10||new Set(selections.map(x=>x.projectId)).size!==selections.length||new Set(selections.map(x=>x.command.requestId)).size!==selections.length||selections.reduce((n,x)=>n+x.command.requirements.length,0)>36)throw new ConstructionCloseoutError('NOT_READY','Choose two to ten distinct jobs with at most 36 actual new requirements.');
 const results=[];let replayed=true,created=false,recovered=false;const groupBinding=setupHash(selections);
 for(const {projectId,command} of selections){const result=await applyTurnoverSetupLocked(tx,{...s,projectId},command,groupBinding);results.push({projectId,requestId:command.requestId,receipt:result.receipt});replayed=replayed&&result.replayed;created=created||!result.replayed;recovered=recovered||result.replayed;}
 if(created&&recovered)throw new ConstructionCloseoutError('VERSION_CONFLICT','Original group receipt set incomplete; no new requirements recorded.');
 return {results,replayed};
});}

// Revised internal due dates preserve every existing requirement and source note.
const turnoverDueType='construction_turnover_due_revision_v1';
type TurnoverDueCommand={requestId:string;expectedProjectVersion:number;expectedSha256:string;reason:string;changes:{id:string;expectedVersion:number;due:string}[]};
export async function applyTurnoverDueRevision(s:Scope,c:TurnoverDueCommand){return db.transaction(async tx=>{
 await lock(tx,s);await readOwnedProject(tx,s);
 const prior=await tx.select().from(items).where(and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,turnoverDueType),isNull(items.deletedAt),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'requestId'=${c.requestId}`)).limit(2);
 const commandSha=setupHash(c);
 function receipt(row:Snapshot){const payload=row.data.payload;
  if(row.createdByUserId!==s.actorId||typeof payload!=='string'||createHash('sha256').update(payload,'utf8').digest('hex')!==row.data.sha256)throw new ConstructionCloseoutError('BAD_PACKET','The original due-date revision could not be verified.');
  let facts;try{facts=JSON.parse(payload);}catch{throw new ConstructionCloseoutError('BAD_PACKET','The original due-date revision could not be verified.');}
  if(facts?.projectId!==s.projectId||facts.actorId!==s.actorId||facts.requestId!==c.requestId||facts.sourceSha256!==c.expectedSha256||facts.reason!==c.reason||!Array.isArray(facts.changes)||facts.changes.length!==c.changes.length)throw new ConstructionCloseoutError('BAD_PACKET','The original due-date revision could not be verified.');
  return {id:row.id,...facts};
 }
 if(prior.length){if(prior.length!==1||prior[0].createdByUserId!==s.actorId||prior[0].data.commandSha256!==commandSha)throw new ConstructionCloseoutError('VERSION_CONFLICT','This revision request was already used.');return {receipt:receipt(prior[0]),replayed:true};}
 const source=await turnoverSetupSource(tx,s);
 if(source.projectVersion!==c.expectedProjectVersion||source.sha256!==c.expectedSha256||new Set(c.changes.map(r=>r.id)).size!==c.changes.length)throw new ConstructionCloseoutError('VERSION_CONFLICT','The exact job or checklist changed. Review again.');
 const selected=c.changes.map(change=>({change,current:source.current.find(r=>r.id===change.id)}));
 if(selected.some(({change,current})=>!current||current.status!=='open'||current.version!==change.expectedVersion||current.due===change.due))throw new ConstructionCloseoutError('NOT_READY','Only distinct current open requirements with an actual changed date may be revised.');
 const changes=[];
 for(const {change,current} of selected){
  const [saved]=await tx.update(items).set({data:sql`jsonb_set(${items.data},'{due}',to_jsonb(${change.due}::text),false)`,version:sql`${items.version}+1`,updatedAt:new Date()}).where(and(nativeTurnover(s),eq(items.id,change.id),eq(items.version,change.expectedVersion),eq(items.status,'open'))).returning();
  if(!saved||saved.data.due!==change.due)throw new ConstructionCloseoutError('VERSION_CONFLICT','The exact open requirement changed.');
  await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:saved.itemType,entityId:saved.id,action:'permit-warranty_industry_updated',metadata:{moduleSlug:slug,status:'open',previousDue:current!.due,newDue:change.due}});
  changes.push({id:saved.id,title:saved.title,previousVersion:change.expectedVersion,version:saved.version,previousDue:current!.due,due:change.due,status:'open'});
 }
 const facts={projectId:s.projectId,actorId:s.actorId,requestId:c.requestId,sourceSha256:source.sha256,reason:c.reason,changes};
 const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:turnoverDueType,status:'recorded',title:'Reviewed internal turnover due-date revision',createdByUserId:s.actorId,data:{projectId:s.projectId,requestId:c.requestId,commandSha256:commandSha,payload:JSON.stringify(facts),sha256:setupHash(facts)}}).returning();
 return {receipt:receipt(saved),replayed:false};
});}

// Actual received internal turnover sign-off intake. The software does not
// sign for anyone, attest authority, or create a legal signature/acceptance.
const signoffIntakeType='construction_turnover_signoff_intake_v1';
const signoffId=z.string().uuid(),signoffVersion=z.number().int().positive();
const signoffDay=z.string().regex(/^20\d{2}-\d{2}-\d{2}$/).refine(v=>Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v);
const signoffBase=z.object({requestId:signoffId,expectedProjectVersion:signoffVersion,expectedItemVersion:signoffVersion,previousId:signoffId.nullable()});
export const turnoverSignoffCommand=z.discriminatedUnion('action',[
 signoffBase.extend({action:z.literal('offer'),signer:z.string().trim().min(2).max(120),receivedOn:signoffDay,reference:z.string().trim().min(3).max(160),confirmedActualInternalSignoff:z.literal(true)}).strict(),
 signoffBase.extend({action:z.literal('review'),offerId:signoffId,offerSha256:z.string().regex(/^[a-f0-9]{64}$/),decision:z.enum(['record','return']),note:z.string().trim().min(3).max(400),confirmedActualInternalSignoff:z.literal(true)}).strict(),
 signoffBase.extend({action:z.literal('withdraw'),offerId:signoffId,offerSha256:z.string().regex(/^[a-f0-9]{64}$/),note:z.string().trim().min(3).max(400)}).strict(),
]);
type SignoffCommand=z.infer<typeof turnoverSignoffCommand>;
async function exactSignoffManager(tx:Tx,s:Scope){
 const q=await tx.execute<{role:string}>(sql`SELECT roster.role FROM tenant_users roster JOIN users u ON u.id=roster.user_id WHERE roster.tenant_id=${s.tenantId} AND roster.user_id=${s.actorId} AND roster.role IN ('owner','admin','member') AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user' FOR SHARE OF roster,u`);
 if(q.rows.length!==1)throw missing();await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a JOIN modules m ON m.id=a.module_id WHERE a.tenant_id=${s.tenantId} AND a.user_id=${s.actorId} AND m.slug=${slug} FOR SHARE OF a`);
 const a=await resolveTenantModuleAccess(s.actorId,s.tenantId,slug,{requireTenantGrants:true});if(!a.hasAccess||a.viaPlatformRole||!(a.accessLevel==='manager'||a.accessLevel==='user'&&['owner','admin'].includes(q.rows[0].role)))throw missing();
}
const signoffRows=(s:Scope,id:string)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,signoffIntakeType),isNull(items.deletedAt),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'itemId'=${id}`);
const signoffBad=()=>new ConstructionCloseoutError('BAD_PACKET','The received sign-off intake history could not be verified.');
function signoffEntry(r:Snapshot,s:Scope,id:string){
 const payload=r.data.payload;if(typeof payload!=='string'||createHash('sha256').update(payload).digest('hex')!==r.data.sha256||r.version!==1)throw signoffBad();let p;try{p=JSON.parse(payload);}catch{throw signoffBad();}
 const c=turnoverSignoffCommand.safeParse(p?.command);if(!c.success||p.projectId!==s.projectId||p.itemId!==id||p.actorId!==r.createdByUserId||r.status!==c.data.action||r.data.requestId!==c.data.requestId||typeof p.sourceSha256!=='string'||!/^[a-f0-9]{64}$/.test(p.sourceSha256)||typeof p.nextNote!=='string'||p.nextNote.length>550)throw signoffBad();
 return {id:r.id,sha256:String(r.data.sha256),actorId:String(p.actorId),command:c.data,sourceSha256:String(p.sourceSha256),nextNote:String(p.nextNote),nativeVersion:typeof p.nativeVersion==='number'?p.nativeVersion:null,recordedAt:r.createdAt.toISOString()};
}
async function signoffContext(tx:Tx,s:Scope,id:string){
 await exactSignoffManager(tx,s);const [job]=await tx.select().from(items).where(and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:project'),eq(items.id,s.projectId),isNull(items.deletedAt))).limit(1);
 const [item]=await tx.select().from(items).where(and(nativeTurnover(s),eq(items.id,id))).limit(1);if(!job||!item)throw missing();
 const rows=await tx.select().from(items).where(signoffRows(s,id)).limit(41);if(rows.length>40)throw signoffBad();
 const all=rows.map(r=>signoffEntry(r,s,id)),entries:typeof all=[];let previous:string|null=null;
 while(true){const next=all.filter(r=>r.command.previousId===previous);if(!next.length)break;if(next.length!==1||entries.includes(next[0]))throw signoffBad();entries.push(next[0]);previous=next[0].id;}
 if(entries.length!==all.length||new Set(entries.map(e=>e.command.requestId)).size!==entries.length)throw signoffBad();let accepted=false;
 for(const [i,e] of entries.entries()){const prior=entries[i-1],c=e.command;if(accepted)throw signoffBad();
  if(c.action==='offer'){if(prior&&prior.command.action==='offer'||e.nativeVersion!==null)throw signoffBad();}
  else {if(!prior||prior.command.action!=='offer'||c.offerId!==prior.id||c.offerSha256!==prior.sha256||e.sourceSha256!==prior.sourceSha256||e.nextNote!==prior.nextNote||(c.action==='review'?e.actorId===prior.actorId:e.actorId!==prior.actorId))throw signoffBad();
   if(c.action==='review'&&c.decision==='record'){if(e.nativeVersion!==c.expectedItemVersion+1)throw signoffBad();accepted=true;}else if(e.nativeVersion!==null)throw signoffBad();}
 }
 const tail=entries.at(-1),offer=tail?.command.action==='offer'?tail:null,sourceSha256=setupHash({projectId:job.id,projectVersion:job.version,itemId:item.id,itemVersion:item.version,title:item.title,status:item.status,data:item.data});
 const open=item.status==='open'&&['active','on_hold'].includes(job.status),current=!!offer&&offer.sourceSha256===sourceSha256&&offer.command.expectedItemVersion===item.version&&offer.command.expectedProjectVersion===job.version;
 return {job,item,entries,tail,offer,sourceSha256,canOffer:open&&!offer&&!accepted,canReview:open&&current&&offer!.actorId!==s.actorId,canWithdraw:!!offer&&offer.actorId===s.actorId};
}
function signoffView(s:Scope,b:Awaited<ReturnType<typeof signoffContext>>){return {projectId:s.projectId,itemId:b.item.id,title:b.item.title,status:b.item.status,projectVersion:b.job.version,itemVersion:b.item.version,due:b.item.data.due,signedBy:b.item.data.signedBy,note:b.item.data.note,canOffer:b.canOffer,canReview:b.canReview,canWithdraw:b.canWithdraw,entries:b.entries.map(e=>({id:e.id,sha256:e.sha256,recordedByMe:e.actorId===s.actorId,requestId:e.actorId===s.actorId?e.command.requestId:null,action:e.command.action,previousId:e.command.previousId,expectedProjectVersion:e.command.expectedProjectVersion,expectedItemVersion:e.command.expectedItemVersion,...(e.command.action==='offer'?{signer:e.command.signer,receivedOn:e.command.receivedOn,reference:e.command.reference}:{offerId:e.command.offerId,offerSha256:e.command.offerSha256,note:e.command.note,...(e.command.action==='review'?{decision:e.command.decision}:{})}),nativeVersion:e.nativeVersion,recordedAt:e.recordedAt}))};}
export async function readTurnoverSignoffIntake(s:Scope,id:string){return db.transaction(async tx=>{await lock(tx,s);return signoffView(s,await signoffContext(tx,s,id));});}
export async function applyTurnoverSignoffIntake(s:Scope,id:string,c:SignoffCommand){return db.transaction(async tx=>{
 await lock(tx,s);const b=await signoffContext(tx,s,id),prior=b.entries.find(e=>e.command.requestId===c.requestId);if(prior){if(prior.actorId!==s.actorId||setupHash(prior.command)!==setupHash(c))throw signoffBad();return signoffView(s,b);}
 if(c.expectedProjectVersion!==b.job.version||c.expectedItemVersion!==b.item.version||c.previousId!==(b.tail?.id??null)||b.entries.length>=40||!(c.action==='offer'?b.canOffer:c.action==='review'?b.canReview:b.canWithdraw))throw new ConstructionCloseoutError('VERSION_CONFLICT','The exact turnover item or sign-off intake changed. Reload before proceeding.');
 let sourceSha256=b.sourceSha256,nextNote='',nativeVersion:number|null=null;
 if(c.action==='offer'){
  if(c.receivedOn>new Date().toISOString().slice(0,10))throw new ConstructionCloseoutError('NOT_READY','Enter the actual received date, not a future date.');
  nextNote=[String(b.item.data.note??''),'Received internal sign-off '+c.receivedOn+' · Ref '+c.reference].filter(Boolean).join('\n');if(nextNote.length>550)throw new ConstructionCloseoutError('NOT_READY','The original requirement and this receipt reference exceed the native note limit. Preserve the original note and use the existing review route.');
 }else{
  const offer=b.offer!;if(c.offerId!==offer.id||c.offerSha256!==offer.sha256)throw signoffBad();sourceSha256=offer.sourceSha256;nextNote=offer.nextNote;
  if(c.action==='review'&&c.decision==='record'){
   if(offer.command.action!=='offer')throw signoffBad();const data=constructionContract.closeout.parse({...b.item.data,signedBy:offer.command.signer,note:nextNote});constructionContract.closeout.validateState({status:'signed',data},{status:b.item.status,data:b.item.data});
   const [saved]=await tx.update(items).set({status:'signed',data,version:b.item.version+1,updatedAt:new Date()}).where(and(nativeTurnover(s),eq(items.id,id),eq(items.status,'open'),eq(items.version,b.item.version))).returning();if(!saved)throw new ConstructionCloseoutError('VERSION_CONFLICT','The exact native turnover item changed.');nativeVersion=saved.version;
   await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:saved.itemType,entityId:id,action:'permit-warranty_industry_updated',metadata:{moduleSlug:slug,status:'signed'}});
  }
 }
 const payload={projectId:s.projectId,itemId:id,actorId:s.actorId,command:c,sourceSha256,nextNote,nativeVersion};const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:signoffIntakeType,title:'Received internal turnover sign-off intake',status:c.action,createdByUserId:s.actorId,data:{projectId:s.projectId,itemId:id,requestId:c.requestId,payload:JSON.stringify(payload),sha256:setupHash(payload)}}).returning({id:items.id});
 await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:signoffIntakeType,entityId:saved.id,action:'permit_turnover_signoff_'+c.action,metadata:{projectId:s.projectId,itemId:id}});
 return signoffView(s,await signoffContext(tx,s,id));
});}
