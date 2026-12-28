import {createHash} from 'node:crypto';
import {and,asc,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import type {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {readConsignorArchive} from './consignment-document-preview.js';
import {settlementWitnessResult} from './consignment-settlement-witnesses.js';
import {consignmentContract,validateConsignmentPayoutRecorded} from './consignment.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const slug='consignment',receiptKind='industry_v1:recorded_batch_payout',worksheetKind='industry_v1:payout_worksheet',stockKind='industry_v1:stock_item';
const id=z.string().uuid(),version=z.number().int().min(1).max(2147483646),cents=z.number().int().min(1).max(99_999_999);
const line=z.object({id,title:z.string().min(1).max(160),sku:z.string().min(1).max(90),version,consignorCents:cents}).strict();
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const unavailable=()=>({ok:false as const,status:409 as const});
/** Re-prove one immutable, full native batch for the exact historical archive.
 * No active-stock view, balance calculation, manual settlement inference or provider call. */
export async function readConsignorPayoutSource(tx:Tx,tenantId:string,statementId:string,statementVersion:number){
 const archive=await readConsignorArchive(tx,tenantId,statementId,statementVersion);
 if(!archive.ok)return {ok:false as const,status:archive.status};
 const scope=[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
 const rows=await tx.select().from(items).where(and(...scope,eq(items.itemType,receiptKind),sql`${items.data}->>'statementId'=${statementId}`)).limit(2);
 if(!rows.length)return {ok:true as const,source:null};
 if(rows.length!==1)return unavailable(); // The native full-archive batch is single-use.
 const r=rows[0],d=r.data;
 if(r.status!=='recorded'||r.version!==1||!id.safeParse(r.createdByUserId).success||d.consignorId!==archive.consignorId||
   d.statementId!==statementId||!id.safeParse(d.worksheetId).success||typeof d.worksheetLines!=='string')return unavailable();
 let parsed:unknown;
 try{parsed=JSON.parse(d.worksheetLines);}catch{return unavailable();}
 const lines=z.array(line).min(1).max(24).safeParse(parsed);
 if(!lines.success||new Set(lines.data.map(x=>x.id)).size!==lines.data.length||d.itemCount!==lines.data.length)return unavailable();
 const sum=lines.data.reduce((total,x)=>total+x.consignorCents,0);
 try{
  const exact=consignmentContract.recorded_batch_payout.parse({worksheetId:d.worksheetId,externalPayoutRef:d.externalPayoutRef,externalPaidOn:d.externalPaidOn,
   recordedPayoutCents:d.recordedPayoutCents,externalMethod:d.externalMethod});
  if(Object.entries(exact).some(([k,v])=>d[k]!==v))return unavailable();
  validateConsignmentPayoutRecorded(archive.doc.periodThrough,String(d.externalPaidOn),archive.today,archive.doc.closingCents,Number(d.recordedPayoutCents));
 }catch{return unavailable();}
 if(sum!==d.recordedPayoutCents)return unavailable();
 const [worksheet]=await tx.select().from(items).where(and(...scope,eq(items.itemType,worksheetKind),eq(items.id,String(d.worksheetId)))).limit(1);
 if(!worksheet||worksheet.status!=='draft'||worksheet.version!==1||worksheet.data.consignorId!==archive.consignorId||
  worksheet.data.statementId!==statementId||worksheet.data.periodThrough!==archive.doc.periodThrough||worksheet.data.month!==archive.doc.month||
  worksheet.data.itemCount!==d.itemCount||worksheet.data.totalCents!==sum||worksheet.data.worksheetLines!==d.worksheetLines||
  worksheet.data.fingerprint!==hash({statementId,lines:parsed}))return unavailable();
 const linked=await tx.select().from(items).where(and(...scope,eq(items.itemType,stockKind),sql`(${items.data}->>'payoutReceiptId'=${r.id} OR
  lower(${items.data}->>'settlementReference')=lower(${String(d.externalPayoutRef)}))`)).orderBy(asc(items.id)).limit(25);
 if(linked.length!==lines.data.length)return unavailable();
 for(const stock of linked){
  const l=lines.data.find(x=>x.id===stock.id);
  if(!l||l.title!==stock.title||stock.data.consignorId!==archive.consignorId||stock.data.payoutReceiptId!==r.id||stock.status!=='settled')return unavailable();
  const result=settlementWitnessResult(stock,statementId,archive.doc.periodThrough,archive.today,r,worksheet);
  if(result?.status!=='batch_matched'||result.source?.receiptId!==r.id||result.source.shareCents!==l.consignorCents||result.on!==d.externalPaidOn)return unavailable();
 }
 const duplicates=await tx.select({id:items.id}).from(items).where(and(...scope,eq(items.itemType,receiptKind),sql`(${items.data}->>'worksheetId'=${worksheet.id}
  OR lower(${items.data}->>'externalPayoutRef')=lower(${String(d.externalPayoutRef)}))`)).limit(2);
 if(duplicates.length!==1||duplicates[0].id!==r.id)return unavailable();
 const proof=hash(['consignor-recorded-payout-v1',tenantId,statementId,statementVersion,archive.consignorId,archive.consignorVersion,
  archive.doc,archive.archiveProof,r.id,r.version,r.status,r.createdByUserId,d,worksheet.id,worksheet.version,worksheet.status,worksheet.data,
  linked.map(x=>[x.id,x.version,x.status,x.title,x.data])]);
 return {ok:true as const,source:{receiptId:r.id,receiptDigest:proof,consignorId:archive.consignorId,consignorVersion:archive.consignorVersion,
   document:{month:archive.doc.month,recordedOn:String(d.externalPaidOn),recordedCents:sum,status:'recorded_external' as const}}};
}
