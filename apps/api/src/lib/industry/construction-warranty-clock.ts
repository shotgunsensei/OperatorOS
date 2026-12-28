import {createHash} from 'node:crypto';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {constructionContract} from './construction.js';
import {acceptedCloseoutHandoffInTransaction,ConstructionCloseoutError} from './construction-closeout-store.js';
import {constructionEquipmentWarrantyEditionType,verifiesConstructionEquipmentEdition} from './construction-equipment-register-integrity.js';
const slug='permit-warranty',type='construction_warranty_clock_activation_v1';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Scope={tenantId:string;projectId:string;actorId:string};
type Row=typeof items.$inferSelect;
export type ClockChoice={termId:string;expectedTermVersion:number;targetKind:'trade'|'asset';assetEditionId:string|null;packetId:string;packetDigest:string;eventId:string;note:string};
export class WarrantyClockError extends Error{constructor(readonly status:404|409,message:string){super(message);}}
const missing=()=>new WarrantyClockError(404,'Project, written term or handoff source not found.');
const blocked=(s:string)=>new WarrantyClockError(409,s);
const base=(s:Scope)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt));
const projectRows=(s:Scope,kind:string)=>and(base(s),eq(items.itemType,kind),sql`${items.data}->>'projectId'=${s.projectId}`);
const lock=(tx:Tx,s:Scope)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v),'utf8').digest('hex');
const day=(s:unknown):s is string=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
async function project(tx:Tx,s:Scope){const [row]=await tx.select({id:items.id}).from(items).where(and(base(s),eq(items.id,s.projectId),eq(items.itemType,'industry_v1:project'))).limit(1);if(!row)throw missing();}
function termView(r:Row){const data=constructionContract.warranty_term.parse(r.data);constructionContract.warranty_term.validateState({status:r.status,data});return {id:r.id,version:r.version,title:r.title,provider:data.provider,reference:data.reference,terms:data.terms,startsOn:data.starts,endsOn:data.expires};}
function assetView(r:Row){if(!verifiesConstructionEquipmentEdition(r.data,r.createdByUserId))throw blocked('An equipment edition could not be verified.');return {id:r.id,edition:Number(r.data.edition),assetTag:String(r.data.assetTag),equipment:String(r.data.equipment),reference:String(r.data.warrantyReference),startsOn:String(r.data.startsOn),endsOn:String(r.data.endsOn),sourceId:String(r.data.sourceId),sourceSha256:String(r.data.sourceSha256),editionSha256:String(r.data.editionSha256)};}
async function assets(tx:Tx,s:Scope){const rows=await tx.select().from(items).where(projectRows(s,constructionEquipmentWarrantyEditionType)).limit(201);if(rows.length>200)throw blocked('Equipment register capacity exceeded.');const latest=new Map<string,ReturnType<typeof assetView>>();for(const row of rows){const a=assetView(row);const prior=latest.get(a.assetTag);if(!prior||a.edition>prior.edition)latest.set(a.assetTag,a);}return [...latest.values()];}
async function terms(tx:Tx,s:Scope){const rows=await tx.select().from(items).where(and(projectRows(s,'industry_v1:warranty_term'),eq(items.status,'recorded'))).orderBy(items.createdAt,items.id).limit(201);if(rows.length>200)throw blocked('Written term register capacity exceeded.');return rows.map(termView);}
const activationScope=(s:Scope)=>projectRows(s,type);
function receipt(r:Row){let review;try{review=JSON.parse(String(r.data.review));}catch{throw blocked('Stored clock activation could not be verified.');}if(!review||review.projectId!==r.data.projectId||review.target?.key!==r.data.targetKey||hash(review)!==r.data.receiptSha256)throw blocked('Stored clock activation could not be verified.');return {id:r.id,requestId:String(r.data.requestId),recordedAt:r.createdAt.toISOString(),receiptSha256:String(r.data.receiptSha256),review};}
async function activations(tx:Tx,s:Scope){const rows=await tx.select().from(items).where(activationScope(s)).orderBy(sql`${items.createdAt} DESC`,items.id).limit(201);if(rows.length>200)throw blocked('Warranty activation history capacity exceeded.');return rows;}
async function verifiedSource(tx:Tx,s:Scope,id:string,digest:string){
  let source;try{source=await acceptedCloseoutHandoffInTransaction(tx,s,id,digest);}catch(e){if(e instanceof ConstructionCloseoutError){if(e.code==='PROJECT_NOT_FOUND')throw missing();throw blocked(e.message);}throw e;}
  const {packet,receipt:handoff}=source;
  const events=[{id:handoff.id,kind:'handoff' as const,title:'Independent internal turnover review',date:handoff.reviewedAt.slice(0,10),version:handoff.version,reference:handoff.digest}];
  const manifest=JSON.parse(packet.manifest) as {entries:{kind:string;id:string;title:string;reference?:string;source:{id:string;version:number;state:string};entrySha256:string}[]};
  const installs=[];
  for(const entry of manifest.entries.filter(e=>e.kind==='crew_proof'&&e.source?.state==='complete'&&!!e.reference)){
    const [row]=await tx.select().from(items).where(and(projectRows(s,'industry_v1:crew_milestone'),eq(items.id,entry.source.id),eq(items.version,entry.source.version),eq(items.status,'complete'))).limit(1);
    if(!row||row.data.proofRef!==entry.reference||!day(row.data.completed))throw blocked('A documented completed installation source could not be verified.');
    installs.push({id:entry.id,kind:'installation' as const,title:entry.title,date:row.data.completed,version:entry.source.version,reference:entry.reference!,entrySha256:entry.entrySha256,trade:String(row.data.crew),workArea:String(row.data.workArea)});
  }
  return {packet:{id:packet.id,digest:packet.digest,serial:packet.serial,attestedAt:packet.attestedAt},handoff,events:[...events,...installs]};
}
export async function listWarrantyClock(s:Scope){return db.transaction(async tx=>{
 await lock(tx,s);await project(tx,s);const [latest]=await tx.select().from(items).where(and(projectRows(s,'construction_closeout_manifest_v1'),eq(items.status,'attested'))).orderBy(sql`(${items.data}->>'serial')::bigint DESC`).limit(1);
 let source:null|Awaited<ReturnType<typeof verifiedSource>>=null,sourceStatus='No current independently reviewed turnover is available.';
 if(latest){try{source=await verifiedSource(tx,s,latest.id,String(latest.data.digest));sourceStatus='Current independent internal handoff verified.';}catch(e){if(!(e instanceof WarrantyClockError))throw e;sourceStatus=e.message;}}
 return {terms:await terms(tx,s),assets:await assets(tx,s),source,sourceStatus,activations:(await activations(tx,s)).map(receipt)};
});}
async function reviewClock(tx:Tx,s:Scope,c:ClockChoice){
 await project(tx,s);const written=(await terms(tx,s)).find(t=>t.id===c.termId);
 if(!written)throw missing();if(written.version!==c.expectedTermVersion)throw blocked('The written term changed. Review its current version.');
 const source=await verifiedSource(tx,s,c.packetId,c.packetDigest),event=source.events.find(e=>e.id===c.eventId);
 if(!event||!day(event.date))throw blocked('Choose an exact documented handoff or completed installation event.');
 if(written.startsOn!==event.date)throw blocked('The written start date does not match the selected recorded event. Enter the actual written term separately; do not invent a start date.');
 if(!day(written.endsOn)||written.endsOn<written.startsOn)throw blocked('The written expiry is invalid.');
 let asset:null|ReturnType<typeof assetView>=null;
 if(c.targetKind==='asset'){
   asset=(await assets(tx,s)).find(a=>a.id===c.assetEditionId)??null;
   if(!asset||asset.sourceId!==source.packet.id||asset.sourceSha256!==source.packet.digest||asset.startsOn!==written.startsOn||asset.endsOn!==written.endsOn||asset.reference!==written.reference)throw blocked('Select the exact current asset edition tied to this handoff and matching the written reference and dates.');
 }else if(c.assetEditionId!==null)throw blocked('A trade clock cannot include an asset edition.');
 const target={kind:c.targetKind,key:c.targetKind==='asset'?'asset:'+asset!.assetTag:'trade:'+written.title.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' '),label:c.targetKind==='asset'?asset!.assetTag+' · '+asset!.equipment:written.title,asset};
 const prior=(await activations(tx,s)).find(r=>r.data.targetKey===target.key);
 const previous=prior?receipt(prior):null;
 if(previous&&previous.review.term.id===written.id&&previous.review.term.version===written.version&&previous.review.source.packet.id===source.packet.id&&previous.review.event.id===event.id&&previous.review.target.asset?.id===asset?.id)throw blocked('This exact clock is already activated. Choose a corrected written term or handoff source for a successor.');
 const review={projectId:s.projectId,target,term:written,source:{packet:source.packet,handoff:source.handoff},event,startsOn:written.startsOn,endsOn:written.endsOn,previousId:previous?.id??null,previousSha256:previous?.receiptSha256??null,note:c.note,
   statement:'Internal recorded warranty clock only. No coverage decision, external acceptance, legal signature, notification or claim approval.'};
 return {...review,sha256:hash(review)};
}
export async function previewWarrantyClock(s:Scope,c:ClockChoice){return db.transaction(async tx=>{await lock(tx,s);return {review:await reviewClock(tx,s,c)};});}
export async function activateWarrantyClock(s:Scope,c:ClockChoice,requestId:string,expectedSha256:string){return db.transaction(async tx=>{
 await lock(tx,s);return activateWarrantyClockLocked(tx,s,c,requestId,expectedSha256);
});}
async function activateWarrantyClockLocked(tx:Tx,s:Scope,c:ClockChoice,requestId:string,expectedSha256:string,batchBinding?:string){
 await project(tx,s);const commandHash=hash({c,expectedSha256,...(batchBinding?{batchBinding}:{})});const history=await activations(tx,s),prior=history.find(r=>r.data.requestId===requestId);
 if(prior){if(prior.createdByUserId!==s.actorId||prior.data.commandHash!==commandHash)throw blocked('That activation request was already used.');return {receipt:receipt(prior),replayed:true};}
 if(history.length>=200)throw blocked('Warranty activation history capacity exceeded.');
 const review=await reviewClock(tx,s,c);if(review.sha256!==expectedSha256)throw blocked('The written term, asset or accepted handoff changed. Review the exact clock again.');
 const receiptSha256=hash(review);const [record]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:type,title:'Reviewed warranty clock activation',status:'recorded',createdByUserId:s.actorId,data:{projectId:s.projectId,targetKey:review.target.key,requestId,commandHash,review:JSON.stringify(review),receiptSha256}}).returning();
 await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:type,entityId:record.id,action:'permit_warranty_clock_activated',metadata:{projectId:s.projectId,targetKind:review.target.kind,termId:review.term.id,sourceId:review.source.packet.id,startsOn:review.startsOn,endsOn:review.endsOn}});return {receipt:receipt(record),replayed:false};
}
type ClockBatchCommand={choice:ClockChoice;requestId:string;expectedSha256:string};
export async function activateWarrantyClockBatch(s:Scope,commands:ClockBatchCommand[]){
 if(new Set(commands.map(c=>c.requestId)).size!==commands.length)throw blocked('Select distinct exact activation requests.');
 return db.transaction(async tx=>{
  await lock(tx,s);
  const batchBinding=hash([s.tenantId,s.projectId,s.actorId,commands]),results=[];
  for(const c of commands)results.push(await activateWarrantyClockLocked(tx,s,c.choice,c.requestId,c.expectedSha256,batchBinding));
  if(new Set(results.map(x=>x.receipt.review.target.key)).size!==results.length)throw blocked('Choose a distinct trade or asset target for every clock.');
  if(results.some(x=>x.replayed)&&results.some(x=>!x.replayed))throw blocked('Recover the exact original group separately from new clock activations.');
  return {receipts:results.map(x=>x.receipt),replayed:results.every(x=>x.replayed)};
 });
}

