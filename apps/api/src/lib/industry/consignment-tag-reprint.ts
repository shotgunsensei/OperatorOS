import type {FastifyInstance} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';

const moduleSlug='consignment',stockType='industry_v1:stock_item';
type Input={id:string;version:number;sku:string;markdownApplicationId?:string};
type Stock={id:string;version:number;title:string;status:string;data:Record<string,unknown>};
const idPattern=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const versionValid=(v:unknown):v is number=>typeof v==='number'&&Number.isInteger(v)&&v>=1&&v<=2147483647;
export function parseStockTagSnapshot(raw:unknown):Input|null{
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return null;
  const d=raw as Record<string,unknown>;
  const bound=Object.hasOwn(d,'markdownApplicationId');
  if(Object.keys(d).length!==(bound?4:3)||
    (bound&&(typeof d.markdownApplicationId!=='string'||!idPattern.test(d.markdownApplicationId))))return null;
  if(typeof d.id!=='string'||!idPattern.test(d.id)||!versionValid(d.version)||typeof d.sku!=='string'||
      !d.sku.trim()||d.sku.length>48||!/^[\x20-\x7E]+$/.test(d.sku))return null;
  return {id:d.id,version:d.version,sku:d.sku,...(bound?{markdownApplicationId:String(d.markdownApplicationId)}:{})};
}
export function validateStockTagSnapshot(input:Input,rows:ReadonlyArray<Stock>,markdown?:Record<string,unknown>){
  if(input.markdownApplicationId&&!markdown)return null;
  if(rows.length!==1)return null;
  const row=rows[0],askingCents=row.data.askingPriceCents;
  if(row.id!==input.id||row.version!==input.version||row.data.sku!==input.sku||
    !['received','on_floor'].includes(row.status)||typeof askingCents!=='number'||!Number.isSafeInteger(askingCents)||
    askingCents<1||askingCents>99_999_999)return null;
  if(markdown&&(row.status!=='on_floor'||markdown.stockId!==row.id||markdown.newVersion!==row.version||
    !versionValid(markdown.priorVersion)||markdown.priorVersion+1!==row.version||markdown.newCents!==askingCents||
    typeof markdown.oldCents!=='number'||!Number.isSafeInteger(markdown.oldCents)||markdown.oldCents<=askingCents||markdown.oldCents>99_999_999))return null;
  return {id:row.id,version:row.version,sku:input.sku,title:row.title,askingCents};
}
export function registerConsignmentTagReprint(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
  app.post('/v1/modules/consignment/industry-operations/tag-reprint',{
    preHandler:[requireTenantMember,requireTenantModuleAccess(moduleSlug),requireTenantModuleWriteAccess],bodyLimit:1024,
  },async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    const input=parseStockTagSnapshot(request.body);
    if(!input)return reply.code(400).send({error:'Use an exact stock tag and current item version.'});
    if(input.markdownApplicationId&&!hasManagerAccess(request))return reply.code(403).send({error:'Replacement tags from markdown history require manager access.'});
    const {tenantId}=(request as unknown as {tenantContext:{tenantId:string}}).tenantContext;
    // Includes sold and other retained stages so an older indistinguishable physical barcode blocks printing.
    // Bound receipt and printable tag must agree in one read snapshot, without modifying or locking stock.
    const key=input.sku.trim().toUpperCase(),scope=[eq(items.tenantId,tenantId),eq(items.moduleSlug,moduleSlug),isNull(items.deletedAt)];
    const resolve=async(store:Pick<typeof db,'select'>)=>{
      const rows=await store.select({id:items.id,version:items.version,title:items.title,status:items.status,
        data:items.data}).from(items).where(and(...scope,eq(items.itemType,stockType),
          sql`upper(regexp_replace(${items.data}->>'sku','^[[:space:]]+|[[:space:]]+$','','g')) = ${key}`)).limit(2);
      if(!input.markdownApplicationId)return validateStockTagSnapshot(input,rows);
      const [receipt]=await store.select({data:items.data}).from(items).where(and(...scope,
        eq(items.id,input.markdownApplicationId),eq(items.itemType,'industry_v1:markdown_application'),eq(items.status,'applied'))).limit(1);
      return validateStockTagSnapshot(input,rows,receipt?.data);
    };
    const tag=input.markdownApplicationId?await db.transaction(resolve,{isolationLevel:'repeatable read',accessMode:'read only'}):await resolve(db);
    return tag??reply.code(409).send({code:'CONSIGNMENT_TAG_NOT_CURRENT',error:'No unique current printable tag. Refresh inventory and verify the item and barcode.'});
  });
}
