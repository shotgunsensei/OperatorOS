import {createHash,randomUUID} from 'node:crypto';
import {and,desc,eq,isNull,sql} from 'drizzle-orm';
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


const leadFollowupUuid=z.string().uuid().transform(s=>s.toLowerCase());
const leadFollowupDate=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v=>{const d=new Date(v+'T00:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===v;});
export const leadContactAttemptCommand=z.object({requestId:leadFollowupUuid,expectedVersion:z.number().int().positive().max(2147483646),expectedEventId:leadFollowupUuid.nullable(),note:z.string().trim().min(4).max(750),action:z.literal('contact_attempt'),method:z.enum(['phone','email','in_person','other']),observedOn:leadFollowupDate,outcome:z.enum(['reached','no_answer','awaiting_information','wrong_contact']),reference:z.string().trim().min(3).max(160),nextDue:leadFollowupDate.nullable(),confirmedActualContact:z.literal(true)}).strict();
type LeadContactAttempt=z.infer<typeof leadContactAttemptCommand>;
export type LeadFollowup={requestId:string;expectedVersion:number;expectedEventId:string|null;note:string}&
 ({action:'plan';due:string}|{action:'complete'}|LeadContactAttempt);
const followupState=(c:LeadFollowup)=>c.action==='plan'||c.action==='contact_attempt'&&c.nextDue!==null?'planned':'completed';
const leadContactAttemptView=(c:LeadContactAttempt)=>({method:c.method,observedOn:c.observedOn,outcome:c.outcome,reference:c.reference,nextDue:c.nextDue});
function exactContactAttempt(row:Lead,leadId:string){let raw;try{raw=JSON.parse(String(row.data.contactPayload));}catch{throw conflict('Stored actual contact attempt invalid.');}const c=leadContactAttemptCommand.safeParse(raw);if(!c.success||row.version!==1||row.data.leadId!==leadId||row.data.contactSha256!==digest(raw)||row.data.contactKey!==c.data.reference.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ')||row.data.requestDigest!==digest({id:leadId,...c.data})||row.data.requestId!==c.data.requestId||row.data.previousVersion!==c.data.expectedVersion||row.data.previousEventId!==c.data.expectedEventId||row.data.note!==c.data.note||row.status!==followupState(c.data)||c.data.nextDue!==null&&row.data.due!==c.data.nextDue)throw conflict('Stored actual contact attempt invalid.');return c.data;}
export async function readIntakeContactAttempts(s:Scope,id:string){return db.transaction(async tx=>{await locked(tx,s);await verifyDispositionManager(tx,s);await findLead(tx,s,id);
 const limit=40,rows=await tx.select().from(items).where(and(scoped(s),eq(items.itemType,followupType),sql`${items.data}->>'leadId'=${id}`,sql`${items.data}->>'contactPayload' IS NOT NULL`)).orderBy(desc(items.createdAt),items.id).limit(limit+1);
 return {leadId:id,attempts:rows.slice(0,limit).map(r=>{const c=exactContactAttempt(r,id);return {id:r.id,recordedAt:r.createdAt.toISOString(),own:r.createdByUserId===s.userId,note:c.note,...leadContactAttemptView(c)};}),truncated:rows.length>limit};
});}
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
     event.status!==followupState(c)||(c.action==='plan'&&d.due!==c.due)||(c.action==='contact_attempt'&&digest(exactContactAttempt(event,id))!==digest(c)))
    throw conflict('This follow-up request already belongs to another action.');
   return {id:event.id,leadId:id,requestId:c.requestId,action:c.action,actorId:s.userId,previousVersion:c.expectedVersion,
    nextVersion:c.expectedVersion+1,state:event.status,due:d.due,note:d.note,recordedAt:event.createdAt.toISOString(),...(c.action==='contact_attempt'?{contactAttempt:leadContactAttemptView(c)}:{})};
  };
  if(prior)return {receipt:receipt(prior),lead:represent(lead),replayed:true};
  if(lead.status!=='pending'||lead.version!==c.expectedVersion||(lead.data.followupEventId??null)!==c.expectedEventId)
   throw conflict('This pending lead or current follow-up changed. Reopen its review.');
  const active=lead.data.followupState==='planned';
  if(active&&lead.data.followupOwnerId!==s.userId)throw conflict('This follow-up is already owned by another manager.');
  if((c.action==='complete'||c.action==='contact_attempt')&&!active||c.action==='contact_attempt'&&!c.expectedEventId)throw conflict('Only the current planned internal follow-up can be completed.');
  if(c.expectedEventId){
   const [source]=await tx.select().from(items).where(and(scoped(s),eq(items.itemType,followupType),eq(items.id,c.expectedEventId),
    sql`${items.data}->>'leadId'=${id}`)).limit(1);
   if(!source||source.status!==lead.data.followupState||source.data.due!==lead.data.followupDue||source.data.note!==lead.data.followupNote||
    source.createdByUserId!==lead.data.followupOwnerId)throw conflict('The original follow-up evidence is unavailable.');
   if(c.action==='contact_attempt'){const today=new Date().toISOString().slice(0,10);if(c.observedOn<source.createdAt.toISOString().slice(0,10)||c.observedOn>today||c.outcome!=='reached'&&c.nextDue===null||c.nextDue!==null&&(c.nextDue<today||c.nextDue<c.observedOn))throw conflict('Record an actual contact attempt after its current plan and a current future/internal follow-up date when still unresolved.');}

  }
  if(c.action==='contact_attempt'){const contactKey=c.reference.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');const [same]=await tx.select({id:items.id}).from(items).where(and(scoped(s),eq(items.itemType,followupType),sql`${items.data}->>'leadId'=${id}`,sql`${items.data}->>'contactKey'=${contactKey}`)).limit(1);if(same)throw conflict('That actual contact reference was already recorded for this lead. Use a distinct current attempt reference.');}
  const state=followupState(c),due=c.action==='plan'?c.due:c.action==='contact_attempt'&&c.nextDue!==null?c.nextDue:String(lead.data.followupDue);
  const [event]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:followupType,createdByUserId:s.userId,
   title:c.action==='contact_attempt'?'Actual lead contact attempt':c.action==='plan'?'Internal lead follow-up planned':'Internal lead follow-up completed',status:state,
   data:{leadId:id,requestId:c.requestId,requestDigest,previousVersion:lead.version,previousEventId:c.expectedEventId,due,note:c.note,...(c.action==='contact_attempt'?{contactPayload:JSON.stringify(c),contactSha256:digest(c),contactKey:c.reference.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ')}:{})}}).returning();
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

// Private manager-maintained site contacts: no portal/login grants, messages,
// automatic recipient resolution, or access secrets. Only an explicit lead
// selection modifies the existing native project owner/name field.
const siteContactType='construction_site_contact_v1',siteContactEvent='construction_site_contact_history_v1';
const contactId=z.string().uuid(),contactVersion=z.number().int().positive().max(2147483646);
const contactFields=z.object({role:z.enum(['project_lead','site_supervisor','owner_representative','trade_lead','supplier','inspection_coordination','other']),name:z.string().trim().min(2).max(120),organization:z.string().trim().max(120),businessPhone:z.string().trim().max(40).refine(v=>!v||/^[0-9+(). xX-]{5,40}$/.test(v)),businessEmail:z.string().trim().max(160).refine(v=>!v||/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)),coordinationNote:z.string().trim().max(300)}).strict();
const contactBase=z.object({requestId:contactId,expectedProjectVersion:contactVersion});
export const siteContactCommand=z.discriminatedUnion('action',[
 contactBase.extend({action:z.literal('add'),contact:contactFields,confirmedActual:z.literal(true)}).strict(),
 contactBase.extend({action:z.literal('revise'),id:contactId,expectedVersion:contactVersion,contact:contactFields,reason:z.string().trim().min(4).max(300),confirmedActual:z.literal(true)}).strict(),
 contactBase.extend({action:z.literal('archive'),id:contactId,expectedVersion:contactVersion,reason:z.string().trim().min(4).max(300)}).strict(),
 contactBase.extend({action:z.literal('set_project_lead'),id:contactId,expectedVersion:contactVersion,reason:z.string().trim().min(4).max(300),confirmedNativeLead:z.literal(true)}).strict(),
]);
type SiteContactCommand=z.infer<typeof siteContactCommand>;
type ContactFields=z.infer<typeof contactFields>;
type ContactView=ContactFields&{id:string;version:number;status:'active'|'archived'};
const contactScope=(s:Scope,projectId:string,type:string)=>and(scoped(s),eq(items.itemType,type),sql`${items.data}->>'projectId'=${projectId}`);
function contactView(row:Lead,projectId:string):ContactView{
 const {role,name,organization,businessPhone,businessEmail,coordinationNote}=row.data,parsed=contactFields.safeParse({role,name,organization,businessPhone,businessEmail,coordinationNote});
 if(!parsed.success||row.data.projectId!==projectId||!['active','archived'].includes(row.status)||row.title!==parsed.data.name)throw conflict('The private contact row could not be verified.');
 return {id:row.id,version:row.version,status:row.status as ContactView['status'],...parsed.data};
}
type ContactEvent={projectId:string;actorId:string;command:SiteContactCommand;before:ContactView|null;after:ContactView;ownerBefore:string;ownerAfter:string;projectVersionAfter:number};
async function siteContext(tx:Tx,s:Scope,projectId:string){
 await verifyDispositionManager(tx,s);const access=await resolveTenantModuleAccess(s.userId,s.tenantId,slug,{requireTenantGrants:true});if(!access.hasAccess||access.viaPlatformRole)throw unknown();
 const [job]=await tx.select().from(items).where(and(scoped(s),eq(items.itemType,jobType),eq(items.id,projectId))).limit(1);if(!job)throw unknown();
 const rows=await tx.select().from(items).where(contactScope(s,projectId,siteContactType)).orderBy(items.title,items.id).limit(61);if(rows.length>60)throw conflict('The private contact register exceeds its supported limit.');
 const contacts=rows.map(r=>contactView(r,projectId)),events=await tx.select().from(items).where(contactScope(s,projectId,siteContactEvent)).orderBy(items.createdAt,items.id).limit(121);if(events.length>120)throw conflict('Contact work history exceeds its supported limit.');
 const history=events.map(r=>{const p=r.data.payload;if(typeof p!=='string'||createHash('sha256').update(p).digest('hex')!==r.data.sha256||r.version!==1)throw conflict('Stored contact history invalid.');
  let f:ContactEvent;try{f=JSON.parse(p);}catch{throw conflict('Stored contact history invalid.');}const cmd=siteContactCommand.safeParse(f?.command);
  if(!cmd.success||f.projectId!==projectId||f.actorId!==r.createdByUserId||r.status!==cmd.data.action||r.data.requestId!==cmd.data.requestId||!f.after?.id||f.projectVersionAfter!==cmd.data.expectedProjectVersion+(cmd.data.action==='set_project_lead'?1:0))throw conflict('Stored contact history invalid.');return {id:r.id,at:r.createdAt.toISOString(),fact:f};});
 if(new Set(history.map(e=>e.fact.command.requestId)).size!==history.length)throw conflict('Duplicate contact history requests.');
 for(const c of contacts){const current=history.filter(e=>e.fact.after.id===c.id&&e.fact.command.action!=='set_project_lead').sort((a,b)=>b.fact.after.version-a.fact.after.version)[0];if(!current||digest(current.fact.after)!==digest(c))throw conflict('Current private contact does not match its recorded edition.');}
 return {job,contacts,history,canWrite:['active','on_hold'].includes(job.status)&&history.length<120};
}
function siteView(s:Scope,b:Awaited<ReturnType<typeof siteContext>>){return {projectId:b.job.id,projectTitle:b.job.title,projectVersion:b.job.version,owner:str(b.job.data,'owner'),site:str(b.job.data,'site'),canWrite:b.canWrite,contacts:b.contacts,history:b.history.map(e=>({id:e.id,at:e.at,own:e.fact.actorId===s.userId,command:{...e.fact.command,requestId:e.fact.actorId===s.userId?e.fact.command.requestId:null},afterId:e.fact.after.id,afterVersion:e.fact.after.version,ownerBefore:e.fact.ownerBefore,ownerAfter:e.fact.ownerAfter,projectVersionAfter:e.fact.projectVersionAfter}))};}
export function readSiteContacts(s:Scope,projectId:string){return db.transaction(async tx=>{await locked(tx,s);return siteView(s,await siteContext(tx,s,projectId));});}
export function writeSiteContact(s:Scope,projectId:string,c:SiteContactCommand){return db.transaction(async tx=>{await locked(tx,s);const b=await siteContext(tx,s,projectId),prior=b.history.find(e=>e.fact.command.requestId===c.requestId);
 if(prior){if(prior.fact.actorId!==s.userId||digest(prior.fact.command)!==digest(c))throw conflict('Original contact request differs.');return siteView(s,b);}
 if(!b.canWrite||b.job.version!==c.expectedProjectVersion)throw conflict('Current project changed. Reload before recording contact work.');
 const before=c.action==='add'?null:b.contacts.find(r=>r.id===c.id);if(c.action!=='add'&&(!before||before.status!=='active'||before.version!==c.expectedVersion))throw conflict('Current contact changed. Reload first.');
 const ownerBefore=str(b.job.data,'owner');let ownerAfter=ownerBefore,projectVersionAfter=b.job.version,after:ContactView;
 if(c.action==='add'||c.action==='revise'){
  if(b.contacts.some(r=>r.id!==before?.id&&r.status==='active'&&r.role===c.contact.role&&normal(r.name)===normal(c.contact.name)&&normal(r.organization)===normal(c.contact.organization)))throw conflict('This active site contact already exists for that role and organization.');
  if(c.action==='add'){if(b.contacts.length>=60)throw conflict('Site contact register limit reached.');const [row]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:siteContactType,title:c.contact.name,status:'active',createdByUserId:s.userId,data:{projectId,...c.contact}}).returning();after=contactView(row,projectId);}
  else{const existing=before!;if(digest(c.contact)===digest(Object.fromEntries(Object.keys(c.contact).map(k=>[k,existing[k as keyof ContactFields]]))))throw conflict('No actual contact detail changed.');
   const [row]=await tx.update(items).set({title:c.contact.name,data:{projectId,...c.contact},version:existing.version+1,updatedAt:new Date()}).where(and(contactScope(s,projectId,siteContactType),eq(items.id,existing.id),eq(items.version,existing.version),eq(items.status,'active'))).returning();if(!row)throw conflict('Current contact changed.');after=contactView(row,projectId);}
 }else if(c.action==='archive'){
  if(before!.role==='project_lead'&&normal(before!.name)===normal(ownerBefore))throw conflict('Choose and record the actual replacement native project lead before archiving the current name.');
  const [row]=await tx.update(items).set({status:'archived',version:before!.version+1,updatedAt:new Date()}).where(and(contactScope(s,projectId,siteContactType),eq(items.id,before!.id),eq(items.version,before!.version),eq(items.status,'active'))).returning();if(!row)throw conflict('Current contact changed.');after=contactView(row,projectId);
 }else{
  if(before!.role!=='project_lead'||before!.name===ownerBefore)throw conflict('Choose a different actual recorded project lead.');
  const data=constructionContract.project.parse({...b.job.data,owner:before!.name});const [updated]=await tx.update(items).set({data,version:b.job.version+1,updatedAt:new Date()}).where(and(scoped(s),eq(items.itemType,jobType),eq(items.id,projectId),eq(items.version,b.job.version))).returning();if(!updated)throw conflict('Current project changed.');ownerAfter=String(updated.data.owner);projectVersionAfter=updated.version;after=before!;
  await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.userId,entityType:jobType,entityId:projectId,action:'permit-warranty_industry_updated',metadata:{moduleSlug:slug,status:updated.status}});
 }
 const fact:ContactEvent={projectId,actorId:s.userId,command:c,before:before??null,after,ownerBefore,ownerAfter,projectVersionAfter},payload=JSON.stringify(fact);
 const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:siteContactEvent,title:'Private site contact operation',status:c.action,createdByUserId:s.userId,data:{projectId,requestId:c.requestId,payload,sha256:createHash('sha256').update(payload).digest('hex')}}).returning({id:items.id});
 await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.userId,entityType:siteContactEvent,entityId:saved.id,action:'permit_site_contact_'+c.action,metadata:{projectId,contactId:after.id}});
 return siteView(s,await siteContext(tx,s,projectId));
});}

