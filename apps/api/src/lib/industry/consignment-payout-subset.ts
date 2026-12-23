import type {FastifyInstance} from 'fastify';
import {and,desc,eq,inArray,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess} from '../tenant-auth.js';
const slug='consignment',limit=2000;
type Stock={id:string;status:string;title:string;version:number;data:Record<string,unknown>};
type Ref={id:string;version:number};
const isId=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v);
const isVersion=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=1&&v<=2147483647;
const text=(v:unknown):v is string=>typeof v==='string'&&v.trim().length>0;
const cents=(v:unknown,max=99_999_999):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=max;
function day(v:unknown):v is string{
  if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v))return false;
  const date=new Date(v+'T00:00:00Z');
  return Number.isFinite(+date)&&date.toISOString().slice(0,10)===v;
}
function parse(raw:unknown){
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==3)return null;
  const {statementId,version,selection}=raw as Record<string,unknown>;
  if(!isId(statementId)||!isVersion(version)||!Array.isArray(selection)||selection.length>24||
    !selection.every((r:Ref)=>r&&typeof r==='object'&&Object.keys(r).length===2&&isId(r.id)&&isVersion(r.version))||
    new Set(selection.map(r=>r.id)).size!==selection.length)return null;
  return {statementId,version,selection:selection as Ref[]};
}
export function reviewPayoutSubset(rows:Stock[],through:string,today:string,closingCents:number,selection:Ref[]){
  if(!Number.isSafeInteger(closingCents))return null;
  const open:Array<{id:string;version:number;title:string;sku:string;shareCents:number}>=[];
  let openCents=0,recordedAfterCents=0,reversedAfterCents=0,unresolvedCount=0;
  for(const item of rows){
    const d=item.data;
    if(!day(d.saleDate)||d.saleDate>today){unresolvedCount++;continue;}
    if(d.saleDate>through)continue;
    if(!cents(d.saleCents)||d.saleCents<1||!cents(d.consignorShareBps,10000)){unresolvedCount++;continue;}
    const share=Math.floor((d.saleCents*d.consignorShareBps+5000)/10000);
    if(item.status==='sold'){
      if(!text(d.sku)||d.settledDate!=null||d.settlementReference!=null){unresolvedCount++;continue;}
      if(share===0)continue;
      open.push({id:item.id,version:item.version,title:item.title,sku:d.sku,shareCents:share});
      openCents+=share;
    }else if(item.status==='settled'){
      if(!day(d.settledDate)||d.settledDate<d.saleDate||d.settledDate>today||!text(d.settlementReference)){
        unresolvedCount++;continue;
      }
      if(d.settledDate>through)recordedAfterCents+=share;
    }else if(item.status==='sale_returned'){
      if(!day(d.returnDate)||d.returnDate<d.saleDate||d.returnDate>today||d.refundedItemCents!==d.saleCents||
        d.returnConsignorCents!==share||!text(d.saleReceiptReference)||!text(d.refundReceiptReference)){
        unresolvedCount++;continue;
      }
      if(d.returnDate>through)reversedAfterCents+=share;
    }else unresolvedCount++;
  }
  const chosen=selection.map(p=>open.find(r=>r.id===p.id&&r.version===p.version));
  if(chosen.some(r=>!r))return null;
  const selectedCents=chosen.reduce((total,r)=>total+(r?.shareCents??0),0);
  const unreconciledCents=closingCents-openCents-recordedAfterCents-reversedAfterCents;
  if(!Number.isSafeInteger(unreconciledCents))return null;
  return {lines:open,totals:{closingCents,openCents,selectedCents,leftCents:openCents-selectedCents,
    recordedAfterCents,reversedAfterCents,unreconciledCents,unresolvedCount}};
}
export function registerConsignmentPayoutSubset(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
  app.post('/v1/modules/consignment/industry-operations/payout-subset-preview',
    {preHandler:[requireTenantMember,requireTenantModuleAccess(slug)],bodyLimit:4096},async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    if(!hasManagerAccess(request))return reply.code(403).send({error:'A manager must review the payout subset.'});
    const input=parse(request.body);
    if(!input)return reply.code(400).send({error:'Choose a closed statement and at most 24 distinct exact stock versions.'});
    const {tenantId}=(request as unknown as {tenantContext:{tenantId:string}}).tenantContext;
    const loaded=await db.transaction(async tx=>{
      const lane=[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
      const statementLane=[...lane,eq(items.itemType,'industry_v1:period_statement'),eq(items.status,'closed')];
      const [archive]=await tx.select().from(items).where(and(...statementLane,eq(items.id,input.statementId))).limit(1);
      if(!archive)return {ok:false as const,code:404 as const,error:'Closed statement unavailable.'};
      const {consignorId,periodThrough,closingCents,sourceDigest}=archive.data;
      const today=new Date().toISOString().slice(0,10);
      if(archive.version!==input.version||!isId(consignorId)||!day(periodThrough)||periodThrough>=today||
        typeof closingCents!=='number'||!Number.isSafeInteger(closingCents)||typeof sourceDigest!=='string'||!/^[a-f0-9]{64}$/.test(sourceDigest))
        return {ok:false as const,code:409 as const,error:'This exact closed statement cannot be verified for review.'};
      const party=sql`${items.data}->>'consignorId' = ${consignorId}`;
      const [latest,next]=await tx.select({id:items.id,through:sql<string>`${items.data}->>'periodThrough'`})
        .from(items).where(and(...statementLane,party)).orderBy(desc(sql`${items.data}->>'periodThrough'`)).limit(2);
      if(latest&&next&&latest.through===next.through)
        return {ok:false as const,code:409 as const,error:'The latest closed statement is ambiguous. Review the archive before preparing a payout.'};
      if(latest?.id!==archive.id)return {ok:false as const,code:409 as const,error:'Choose the most recent closed statement for this consignor.'};
      const rows=await tx.select({id:items.id,status:items.status,title:items.title,version:items.version,data:items.data}).from(items)
        .where(and(...lane,eq(items.itemType,'industry_v1:stock_item'),party,inArray(items.status,['sold','settled','sale_returned'])))
        .orderBy(desc(items.updatedAt)).limit(limit+1);
      if(rows.length>limit)return {ok:false as const,code:409 as const,error:'Retained sale history exceeds this review cap. No partial totals were returned.'};
      const reviewed=reviewPayoutSubset(rows,periodThrough,today,closingCents,input.selection);
      if(!reviewed)return {ok:false as const,code:409 as const,error:'One or more selected items changed or are not still unpaid. Reload the review.'};
      return {ok:true as const,result:{statementId:archive.id,version:archive.version,periodThrough,
        selectedIds:input.selection.map(line=>line.id),...reviewed}};
    },{isolationLevel:'repeatable read',accessMode:'read only'});
    return !loaded.ok?reply.code(loaded.code).send({error:loaded.error}):loaded.result;
  });
}
