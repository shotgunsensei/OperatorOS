import type {FastifyInstance} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
import {parseStockTagSnapshot,validateStockTagSnapshot} from './consignment-tag-reprint.js';

const slug='consignment',type='industry_v1:stock_item';
type Choice=NonNullable<ReturnType<typeof parseStockTagSnapshot>>&{askingCents?:number};
const cents=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=1&&value<=99_999_999;
type Stock=Parameters<typeof validateStockTagSnapshot>[1][number];
const normalized=(sku:string)=>sku.trim().toUpperCase();
export function parseFloorPrintBatch(raw:unknown):Choice[]|null{
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||![2,3].includes(Object.keys(raw).length))return null;
  const {selection,reviewed,format}=raw as Record<string,unknown>;
  if(Object.keys(raw).length===3&&(!Object.hasOwn(raw,'format')||(format!=='standard'&&format!=='letter')))return null;
  if(reviewed!==true||!Array.isArray(selection)||selection.length<2||selection.length>(format==='letter'?12:8))return null;
  const chosen:Choice[]=[],keys=new Set<string>(),ids=new Set<string>();
  for(const line of selection){
    if(!line||typeof line!=='object'||Array.isArray(line))return null;
    const rawLine=line as Record<string,unknown>,priced=Object.hasOwn(rawLine,'askingCents');
    const {askingCents,...tag}=rawLine;
    if(priced&&!cents(askingCents))return null;
    const item=parseStockTagSnapshot(tag);
    // All Code 39 symbols have the same module count; 20 fit the existing
    // 4×2 geometry. The shared browser renderer independently rechecks.
    if(!item||item.markdownApplicationId||!(format==='standard'?/^[A-Z0-9. $/+%\-]{1,32}$/:/^[A-Z0-9. $/+%\-]{1,20}$/).test(normalized(item.sku))||ids.has(item.id)||keys.has(normalized(item.sku)))return null;
    ids.add(item.id);keys.add(normalized(item.sku));chosen.push(cents(askingCents)?{...item,askingCents}:item);
  }
  // Old UI can still send its legacy all-tag selection during rollout; never accept a partial price review.
  return chosen.every(line=>line.askingCents!==undefined)||(format!=='letter'&&chosen.every(line=>line.askingCents===undefined))?chosen:null;
}
export function floorPrintBatch(selection:Choice[],rows:ReadonlyArray<Stock>){
  if(rows.length!==selection.length)return null;
  const lines=[];
  for(const input of selection){
    const matches=rows.filter(row=>typeof row.data.sku==='string'&&normalized(row.data.sku)===normalized(input.sku));
    const checked=validateStockTagSnapshot(input,matches);
    if(!checked||matches[0].status!=='on_floor'||(input.askingCents!==undefined&&checked.askingCents!==input.askingCents))return null;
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
    if(!selected)return reply.code(400).send({error:'Review two to eight distinct exact floor tags (up to twelve for Letter cut-sheets) that fit the selected format.'});
    const {tenantId}=(request as unknown as {tenantContext:{tenantId:string}}).tenantContext;
    const key=sql<string>`upper(regexp_replace(${items.data}->>'sku','^[[:space:]]+|[[:space:]]+$','','g'))`;
    // A single SELECT produces one tenant-scoped snapshot. Include retained
    // sold/held/received rows so indistinguishable historical tags block it.
    const rows=await db.select({id:items.id,version:items.version,title:items.title,status:items.status,data:items.data,itemType:items.itemType})
      .from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),inArray(items.itemType,[type,'industry_v1:owned_stock_item']),isNull(items.deletedAt),
        inArray(key,selected.map(line=>normalized(line.sku))))).limit(selected.length+1);
    const lines=rows.every(r=>r.itemType===type)?floorPrintBatch(selected,rows):null;
    if(!lines)return reply.code(409).send({error:'At least one original floor tag or reviewed price is stale, ambiguous, missing, or no longer on the floor. Nothing was printed.'});
    return {lines};
  });
}
