import {createHash} from 'node:crypto';
import {and,asc,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {constructionContract} from './construction.js';
import {computeTemplatePrice,type UnitPriceLine} from './construction-unit-price-math.js';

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

// Customer-facing pricing is a separately reviewed, immutable document, never a new estimate or contract.
const proposalKind='construction_estimate_proposal_document_v1';
const snapshotKind='construction_unit_snapshot_v1';
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value),'utf8').digest('hex');
const proposalScope=(s:Scope)=>and(visible(s),eq(items.itemType,proposalKind),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'estimateId'=${s.estimateId}`);
const supportedStatus=(status:string)=>status==='presented'||status==='accepted';
async function proposalEdition(tx:Tx,s:Scope,row:Row,link?:Row){
  if(!supportedStatus(row.status))throw blocked('Only presented or accepted estimates can be included.');
  const data=constructionContract.job_estimate.parse(row.data);
  constructionContract.job_estimate.validateState({status:row.status,data},undefined);
  const totals={labor:Number(data.laborCents),material:Number(data.materialCents),allowance:Number(data.allowanceCents)};
  const totalCents=totals.labor+totals.material+totals.allowance;
  // A snapshot is usable only when it immediately preceded the native presentation and decision transitions.
  const appliedVersion=row.version-(row.status==='accepted'?2:1);
  const snapshots=await tx.select().from(items).where(and(visible(s),eq(items.itemType,snapshotKind),
    sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'estimateId'=${row.id}`)).limit(51);
  if(snapshots.length>50)throw blocked('Too many historical price snapshots to verify.');
  const exact=snapshots.flatMap(r=>{
    let packet;try{packet=JSON.parse(String(r.data.packet));}catch{throw blocked('A historical price snapshot could not be verified.');}
    if(packet?.appliedEstimateVersion!==appliedVersion)return [];
    if(hash(packet)!==r.data.digest||packet.projectId!==s.projectId||packet.estimateId!==row.id||packet.recordedBy!==r.createdByUserId||!Array.isArray(packet.lines))
      throw blocked('The exact historical price snapshot could not be verified.');
    const lines=packet.lines.map((line:UnitPriceLine)=>({label:line.label,unit:line.unit,category:line.category,unitPriceCents:line.unitPriceCents}));
    if(lines.some((line:UnitPriceLine)=>typeof line.label!=='string'||typeof line.unit!=='string'))throw blocked('The stored price line could not be verified.');
    const recomputed=computeTemplatePrice(lines,packet.lines.map((line:{quantityMilli:number})=>line.quantityMilli));
    if(recomputed.amount!==totalCents||recomputed.totals.labor!==totals.labor||recomputed.totals.material!==totals.material||recomputed.totals.allowance!==totals.allowance||
      hash(recomputed.lines)!==hash(packet.lines))throw blocked('The exact historical line prices do not reconcile to the recorded estimate.');
    return [{title:String(packet.templateTitle),version:Number(packet.templateVersion),lines:recomputed.lines}];
  });
  if(exact.length>1)throw blocked('More than one exact pricing snapshot exists.');
  return {id:row.id,version:row.version,serial:link?Number(link.data.serial):1,relationship:link?String(link.data.relationship):'original',
    title:row.title,status:row.status,scope:data.scope,validThrough:data.validThrough,presentedOn:data.presentedOn,decidedOn:data.decidedOn,
    decisionBy:data.decisionBy,approvalRef:data.approvalRef,totals,totalCents,itemization:exact[0]??null};
}
async function proposalPreview(tx:Tx,s:Scope,alternateIds:string[]){
  const [project]=await tx.select().from(items).where(and(visible(s),eq(items.id,s.projectId),eq(items.itemType,'industry_v1:project'))).limit(1);
  if(!project)throw missing();
  const estimate=await getEstimate(tx,s,s.estimateId),selectedLink=await relation(tx,s,estimate.id);
  const root=selectedLink?familyKey(selectedLink):estimate.id;
  const family=await links(tx,s,root);
  await getEstimate(tx,s,root);
  const known=new Set([root]);
  for(const link of family){const id=String(link.data.estimateId);if(known.has(id)||!known.has(String(link.data.parentEstimateId)))throw blocked('Estimate lineage could not be verified.');known.add(id);}
  if(!known.has(estimate.id)||new Set(alternateIds).size!==alternateIds.length||alternateIds.includes(estimate.id))throw blocked('Choose distinct alternatives from this estimate family.');
  const primary=await proposalEdition(tx,s,estimate,selectedLink);
  const options=[];
  const alternates=[];
  for(const link of family){
    const id=String(link.data.estimateId);if(id===estimate.id||link.data.relationship!=='alternate')continue;
    const candidate=await getEstimate(tx,s,id);
    if(!supportedStatus(candidate.status))continue;
    options.push({id,version:candidate.version,title:candidate.title,serial:Number(link.data.serial),status:candidate.status});
    if(alternateIds.includes(id))alternates.push(await proposalEdition(tx,s,candidate,link));
  }
  if(alternates.length!==alternateIds.length)throw blocked('An alternate is no longer eligible. Review the exact estimate family again.');
  const packet={format:'operatoros-permit-proposal-v1',projectId:s.projectId,projectTitle:project.title,site:String(project.data.site),
    primary,alternates,currency:'USD' as const,statement:'Recorded proposal pricing only. No additional tax, payment terms, signature, invoice or external delivery is established by this document.'};
  return {packet,sha256:hash(packet),options};
}
export async function reviewEstimateProposal(s:Scope,alternateIds:string[]){return db.transaction(async tx=>{await lock(tx,s);return proposalPreview(tx,s,alternateIds);});}
function proposalReceipt(row:Row){
  let packet;try{packet=JSON.parse(String(row.data.packet));}catch{throw blocked('The saved proposal document could not be verified.');}
  if(packet?.projectId!==row.data.projectId||packet?.primary?.id!==row.data.estimateId||hash(packet)!==row.data.sha256)throw blocked('The saved proposal document could not be verified.');
  return {id:row.id,requestId:String(row.data.requestId),sha256:String(row.data.sha256),recordedAt:row.createdAt.toISOString(),packet};
}
export async function listEstimateProposalDocuments(s:Scope){return db.transaction(async tx=>{
  await lock(tx,s);await job(tx,s);await getEstimate(tx,s,s.estimateId);
  const records=await tx.select().from(items).where(proposalScope(s)).orderBy(sql`${items.createdAt} DESC`,items.id).limit(31);
  if(records.length>30)throw blocked('The proposal history exceeds the supported limit.');
  return {documents:records.map(proposalReceipt)};
});}
export async function saveEstimateProposal(s:Scope,command:{requestId:string;expectedSha256:string;alternateIds:string[]}){
  return db.transaction(async tx=>{
    await lock(tx,s);await job(tx,s);await getEstimate(tx,s,s.estimateId);
    const [prior]=await tx.select().from(items).where(and(proposalScope(s),sql`${items.data}->>'requestId'=${command.requestId}`)).limit(1);
    if(prior){if(prior.createdByUserId!==s.actorId||prior.data.commandHash!==hash(command))throw blocked('This proposal request was already used.');return {document:proposalReceipt(prior),replayed:true};}
    const current=await proposalPreview(tx,s,command.alternateIds);
    if(current.sha256!==command.expectedSha256)throw blocked('The reviewed proposal changed. Review its current scope and prices before recording.');
    const history=await tx.select({id:items.id}).from(items).where(proposalScope(s)).limit(30);
    if(history.length>=30)throw blocked('This estimate already has thirty saved proposal documents.');
    const [record]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:proposalKind,title:'Reviewed customer proposal document',status:'recorded',createdByUserId:s.actorId,
      data:{projectId:s.projectId,estimateId:s.estimateId,requestId:command.requestId,commandHash:hash(command),sha256:current.sha256,packet:JSON.stringify(current.packet)}}).returning();
    await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:proposalKind,entityId:record.id,action:'permit_proposal_document_reviewed',metadata:{projectId:s.projectId,estimateId:s.estimateId,version:current.packet.primary.version,sha256:current.sha256}});
    return {document:proposalReceipt(record),replayed:false};
  });
}
