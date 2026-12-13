import { z } from 'zod';

const max=999_999_999;
const cents=z.number().int().min(0).max(max);
const accepted=z.object({
  subtotalCents:cents,discountCents:z.literal(0),taxableCents:cents,
  taxBasisPoints:z.number().int().min(0).max(10_000),taxCents:cents,tipCents:cents,totalCents:cents,
  lines:z.array(z.object({lineCents:cents}).passthrough()).min(1).max(50),
}).passthrough();
export type DiscountableRegisterQuote=z.infer<typeof accepted>;
export const MAX_REGISTER_DISCOUNT_CENTS=5000;
export const discountLimit=(subtotalCents:number)=>Math.min(MAX_REGISTER_DISCOUNT_CENTS,Math.floor(subtotalCents/2));
const taxOf=(taxable:number,basisPoints:number)=>Number((BigInt(taxable)*BigInt(basisPoints)+5000n)/10000n);

export function readDiscountableRegisterQuote(source:unknown):DiscountableRegisterQuote|null{
  const quote=accepted.safeParse(source);
  if(!quote.success)return null;
  const value=quote.data;
  if(value.taxableCents!==value.subtotalCents||value.lines.reduce((sum,line)=>sum+line.lineCents,0)!==value.subtotalCents||
    taxOf(value.taxableCents,value.taxBasisPoints)!==value.taxCents||
    value.taxableCents+value.taxCents+value.tipCents!==value.totalCents||value.totalCents<=0)return null;
  return value;
}

function applyFrozenReduction(quote:DiscountableRegisterQuote,amountCents:number){
  const taxableCents=quote.subtotalCents-amountCents;
  const taxCents=taxOf(taxableCents,quote.taxBasisPoints);
  return {...quote,discountCents:amountCents,taxableCents,taxCents,totalCents:taxableCents+taxCents+quote.tipCents};
}
export function frozenRegisterDiscount(quote:DiscountableRegisterQuote,amountCents:number) {
  if(!Number.isInteger(amountCents)||amountCents<1||amountCents>discountLimit(quote.subtotalCents))return null;
  return applyFrozenReduction(quote,amountCents);
}
export function frozenRegisterCompLines(quote:DiscountableRegisterQuote){
  return quote.lines.flatMap((line,index)=>line.quantity===1&&typeof line.name==='string'&&line.name.length>0&&
    line.lineCents>0&&line.lineCents<=MAX_REGISTER_DISCOUNT_CENTS&&quote.subtotalCents-line.lineCents>0
    ?[{index,name:line.name,variantName:typeof line.variantName==='string'?line.variantName:null,amountCents:line.lineCents}]
    :[]);
}
export function frozenRegisterComp(quote:DiscountableRegisterQuote,compLineIndex:number){
  const line=frozenRegisterCompLines(quote).find(row=>row.index===compLineIndex);
  return line?{...applyFrozenReduction(quote,line.amountCents),compLineIndex}:null;
}
export function frozenCompIndex(source:unknown):number|null{
  if(!source||typeof source!=='object'||!('compLineIndex' in source))return null;
  const parsed=z.number().int().min(0).max(49).safeParse(source.compLineIndex);
  return parsed.success?parsed.data:null;
}
