import type {FastifyInstance} from 'fastify';
import {and,eq,isNull} from 'drizzle-orm';
import {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,type TenantContext} from '../tenant-auth.js';
import {findPosPositiveBasis,matchesExistingPosReceipt} from './consignment-pos-association.js';

type Data=typeof items.$inferSelect['data'];
type Evidence=Pick<typeof items.$inferSelect,'id'|'status'|'version'|'data'>;
const module='consignment';
const path='/v1/modules/consignment/industry-operations/pos-native-line/:association';
const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const hash=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const integer=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
const readVersion=(value:unknown)=>typeof value==='string'&&/^[1-9]\d{0,9}$/.test(value)&&integer(Number(value),1,2147483647)?Number(value):null;
export function buildPosNativeLine(source:Evidence,association:Evidence,stock:Evidence,receipt:Evidence){
 const a=association.data,known:Data=stock.data,reconciled=findPosPositiveBasis(source.data,a);
 if(source.status!=='recorded'||association.status!=='recorded'||receipt.status!=='recorded'||
   a.sourceId!==source.id||a.checkoutId!==receipt.id||a.stockId!==stock.id||
   !hash(a.sourceSha256)||!integer(a.rowNumber,2,1001)||!integer(a.expectedVersion,1,2147483647)||stock.version<a.expectedVersion||
   !['sold','settled','sale_returned'].includes(stock.status)||!integer(a.basisCents,1,99_999_999)||a.basisCents!==reconciled||
   typeof known.sku!=='string'||typeof a.sourceSku!=='string'||known.sku.toLowerCase()!==a.sourceSku.toLowerCase()||
   known.checkoutReceiptId!==receipt.id||known.checkoutTenderRef!==a.externalReference||
   known.saleCents!==a.basisCents||known.saleDate!==a.sourceSaleOn||
   !matchesExistingPosReceipt(receipt.data,a,a.basisCents))return null;
 return {sourceLine:a.rowNumber,recordedOn:receipt.data.recordedOn,originalItemCents:a.basisCents,originalReceiptId:receipt.id,
   stage:stock.status,sku:known.sku};
}
export function registerConsignmentPosNativeLine(app:FastifyInstance,isManager:(r:unknown)=>boolean){
 app.get(path,{preHandler:[requireTenantMember,requireTenantModuleAccess(module)]},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store');
  const r=request as unknown as {params:{association:string};tenantContext:TenantContext;query:Record<string,unknown>};
  const ctx=r.tenantContext;
  // Do not treat platform support's synthetic owner role as a private store grant.
  const memberAdministrator=ctx.membershipRole==='owner'||ctx.membershipRole==='admin';
  if(!ctx.membershipRole||ctx.membershipRole==='viewer'||ctx.status!=='active'||
     (ctx.viaPlatformRole&&!memberAdministrator)||!isManager(request))
    return reply.code(403).send({error:'Original POS sale drill-through requires manager access.'});
  const {association}=r.params,tenantId=ctx.tenantId,q=r.query??{};
  const sourceVersion=readVersion(q.sourceVersion),associationVersion=readVersion(q.associationVersion);
  if(!id(association)||!sourceVersion||!associationVersion||Object.keys(q).length!==5||!id(q.sourceId)||
    !hash(q.sourceSha256)||typeof q.row!=='string'||!/^[1-9]\d{0,3}$/.test(q.row)||!integer(Number(q.row),2,1001))
    return reply.code(400).send({error:'Reopen the exact source row and its current association.'});
  const {sourceId,sourceSha256}=q,row=Number(q.row);
  const result=await db.transaction(async tx=>{
    async function exact(id:string,type:string){
      return (await tx.select().from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,module),
        eq(items.itemType,'industry_v1:'+type),eq(items.id,id),isNull(items.deletedAt))).limit(1))[0];
    }
    const link=await exact(association,'pos_sale_association');
    if(!link)return null;
    if(link.version!==associationVersion||link.data.sourceId!==sourceId||link.data.sourceSha256!==sourceSha256||
       link.data.rowNumber!==row||!id(link.data.stockId)||!id(link.data.checkoutId))return null;
    const source=await exact(sourceId,'pos_evidence_review');
    const stock=await exact(link.data.stockId,'stock_item');
    const receipt=await exact(link.data.checkoutId,'recorded_cart');
    if(!source||!stock||!receipt||source.version!==sourceVersion||source.data.sourceSha256!==sourceSha256)return null;
    return buildPosNativeLine(source,link,stock,receipt);
  },{isolationLevel:'repeatable read',accessMode:'read only'});
  return result??reply.code(404).send({error:'The original matched sale could not be verified. Reload the saved source evidence.'});
 });
}
