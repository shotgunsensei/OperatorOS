import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Data=Record<string,string|number|boolean|null>;
type ErrorFactory=(message:string)=>Error;
const slug='consignment',kind='industry_v1:intake_review';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const version=(v:unknown):v is number=>typeof v==='number'&&Number.isInteger(v)&&v>=1&&v<=2147483647;
const outcomes=['present','damaged','tag_mismatch','not_located'] as const;
type Observation={id:string;version:number;result:typeof outcomes[number]};
function fail():never{throw new Error('Invalid exact intake handoff evidence.');}
function fields(raw:unknown,keys:string[]){
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==keys.length||keys.some(key=>!Object.hasOwn(raw,key)))return fail();
  return raw as Record<string,unknown>;
}
export function parseConsignmentIntakeReview(raw:unknown):Data{
  const b=fields(raw,['batchId','batchVersion','reference','observationsA','observationsB','verified']);
  if(!uuid(b.batchId)||!version(b.batchVersion)||typeof b.reference!=='string'||b.verified!==true)return fail();
  const reference=b.reference.trim().toUpperCase();
  if(!/^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(reference))return fail();
  const parse=(raw:unknown):unknown[]=>{
    if(typeof raw!=='string'||raw.length>2000)return fail();
    const a=JSON.parse(raw);return Array.isArray(a)&&a.length<=4?a:fail();
  };
  const lines=[...parse(b.observationsA),...parse(b.observationsB)].map(raw=>{
    const {id,version:v,result}=fields(raw,['id','version','result']);
    const outcome=outcomes.find(option=>option===result);
    if(!uuid(id)||!version(v)||!outcome)return fail();
    return {id,version:v,result:outcome};
  });
  if(!lines.length||new Set(lines.map(line=>line.id)).size!==lines.length)return fail();
  return {batchId:b.batchId,batchVersion:b.batchVersion,reference,observations:JSON.stringify(lines.sort((a,b)=>a.id.localeCompare(b.id)))};
}
export function intakeReviewFits(batchId:string,original:ReadonlyArray<{id:string;sku:string}>,reported:ReadonlyArray<Observation>,
  stock:ReadonlyArray<{id:string;sku:unknown;status:string;batchId:unknown;version:number}>){
  if(!original.length||original.length!==reported.length||original.length!==stock.length||new Set(original.map(row=>row.id)).size!==original.length||
    new Set(reported.map(row=>row.id)).size!==reported.length||new Set(stock.map(row=>row.id)).size!==stock.length)return false;
  return original.every(line=>{
    const observation=reported.find(r=>r.id===line.id),item=stock.find(r=>r.id===line.id);
    return !!observation&&!!item&&item.sku===line.sku&&item.batchId===batchId&&item.status==='received'&&item.version===observation.version;
  });
}
export async function recordConsignmentIntakeReview(tx:Tx,{tenantId,actorId}:{tenantId:string;actorId:string},data:Data,bad:ErrorFactory,missing:ErrorFactory){
  const lane=[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug)];
  const prior=await tx.select().from(items).where(and(...lane,eq(items.itemType,kind),
    sql`(${items.data}->>'batchId' = ${data.batchId} OR ${items.data}->>'reference' = ${data.reference})`)).limit(2);
  if(prior.length){
    if(prior.length===1&&!prior[0].deletedAt&&prior[0].createdByUserId===actorId&&Object.entries(data).every(([k,v])=>prior[0].data[k]===v))
      return {record:prior[0],replay:true};
    throw bad('A handoff review already exists for this batch or evidence reference.');
  }
  const [batch]=await tx.select().from(items).where(and(...lane,eq(items.itemType,'industry_v1:batch_intake'),
    eq(items.id,String(data.batchId)),isNull(items.deletedAt))).limit(1);
  if(!batch)throw missing('Original batch intake not found.');
  if(batch.status!=='recorded'||batch.version!==data.batchVersion||typeof batch.data.receiptRows!=='string')throw bad('Original batch intake has changed.');
  let original:Array<{id:string;sku:string}>;
  try{
    const raw=JSON.parse(batch.data.receiptRows);
    if(!Array.isArray(raw)||raw.length>8||raw.length!==batch.data.itemCount||!raw.every(row=>row&&uuid(row.id)&&typeof row.sku==='string'))
      throw new Error();
    original=raw;
  }catch{throw bad('Original batch evidence is incomplete.');}
  if(!original.length)throw bad('No original items were verified.');
  const observations=JSON.parse(String(data.observations)) as Observation[];
  const selected=await tx.select().from(items).where(and(...lane,eq(items.itemType,'industry_v1:stock_item'),isNull(items.deletedAt),
    inArray(items.id,original.map(row=>row.id))));
  if(!intakeReviewFits(batch.id,original,observations,selected.map(item=>({
    id:item.id,version:item.version,status:item.status,sku:item.data.sku,batchId:item.data.batchIntakeId,
  }))))throw bad('Every original tag must match its exact current received stock version. Nothing changed.');
  const recordedRows=original.map(row=>({id:row.id,sku:row.sku,...{version:observations.find(o=>o.id===row.id)!.version,
    result:observations.find(o=>o.id===row.id)!.result}}));
  const [record]=await tx.insert(items).values({tenantId,createdByUserId:actorId,moduleSlug:slug,itemType:kind,
    status:'recorded',title:'Reviewed intake handoff',data:{...data,recordedRows:JSON.stringify(recordedRows),
      discrepancies:observations.filter(row=>row.result!=='present').length}}).returning();
  await tx.insert(activityFeed).values({tenantId,userId:actorId,action:'consignment_intake_handoff_reviewed',
    entityType:kind,entityId:record.id,metadata:{moduleSlug:slug,batchId:batch.id}});
  return {record,replay:false};
}
