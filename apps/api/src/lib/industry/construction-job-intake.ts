import {createHash,randomUUID} from 'node:crypto';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {resolveTenantModuleAccess} from '../tenant-entitlements.js';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {constructionContract} from './construction.js';
import {z} from 'zod';

const slug='permit-warranty';
const leadType='construction_job_lead_v1';
const followupType='construction_lead_followup_v1';
const jobType='industry_v1:project';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Lead=typeof items.$inferSelect;
type Scope={tenantId:string;userId:string};
export type Intake={requestId:string;title:string;site:string;contact:string;targetDate:string;scopeNote:string};
export type Conversion={requestId:string;reviewToken:string;disposition:'new_job'|'link_existing';existingJobId?:string;reason:string};
type Match={id:string;title:string;site:string;contact:string;kind:'lead'|'job';status:string;version:number;sameSite:boolean;sameContact:boolean};
export class IntakeError extends Error{
  constructor(readonly status:404|409,message:string){super(message);}
}
const conflict=(message:string)=>new IntakeError(409,message);
const unknown=()=>new IntakeError(404,'Lead or job not found.');
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value),'utf8').digest('hex');
const scoped=(s:Scope)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt));
const privateLeads=(s:Scope)=>and(scoped(s),eq(items.itemType,leadType));
const locked=(tx:Tx,s:Scope)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
const str=(data:Lead['data'],key:string)=>String(data[key]??'');
function closureOf(row:Lead){
  const d=row.data,action=d.dispositionAction;
  if(!['superseded','not_proceeding'].includes(row.status))return null;
  if((action==='correct'?row.status!=='superseded':action!=='not_proceeding'||row.status!=='not_proceeding')||
    typeof d.dispositionRequestId!=='string'||typeof d.dispositionActor!=='string'||typeof d.dispositionAt!=='string'||
    typeof d.dispositionReason!=='string'||d.dispositionPreviousVersion!==row.version-1||
    (action==='correct'?typeof d.successorId!=='string':d.successorId!==null))throw conflict('Stored lead disposition evidence is not verified.');
  return {id:row.id,action,requestId:d.dispositionRequestId,reviewedBy:d.dispositionActor,
    recordedAt:d.dispositionAt,reason:d.dispositionReason,previousVersion:d.dispositionPreviousVersion,successorId:d.successorId};
}
function represent(row:Lead){
  const {site,contact,targetDate,scopeNote,jobId,receiptBy,receiptAt,disposition,reason}=row.data;
  return {id:row.id,title:row.title,status:row.status,version:row.version,site,contact,targetDate,scopeNote,
    followup:typeof row.data.followupEventId==='string'?{eventId:row.data.followupEventId,state:row.data.followupState,
      ownerId:row.data.followupOwnerId,due:row.data.followupDue,note:row.data.followupNote,recordedAt:row.data.followupRecordedAt}:null,
    closure:closureOf(row),receipt:typeof jobId==='string'?{id:row.id,jobId,reviewedBy:receiptBy,recordedAt:receiptAt,disposition,reason}:null};
}
async function findLead(tx:Tx,s:Scope,id:string) {
  const [lead]=await tx.select().from(items).where(and(privateLeads(s),eq(items.id,id))).limit(1);
  if(!lead)throw unknown();
  return lead;
}
async function matches(tx:Tx,s:Scope,lead:Lead) {
  const result=await matchFields(tx,s,str(lead.data,'site'),str(lead.data,'contact'),lead.id);
  if(result.rows.length>25)return {reviewToken:null,matches:[],matchLimitExceeded:true};
  return {reviewToken:digest({leadId:lead.id,version:lead.version,matches:result.rows}),matches:result.rows,matchLimitExceeded:false};
}
async function matchFields(tx:Tx,s:Scope,site:string,contact:string,exclude?:string){
  // Deliberately exact after case/whitespace normalization. Similar-looking addresses remain separate.
  return tx.execute<Match>(sql`
    WITH candidates AS (
      SELECT id,title,status,version,
        CASE WHEN item_type=${jobType} THEN 'job' ELSE 'lead' END AS kind,data->>'site' AS site,
        CASE WHEN item_type=${jobType} THEN data->>'owner' ELSE data->>'contact' END AS contact
      FROM module_workflow_items
      WHERE tenant_id=${s.tenantId} AND module_slug=${slug} AND deleted_at IS NULL ${exclude?sql`AND id<>${exclude}`:sql``}
        AND (item_type=${jobType} OR (item_type=${leadType} AND status='pending'))
    ), comparable AS (
      SELECT *,
        lower(btrim(regexp_replace(site, '[[:space:]]+', ' ', 'g')))=lower(btrim(regexp_replace(${site}, '[[:space:]]+', ' ', 'g'))) AS "sameSite",
        lower(btrim(regexp_replace(contact, '[[:space:]]+', ' ', 'g')))=lower(btrim(regexp_replace(${contact}, '[[:space:]]+', ' ', 'g'))) AS "sameContact"
      FROM candidates
    )
    SELECT * FROM comparable WHERE "sameSite" OR "sameContact" ORDER BY id LIMIT 26`);
}
export async function listIntake(s:Scope){
  const rows=await db.select().from(items).where(privateLeads(s)).orderBy(sql`(${items.status}='pending') DESC`,sql`CASE WHEN ${items.status}='pending' AND ${items.data}->>'followupState'='planned' THEN ${items.data}->>'followupDue' ELSE NULL END ASC NULLS LAST`,sql`${items.createdAt} DESC`,items.id).limit(101);
  return {leads:rows.slice(0,100).map(represent),hasMore:rows.length>100};
}
export async function createIntake(s:Scope,input:Intake){return db.transaction(async tx=>{await locked(tx,s);return createIntakeLocked(tx,s,input);});}
async function createIntakeLocked(tx:Tx,s:Scope,input:Intake,groupBinding?:string){
  const {requestId,title,...form}=input;
  const formDigest=groupBinding?digest({title,...form,groupBinding}):digest({title,...form});
    const [prior]=await tx.select().from(items).where(and(privateLeads(s),sql`${items.data}->>'intakeRequestId'=${requestId}`)).limit(1);
    if(prior){
      if(prior.data.intakeDigest!==formDigest||prior.createdByUserId!==s.userId)throw conflict('That intake request was already used.');
      return {lead:represent(prior),replayed:true};
    }
    const [created]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:leadType,title,status:'pending',
      createdByUserId:s.userId,data:{...form,intakeRequestId:requestId,intakeDigest:formDigest}}).returning();
    await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.userId,entityType:leadType,entityId:created.id,
      action:'permit_job_lead_received',metadata:{version:created.version}});
    return {lead:represent(created),replayed:false};
}
export async function reviewIntake(s:Scope,id:string){
  return db.transaction(async tx=>{
    await locked(tx,s);
    const lead=await findLead(tx,s,id);
    if(lead.status!=='pending')return {lead:represent(lead),reviewToken:null,matches:[]};
    return {lead:represent(lead),...await matches(tx,s,lead)};
  });
}
export async function convertIntake(s:Scope,id:string,c:Conversion){
 return db.transaction(async tx=>{await locked(tx,s);return convertIntakeLocked(tx,s,id,c);});
}
async function convertIntakeLocked(tx:Tx,s:Scope,id:string,c:Conversion,kickoffBinding?:string){
 const convertedDigest=kickoffBinding?digest({id,...c,kickoffBinding}):digest({id,...c});
    const lead=await findLead(tx,s,id);
    if(lead.status!=='pending'){
      if(lead.data.conversionRequestId===c.requestId&&lead.data.conversionDigest===convertedDigest&&lead.data.receiptBy===s.userId)
        return {lead:represent(lead),replayed:true};
      throw conflict('This lead already has a recorded disposition.');
    }
    const current=await matches(tx,s,lead);
    if(!current.reviewToken||current.reviewToken!==c.reviewToken)throw conflict('Potential matches changed. Review this lead again.');
    if(current.matches.length&&!c.reason)throw conflict('Record why the matches represent this job or a distinct job.');
    let jobId:string;
    if(c.disposition==='link_existing'){
      const existing=current.matches.find(m=>m.id===c.existingJobId&&m.kind==='job'&&m.sameSite);
      if(!existing)throw conflict('Only a reviewed job at this exact site can be linked.');
      jobId=existing.id;
    }else{
      if(c.existingJobId)throw conflict('A new job cannot also be linked to an existing job.');
      const [job]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:jobType,title:lead.title,status:'active',
        createdByUserId:s.userId,data:{site:str(lead.data,'site'),owner:str(lead.data,'contact'),targetDate:str(lead.data,'targetDate')}}).returning();
      jobId=job.id;
      await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.userId,entityType:jobType,entityId:jobId,
        action:'permit-warranty_industry_created',metadata:{moduleSlug:slug,status:'active'}});
    }
    const status=c.disposition==='link_existing'?'linked':'converted';
    const [saved]=await tx.update(items).set({status,version:lead.version+1,updatedAt:new Date(),
      data:{...lead.data,jobId,disposition:c.disposition,reason:c.reason,reviewToken:c.reviewToken,
        receiptBy:s.userId,receiptAt:new Date().toISOString(),conversionRequestId:c.requestId,conversionDigest:convertedDigest}})
      .where(and(privateLeads(s),eq(items.id,lead.id),eq(items.version,lead.version))).returning();
    if(!saved)throw conflict('The lead changed. Reopen its review.');
    await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.userId,entityType:leadType,entityId:saved.id,
      action:'permit_job_lead_'+status,metadata:{jobId,version:saved.version}});
    return {lead:represent(saved),replayed:false};
}

