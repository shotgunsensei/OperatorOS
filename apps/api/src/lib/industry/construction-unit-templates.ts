import {createHash,randomUUID} from 'node:crypto';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {constructionContract} from './construction.js';
import {computeTemplatePrice,type UnitPriceLine} from './construction-unit-price-math.js';

const slug='permit-warranty';
const templateType='construction_unit_template_v1';
const snapshotType='construction_unit_snapshot_v1';
const digestPattern=/^[a-f0-9]{64}$/;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
type Actor={tenantId:string;actorId:string};
type Scope=Actor&{projectId:string;estimateId:string};
type CanonicalTemplate={title:string;lines:UnitPriceLine[]};
export type TemplateCommand=CanonicalTemplate&{requestId:string};
export type ApplyCommand={requestId:string;templateId:string;templateVersion:number;templateSha256:string;expectedEstimateVersion:number;quantitiesMilli:number[]};
export class UnitPriceError extends Error{
  constructor(readonly status:404|409,message:string){super(message);}
}
const missing=()=>new UnitPriceError(404,'Estimate, template version, or price snapshot not found.');
const blocked=(s:string)=>new UnitPriceError(409,s);
const base=(s:Actor)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt));
const templates=(s:Actor)=>and(base(s),eq(items.itemType,templateType));
const snapshots=(s:Scope)=>and(base(s),eq(items.itemType,snapshotType),sql`${items.data}->>'projectId'=${s.projectId}`,
  sql`${items.data}->>'estimateId'=${s.estimateId}`);
const lock=(tx:Tx,s:Actor)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value),'utf8').digest('hex');
const assertId=(value:unknown)=>typeof value==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const serial=sql`(${items.data}->>'serial')::integer`;

