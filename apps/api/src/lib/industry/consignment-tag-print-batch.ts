import type {FastifyInstance} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
import {parseStockTagSnapshot,validateStockTagSnapshot} from './consignment-tag-reprint.js';

const slug='consignment',type='industry_v1:stock_item';
type Choice=NonNullable<ReturnType<typeof parseStockTagSnapshot>>;
type Stock=Parameters<typeof validateStockTagSnapshot>[1][number];
const normalized=(sku:string)=>sku.trim().toUpperCase();
export function parseFloorPrintBatch(raw:unknown):Choice[]|null{
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==2)return null;
  const {selection,reviewed}=raw as Record<string,unknown>;
  if(reviewed!==true||!Array.isArray(selection)||selection.length<2||selection.length>8)return null;
  const chosen:Choice[]=[],keys=new Set<string>(),ids=new Set<string>();
  for(const line of selection){
    const item=parseStockTagSnapshot(line);
    // All Code 39 symbols have the same module count; 20 fit the existing
    // 4×2 geometry. The shared browser renderer independently rechecks.
    if(!item||!/^[A-Z0-9. $/+%\-]{1,20}$/.test(normalized(item.sku))||ids.has(item.id)||keys.has(normalized(item.sku)))return null;
    ids.add(item.id);keys.add(normalized(item.sku));chosen.push(item);
  }
  return chosen;
}
export function floorPrintBatch(selection:Choice[],rows:ReadonlyArray<Stock>){
  if(rows.length!==selection.length)return null;
  const lines=[];
  for(const input of selection){
    const matches=rows.filter(row=>typeof row.data.sku==='string'&&normalized(row.data.sku)===normalized(input.sku));
    const checked=validateStockTagSnapshot(input,matches);
    if(!checked||matches[0].status!=='on_floor')return null;
    const title=checked.title.replace(/[\x00-\x1f\x7f]/g,' ').replace(/\s+/g,' ').trim().slice(0,42);
    if(!title)return null;
    lines.push({...checked,title});
  }
  return lines;
}
export function registerConsignmentTagPrintBatch(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
  app.post('/v1/modules/consignment/industry-operations/tag-print-batch',{
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:4096,
  },async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    if(!hasManagerAccess(request))return reply.code(403).send({error:'A manager must review this floor tag batch.'});
    const selected=parseFloorPrintBatch(request.body);
    if(!selected)return reply.code(400).send({error:'Review two to eight distinct exact floor tags that fit 4 × 2-inch stock.'});
    const {tenantId}=(request as unknown as {tenantContext:{tenantId:string}}).tenantContext;
    const key=sql<string>`upper(regexp_replace(${items.data}->>'sku','^[[:space:]]+|[[:space:]]+$','','g'))`;
    // A single SELECT produces one tenant-scoped snapshot. Include retained
    // sold/held/received rows so indistinguishable historical tags block it.
    const rows=await db.select({id:items.id,version:items.version,title:items.title,status:items.status,data:items.data})
      .from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,type),isNull(items.deletedAt),
        inArray(key,selected.map(line=>normalized(line.sku))))).limit(selected.length+1);
    const lines=floorPrintBatch(selected,rows);
    if(!lines)return reply.code(409).send({error:'At least one original floor tag is stale, ambiguous, missing, or no longer on the floor. Nothing was printed.'});
    return {lines};
  });
}