// Actual reported callback intake from a current written clock, not a coverage ruling.
const callbackLinkType='construction_warranty_clock_callback_v1';
export type ClockCallbackInput={activationId:string;activationSha256:string;title:string;reported:string;due:string;contact:string;note:string;reportReference:string};
const callbackScope=(s:Scope)=>projectRows(s,callbackLinkType);
async function callbackFacts(tx:Tx,s:Scope,c:ClockCallbackInput){
 await project(tx,s);
 const history=await activations(tx,s),selected=history.find(r=>r.id===c.activationId);
 if(!selected)throw missing();
 const basis=receipt(selected);
 if(basis.receiptSha256!==c.activationSha256||history.find(r=>r.data.targetKey===selected.data.targetKey)?.id!==selected.id)throw blocked('The selected clock is no longer the latest recorded activation.');
 const r=basis.review;
 const written=(await terms(tx,s)).find(t=>t.id===r.term.id);
 if(!written||hash(written)!==hash(r.term))throw blocked('The exact written clock term changed.');
 const source=await verifiedSource(tx,s,r.source.packet.id,r.source.packet.digest);
 const event=source.events.find(e=>e.id===r.event.id);
 if(!event||hash(event)!==hash(r.event)||hash(source.handoff)!==hash(r.source.handoff))throw blocked('The original handoff or installation changed.');
 if(r.target.kind==='asset'){
  const current=(await assets(tx,s)).find(a=>a.id===r.target.asset?.id);
  if(!current||hash(current)!==hash(r.target.asset))throw blocked('The selected equipment edition changed.');
 }
 if(!day(c.reported)||!day(c.due)||c.due<c.reported||c.reported>new Date().toISOString().slice(0,10))throw blocked('Enter the actual reported date and a follow-up date on or after it.');
 const reportKey=c.reportReference.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');
 const [prior]=await tx.select({id:items.id}).from(items).where(and(callbackScope(s),sql`${items.data}->>'reportKey'=${reportKey}`)).limit(1);
 if(prior)throw blocked('This report reference already has a linked native callback. Open the existing report instead.');
 const nativeData=constructionContract.warranty.parse({projectId:s.projectId,reported:c.reported,due:c.due,contact:c.contact,note:c.note,resolution:''});
 try{constructionContract.warranty.validateState({status:'reported',data:nativeData});}catch{throw blocked('The reported callback dates or fields are invalid.');}
 const dateFinding=c.reported<r.startsOn?'before_recorded_start':c.reported>r.endsOn?'after_recorded_end':'within_recorded_dates';
 const review={projectId:s.projectId,activationId:basis.id,activationSha256:basis.receiptSha256,targetLabel:r.target.label,termReference:r.term.reference,
  startsOn:r.startsOn,endsOn:r.endsOn,reported:c.reported,due:c.due,title:c.title,contact:c.contact,note:c.note,reportReference:c.reportReference,dateFinding,
  legalCoverageDetermined:false,dispatchRecorded:false};
 return {review:{...review,sha256:hash(review)},nativeData,reportKey};
}
export async function previewClockCallback(s:Scope,c:ClockCallbackInput){return db.transaction(async tx=>{await lock(tx,s);return {review:(await callbackFacts(tx,s,c)).review};});}
function callbackReceipt(row:Row){
 let snapshot;try{snapshot=JSON.parse(String(row.data.snapshot));}catch{throw blocked('The stored linked callback receipt could not be verified.');}
 if(snapshot.projectId!==row.data.projectId||snapshot.activationId!==row.data.activationId||hash(snapshot)!==row.data.snapshotSha256||typeof row.data.claimId!=='string')throw blocked('The stored linked callback receipt could not be verified.');
 return {id:row.id,requestId:String(row.data.requestId),claimId:row.data.claimId,recordedAt:row.createdAt.toISOString(),snapshot};
}
export async function createClockCallback(s:Scope,c:ClockCallbackInput,requestId:string,expectedSha256:string){return db.transaction(async tx=>{
 await lock(tx,s);await project(tx,s);
 const commandHash=hash({c,expectedSha256});
 const [prior]=await tx.select().from(items).where(and(callbackScope(s),sql`${items.data}->>'requestId'=${requestId}`)).limit(1);
 if(prior){if(prior.createdByUserId!==s.actorId||prior.data.commandHash!==commandHash)throw blocked('That callback request was already used.');return {receipt:callbackReceipt(prior),replayed:true};}
 const reviewed=await callbackFacts(tx,s,c);
 if(reviewed.review.sha256!==expectedSha256)throw blocked('The exact reported callback or current clock changed. Review again.');
 const [claim]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:'industry_v1:warranty',status:'reported',title:c.title,createdByUserId:s.actorId,data:reviewed.nativeData}).returning();
 await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:claim.itemType,entityId:claim.id,action:slug+'_industry_created',metadata:{moduleSlug:slug,status:'reported'}});
 // Native callback holds the report details. The historical link retains only
 // reference, originating clock and exact date findings, not contact/note.
 const {contact:_,note:__,...snapshot}=reviewed.review;
 const [link]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:callbackLinkType,status:'recorded',title:'Reported native callback linked to written clock',createdByUserId:s.actorId,
  data:{projectId:s.projectId,claimId:claim.id,activationId:c.activationId,requestId,commandHash,reportKey:reviewed.reportKey,snapshot:JSON.stringify(snapshot),snapshotSha256:hash(snapshot)}}).returning();
 return {receipt:callbackReceipt(link),replayed:false};
});}
export async function readClockCallback(s:Scope,requestId:string){return db.transaction(async tx=>{
 await project(tx,s);
 const [row]=await tx.select().from(items).where(and(callbackScope(s),sql`${items.data}->>'requestId'=${requestId}`)).limit(1);
 if(!row||row.createdByUserId!==s.actorId)throw missing();return {receipt:callbackReceipt(row)};
});}
