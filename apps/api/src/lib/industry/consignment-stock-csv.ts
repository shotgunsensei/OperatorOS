import type {FastifyInstance} from 'fastify';
import {and,asc,desc,eq,inArray,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess} from '../tenant-auth.js';
import {consignmentReportDay,consignmentReportWindow} from './consignment-stock-report.js';

type Data=Record<string,string|number|boolean|null>;
type Row={id:string;title:string;version:number;status:string;createdAt:Date;data:Data};
type Markdown={id:string;data:Data};
const slug='consignment',limit=2000,maxMarkdown=8000,dayMs=86_400_000;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const cents=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<=99_999_999?value:null;
const id=(value:unknown)=>typeof value==='string'&&uuid.test(value)?value:null;
const date=(value:unknown)=>consignmentReportDay(value);
const intake=(value:Date)=>value instanceof Date&&Number.isFinite(+value)?date(value.toISOString().slice(0,10)):null;
export function consignmentCsvCell(value:string|number|null){
  if(value===null)return '""';
  if(typeof value==='number')return Number.isSafeInteger(value)?String(value):'""';
  // Strip unsupported control characters and neutralize spreadsheet formulas,
  // including text using leading zero-width or whitespace characters.
  const clean=value.replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,'');
  const safe=/^[\s\u200b\u200c\u200d\ufeff]*[=+\-@]/u.test(clean)||/^[\t\r\n]/.test(clean)?"'"+clean:clean;
  return '"'+safe.replace(/"/g,'""')+'"';
}
const header=['snapshot_utc','report_lane','consignor_id','stock_id','stock_version','sku','current_item_title','stage','app_intake_utc',
  'active_age_days','current_or_last_bin','current_asking_cents','frozen_consignor_share_bps','frozen_split_agreement_id','frozen_custody_terms_id',
  'intake_batch_receipt_id','bin_movement_id','recorded_sale_utc','recorded_sale_cents','original_checkout_id','return_state','recorded_refund_item_cents',
  'return_receipt_id','recorded_settlement_utc','external_payout_evidence_id','latest_markdown_application_id','latest_markdown_applied_utc',
  'latest_markdown_original_cents','latest_markdown_new_cents','evidence_status'];
