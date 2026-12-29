import type {TradeFlowKitQuote,TradeFlowKitLineItem} from '@/lib/auth';
export type QuoteRevision={customerId:string;jobId?:string;lineItems:TradeFlowKitLineItem[];taxRateBps:number;discountCents:number;notes?:string;documentDate?:string};
const exactCents=(s:string,max:number)=>/^\d+(?:\.\d{1,2})?$/.test(s)&&Number.isSafeInteger(Math.round(Number(s)*100))&&Math.round(Number(s)*100)<=max?Math.round(Number(s)*100):null;
export function quoteRevisionTotals(lines:{description:string;quantity:string;unitPrice:string}[],tax:string,discount:string){
 const taxRateBps=exactCents(tax,10000),discountCents=exactCents(discount,1000000000);
 if(taxRateBps===null||discountCents===null||!lines.length||lines.length>50)return null;
 const items=lines.map(l=>({description:l.description.trim(),quantity:/^\d+$/.test(l.quantity)?Number(l.quantity):0,unitPriceCents:exactCents(l.unitPrice,100000000)}));
 if(items.some(l=>!l.description||l.description.length>500||!Number.isSafeInteger(l.quantity)||l.quantity<1||l.quantity>10000||l.unitPriceCents===null))return null;
 const subtotalCents=items.reduce((s,l)=>s+l.quantity*l.unitPriceCents!,0);
 if(!Number.isSafeInteger(subtotalCents)||subtotalCents>1000000000)return null;
 const taxCents=Math.round(subtotalCents*taxRateBps/10000),totalCents=subtotalCents+taxCents-discountCents;
 if(totalCents<0)return null;
 return {lineItems:items.map(l=>({...l,unitPriceCents:l.unitPriceCents!})),taxRateBps,discountCents,subtotalCents,taxCents,totalCents};
}
export function matchesQuoteRevision(saved:(TradeFlowKitQuote&{tenantId?:string})|null,original:TradeFlowKitQuote,tenantId:string,input:QuoteRevision){
 const expiry=input.documentDate?new Date(input.documentDate).toISOString():null;
 const subtotal=input.lineItems.reduce((sum,l)=>sum+l.quantity*l.unitPriceCents,0),tax=Math.round(subtotal*input.taxRateBps/10000);
 return saved?.tenantId===tenantId&&saved.id===original.id&&saved.version===original.version+1&&saved.status==='draft'&&saved.number===original.number&&saved.customerId===input.customerId&&saved.jobId===(input.jobId??null)&&saved.notes===(input.notes?.trim()||null)&&saved.expiresAt===expiry&&saved.taxRateBps===input.taxRateBps&&saved.discountCents===input.discountCents&&saved.subtotalCents===subtotal&&saved.taxCents===tax&&saved.totalCents===subtotal+tax-input.discountCents&&Array.isArray(saved.lineItems)&&saved.lineItems.length===input.lineItems.length&&input.lineItems.every((l,i)=>saved.lineItems[i]?.description===l.description&&saved.lineItems[i]?.quantity===l.quantity&&saved.lineItems[i]?.unitPriceCents===l.unitPriceCents);
}
