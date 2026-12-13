import {createHash} from 'node:crypto';
import {and,asc,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {constructionContract} from './construction.js';

const slug='permit-warranty';
const estimateKind='industry_v1:job_estimate';
const linkKind='construction_estimate_revision_v1';
const maxVersions=50;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
type Scope={tenantId:string;projectId:string;estimateId:string;actorId:string};
type Values={title:string;scope:string;laborCents:string;materialCents:string;allowanceCents:string;validThrough:string};
export type RevisionCommand=Values&{requestId:string;expectedVersion:number;relationship:'revision'|'alternate'};
export class EstimateRevisionError extends Error{
  constructor(readonly status:404|409,message:string){super(message);}
}
const missing=()=>new EstimateRevisionError(404,'Project, estimate or revision not found.');
const blocked=(message:string)=>new EstimateRevisionError(409,message);
const visible=(s:Scope)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt));
const lineage=(s:Scope)=>and(visible(s),eq(items.itemType,linkKind),sql`${items.data}->>'projectId'=${s.projectId}`);
const familyKey=(row:Row)=>String(row.data.rootEstimateId);
const serial=sql`(${items.data}->>'serial')::integer`;
const lock=(tx:Tx,s:Scope)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
const locked=(status:string)=>['presented','accepted','declined'].includes(status);

async function job(tx:Tx,s:Scope){
  const [row]=await tx.select({id:items.id}).from(items).where(and(visible(s),eq(items.id,s.projectId),eq(items.itemType,'industry_v1:project'))).limit(1);
  if(!row)throw missing();
}
async function getEstimate(tx:Tx,s:Scope,id:string){
  const [row]=await tx.select().from(items).where(and(visible(s),eq(items.id,id),eq(items.itemType,estimateKind),
    sql`${items.data}->>'projectId'=${s.projectId}`)).limit(1);
  if(!row)throw missing();
  return row;
}
async function relation(tx:Tx,s:Scope,estimateId:string){
  const [link]=await tx.select().from(items).where(and(lineage(s),sql`${items.data}->>'estimateId'=${estimateId}`)).limit(1);
  return link;
}
async function links(tx:Tx,s:Scope,rootId:string){
  const rows=await tx.select().from(items).where(and(lineage(s),sql`${items.data}->>'rootEstimateId'=${rootId}`))
    .orderBy(asc(serial),items.id).limit(maxVersions+1);
  if(rows.length>maxVersions)throw blocked('This estimate family exceeds the supported revision limit.');
  for(let i=0;i<rows.length;i++){
    if(rows[i].data.serial!==i+2||rows[i].data.estimateId===rootId)
      throw blocked('The estimate lineage could not be verified.');
  }
  return rows;
}
function view(row:Row,link?:Row){
  return {id:row.id,title:row.title,status:row.status,version:row.version,serial:link?Number(link.data.serial):1,
    relationship:link?String(link.data.relationship):'original',parentEstimateId:link?String(link.data.parentEstimateId):null,
    canCreateSuccessor:locked(row.status),data:row.data};
}
export async function listEstimateRevisions(s:Scope){
  return db.transaction(async tx=>{
    await lock(tx,s);
    await job(tx,s);
    const selected=await getEstimate(tx,s,s.estimateId),selectedLink=await relation(tx,s,selected.id);
    const rootId=selectedLink?familyKey(selectedLink):selected.id;
    const original=rootId===selected.id?selected:await getEstimate(tx,s,rootId);
    const family=await links(tx,s,rootId);
    const known=new Set([rootId]);
    const estimates=await tx.select().from(items).where(and(visible(s),eq(items.itemType,estimateKind),
      sql`${items.data}->>'projectId'=${s.projectId}`,
      sql`${items.id} IN (SELECT data->>'estimateId' FROM module_workflow_items
        WHERE tenant_id=${s.tenantId} AND module_slug=${slug} AND item_type=${linkKind}
          AND deleted_at IS NULL AND data->>'projectId'=${s.projectId} AND data->>'rootEstimateId'=${rootId})`));
    const byId=new Map(estimates.map(row=>[row.id,row]));
    const versions=[view(original)];
    for(const link of family){
      const child=byId.get(String(link.data.estimateId));
      if(!child||known.has(child.id)||!known.has(String(link.data.parentEstimateId)))
        throw blocked('The estimate lineage could not be verified.');
      known.add(child.id);
      versions.push(view(child,link));
    }
    if(!known.has(selected.id))throw blocked('The estimate lineage could not be verified.');
    return {selected:view(selected,selectedLink),versions};
  });
}
export async function createEstimateSuccessor(s:Scope,command:RevisionCommand){
  const sourceDigest=createHash('sha256').update(JSON.stringify({parent:s.estimateId,...command}),'utf8').digest('hex');
  return db.transaction(async tx=>{
    await lock(tx,s);
    await job(tx,s);
    const parent=await getEstimate(tx,s,s.estimateId);
    const [retry]=await tx.select().from(items).where(and(lineage(s),sql`${items.data}->>'requestId'=${command.requestId}`)).limit(1);
    if(retry){
      if(retry.createdByUserId!==s.actorId||retry.data.sourceDigest!==sourceDigest)throw blocked('That revision request was already used.');
      return {estimate:view(await getEstimate(tx,s,String(retry.data.estimateId)),retry),replayed:true};
    }
    if(!locked(parent.status)||parent.version!==command.expectedVersion)
      throw blocked('Review this exact presented or decided estimate before creating a successor.');
    const parentLink=await relation(tx,s,parent.id);
    const rootId=parentLink?familyKey(parentLink):parent.id;
    const family=await links(tx,s,rootId);
    if(parentLink){
      await getEstimate(tx,s,rootId);
      if(!family.some(row=>row.id===parentLink.id))throw blocked('The estimate lineage could not be verified.');
    }
    if(family.length>=maxVersions-1)throw blocked('This estimate family has reached the supported revision limit.');
    const terms={projectId:s.projectId,scope:command.scope,laborCents:command.laborCents,materialCents:command.materialCents,
      allowanceCents:command.allowanceCents,validThrough:command.validThrough,presentedOn:'',decidedOn:'',decisionBy:'',approvalRef:''};
    let data;
    try{
      data=constructionContract.job_estimate.parse(terms);
      constructionContract.job_estimate.validateState({status:'draft',data},undefined);
    }catch(error){throw blocked(error instanceof Error&&error.message!=='INDUSTRY_FIELDS_INVALID'?error.message:'Check estimate pricing, scope and dates.');}
    const [estimate]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:estimateKind,title:command.title,status:'draft',
      createdByUserId:s.actorId,data}).returning();
    const [link]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:linkKind,title:'Immutable estimate lineage',status:'recorded',
      createdByUserId:s.actorId,data:{projectId:s.projectId,estimateId:estimate.id,parentEstimateId:parent.id,parentVersion:parent.version,
        rootEstimateId:rootId,serial:family.length+2,relationship:command.relationship,requestId:command.requestId,sourceDigest}}).returning();
    await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:linkKind,entityId:link.id,
      action:'permit_estimate_successor_drafted',metadata:{projectId:s.projectId,estimateId:estimate.id,parentEstimateId:parent.id,
        serial:link.data.serial,relationship:command.relationship}});
    return {estimate:view(estimate,link),replayed:false};
  });
}
