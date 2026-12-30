import type {quoteRegisterMenuSelection} from '@operatoros/sdk/food-register-pricing';
import type {FoodRegisterOrderInput} from '@/lib/auth';

export type HeldAttempt={id:string;order:FoodRegisterOrderInput;quote:ReturnType<typeof quoteRegisterMenuSelection>;pickup?:{stopId:string;planRevision:number;slotStart:string}};
const obj=(value:unknown):Record<string,unknown>|null=>
  value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
const money=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<=999_999_999;
const same=(a:Record<string,unknown>,b:Record<string,unknown>,fields:string[])=>fields.every(field=>a[field]===b[field]);

/** Verify the immutable order against the locally pinned shared-SDK quote.
 * A later valid partial payment, void or discount may belong to this same
 * original ticket. Confirmation never records another cash tender. */
export function exactHeldQuote(value:unknown,attempt:HeldAttempt,station:string,drawer:string){
  const row=obj(value),expected=attempt.quote;
  if(!row||row.id!==attempt.id||row.stationId!==station||row.drawerId!==drawer||
    row.menuId!==attempt.order.expectedMenuId||row.channel!==attempt.order.channel||row.note!==attempt.order.note.trim()||
    typeof row.version!=='number'||!Number.isSafeInteger(row.version)||row.version<1||!money(row.remainingCents)||
    (row.voidedAt!==null&&(typeof row.voidedAt!=='string'||!Number.isFinite(Date.parse(row.voidedAt)))))return false;
  const expectedStop=attempt.order.stopMenu,actualStop=obj(row.stopMenu);
  if(expectedStop?(!actualStop||Object.keys(actualStop).length!==4||!same(actualStop,expectedStop,['stopId','planRevision','windowStart','windowEnd'])):row.stopMenu!==undefined)return false;
  const quote=obj(row.quote);
  if(!quote||!Array.isArray(quote.lines)||quote.lines.length!==expected.lines.length||
    quote.subtotalCents!==expected.subtotalCents||quote.taxBasisPoints!==expected.taxBasisPoints||
    quote.tipCents!==expected.tipCents||!money(quote.discountCents)||quote.discountCents>expected.subtotalCents||
    !money(quote.taxableCents)||!money(quote.taxCents)||!money(quote.totalCents))return false;
  const taxable=expected.subtotalCents-quote.discountCents;
  const tax=Math.floor((taxable*expected.taxBasisPoints+5000)/10000);
  if(quote.taxableCents!==taxable||quote.taxCents!==tax||quote.totalCents!==taxable+tax+expected.tipCents||
    row.remainingCents>quote.totalCents)return false;
  if(quote.compLineIndex!==undefined){
    const index=quote.compLineIndex;
    if(typeof index!=='number'||!Number.isSafeInteger(index)||index<0||index>=expected.lines.length||
      quote.discountCents!==expected.lines[index].lineCents||quote.discountCents<=0)return false;
  }
  if(row.version===1&&(row.voidedAt!==null||quote.discountCents!==0||row.remainingCents!==expected.totalCents))return false;
  const lines=quote.lines;
  return expected.lines.every((line,i)=>{
    const actual=obj(lines[i]);
    if(!actual||!same(actual,line,['itemId','variantId','name','variantName','allergyNotes','prepLane','quantity','baseCents','unitCents','lineCents'])||
      !Array.isArray(actual.modifiers)||actual.modifiers.length!==line.modifiers.length)return false;
    return line.modifiers.every((mod,j)=>{
      const observed=obj((actual.modifiers as unknown[])[j]);
      return !!observed&&same(observed,mod,['id','name','cents']);
    });
  });
}
