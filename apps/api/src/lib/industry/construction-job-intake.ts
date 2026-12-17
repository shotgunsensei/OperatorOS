import {createHash} from 'node:crypto';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';

const slug='permit-warranty';
const leadType='construction_job_lead_v1';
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
function represent(row:Lead){
  const {site,contact,targetDate,scopeNote,jobId,receiptBy,receiptAt,disposition,reason}=row.data;
  return {id:row.id,title:row.title,status:row.status,version:row.version,site,contact,targetDate,scopeNote,
    receipt:typeof jobId==='string'?{id:row.id,jobId,reviewedBy:receiptBy,recordedAt:receiptAt,disposition,reason}:null};
}
async function findLead(tx:Tx,s:Scope,id:string) {
  const [lead]=await tx.select().from(items).where(and(privateLeads(s),eq(items.id,id))).limit(1);
  if(!lead)throw unknown();
  return lead;
}
async function matches(tx:Tx,s:Scope,lead:Lead) {
  const contact=str(lead.data,'contact'), site=str(lead.data,'site');
  // Deliberately exact after case/whitespace normalization. Similar-looking addresses remain separate.
  const result=await tx.execute<Match>(sql`
    WITH candidates AS (
      SELECT id,title,status,version,
        CASE WHEN item_type=${jobType} THEN 'job' ELSE 'lead' END AS kind,data->>'site' AS site,
        CASE WHEN item_type=${jobType} THEN data->>'owner' ELSE data->>'contact' END AS contact
      FROM module_workflow_items
      WHERE tenant_id=${s.tenantId} AND module_slug=${slug} AND deleted_at IS NULL AND id<>${lead.id}
        AND (item_type=${jobType} OR (item_type=${leadType} AND status='pending'))
    ), comparable AS (
      SELECT *,
        lower(btrim(regexp_replace(site, '[[:space:]]+', ' ', 'g')))=lower(btrim(regexp_replace(${site}, '[[:space:]]+', ' ', 'g'))) AS "sameSite",
        lower(btrim(regexp_replace(contact, '[[:space:]]+', ' ', 'g')))=lower(btrim(regexp_replace(${contact}, '[[:space:]]+', ' ', 'g'))) AS "sameContact"
      FROM candidates
    )
    SELECT * FROM comparable WHERE "sameSite" OR "sameContact" ORDER BY id LIMIT 26`);
  if(result.rows.length>25)throw conflict('Too many possible matches to review safely. Ask a manager to resolve pending leads first.');
  return {reviewToken:digest({leadId:lead.id,version:lead.version,matches:result.rows}),matches:result.rows};
}
export async function listIntake(s:Scope){
  const rows=await db.select().from(items).where(privateLeads(s)).orderBy(sql`(${items.status}='pending') DESC`,sql`${items.createdAt} DESC`,items.id).limit(101);
  return {leads:rows.slice(0,100).map(represent),hasMore:rows.length>100};
}
export async function createIntake(s:Scope,input:Intake){
  const {requestId,title,...form}=input;
  const formDigest=digest({title,...form});
  return db.transaction(async tx=>{
    await locked(tx,s);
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
  });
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
  const convertedDigest=digest({id,...c});
  return db.transaction(async tx=>{
    await locked(tx,s);
    const lead=await findLead(tx,s,id);
    if(lead.status!=='pending'){
      if(lead.data.conversionRequestId===c.requestId&&lead.data.conversionDigest===convertedDigest&&lead.data.receiptBy===s.userId)
        return {lead:represent(lead),replayed:true};
      throw conflict('This lead already has a recorded disposition.');
    }
    const current=await matches(tx,s,lead);
    if(current.reviewToken!==c.reviewToken)throw conflict('Potential matches changed. Review this lead again.');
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
  });
}