export function formatConsignmentStockCsv(mode:'active'|'sold',consignorId:string,now:Date,rows:Row[],lastMarkdown:ReadonlyMap<string,Markdown>){
  const snapshot=now.toISOString(),today=snapshot.slice(0,10);
  return [header.map(consignmentCsvCell).join(','),...rows.map(row=>{
    const d=row.data,received=intake(row.createdAt),sold=date(d.saleDate),saleCents=cents(d.saleCents),returned=row.status==='sale_returned';
    const m=lastMarkdown.get(row.id),markDate=date(m?.data.appliedOn),old=cents(m?.data.oldCents),nowCents=cents(m?.data.newCents);
    const bps=typeof d.consignorShareBps==='number'&&Number.isSafeInteger(d.consignorShareBps)&&d.consignorShareBps>=0&&d.consignorShareBps<=10000?d.consignorShareBps:null;
    const active=mode==='active';
    const warnings:string[]=[];
    if(!received||received>today)warnings.push('intake_date_unresolved');
    if(!active&&(!sold||sold>today||saleCents===null||saleCents===0))warnings.push('recorded_sale_unresolved');
    if(returned&&(cents(d.refundedItemCents)===null||d.refundedItemCents!==d.saleCents||!date(d.returnDate)))warnings.push('refund_evidence_unresolved');
    if(m&&(!markDate||old===null||nowCents===null||nowCents>=old))warnings.push('markdown_evidence_unresolved');
    if(bps===null)warnings.push('split_evidence_unresolved');
    const data:Array<string|number|null>=[
      snapshot,mode,consignorId,row.id,row.version,typeof d.sku==='string'?d.sku:null,row.title,row.status,received,
      active&&received&&received<=today?(Date.parse(today)-Date.parse(received))/dayMs:null,
      typeof d.binCode==='string'?d.binCode:null,cents(d.askingPriceCents),bps,id(d.agreementId),id(d.custodyTermsId),
      id(d.batchIntakeId),id(d.binTransferId),!active?sold:null,!active?saleCents:null,id(d.checkoutReceiptId),
      !active?(returned?'full_return_recorded':row.status==='settled'?'settlement_recorded':'unsettled_sale'):null,
      returned?cents(d.refundedItemCents):null,id(d.returnReceiptId),!active?date(d.settledDate):null,id(d.payoutReceiptId),
      m?.id??null,markDate,old,nowCents,warnings.join(';')||'recorded_facts_only',
    ];
    return data.map(consignmentCsvCell).join(',');
  })].join('\r\n')+'\r\n';
}
export function registerConsignmentStockCsv(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
  app.get('/v1/modules/consignment/industry-operations/stock-export',{preHandler:[requireTenantMember,requireTenantModuleAccess(slug)]},
    async(request,reply)=>{
      reply.header('Cache-Control','no-store');reply.header('X-Content-Type-Options','nosniff');
      if(!hasManagerAccess(request))return reply.code(403).send({error:'Stock CSV requires manager access.'});
      const q=(request.query??{}) as Record<string,unknown>,today=new Date().toISOString().slice(0,10);
      const range=consignmentReportWindow(q.from,q.through,today);
      if(Object.keys(q).some(key=>!['consignorId','mode','from','through'].includes(key))||
        !range||!id(q.consignorId)||(q.mode!=='active'&&q.mode!=='sold'))
        return reply.code(400).send({error:'Choose one consignor, report lane and valid inclusive UTC range (up to 366 days).'});
      const consignorId=String(q.consignorId),mode=q.mode,{tenantId}=(request as unknown as {tenantContext:{tenantId:string}}).tenantContext;
      const result=await db.transaction(async tx=>{
        const scope=[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
        const [party]=await tx.select({id:items.id}).from(items)
          .where(and(...scope,eq(items.itemType,'industry_v1:consignor'),eq(items.id,consignorId))).limit(1);
        if(!party)return {ok:false as const,status:404,error:'Consignor not found.'};
        const dateScope=mode==='active'?
          sql`${items.createdAt} >= ${range.start}::date AND ${items.createdAt} < (${range.end}::date + interval '1 day')`:
          sql`${items.data}->>'saleDate' >= ${range.start} AND ${items.data}->>'saleDate' <= ${range.end}`;
        const rows=await tx.select({id:items.id,title:items.title,version:items.version,status:items.status,createdAt:items.createdAt,data:items.data})
          .from(items).where(and(...scope,eq(items.itemType,'industry_v1:stock_item'),sql`${items.data}->>'consignorId' = ${consignorId}`,
            inArray(items.status,mode==='active'?['received','on_floor','held']:['sold','settled','sale_returned']),dateScope))
          .orderBy(asc(items.id)).limit(limit+1);
        if(rows.length>limit)return {ok:false as const,status:409,error:'More than 2,000 stock records match. Narrow the date range; no partial CSV was returned.'};
        const moves=rows.length?await tx.select({id:items.id,data:items.data}).from(items).where(and(...scope,
          eq(items.itemType,'industry_v1:markdown_application'),eq(items.status,'applied'),
          inArray(sql<string>`${items.data}->>'stockId'`,rows.map(row=>row.id)),
        )).orderBy(desc(items.createdAt),desc(items.id)).limit(maxMarkdown+1):[];
        if(moves.length>maxMarkdown)return {ok:false as const,status:409,error:'Markdown source proof exceeds the CSV limit. Narrow the range.'};
        const latest=new Map<string,Markdown>();
        for(const event of moves){const key=String(event.data.stockId);if(!latest.has(key))latest.set(key,event);}
        return {ok:true as const,csv:formatConsignmentStockCsv(mode,consignorId,new Date(),rows,latest)};
      },{isolationLevel:'repeatable read',accessMode:'read only'});
      if(!result.ok)return reply.code(result.status).send({error:result.error});
      reply.header('Content-Disposition','attachment; filename="consignment-stock-'+mode+'-'+range.start+'-'+range.end+'.csv"');
      return reply.type('text/csv; charset=utf-8').send(result.csv);
    });
}
