import type {FastifyInstance} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';

const moduleSlug='consignment',stockType='industry_v1:stock_item';
type Input={id:string;version:number;sku:string};
type Stock={id:string;version:number;title:string;status:string;data:Record<string,unknown>};
const idPattern=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const versionValid=(v:unknown):v is number=>typeof v==='number'&&Number.isInteger(v)&&v>=1&&v<=2147483647;
export function parseStockTagSnapshot(raw:unknown):Input|null{
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==3)return null;
  const d=raw as Record<string,unknown>;
  if(typeof d.id!=='string'||!idPattern.test(d.id)||!versionValid(d.version)||typeof d.sku!=='string'||
      !d.sku.trim()||d.sku.length>48||!/^[\x20-\x7E]+$/.test(d.sku))return null;
  return {id:d.id,version:d.version,sku:d.sku};
}
export function validateStockTagSnapshot(input:Input,rows:ReadonlyArray<Stock>){
  if(rows.length!==1)return null;
  const row=rows[0],askingCents=row.data.askingPriceCents;
  if(row.id!==input.id||row.version!==input.version||row.data.sku!==input.sku||
    !['received','on_floor'].includes(row.status)||typeof askingCents!=='number'||!Number.isSafeInteger(askingCents)||
    askingCents<1||askingCents>99_999_999)return null;
  return {id:row.id,version:row.version,sku:input.sku,title:row.title,askingCents};
}
export function registerConsignmentTagReprint(app:FastifyInstance){
  app.post('/v1/modules/consignment/industry-operations/tag-reprint',{
    preHandler:[requireTenantMember,requireTenantModuleAccess(moduleSlug),requireTenantModuleWriteAccess],bodyLimit:1024,
  },async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    const input=parseStockTagSnapshot(request.body);
    if(!input)return reply.code(400).send({error:'Use an exact stock tag and current item version.'});
    const {tenantId}=(request as unknown as {tenantContext:{tenantId:string}}).tenantContext;
    // Includes sold and other retained stages so an older indistinguishable physical barcode blocks printing.
    // Exact resolution uses a single read snapshot; no row may be created, changed, or locked for printing.
    const key=input.sku.trim().toUpperCase();
    const rows=await db.select({id:items.id,version:items.version,title:items.title,status:items.status,
      data:items.data}).from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,moduleSlug),
        eq(items.itemType,stockType),isNull(items.deletedAt),
        sql`upper(regexp_replace(${items.data}->>'sku','^[[:space:]]+|[[:space:]]+$','','g')) = ${key}`)).limit(2);
    const tag=validateStockTagSnapshot(input,rows);
    return tag??reply.code(409).send({code:'CONSIGNMENT_TAG_NOT_CURRENT',error:'No unique current printable tag. Refresh inventory and verify the item and barcode.'});
  });
}