// Actual site observation for an existing pending lead. This is neither an
// inspection result nor an approval/estimate; the source lead remains unchanged.
const leadAssessmentKind='construction_lead_site_assessment_v1';
const leadAssessmentBase=z.object({requestId:leadFollowupUuid,expectedVersion:z.number().int().positive().max(2147483646),sourceSha256:z.string().regex(/^[a-f0-9]{64}$/),previousId:leadFollowupUuid.nullable()});
export const leadSiteAssessmentCommand=z.discriminatedUnion('action',[
 leadAssessmentBase.extend({action:z.literal('record'),observedOn:leadFollowupDate,condition:z.enum(['observed','limited','not_accessible']),reference:z.string().trim().min(3).max(160),actualScope:z.string().trim().min(4).max(500),constraints:z.string().trim().min(4).max(400),nextStep:z.enum(['prepare_estimate','clarify_scope','revisit_internal','manager_decision']),confirmedActual:z.literal(true)}).strict(),
 leadAssessmentBase.extend({action:z.literal('review'),decision:z.enum(['reviewed','return']),note:z.string().trim().min(4).max(350)}).strict()
]);
type LeadAssessment=z.infer<typeof leadSiteAssessmentCommand>;
const leadAssessmentFact=z.object({leadId:leadFollowupUuid,actorId:leadFollowupUuid,command:leadSiteAssessmentCommand}).strict();
const assessmentScope=(s:Scope,id:string)=>and(scoped(s),eq(items.itemType,leadAssessmentKind),sql`${items.data}->>'leadId'=${id}`);
async function assessmentContext(tx:Tx,s:Scope,id:string){
 await verifyDispositionManager(tx,s);const lead=await findLead(tx,s,id),sourceSha256=digest({leadId:id,version:lead.version,title:lead.title,site:lead.data.site,contact:lead.data.contact,targetDate:lead.data.targetDate,scopeNote:lead.data.scopeNote});
 const rows=await tx.select().from(items).where(assessmentScope(s,id)).limit(41);if(rows.length>40)throw conflict('Lead site assessment history limit reached.');
 const all=rows.map(r=>{let raw;try{raw=JSON.parse(String(r.data.payload));}catch{throw conflict('Stored actual site observation invalid.');}const f=leadAssessmentFact.safeParse(raw);if(!f.success||r.version!==1||r.createdByUserId!==f.data.actorId||r.data.requestId!==f.data.command.requestId||f.data.leadId!==id||r.status!==f.data.command.action||digest(raw)!==r.data.sha256)throw conflict('Stored actual site observation invalid.');return {id:r.id,at:r.createdAt.toISOString(),f:f.data};});
 const chain:typeof all=[];while(chain.length<all.length){const next=all.filter(e=>e.f.command.previousId===(chain.at(-1)?.id??null));if(next.length!==1||chain.includes(next[0]))throw conflict('Stored lead site assessment sequence invalid.');chain.push(next[0]);}
 if(new Set(chain.map(e=>e.f.command.requestId)).size!==chain.length)throw conflict('Stored lead site assessment sequence invalid.');
 const refs=new Set<string>();for(const [i,e] of chain.entries()){const c=e.f.command,p=chain[i-1]?.f.command;if(c.action==='record'){const ref=c.reference.normalize('NFKC').trim().toLowerCase();if(refs.has(ref)||c.observedOn>e.at.slice(0,10)||p&&p.action==='record'&&p.sourceSha256===c.sourceSha256)throw conflict('Stored actual lead site observation invalid.');refs.add(ref);}else if(p?.action!=='record'||p.sourceSha256!==c.sourceSha256||p.expectedVersion!==c.expectedVersion||chain[i-1].f.actorId===e.f.actorId)throw conflict('Stored independent lead assessment review invalid.');}
 const tail=chain.at(-1),current=!!tail&&tail.f.command.sourceSha256===sourceSha256&&tail.f.command.expectedVersion===lead.version,canRecord=lead.status==='pending'&&(!current||tail?.f.command.action==='review'),canReview=lead.status==='pending'&&current&&tail?.f.command.action==='record'&&tail.f.actorId!==s.userId;
 return {lead,sourceSha256,chain,tail,refs,canRecord,canReview};
}
function assessmentView(s:Scope,b:Awaited<ReturnType<typeof assessmentContext>>){return {leadId:b.lead.id,leadVersion:b.lead.version,sourceSha256:b.sourceSha256,canRecord:b.canRecord,canReview:!!b.canReview,history:b.chain.map(e=>({id:e.id,at:e.at,own:e.f.actorId===s.userId,command:{...e.f.command,requestId:e.f.actorId===s.userId?e.f.command.requestId:null}}))};}
export function readLeadSiteAssessment(s:Scope,id:string){return db.transaction(async tx=>{await locked(tx,s);return assessmentView(s,await assessmentContext(tx,s,id));});}
export function writeLeadSiteAssessment(s:Scope,id:string,c:LeadAssessment){return db.transaction(async tx=>{
 await locked(tx,s);const b=await assessmentContext(tx,s,id),prior=b.chain.find(e=>e.f.command.requestId===c.requestId);
 if(prior){if(prior.f.actorId!==s.userId||digest(prior.f.command)!==digest(c))throw conflict('Original site assessment action changed.');return assessmentView(s,b);}
 if(c.expectedVersion!==b.lead.version||c.sourceSha256!==b.sourceSha256||c.previousId!==(b.tail?.id??null)||b.chain.length>=40||!(c.action==='record'?b.canRecord:b.canReview))throw conflict('Exact current lead or site assessment changed.');
 if(c.action==='record'){if(c.observedOn<b.lead.createdAt.toISOString().slice(0,10)||c.observedOn>new Date().toISOString().slice(0,10)||b.refs.has(c.reference.normalize('NFKC').trim().toLowerCase()))throw conflict('Use an actual distinct site observation reference and a valid date within this lead history.');}
 else{if(!b.tail)throw conflict('Exact actual site observation required.');await verifyDispositionManager(tx,{tenantId:s.tenantId,userId:b.tail.f.actorId});}
 const fact={leadId:id,actorId:s.userId,command:c},[row]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:leadAssessmentKind,status:c.action,title:'Actual lead site assessment',createdByUserId:s.userId,data:{leadId:id,requestId:c.requestId,payload:JSON.stringify(fact),sha256:digest(fact)}}).returning({id:items.id});
 await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.userId,entityType:leadAssessmentKind,entityId:row.id,action:'permit_lead_site_assessment_'+c.action,metadata:{leadId:id}});return assessmentView(s,await assessmentContext(tx,s,id));
});}