export type IntakeDisposition={requestId:string;expectedVersion:number;confirmed:true;reason:string}&
 ({action:'not_proceeding'}|{action:'correct';correction:Omit<Intake,'requestId'>});
const sourceForm=(lead:Lead)=>({title:lead.title,site:str(lead.data,'site'),contact:str(lead.data,'contact'),
 targetDate:str(lead.data,'targetDate'),scopeNote:str(lead.data,'scopeNote')});
async function verifyDispositionManager(tx:Tx,s:Scope){
 const q=await tx.execute<{role:string}>(sql`SELECT m.role FROM tenant_users m JOIN users u ON u.id=m.user_id
  WHERE m.tenant_id=${s.tenantId} AND m.user_id=${s.userId} AND m.role IN ('owner','admin','member')
  AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user' FOR SHARE OF m,u`);
 if(q.rows.length!==1)throw unknown();
 await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a JOIN modules m ON m.id=a.module_id
  WHERE a.tenant_id=${s.tenantId} AND a.user_id=${s.userId} AND m.slug=${slug} FOR SHARE OF a`);
 const d=await resolveTenantModuleAccess(s.userId,s.tenantId,slug);
 if(!d.hasAccess||d.viaPlatformRole||!(d.accessLevel==='manager'||d.accessLevel==='user'&&['owner','admin'].includes(q.rows[0].role)))throw unknown();
}
async function exactDisposition(tx:Tx,s:Scope,lead:Lead,requestId:string,expectedVersion:number){
 if(lead.status==='pending'&&lead.version===expectedVersion)return null;
 const c=closureOf(lead);
 if(!c||c.requestId!==requestId||c.reviewedBy!==s.userId||lead.version!==expectedVersion+1||c.previousVersion!==expectedVersion)
   throw conflict('The exact original lead disposition cannot be confirmed.');
 let successor=null;
 if(c.action==='correct'){
   const next=await findLead(tx,s,String(c.successorId));
   if(next.createdByUserId!==s.userId||next.data.correctedFromId!==lead.id||next.data.correctedFromVersion!==expectedVersion||
    next.data.sourceDispositionRequestId!==requestId||next.data.intakeDigest!==lead.data.correctionDigest||digest(sourceForm(next))!==lead.data.correctionDigest)
     throw conflict('The exact corrected lead cannot be verified.');
   successor=represent(next);
 }
 return {lead:represent(lead),closure:c,successor};
}
/** Review independent accepted leads together; connected duplicate groups stay in individual review. */
export async function reviewIntakeBatch(s:Scope,ids:string[]){
 if(ids.length<2||ids.length>10||new Set(ids).size!==ids.length)throw conflict('Choose two to ten distinct pending leads.');
 return db.transaction(async tx=>{
  await locked(tx,s);await verifyDispositionManager(tx,s);
  const reviews=[];
  for(const id of ids){
   const lead=await findLead(tx,s,id);if(lead.status!=='pending')throw conflict('A selected lead is no longer pending.');
   const review=await matches(tx,s,lead);
   if(!review.reviewToken||review.matches.some(m=>ids.includes(m.id)))throw conflict('Related or saturated duplicate candidates must be reviewed individually.');
   reviews.push({lead:represent(lead),...review});
  }
  return {reviews};
 });
}
export async function convertIntakeBatch(s:Scope,commands:{id:string;command:Conversion}[]){
 if(commands.length<2||commands.length>10||new Set(commands.map(r=>r.id)).size!==commands.length||
  new Set(commands.map(r=>r.command.requestId)).size!==commands.length)throw conflict('Choose two to ten distinct accepted leads.');
 return db.transaction(async tx=>{
  await locked(tx,s);await verifyDispositionManager(tx,s);
  const chosen=commands.map(r=>r.id),receipts=[];
  // Check every live source before writing; never convert a connected group by ordering its changes.
  for(const r of commands){
   const lead=await findLead(tx,s,r.id);
   if(lead.status==='pending'){
    const review=await matches(tx,s,lead);
    if(!review.reviewToken||review.reviewToken!==r.command.reviewToken||review.matches.some(m=>chosen.includes(m.id)))
      throw conflict('Selected lead or duplicate matches changed. Review independent leads again.');
   }
  }
  for(const r of commands){
   const result=await convertIntakeLocked(tx,s,r.id,r.command);
   receipts.push({id:r.id,requestId:r.command.requestId,...result});
  }
  if(receipts.some(r=>r.replayed)&&!receipts.every(r=>r.replayed))throw conflict('Recover the original selection separately; do not mix previously converted and new leads.');
  return {receipts,replayed:receipts.every(r=>r.replayed)};
 });
}
export async function readIntakeDisposition(s:Scope,id:string,requestId:string,expectedVersion:number){
 return db.transaction(async tx=>{await locked(tx,s);await verifyDispositionManager(tx,s);const lead=await findLead(tx,s,id);
  return {result:await exactDisposition(tx,s,lead,requestId,expectedVersion)};});
}
export async function disposeIntake(s:Scope,id:string,c:IntakeDisposition){
 const commandDigest=digest({id,...c});
 return db.transaction(async tx=>{
  await locked(tx,s);await verifyDispositionManager(tx,s);
  const lead=await findLead(tx,s,id);
  if(lead.status!=='pending'){
   if(lead.data.dispositionDigest!==commandDigest)throw conflict('This lead already has a recorded disposition.');
   const result=await exactDisposition(tx,s,lead,c.requestId,c.expectedVersion);
   if(!result)throw conflict('The exact disposition cannot be verified.');
   return {result,replayed:true};
  }
  if(lead.version!==c.expectedVersion)throw conflict('The original lead changed. Reopen the current lead.');
  const [used]=await tx.select({id:items.id}).from(items).where(and(privateLeads(s),sql`${items.data}->>'dispositionRequestId'=${c.requestId}`)).limit(1);
  if(used)throw conflict('This disposition command already belongs to another lead.');
  let successorId:string|null=null,correctionDigest:string|null=null;
  if(c.action==='correct'){
   if(digest(sourceForm(lead))===digest(c.correction))throw conflict('Enter a real correction before replacing the pending lead.');
   const {title,...form}=c.correction;
   correctionDigest=digest({title,...form});
   const [successor]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:leadType,
     title,status:'pending',createdByUserId:s.userId,data:{...form,intakeRequestId:randomUUID(),intakeDigest:correctionDigest,
     correctedFromId:lead.id,correctedFromVersion:lead.version,sourceDispositionRequestId:c.requestId}}).returning();
   successorId=successor.id;
   await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.userId,entityType:leadType,entityId:successor.id,
     action:'permit_job_lead_corrected_successor',metadata:{sourceLeadId:lead.id,version:successor.version}});
  }
  const status=c.action==='correct'?'superseded':'not_proceeding',recordedAt=new Date().toISOString();
  const [saved]=await tx.update(items).set({status,version:lead.version+1,updatedAt:new Date(),data:{...lead.data,
   dispositionAction:c.action,dispositionRequestId:c.requestId,dispositionDigest:commandDigest,dispositionReason:c.reason,
   dispositionActor:s.userId,dispositionAt:recordedAt,dispositionPreviousVersion:lead.version,successorId,correctionDigest}})
   .where(and(privateLeads(s),eq(items.id,lead.id),eq(items.version,lead.version),eq(items.status,'pending'))).returning();
  if(!saved)throw conflict('The original lead changed. Reopen the current lead.');
  await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.userId,entityType:leadType,entityId:saved.id,
   action:'permit_job_lead_'+status,metadata:{version:saved.version,successorId}});
  const result=await exactDisposition(tx,s,saved,c.requestId,c.expectedVersion);
  if(!result)throw conflict('The exact disposition cannot be verified.');
  return {result,replayed:false};
 });
}


export type LeadFollowup={requestId:string;expectedVersion:number;expectedEventId:string|null;note:string}&
 ({action:'plan';due:string}|{action:'complete'});
export async function recordIntakeFollowup(s:Scope,id:string,c:LeadFollowup){
 const requestDigest=digest({id,...c});
 return db.transaction(async tx=>{
  await locked(tx,s);await verifyDispositionManager(tx,s);
  const lead=await findLead(tx,s,id);
  const [prior]=await tx.select().from(items).where(and(scoped(s),eq(items.itemType,followupType),sql`${items.data}->>'requestId'=${c.requestId}`)).limit(1);
  const receipt=(event:Lead)=>{
   const d=event.data;
   if(event.createdByUserId!==s.userId||d.leadId!==id||d.requestId!==c.requestId||d.requestDigest!==requestDigest||
     d.previousVersion!==c.expectedVersion||d.previousEventId!==c.expectedEventId||d.note!==c.note||
     event.status!==(c.action==='plan'?'planned':'completed')||(c.action==='plan'&&d.due!==c.due))
    throw conflict('This follow-up request already belongs to another action.');
   return {id:event.id,leadId:id,requestId:c.requestId,action:c.action,actorId:s.userId,previousVersion:c.expectedVersion,
    nextVersion:c.expectedVersion+1,state:event.status,due:d.due,note:d.note,recordedAt:event.createdAt.toISOString()};
  };
  if(prior)return {receipt:receipt(prior),lead:represent(lead),replayed:true};
  if(lead.status!=='pending'||lead.version!==c.expectedVersion||(lead.data.followupEventId??null)!==c.expectedEventId)
   throw conflict('This pending lead or current follow-up changed. Reopen its review.');
  const active=lead.data.followupState==='planned';
  if(active&&lead.data.followupOwnerId!==s.userId)throw conflict('This follow-up is already owned by another manager.');
  if(c.action==='complete'&&!active)throw conflict('Only the current planned internal follow-up can be completed.');
  if(c.expectedEventId){
   const [source]=await tx.select().from(items).where(and(scoped(s),eq(items.itemType,followupType),eq(items.id,c.expectedEventId),
    sql`${items.data}->>'leadId'=${id}`)).limit(1);
   if(!source||source.status!==lead.data.followupState||source.data.due!==lead.data.followupDue||source.data.note!==lead.data.followupNote||
    source.createdByUserId!==lead.data.followupOwnerId)throw conflict('The original follow-up evidence is unavailable.');
  }
  const state=c.action==='plan'?'planned':'completed',due=c.action==='plan'?c.due:String(lead.data.followupDue);
  const [event]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:followupType,createdByUserId:s.userId,
   title:c.action==='plan'?'Internal lead follow-up planned':'Internal lead follow-up completed',status:state,
   data:{leadId:id,requestId:c.requestId,requestDigest,previousVersion:lead.version,previousEventId:c.expectedEventId,due,note:c.note}}).returning();
  const [saved]=await tx.update(items).set({version:lead.version+1,updatedAt:new Date(),data:{...lead.data,followupEventId:event.id,
    followupState:state,followupOwnerId:s.userId,followupDue:due,followupNote:c.note,followupRecordedAt:event.createdAt.toISOString()}})
   .where(and(privateLeads(s),eq(items.id,id),eq(items.version,lead.version),eq(items.status,'pending'))).returning();
  if(!saved)throw conflict('This lead changed. Reopen the current review.');
  await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.userId,entityType:leadType,entityId:id,
    action:'permit_job_lead_followup_'+state,metadata:{version:saved.version,eventId:event.id}});
  return {receipt:receipt(event),lead:represent(saved),replayed:false};
 });
}

// Capture several actual inbound requests as pending leads, never as accepted jobs.
const intakeBatchType='construction_job_intake_capture_batch_v1';
type IntakeCaptureBatch={requestId:string;leads:Intake[]};
const intakeCaptureRows=(s:Scope,requestId:string)=>and(scoped(s),eq(items.itemType,intakeBatchType),sql`${items.data}->>'requestId'=${requestId}`);
const normal=(value:string)=>value.trim().toLowerCase().replace(/\s+/g,' ');
async function captureReview(tx:Tx,s:Scope,input:IntakeCaptureBatch){
 if(input.leads.length<2||input.leads.length>12||new Set(input.leads.map(x=>x.requestId)).size!==input.leads.length||new Set(input.leads.map(x=>digest([x.title,x.site,x.contact,x.targetDate,x.scopeNote].map(normal)))).size!==input.leads.length)throw conflict('Enter two to twelve distinct actual inbound requests.');
 const facts=[];
 for(const [i,row] of input.leads.entries()){
  const found=await matchFields(tx,s,row.site,row.contact);if(found.rows.length>25)throw conflict('One lead has too many current potential matches. Use the single intake desk for that request.');
  const groupMatches=input.leads.flatMap((other,j)=>i!==j&&(normal(other.site)===normal(row.site)||normal(other.contact)===normal(row.contact))?[{requestId:other.requestId,title:other.title,site:other.site,contact:other.contact,sameSite:normal(other.site)===normal(row.site),sameContact:normal(other.contact)===normal(row.contact)}]:[]);
  facts.push({requestId:row.requestId,matches:found.rows,groupMatches});
 }
 return {facts,sha256:digest({input,facts})};
}
export async function reviewIntakeCaptureBatch(s:Scope,input:IntakeCaptureBatch){return db.transaction(async tx=>{await locked(tx,s);await verifyDispositionManager(tx,s);return captureReview(tx,s,input);});}
function intakeBatchReceipt(row:Lead,s:Scope,requestId:string,binding?:string){
 const payload=row.data.payload;if(row.createdByUserId!==s.userId||row.data.requestId!==requestId||(binding&&row.data.binding!==binding)||typeof payload!=='string'||createHash('sha256').update(payload).digest('hex')!==row.data.sha256)throw unknown();
 let r;try{r=JSON.parse(payload);}catch{throw unknown();}if(r.requestId!==requestId||r.binding!==row.data.binding||!Array.isArray(r.leads))throw unknown();return {...r,id:row.id};
}
export async function readIntakeCaptureBatch(s:Scope,requestId:string){return db.transaction(async tx=>{await locked(tx,s);await verifyDispositionManager(tx,s);const rows=await tx.select().from(items).where(intakeCaptureRows(s,requestId)).limit(2);if(rows.length!==1)throw unknown();return {receipt:intakeBatchReceipt(rows[0],s,requestId)};});}
export async function applyIntakeCaptureBatch(s:Scope,input:IntakeCaptureBatch,expectedSha256:string){return db.transaction(async tx=>{
 await locked(tx,s);await verifyDispositionManager(tx,s);const binding=digest({input,expectedSha256}),prior=await tx.select().from(items).where(intakeCaptureRows(s,input.requestId)).limit(2);
 if(prior.length){if(prior.length!==1)throw unknown();return {receipt:intakeBatchReceipt(prior[0],s,input.requestId,binding),replayed:true};}
 const review=await captureReview(tx,s,input);if(review.sha256!==expectedSha256)throw conflict('Current potential matches changed. Review the whole intake group again.');
 const leads=[];for(const c of input.leads){const saved=await createIntakeLocked(tx,s,c,binding);if(saved.replayed)throw conflict('An existing lead request cannot be reused by another group.');leads.push({requestId:c.requestId,id:saved.lead.id,version:saved.lead.version,status:saved.lead.status,title:saved.lead.title,site:saved.lead.site,contact:saved.lead.contact,targetDate:saved.lead.targetDate,scopeNote:saved.lead.scopeNote});}
 const receipt={requestId:input.requestId,binding,expectedSha256,leads},payload=JSON.stringify(receipt);
 const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:intakeBatchType,title:'Actual pending lead intake group',status:'recorded',createdByUserId:s.userId,data:{requestId:input.requestId,binding,payload,sha256:createHash('sha256').update(payload).digest('hex')}}).returning();return {receipt:{...receipt,id:saved.id},replayed:false};
});}

// A reviewed accepted intake can establish the new native job and its explicit
// initial work/turnover plan in one transaction. Nothing is dispatched or signed.
const kickoffType='construction_job_intake_kickoff_v1';
const kickoffId=z.string().uuid();
const kickoffDay=z.string().regex(/^20\d{2}-\d{2}-\d{2}$/).refine(v=>Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v);
const initialMilestone=z.object({title:z.string().trim().min(2).max(160),crew:z.string().trim().min(1).max(120),workArea:z.string().trim().min(1).max(180),start:kickoffDay,due:kickoffDay}).strict();
const initialTurnover=z.object({title:z.string().trim().min(2).max(160),due:kickoffDay,note:z.string().trim().max(550)}).strict();
export const intakeKickoffCommand=z.object({requestId:kickoffId,reviewToken:z.string().regex(/^[a-f0-9]{64}$/),reason:z.string().trim().max(750),milestones:z.array(initialMilestone).min(1).max(8),turnover:z.array(initialTurnover).min(1).max(8),confirmedActualInternalPlan:z.literal(true)}).strict();
type KickoffCommand=z.infer<typeof intakeKickoffCommand>;
const kickoffRows=(s:Scope,id:string)=>and(scoped(s),eq(items.itemType,kickoffType),sql`${items.data}->>'leadId'=${id}`);
function kickoffReceipt(row:Lead,s:Scope,id:string){const raw=row.data.payload;if(typeof raw!=='string'||createHash('sha256').update(raw).digest('hex')!==row.data.sha256||row.createdByUserId!==s.userId||row.version!==1)throw conflict('The original kickoff receipt could not be verified.');let p;try{p=JSON.parse(raw);}catch{throw conflict('The original kickoff receipt could not be verified.');}
 if(p?.leadId!==id||p.actorId!==s.userId||p.requestId!==row.data.requestId||p.jobId!==row.data.jobId||p.projectStatus!=='active'||!Array.isArray(p.milestones)||p.milestones.length<1||p.milestones.length>8||!Array.isArray(p.turnover)||p.turnover.length<1||p.turnover.length>8||p.milestones.some((x:{status:string})=>x.status!=='scheduled')||p.turnover.some((x:{status:string})=>x.status!=='open'))throw conflict('The original kickoff receipt could not be verified.');return {id:row.id,...p};}
async function readKickoffLocked(tx:Tx,s:Scope,id:string,requestId:string){const lead=await findLead(tx,s,id),rows=await tx.select().from(items).where(and(kickoffRows(s,id),eq(items.createdByUserId,s.userId),sql`${items.data}->>'requestId'=${requestId}`)).limit(2);if(rows.length!==1)throw unknown();const receipt=kickoffReceipt(rows[0],s,id);
 if(lead.status!=='converted'||lead.data.jobId!==receipt.jobId||lead.data.conversionRequestId!==requestId||lead.data.receiptBy!==s.userId||lead.version!==receipt.convertedLeadVersion||lead.data.conversionDigest!==receipt.conversionDigest)throw conflict('The exact original lead conversion receipt changed.');
 const [job]=await tx.select({id:items.id}).from(items).where(and(scoped(s),eq(items.itemType,jobType),eq(items.id,receipt.jobId))).limit(1);if(!job)throw unknown();return {lead:represent(lead),receipt};}
export async function readIntakeKickoff(s:Scope,id:string,requestId:string){return db.transaction(async tx=>{await locked(tx,s);await verifyDispositionManager(tx,s);return readKickoffLocked(tx,s,id,requestId);});}
export async function convertIntakeWithKickoff(s:Scope,id:string,c:KickoffCommand){return db.transaction(async tx=>{
 await locked(tx,s);await verifyDispositionManager(tx,s);const lead=await findLead(tx,s,id),binding=digest(c);
 const prior=await tx.select().from(items).where(and(kickoffRows(s,id),sql`${items.data}->>'requestId'=${c.requestId}`)).limit(2);
 if(prior.length){if(prior.length!==1||prior[0].createdByUserId!==s.userId||prior[0].data.commandDigest!==binding)throw conflict('This kickoff request is already used.');return {...await readKickoffLocked(tx,s,id,c.requestId),replayed:true};}
 if(lead.status!=='pending')throw conflict('This accepted lead has already been processed.');
 const norm=(v:string)=>v.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' '),target=str(lead.data,'targetDate'),today=new Date().toISOString().slice(0,10);
 if(target<today||new Set(c.milestones.map(x=>norm(x.title))).size!==c.milestones.length||new Set(c.turnover.map(x=>norm(x.title))).size!==c.turnover.length||c.milestones.some(x=>x.start<today||x.due<x.start||x.due>target)||c.turnover.some(x=>x.due<today||x.due>target))throw conflict('Use distinct explicitly planned milestones and turnover requirements dated from today through the accepted lead target. Correct intake first if the target changed.');
 const conversion:Conversion={requestId:c.requestId,reviewToken:c.reviewToken,disposition:'new_job',reason:c.reason};
 const result=await convertIntakeLocked(tx,s,id,conversion,binding),jobId=result.lead.receipt?.jobId;
 if(result.replayed||typeof jobId!=='string')throw conflict('The exact new native job was not created.');
 const milestones=[],turnover=[];
 for(const m of c.milestones){const data=constructionContract.crew_milestone.parse({projectId:jobId,crew:m.crew,workArea:m.workArea,start:m.start,due:m.due,completed:'',completionNote:'',proofRef:'',blocker:''});constructionContract.crew_milestone.validateState({status:'scheduled',data},undefined);
  const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:'industry_v1:crew_milestone',title:m.title,status:'scheduled',createdByUserId:s.userId,data}).returning();await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.userId,entityType:saved.itemType,entityId:saved.id,action:'permit-warranty_industry_created',metadata:{moduleSlug:slug,status:'scheduled'}});milestones.push({id:saved.id,version:saved.version,status:saved.status,...m});}
 for(const r of c.turnover){const data=constructionContract.closeout.parse({projectId:jobId,due:r.due,signedBy:'',note:r.note});constructionContract.closeout.validateState({status:'open',data},undefined);
  const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:'industry_v1:closeout',title:r.title,status:'open',createdByUserId:s.userId,data}).returning();await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.userId,entityType:saved.itemType,entityId:saved.id,action:'permit-warranty_industry_created',metadata:{moduleSlug:slug,status:'open'}});turnover.push({id:saved.id,version:saved.version,status:saved.status,...r});}
 const payload={leadId:id,actorId:s.userId,requestId:c.requestId,jobId,projectStatus:'active',projectTitle:lead.title,projectTargetDate:target,convertedLeadVersion:lead.version+1,conversionDigest:digest({id,...conversion,kickoffBinding:binding}),reviewToken:c.reviewToken,reason:c.reason,milestones,turnover};
 const raw=JSON.stringify(payload),[saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:kickoffType,title:'Accepted intake native job kickoff plan',status:'recorded',createdByUserId:s.userId,data:{leadId:id,jobId,requestId:c.requestId,commandDigest:binding,payload:raw,sha256:createHash('sha256').update(raw).digest('hex')}}).returning();await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.userId,entityType:kickoffType,entityId:saved.id,action:'permit_job_kickoff_recorded',metadata:{jobId,leadId:id}});
 return {...await readKickoffLocked(tx,s,id,c.requestId),replayed:false};
});}
