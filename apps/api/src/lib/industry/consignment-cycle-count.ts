import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';

type Transaction=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Scope={tenantId:string;actorId:string};
type Failure=(message:string)=>Error;
type Line={id:string;version:number;observation:'seen'|'missing'};
type CycleInput={reference:string;discrepancy:string;selection:string};
const moduleSlug='consignment', stockType='industry_v1:stock_item', countType='industry_v1:cycle_count';
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

export function parseConsignmentCycleCount(raw:unknown):CycleInput {
  const fail=()=>new Error('CONSIGNMENT_CYCLE_COUNT_INVALID');
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw fail();
  const row=raw as Record<string,unknown>;
  if(Object.keys(row).length!==4||row.reviewed!==true||
    typeof row.reference!=='string'||typeof row.discrepancy!=='string'||typeof row.selection!=='string'||
    row.selection.length>2000)throw fail();
  const reference=row.reference.trim().toUpperCase(),discrepancy=row.discrepancy.trim();
  if(!/^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(reference)||discrepancy.length>240)throw fail();
  let selection:unknown;
  try{selection=JSON.parse(row.selection);}catch{throw fail();}
  if(!Array.isArray(selection)||selection.length<1||selection.length>12)throw fail();
  const ids=new Set<string>();
  const lines=selection.map((line):Line=>{
    if(!Array.isArray(line)||line.length!==3||typeof line[0]!=='string'||!uuid.test(line[0])||
      !Number.isSafeInteger(line[1])||line[1]<1||!['seen','missing'].includes(line[2])||ids.has(line[0]))throw fail();
    ids.add(line[0]);
    return {id:line[0],version:line[1],observation:line[2]};
  }).sort((a,b)=>a.id.localeCompare(b.id));
  const hasMissing=lines.some(line=>line.observation==='missing');
  if(hasMissing ? discrepancy.length<5 : discrepancy!=='')throw fail();
  return {reference,discrepancy,selection:JSON.stringify(lines)};
}

/** Review-only: validate and insert under the existing tenant/Consignment lock. Never mutate stock. */
export async function recordConsignmentCycleCount(tx:Transaction,{tenantId,actorId}:Scope,data:Record<string,string|number|boolean|null>,badState:Failure,notFound:()=>Error){
  const lane=[eq(items.tenantId,tenantId),eq(items.moduleSlug,moduleSlug),isNull(items.deletedAt)];
  const [prior]=await tx.select().from(items).where(and(...lane,eq(items.itemType,countType),
    sql`${items.data}->>'reference' = ${data.reference}`)).limit(1);
  if(prior){
    if(prior.createdByUserId===actorId&&Object.entries(data).every(([key,value])=>prior.data[key]===value))
      return {record:prior,replay:true};
    throw badState('That count or correction-work reference is already in use. Review the original count.');
  }
  const lines=JSON.parse(String(data.selection)) as Line[];
  const rows=await tx.select().from(items).where(and(...lane,eq(items.itemType,stockType),inArray(items.id,lines.map(line=>line.id))));
  if(rows.length!==lines.length)throw notFound();
  const snapshot=lines.map(line=>{
    const item=rows.find(row=>row.id===line.id)!;
    if(item.status!=='on_floor'||item.version!==line.version)
      throw badState('A selected stock item changed during the count. Refresh records and start a new count.');
    return {...line,title:item.title,sku:String(item.data.sku)};
  });
  const seen=snapshot.filter(row=>row.observation==='seen');
  if(seen.length){
    const matching=await tx.select({id:items.id,sku:sql<string>`lower(${items.data}->>'sku')`}).from(items)
      .where(and(...lane,eq(items.itemType,stockType),inArray(sql<string>`lower(${items.data}->>'sku')`,
        seen.map(row=>row.sku.toLowerCase()))));
    if(seen.some(line=>matching.filter(row=>row.sku===line.sku.toLowerCase()).length!==1))
      throw badState('An observed tag is ambiguous in this shop. Resolve duplicate labels before sealing the count.');
  }
  const [record]=await tx.insert(items).values({
    tenantId,createdByUserId:actorId,moduleSlug,itemType:countType,status:'recorded',title:'Inventory cycle count',
    data:{...data,expectedCount:lines.length,seenCount:seen.length,missingCount:lines.length-seen.length,lines:JSON.stringify(snapshot)},
  }).returning();
  await tx.insert(activityFeed).values({tenantId,userId:actorId,action:'consignment_cycle_count_recorded',entityType:countType,
    entityId:record.id,metadata:{moduleSlug,missingCount:lines.length-seen.length}});
  return {record,replay:false};
}
