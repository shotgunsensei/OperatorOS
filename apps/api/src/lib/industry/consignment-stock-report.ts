import {createHash} from 'node:crypto';
import {readStockSourceProof,type StockProof} from './consignment-stock-source-proof.js';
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
export function buildConsignmentStockReport(rows:Stock[],range:{start:string;end:string},now:Date,proof?:ReadonlyMap<string,StockProof>){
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
    const source=proof?.get(row.id);
    const nativeValid=!hasCheckout||!proof||source?.state==='native_sale'||source?.state==='native_return';
    let outcome:'Outside cohort'|'Verified sold'|'Reversed'|'Unsold active'|'Unsold exit'|'Unresolved'='Outside cohort';
    let evidence:string|null=null;
    if(!intake){outcome='Unresolved';evidence='No valid app intake date. Cohort membership is unknown.';}
    if(inCohort){
      counts.cohortIntake++;
      if(inAging&&row.data.saleCents==null&&row.data.saleDate==null){outcome='Unsold active';counts.unsoldActive++;}
      else if(exits.has(row.status)&&row.data.saleCents==null&&row.data.saleDate==null){outcome='Unsold exit';counts.unsoldExited++;}
      else if(saleComplete&&(!hasCheckout||checkoutComplete)&&nativeValid&&source?.state!=='unresolved'&&['sold','settled'].includes(row.status)){
        outcome='Verified sold';counts.verifiedSold++;
        evidence=hasCheckout?(proof?'Exact retained native checkout line and recorded sale cents verified.':'Native checkout-linked sale fact. No provider was contacted.'):'Manually recorded sale fact. No external receipt was independently verified.';
      }else if(row.status==='sale_returned'&&saleComplete&&(!hasCheckout||checkoutComplete)&&nativeValid&&source?.state!=='unresolved'&&returnOn&&saleOn&&returnOn>=saleOn&&returnOn<=today&&
        row.data.refundedItemCents===row.data.saleCents&&hasText(row.data.saleReceiptReference)&&hasText(row.data.refundReceiptReference)){
        outcome='Reversed';counts.reversed++;evidence=proof&&hasCheckout?'Exact original native checkout and full retained return reversal verified.':'Original recorded sale and full recorded reversal.';
      }else{
        outcome='Unresolved';counts.unresolved++;
        evidence=source?.state==='unresolved'?'Native checkout or return source did not match the exact current stock facts.':'Missing or inconsistent recorded stage, sale date, proceeds, checkout linkage or reversal evidence.';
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

// Neutralize formula-like cells, including leading whitespace and zero-width characters.
function csvCell(value:string|number|null){if(value===null)return '""';if(typeof value==='number')return Number.isSafeInteger(value)?String(value):'""';const clean=value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,'');const safe=/^[\s\u200b\u200c\u200d\ufeff]*[=+\-@]/u.test(clean)?"'"+clean:clean;return '"'+safe.replace(/"/g,'""')+'"';}
export function registerConsignmentStockReport(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
  const path='/v1/modules/consignment/industry-operations/stock-report';
  for(const download of [false,true])app.get(path+(download?'.csv':''),{preHandler:[requireTenantMember,requireTenantModuleAccess(moduleSlug)]},async(request,reply)=>{
    reply.header('Cache-Control',download?'private, no-store':'no-store');reply.header('X-Content-Type-Options','nosniff');
    if(!hasManagerAccess(request))return reply.code(403).send({error:'This stock report requires manager access.'});
    const q=(request.query??{}) as Record<string,unknown>,now=new Date(),range=Object.keys(q).every(k=>['from','through','digest'].includes(k))?consignmentReportWindow(q.from,q.through,now.toISOString().slice(0,10)):null;
    if(!range||(download?typeof q.digest!=='string'||!/^[a-f0-9]{64}$/.test(q.digest):q.digest!==undefined))return reply.code(400).send({error:'Choose one exact UTC intake cohort and report digest for export.'});
    const {tenantId}=(request as unknown as {tenantContext:{tenantId:string}}).tenantContext;
    const result=await db.transaction(async tx=>{
      const rows=await tx.select({id:items.id,title:items.title,version:items.version,status:items.status,createdAt:items.createdAt,data:items.data})
        .from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,moduleSlug),eq(items.itemType,stockType),isNull(items.deletedAt))).orderBy(asc(items.createdAt),asc(items.id)).limit(limit+1);
      if(rows.length>limit)return null;
      const proof=await readStockSourceProof(tx,tenantId,rows),report=buildConsignmentStockReport(rows,range,now,proof);
      const proofTotals={nativeSales:0,nativeReturns:0,manualSalesOrReturns:0,unresolvedNative:0};
      for(const r of report.lines){if(!r.inCohort)continue;const p=proof.get(r.id);if(p?.state==='unresolved')proofTotals.unresolvedNative++;else if(r.outcome==='Verified sold'&&p?.state==='native_sale')proofTotals.nativeSales++;else if(r.outcome==='Reversed'&&p?.state==='native_return')proofTotals.nativeReturns++;else if(['Verified sold','Reversed'].includes(r.outcome)&&p?.state==='manual')proofTotals.manualSalesOrReturns++;}
      const digest=createHash('sha256').update(JSON.stringify(['consignment-stock-proof-v1',tenantId,range,now.toISOString().slice(0,10),rows,[...proof],report.counts,proofTotals])).digest('hex');
      return {...report,proofDigest:digest,proofTotals};
    },{isolationLevel:'repeatable read',accessMode:'read only'});
    if(!result||download&&result.proofDigest!==q.digest)return reply.code(409).send({error:'The inventory exceeds the supported bound or exact report source changed. No partial export was returned.'});
    if(!download)return result;
    const header=['report_sha256','cohort_from_utc','cohort_through_utc','stock_id','stock_version','sku','title','stage','bin','intake_date_utc','active_age_days','cohort_outcome','recorded_sale_on_utc','recorded_sale_cents','checkout_receipt_id','evidence'];
    const lines=result.lines.map(r=>[result.proofDigest,range.start,range.end,r.id,r.version,r.sku,r.title,r.stage,r.bin,r.intake,r.ageDays,r.outcome,r.saleOn,r.saleCents,r.checkoutReceiptId,r.evidence]);
    reply.header('X-Consignment-Stock-Report-Digest',result.proofDigest).header('Content-Disposition',`attachment; filename="verified-stock-${range.start}-${range.end}.csv"`);
    return reply.type('text/csv; charset=utf-8').send([header,...lines].map(row=>row.map(csvCell).join(',')).join('\r\n')+'\r\n');
  });
}
