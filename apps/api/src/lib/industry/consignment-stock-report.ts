import type {FastifyInstance} from 'fastify';
import {and,asc,eq,isNull} from 'drizzle-orm';
import {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess} from '../tenant-auth.js';

type Data=Record<string,string|number|boolean|null>;
type Stock={id:string;title:string;status:string;version:number;createdAt:Date;data:Data};
const moduleSlug='consignment', stockType='industry_v1:stock_item', limit=2000, dayMs=86_400_000;
const active=new Set(['received','on_floor','held']);
const exits=new Set(['withdrawn','picked_up','donated','returned']);
const buckets=['0 to 29 days','30 to 59 days','60 to 89 days','90+ days','Unknown intake date'] as const;
type Bucket=typeof buckets[number];
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export function consignmentReportDay(value:unknown):string|null{
  if(typeof value!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(value))return null;
  const stamp=new Date(value+'T00:00:00Z');
  return Number.isFinite(+stamp)&&stamp.toISOString().slice(0,10)===value?value:null;
}
export function consignmentReportWindow(from:unknown,through:unknown,today:string){
  const start=consignmentReportDay(from),end=consignmentReportDay(through);
  return start&&end&&start<=end&&end<=today&&Date.parse(end)-Date.parse(start)<366*dayMs?{start,end}:null;
}
const hasText=(v:unknown):v is string=>typeof v==='string'&&Boolean(v.trim());
const cents=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0&&v<=99_999_999;
const stockDate=(stamp:Date,today:string)=>{
  if(!(stamp instanceof Date)||!Number.isFinite(+stamp))return null;
  const intake=consignmentReportDay(stamp.toISOString().slice(0,10));
  return intake&&intake<=today?intake:null;
};
export function buildConsignmentStockReport(rows:Stock[],range:{start:string;end:string},now:Date){
  const asOf=now.toISOString(),today=asOf.slice(0,10);
  const agingCounts:Record<Bucket,number>={'0 to 29 days':0,'30 to 59 days':0,'60 to 89 days':0,'90+ days':0,'Unknown intake date':0};
  const counts={cohortIntake:0,verifiedSold:0,reversed:0,unsoldActive:0,unsoldExited:0,unresolved:0,unknownCohort:0};
  const lines=[];
  for(const row of rows){
    const intake=stockDate(row.createdAt,today);
    const inCohort=Boolean(intake&&intake>=range.start&&intake<=range.end);
    const inAging=active.has(row.status);
    if(!intake)counts.unknownCohort++;
    if(!inAging&&!inCohort&&intake)continue;
    const ageDays=inAging&&intake?Math.round((Date.parse(today)-Date.parse(intake))/dayMs):null;
    const ageBucket=inAging?(ageDays===null?buckets[4]:ageDays<30?buckets[0]:ageDays<60?buckets[1]:ageDays<90?buckets[2]:buckets[3]):null;
    if(ageBucket)agingCounts[ageBucket]++;
    const saleOn=consignmentReportDay(row.data.saleDate);
    const returnOn=consignmentReportDay(row.data.returnDate);
    const saleComplete=Boolean(intake&&saleOn&&saleOn>=intake&&saleOn<=today&&cents(row.data.saleCents));
    const hasCheckout=Object.hasOwn(row.data,'checkoutReceiptId')||Object.hasOwn(row.data,'checkoutTenderRef');
    const checkoutComplete=typeof row.data.checkoutReceiptId==='string'&&uuid.test(row.data.checkoutReceiptId)&&hasText(row.data.checkoutTenderRef);
    let outcome:'Outside cohort'|'Verified sold'|'Reversed'|'Unsold active'|'Unsold exit'|'Unresolved'='Outside cohort';
    let evidence:string|null=null;
    if(!intake){outcome='Unresolved';evidence='No valid app intake date. Cohort membership is unknown.';}
    if(inCohort){
      counts.cohortIntake++;
      if(inAging&&row.data.saleCents==null&&row.data.saleDate==null){outcome='Unsold active';counts.unsoldActive++;}
      else if(exits.has(row.status)&&row.data.saleCents==null&&row.data.saleDate==null){outcome='Unsold exit';counts.unsoldExited++;}
      else if(saleComplete&&(!hasCheckout||checkoutComplete)&&['sold','settled'].includes(row.status)){
        outcome='Verified sold';counts.verifiedSold++;
        evidence=hasCheckout?'Native checkout-linked sale fact. No provider was contacted.':'Manually recorded sale fact. No external receipt was independently verified.';
      }else if(row.status==='sale_returned'&&saleComplete&&(!hasCheckout||checkoutComplete)&&returnOn&&saleOn&&returnOn>=saleOn&&returnOn<=today&&
        row.data.refundedItemCents===row.data.saleCents&&hasText(row.data.saleReceiptReference)&&hasText(row.data.refundReceiptReference)){
        outcome='Reversed';counts.reversed++;evidence='Original recorded sale and full recorded reversal.';
      }else{
        outcome='Unresolved';counts.unresolved++;
        evidence='Missing or inconsistent recorded stage, sale date, proceeds, checkout linkage or reversal evidence.';
      }
    }
    lines.push({
      id:row.id,title:row.title,sku:hasText(row.data.sku)?row.data.sku:null,version:row.version,stage:row.status,
      bin:hasText(row.data.binCode)?row.data.binCode:null,intake,ageDays,ageBucket,inCohort,outcome,evidence,
      saleOn:saleComplete?saleOn:null,saleCents:saleComplete?row.data.saleCents as number:null,
      checkoutReceiptId:checkoutComplete?row.data.checkoutReceiptId as string:null,
      tenderReference:checkoutComplete?row.data.checkoutTenderRef as string:null,
      refundReference:outcome==='Reversed'?row.data.refundReceiptReference as string:null,
    });
  }
  return {asOf,range,agingCounts,counts,lines,
    sellThrough:counts.unresolved||counts.unknownCohort||!counts.cohortIntake?null:{sold:counts.verifiedSold,intake:counts.cohortIntake}};
}

export function registerConsignmentStockReport(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
  app.get('/v1/modules/consignment/industry-operations/stock-report',
    {preHandler:[requireTenantMember,requireTenantModuleAccess(moduleSlug)]},
    async (request,reply)=>{
      reply.header('Cache-Control','no-store');
      if(!hasManagerAccess(request))return reply.code(403).send({error:'This stock report requires manager access.'});
      const query=request.query as Record<string,unknown>|undefined;
      const now=new Date();
      const range=query&&Object.keys(query).every(key=>key==='from'||key==='through')?
        consignmentReportWindow(query.from,query.through,now.toISOString().slice(0,10)):null;
      if(!range)return reply.code(400).send({error:'Choose an inclusive intake date range of at most 366 days through today (UTC).'});
      const {tenantId}=(request as unknown as {tenantContext:{tenantId:string}}).tenantContext;
      // One read gives a consistent stock snapshot; never present a truncated shop as complete.
      const rows=await db.select({id:items.id,title:items.title,version:items.version,status:items.status,createdAt:items.createdAt,data:items.data})
        .from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,moduleSlug),eq(items.itemType,stockType),isNull(items.deletedAt)))
        .orderBy(asc(items.createdAt),asc(items.id)).limit(limit+1);
      if(rows.length>limit)return reply.code(409).send({error:'This shop exceeds the 2,000-record report limit. No partial totals were returned.'});
      return buildConsignmentStockReport(rows,range,new Date());
    });
}
