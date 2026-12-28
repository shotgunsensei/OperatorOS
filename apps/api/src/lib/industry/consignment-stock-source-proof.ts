import {consignmentCheckoutPricing} from '@operatoros/sdk/consignment-checkout-pricing';
import {createHash} from 'node:crypto';
import {and,eq,inArray,isNull} from 'drizzle-orm';
import type {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {consignmentAllocation,readConsignmentCheckoutLines} from './consignment.js';
import {originalUntaxedReturnLine} from './consignment-checkout-line-return.js';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Data=Record<string,string|number|boolean|null>;
type Stock={id:string;version:number;status:string;data:Data};
type Row=typeof items.$inferSelect;
const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const cents=(v:unknown,min=0):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=899_999_991;
const pin=(r:Row)=>createHash('sha256').update(JSON.stringify([r.id,r.version,r.status,r.data])).digest('hex');
export type StockProof={state:'native_sale'|'native_return'|'manual'|'unresolved';sourcePins:string[]};
function linkedSale(stock:Stock,receipt:Row|undefined){
 const s=stock.data,d=receipt?.data;
 if(!receipt||!d||receipt.status!=='recorded'||receipt.version!==1||receipt.id!==s.checkoutReceiptId||d.recordedOn!==s.saleDate||d.tenderReference!==s.checkoutTenderRef||!cents(d.proceedsCents,1)||!cents(d.externalTaxCents)||!cents(d.recordedTenderCents,1)||d.proceedsCents+d.externalTaxCents!==d.recordedTenderCents||typeof d.receiptLines!=='string'||d.receiptLines.length>6000)return false;
 try{
  const refs=readConsignmentCheckoutLines(d.itemRefs),pricing=consignmentCheckoutPricing(refs,d.pricingReview),lines=JSON.parse(d.receiptLines);
  if(!Array.isArray(lines)||lines.length!==refs.length||lines.length!==d.itemCount||new Set(lines.map(l=>l.id)).size!==lines.length||pricing.proceedsCents!==d.proceedsCents||pricing.taxCents!==undefined&&pricing.taxCents!==d.externalTaxCents||!lines.every(l=>pricing.netLines.some(r=>r.id===l.id&&r.proceedsCents===l.proceedsCents&&(!pricing.review||r.askingCents===l.askingCents&&r.discountCents===l.discountCents))))return false;
  const line=lines.find(l=>l.id===stock.id);return !!line&&line.sku===s.sku&&line.proceedsCents===s.saleCents&&(!pricing.review||line.consignorShareBps===s.consignorShareBps);
 }catch{return false;}
}
function linkedReturn(stock:Stock,receipt:Row,ret:Row|undefined){
 const s=stock.data,d=ret?.data;
 if(!ret||!d||ret.status!=='recorded'||ret.version!==1||ret.id!==s.returnReceiptId||d.stockId!==stock.id||d.checkoutId!==receipt.id||d.sku!==s.sku||d.originalReference!==s.checkoutTenderRef||d.originalReference!==s.saleReceiptReference||d.refundReference!==s.refundReceiptReference||d.returnDate!==s.returnDate||d.refundedItemCents!==s.saleCents||s.refundedItemCents!==s.saleCents||d.disposition!==s.returnDisposition||!Number.isSafeInteger(d.expectedVersion)||stock.version!==Number(d.expectedVersion)+1||!Number.isSafeInteger(s.consignorShareBps)||Number(s.consignorShareBps)<0||Number(s.consignorShareBps)>10000)return false;
 const line=originalUntaxedReturnLine(receipt.data,d);if(!line||line.cents!==s.saleCents||line.sku!==s.sku||line.basketSize!==d.basketSize)return false;
 const split=consignmentAllocation(line.cents,Number(s.consignorShareBps));return split.consignorCents===d.consignorShareReversalCents&&split.shopCents===d.shopShareReversalCents&&s.returnConsignorCents===split.consignorCents&&s.returnShopCents===split.shopCents;
}
/** Verify checkout-linked stock against retained native original receipts and exact reversal rather than trusting a populated foreign key. */
export async function readStockSourceProof(tx:Tx,tenant:string,rows:Stock[]){
 const relevant=rows.filter(r=>['sold','settled','sale_returned'].includes(r.status));
 const scope=[eq(items.tenantId,tenant),eq(items.moduleSlug,'consignment'),isNull(items.deletedAt)],sales=[...new Set(relevant.map(r=>r.data.checkoutReceiptId).filter(id))],returns=[...new Set(relevant.map(r=>r.data.returnReceiptId).filter(id))];
 const checkout=sales.length?await tx.select().from(items).where(and(...scope,eq(items.itemType,'industry_v1:recorded_cart'),inArray(items.id,sales))):[];
 const returned=returns.length?await tx.select().from(items).where(and(...scope,eq(items.itemType,'industry_v1:checkout_line_return'),inArray(items.id,returns))):[];
 const receipts=new Map(checkout.map(r=>[r.id,r])),refunds=new Map(returned.map(r=>[r.id,r])),proof=new Map<string,StockProof>();
 for(const stock of relevant){
  const s=stock.data,hasNative=Object.hasOwn(s,'checkoutReceiptId')||Object.hasOwn(s,'checkoutTenderRef')||Object.hasOwn(s,'returnReceiptId');
  if(!hasNative){proof.set(stock.id,{state:'manual',sourcePins:[]});continue;}
  const receipt=id(s.checkoutReceiptId)?receipts.get(s.checkoutReceiptId):undefined,ret=id(s.returnReceiptId)?refunds.get(s.returnReceiptId):undefined;
  const pins=[...(receipt?[pin(receipt)]:[]),...(ret?[pin(ret)]:[])];
  if(!receipt||!linkedSale(stock,receipt)||stock.status==='sale_returned'&&!linkedReturn(stock,receipt,ret)||stock.status!=='sale_returned'&&Object.hasOwn(s,'returnReceiptId'))proof.set(stock.id,{state:'unresolved',sourcePins:pins});
  else proof.set(stock.id,{state:stock.status==='sale_returned'?'native_return':'native_sale',sourcePins:pins});
 }
 return proof;
}