function meta(r:Row){
  const {templateId,serial,digest}=r.data;
  if(!assertId(templateId)||typeof serial!=='number'||!Number.isSafeInteger(serial)||serial<1||serial>10||
    typeof digest!=='string'||!digestPattern.test(digest))throw blocked('The stored template version could not be verified.');
  return {templateId:String(templateId),version:Number(serial),sha256:digest,title:r.title,recordedAt:r.createdAt.toISOString()};
}
function document(r:Row){
  const identity=meta(r);
  let lines;
  try{lines=JSON.parse(String(r.data.lines));}catch{throw blocked('The stored template lines could not be verified.');}
  if(!Array.isArray(lines)||!lines.length||lines.length>18||hash({title:r.title,lines})!==identity.sha256)
    throw blocked('The stored template lines could not be verified.');
  return {...identity,lines:lines as UnitPriceLine[]};
}
async function versions(tx:Tx,s:Actor,id:string){
  const rows=await tx.select().from(items).where(and(templates(s),sql`${items.data}->>'templateId'=${id}`))
    .orderBy(sql`${serial} DESC`,items.id).limit(11);
  if(rows.length>10)throw blocked('This template has too many versions.');
  return rows;
}
export async function listUnitTemplates(s:Actor){
  const rows=await db.select().from(items).where(templates(s)).orderBy(sql`${items.createdAt} DESC`,sql`${serial} DESC`,items.id).limit(301);
  if(rows.length>300)throw blocked('This template library exceeds the supported limit.');
  const latest=new Map<string,ReturnType<typeof meta>>();
  for(const r of rows){
    const header=meta(r),previous=latest.get(header.templateId);
    if(!previous||previous.version<header.version)latest.set(header.templateId,header);
  }
  return [...latest.values()];
}
export async function viewUnitTemplate(s:Actor,id:string,exactVersion?:number){
  return db.transaction(async tx=>{
    await lock(tx,s);
    const rows=await versions(tx,s,id),selected=exactVersion===undefined?rows[0]:rows.find(r=>r.data.serial===exactVersion);
    if(!selected)throw missing();
    return {template:document(selected),versions:rows.map(meta)};
  });
}
export async function saveUnitTemplate(s:Actor,c:TemplateCommand,prior?:{id:string;expectedVersion:number}){
  const canonical={title:c.title,lines:c.lines};
  const requestDigest=hash({...c,prior:prior??null});
  if(new Set(c.lines.map(line=>line.category+':'+line.label.normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim())).size!==c.lines.length)
    throw blocked('Use a different line label within each price category.');
  if(!c.lines.some(line=>line.unitPriceCents>0))throw blocked('A reusable template needs at least one priced line.');
  return db.transaction(async tx=>{
    await lock(tx,s);
    const [retry]=await tx.select().from(items).where(and(templates(s),sql`${items.data}->>'requestId'=${c.requestId}`)).limit(1);
    if(retry){
      if(retry.createdByUserId!==s.actorId||retry.data.requestDigest!==requestDigest)throw blocked('That template request was already used.');
      return {template:document(retry),replayed:true};
    }
    let id:string=randomUUID();
    let next=1;
    if(prior){
      const known=await versions(tx,s,prior.id);
      if(!known.length)throw missing();
      if(known[0].data.serial!==prior.expectedVersion)throw blocked('This template changed. Reopen its latest version before editing.');
      if(known.length>=10)throw blocked('This template has reached ten immutable versions.');
      id=prior.id;next=prior.expectedVersion+1;
    }else{
      const count=await tx.execute<{count:number}>(sql`
        SELECT COUNT(*)::integer AS count FROM module_workflow_items WHERE tenant_id=${s.tenantId} AND module_slug=${slug}
          AND item_type=${templateType} AND deleted_at IS NULL AND data->>'serial'='1'`);
      if((count.rows[0]?.count??0)>=30)throw blocked('This team has reached thirty reusable templates.');
    }
    const [row]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:templateType,title:c.title,status:'recorded',
      createdByUserId:s.actorId,data:{templateId:id,serial:next,digest:hash(canonical),lines:JSON.stringify(c.lines),requestId:c.requestId,requestDigest}}).returning();
    await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:templateType,entityId:row.id,
      action:'permit_unit_template_saved',metadata:{templateId:id,version:next}});
    return {template:document(row),replayed:false};
  });
}
async function draft(tx:Tx,s:Scope){
  const [project]=await tx.select({id:items.id}).from(items).where(and(base(s),eq(items.id,s.projectId),eq(items.itemType,'industry_v1:project'))).limit(1);
  const [estimate]=await tx.select().from(items).where(and(base(s),eq(items.id,s.estimateId),eq(items.itemType,'industry_v1:job_estimate'),
    sql`${items.data}->>'projectId'=${s.projectId}`)).limit(1);
  if(!project||!estimate)throw missing();
  return estimate;
}
function snapshot(r:Row){
  let packet;
  try{packet=JSON.parse(String(r.data.packet));}catch{throw blocked('The stored price snapshot could not be verified.');}
  if(!packet||packet.estimateId!==r.data.estimateId||packet.projectId!==r.data.projectId||packet.recordedBy!==r.createdByUserId||
    hash(packet)!==r.data.digest)throw blocked('The stored price snapshot could not be verified.');
  return {id:r.id,sha256:String(r.data.digest),packet};
}
const prices=(estimate:Row)=>({labor:Number(estimate.data.laborCents),material:Number(estimate.data.materialCents),allowance:Number(estimate.data.allowanceCents)});
export async function listUnitPriceSnapshots(s:Scope){
  return db.transaction(async tx=>{
    await lock(tx,s);
    const estimate=await draft(tx,s);
    const rows=await tx.select().from(items).where(snapshots(s)).orderBy(sql`${items.createdAt} DESC`,items.id).limit(21);
    return {estimate:{id:estimate.id,status:estimate.status,version:estimate.version,prices:prices(estimate)},
      snapshots:rows.slice(0,20).map(snapshot),hasMore:rows.length>20};
  });
}
export async function applyUnitPriceVersion(s:Scope,c:ApplyCommand){
  const requestDigest=hash(c);
  return db.transaction(async tx=>{
    await lock(tx,s);
    const estimate=await draft(tx,s);
    const [prior]=await tx.select().from(items).where(and(snapshots(s),sql`${items.data}->>'requestId'=${c.requestId}`)).limit(1);
    if(prior){
      if(prior.createdByUserId!==s.actorId||prior.data.requestDigest!==requestDigest)throw blocked('That draft pricing request was already used.');
      return {snapshot:snapshot(prior),replayed:true};
    }
    if(estimate.status!=='draft'||estimate.version!==c.expectedEstimateVersion)throw blocked('Reopen the exact editable estimate draft before applying prices.');
    const row=(await versions(tx,s,c.templateId)).find(row=>row.data.serial===c.templateVersion);
    if(!row)throw missing();
    const template=document(row);
    if(template.sha256!==c.templateSha256)throw blocked('The selected template version changed. Reopen it before applying prices.');
    let applied;
    try{applied=computeTemplatePrice(template.lines,c.quantitiesMilli);}
    catch(e){throw blocked(e instanceof Error?e.message:'Check the price lines and quantities.');}
    const counts=await tx.execute<{count:number}>(sql`
      SELECT COUNT(*)::integer AS count FROM module_workflow_items WHERE ${snapshots(s)}`);
    if((counts.rows[0]?.count??0)>=50)throw blocked('This estimate has reached fifty saved price snapshots.');
    const data=constructionContract.job_estimate.parse({...estimate.data,laborCents:String(applied.totals.labor),materialCents:String(applied.totals.material),
      allowanceCents:String(applied.totals.allowance)});
    constructionContract.job_estimate.validateState({status:'draft',data},undefined);
    const [updated]=await tx.update(items).set({data,version:estimate.version+1,updatedAt:new Date()}).where(and(base(s),eq(items.id,estimate.id),
      eq(items.itemType,'industry_v1:job_estimate'),eq(items.status,'draft'),eq(items.version,estimate.version))).returning();
    if(!updated)throw blocked('The draft changed. Reload before retrying.');
    const packet={format:'operatoros-unit-price-snapshot-v1',projectId:s.projectId,estimateId:estimate.id,priorEstimateVersion:estimate.version,
      appliedEstimateVersion:updated.version,templateId:c.templateId,templateVersion:c.templateVersion,templateSha256:c.templateSha256,
      templateTitle:template.title,recordedBy:s.actorId,recordedAt:new Date().toISOString(),before:prices(estimate),...applied,
      statement:'Internal estimate draft only. No price is contracted, invoiced, or sent.'};
    const [record]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:snapshotType,title:'Immutable unit-price application',
      status:'recorded',createdByUserId:s.actorId,data:{projectId:s.projectId,estimateId:estimate.id,requestId:c.requestId,requestDigest,digest:hash(packet),
        packet:JSON.stringify(packet)}}).returning();
    await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:snapshotType,entityId:record.id,
      action:'permit_unit_template_applied',metadata:{projectId:s.projectId,estimateId:estimate.id,estimateVersion:updated.version,
        templateId:c.templateId,templateVersion:c.templateVersion}});
    return {snapshot:snapshot(record),replayed:false};
  });
}