// Explicitly carry a reviewed actual pre-estimate observation into the linked
// native job's private manager register; the lead/job/estimate records stay intact.
const siteHandoffKind='construction_job_site_assessment_handoff_v1';
export const leadSiteHandoffCommand=z.object({requestId:leadFollowupUuid,expectedLeadVersion:z.number().int().positive(),jobId:leadFollowupUuid,expectedJobVersion:z.number().int().positive(),recordId:leadFollowupUuid,reviewId:leadFollowupUuid,sourceSha256:z.string().regex(/^[a-f0-9]{64}$/),confirmedActualHandoff:z.literal(true)}).strict();
type Handoff=z.infer<typeof leadSiteHandoffCommand>;
const siteHandoffRows=(s:Scope,id:string)=>and(scoped(s),eq(items.itemType,siteHandoffKind),sql`${items.data}->>'leadId'=${id}`);
const handoffFact=z.object({leadId:leadFollowupUuid,jobId:leadFollowupUuid,actorId:leadFollowupUuid,command:leadSiteHandoffCommand,conversionDigest:z.string().regex(/^[a-f0-9]{64}$/),site:z.string(),record:leadSiteAssessmentCommand,review:leadSiteAssessmentCommand,recordedAt:z.string(),reviewedAt:z.string()}).strict();
async function handoffSource(tx:Tx,s:Scope,id:string){
 const b=await assessmentContext(tx,s,id),lead=b.lead,review=b.tail,record=b.chain.at(-2);
 if(!['converted','linked'].includes(lead.status)||lead.data.disposition!==(lead.status==='converted'?'new_job':'link_existing')||typeof lead.data.jobId!=='string'||!leadFollowupUuid.safeParse(lead.data.jobId).success||!leadFollowupUuid.safeParse(lead.data.conversionRequestId).success||!leadFollowupUuid.safeParse(lead.data.receiptBy).success||typeof lead.data.receiptAt!=='string'||!Number.isFinite(Date.parse(lead.data.receiptAt))||typeof lead.data.conversionDigest!=='string'||!/^[a-f0-9]{64}$/.test(lead.data.conversionDigest)||!record||!review||record.f.command.action!=='record'||review.f.command.action!=='review'||review.f.command.decision!=='reviewed'||review.f.command.previousId!==record.id||record.f.command.expectedVersion!==lead.version-1||record.f.command.sourceSha256!==review.f.command.sourceSha256)return null;
 const originalSha=digest({leadId:id,version:lead.version-1,title:lead.title,site:lead.data.site,contact:lead.data.contact,targetDate:lead.data.targetDate,scopeNote:lead.data.scopeNote});
 if(originalSha!==record.f.command.sourceSha256)return null;
 const [job]=await tx.select().from(items).where(and(scoped(s),eq(items.itemType,jobType),eq(items.id,lead.data.jobId))).limit(1);if(!job)return null;
 const sameSite=normal(String(job.data.site))===normal(String(lead.data.site));
 return {lead,job,record,review,sourceSha256:originalSha,sameSite};
}
function siteHandoffReceipt(row:Lead,s:Scope,source:NonNullable<Awaited<ReturnType<typeof handoffSource>>>){
 let raw;try{raw=JSON.parse(String(row.data.payload));}catch{throw conflict('Stored actual site handoff could not be verified.');}
 const f=handoffFact.safeParse(raw);if(!f.success||row.version!==1||row.status!=='recorded'||row.createdByUserId!==f.data.actorId||row.data.requestId!==f.data.command.requestId||row.data.leadId!==f.data.leadId||row.data.jobId!==f.data.jobId||digest(raw)!==row.data.sha256||row.data.commandSha256!==digest(f.data.command)||f.data.leadId!==source.lead.id||f.data.jobId!==source.job.id||f.data.conversionDigest!==source.lead.data.conversionDigest||f.data.site!==String(source.lead.data.site)||f.data.command.expectedLeadVersion!==source.lead.version||f.data.command.jobId!==source.job.id||f.data.command.sourceSha256!==source.sourceSha256||f.data.command.recordId!==source.record.id||f.data.command.reviewId!==source.review.id||digest(f.data.record)!==digest(source.record.f.command)||digest(f.data.review)!==digest(source.review.f.command)||f.data.recordedAt!==source.record.at||f.data.reviewedAt!==source.review.at||f.data.record.action!=='record'||f.data.review.action!=='review')throw conflict('Stored actual site handoff could not be verified.');
 const {record,review}=f.data;return {id:row.id,leadId:f.data.leadId,jobId:f.data.jobId,requestId:f.data.command.requestId,own:f.data.actorId===s.userId,leadVersion:f.data.command.expectedLeadVersion,jobVersion:f.data.command.expectedJobVersion,recordId:f.data.command.recordId,reviewId:f.data.command.reviewId,sourceSha256:f.data.command.sourceSha256,site:f.data.site,record:{observedOn:record.observedOn,condition:record.condition,reference:record.reference,actualScope:record.actualScope,constraints:record.constraints,nextStep:record.nextStep,recordedAt:f.data.recordedAt},review:{decision:review.decision,note:review.note,reviewedAt:f.data.reviewedAt},currentJobRevision:source.sameSite&&source.job.version===f.data.command.expectedJobVersion};
}
export function readLeadSiteHandoff(s:Scope,id:string){return db.transaction(async tx=>{
 await locked(tx,s);const source=await handoffSource(tx,s,id);if(!source)return {leadId:id,ready:false,source:null,receipt:null};
 const rows=await tx.select().from(items).where(siteHandoffRows(s,id)).limit(2);if(rows.length>1)throw conflict('Actual site handoff history invalid.');
 const receipt=rows.length?siteHandoffReceipt(rows[0],s,source):null;
 const record=source.record.f.command,review=source.review.f.command;if(record.action!=='record'||review.action!=='review')throw conflict('Exact reviewed site assessment unavailable.');
 return {leadId:id,ready:!receipt&&source.sameSite&&['active','on_hold'].includes(source.job.status),source:{jobId:source.job.id,jobTitle:source.job.title,jobVersion:source.job.version,leadVersion:source.lead.version,sourceSha256:source.sourceSha256,recordId:source.record.id,reviewId:source.review.id,site:String(source.lead.data.site),record:{observedOn:record.observedOn,condition:record.condition,reference:record.reference,actualScope:record.actualScope,constraints:record.constraints,nextStep:record.nextStep,recordedAt:source.record.at},review:{decision:review.decision,note:review.note,reviewedAt:source.review.at}},receipt};
});}
export function writeLeadSiteHandoff(s:Scope,id:string,c:Handoff){return db.transaction(async tx=>{
 await locked(tx,s);const source=await handoffSource(tx,s,id);if(!source)throw conflict('The exact independently reviewed original lead assessment is unavailable.');
 const rows=await tx.select().from(items).where(siteHandoffRows(s,id)).limit(2);
 if(rows.length){if(rows.length!==1||rows[0].createdByUserId!==s.userId||rows[0].data.requestId!==c.requestId||rows[0].data.commandSha256!==digest(c))throw conflict('This actual site assessment was already handed into the native job.');return {receipt:siteHandoffReceipt(rows[0],s,source),replayed:true};}
 if(!source.sameSite||!['active','on_hold'].includes(source.job.status)||c.expectedLeadVersion!==source.lead.version||c.jobId!==source.job.id||c.expectedJobVersion!==source.job.version||c.recordId!==source.record.id||c.reviewId!==source.review.id||c.sourceSha256!==source.sourceSha256)throw conflict('The exact linked job or reviewed site source changed. Review again.');
 await verifyDispositionManager(tx,{tenantId:s.tenantId,userId:source.record.f.actorId});await verifyDispositionManager(tx,{tenantId:s.tenantId,userId:source.review.f.actorId});
 const fact={leadId:id,jobId:source.job.id,actorId:s.userId,command:c,conversionDigest:source.lead.data.conversionDigest,site:String(source.lead.data.site),record:source.record.f.command,review:source.review.f.command,recordedAt:source.record.at,reviewedAt:source.review.at};
 const [row]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:siteHandoffKind,title:'Reviewed intake site assessment handed into native job',status:'recorded',createdByUserId:s.userId,data:{leadId:id,jobId:source.job.id,requestId:c.requestId,commandSha256:digest(c),payload:JSON.stringify(fact),sha256:digest(fact)}}).returning();
 await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.userId,entityType:siteHandoffKind,entityId:row.id,action:'permit_lead_site_assessment_handoff',metadata:{leadId:id,jobId:source.job.id}});return {receipt:siteHandoffReceipt(row,s,source),replayed:false};
});}
export function readJobSiteAssessmentHandoffs(s:Scope,jobId:string){return db.transaction(async tx=>{
 await locked(tx,s);await verifyDispositionManager(tx,s);const [job]=await tx.select().from(items).where(and(scoped(s),eq(items.itemType,jobType),eq(items.id,jobId))).limit(1);if(!job)throw unknown();
 const limit=40,rows=await tx.select().from(items).where(and(scoped(s),eq(items.itemType,siteHandoffKind),sql`${items.data}->>'jobId'=${jobId}`)).orderBy(desc(items.createdAt),items.id).limit(limit+1);
 const handoffs=[];for(const row of rows.slice(0,limit)){if(typeof row.data.leadId!=='string')throw conflict('Stored actual site handoff could not be verified.');const source=await handoffSource(tx,s,row.data.leadId);if(!source||source.job.id!==jobId)throw conflict('Stored actual site handoff could not be verified.');handoffs.push(siteHandoffReceipt(row,s,source));}
 return {jobId,handoffs,truncated:rows.length>limit};
});}
