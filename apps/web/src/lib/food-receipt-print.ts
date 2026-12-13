import type {FoodRegisterReceipt} from './auth';

export type ReceiptPaper=58|80;
const escapes:Record<string,string>={'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'};
const escape=(text:string)=>text.replace(/[&<>"']/g,value=>escapes[value]??value);
const format=(cents:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(cents/100);
const pair=(label:string,value:string)=>'<div class="pair"><span>'+escape(label)+'</span><span>'+escape(value)+'</span></div>';

export function foodReceiptPrintDocument(receipt:FoodRegisterReceipt,paper:ReceiptPaper):string {
  if(paper!==58&&paper!==80)throw new Error('Select 58 or 80 mm paper.');
  if(typeof receipt.issuedAt!=='string'||!Number.isFinite(Date.parse(receipt.issuedAt)))throw new Error('The original paid time is not available.');
  const paidAt=new Date(receipt.issuedAt).toISOString();
  const quote=receipt.quote;
  const discount=quote.discountCents??0;
  if(!Array.isArray(receipt.tenders)||!receipt.tenders.length||
    receipt.tenders.some(t=>![t.receivedCents,t.appliedCents,t.changeCents].every(c=>Number.isSafeInteger(c)&&c>=0)||
      t.appliedCents<=0||t.receivedCents-t.appliedCents!==t.changeCents)||
    ![receipt.totalCents,quote.totalCents,quote.tipCents,quote.taxCents,discount].every(c=>Number.isSafeInteger(c)&&c>=0)||
    receipt.totalCents!==quote.totalCents||receipt.tenders.reduce((sum,t)=>sum+BigInt(t.appliedCents),0n)!==BigInt(receipt.totalCents))
    throw new Error('The original paid totals could not be verified.');
  const lines=quote.lines.map(line=>'<section>'+
    pair(line.quantity+' × '+line.name+(line.variantName?' · '+line.variantName:''),format(line.lineCents))+
    (line.modifiers??[]).map(mod=>pair('↳ '+mod.name,format(mod.cents))).join('')+'</section>').join('');
  const tenders=receipt.tenders.map((tender,index)=>'<section>'+
    pair('Cash received #'+(index+1),format(tender.receivedCents))+
    pair('Applied',format(tender.appliedCents))+pair('Change',format(tender.changeCents))+'</section>').join('');
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'+
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">'+
    '<title>Original paid receipt</title><style>@page{margin:0}html{color:#000;background:#fff;font:10pt system-ui,sans-serif}body{box-sizing:border-box;max-width:'+paper+
    'mm;padding:2.5mm;margin:0 auto}h1{font-size:13pt;margin:0 0 2mm}p{margin:0 0 1.5mm}hr{border:0;border-top:1px dashed;margin:2mm 0}section{break-inside:avoid;margin-bottom:1.5mm}.pair{display:grid;grid-template-columns:minmax(0,1fr) max-content;gap:2mm}.pair span:first-child,p{overflow-wrap:anywhere}time{font-size:8pt}@media print{body{margin:0}}</style>'+
    '</head><body><h1>Original paid receipt</h1><p>Receipt '+escape(receipt.id)+'</p>'+
    '<p>Paid <time datetime="'+escape(paidAt)+'">'+escape(paidAt.replace('T',' ').replace('Z',' UTC'))+'</time></p><hr>'+lines+'<hr>'+
    (discount>0?pair(quote.compLineIndex===undefined?'Discount':'Item comp: '+(quote.lines[quote.compLineIndex]?.name??'one item'),'−'+format(discount)):'')+pair('Tax',format(quote.taxCents))+pair('Tip',format(quote.tipCents))+
    '<strong>'+pair('Total',format(receipt.totalCents))+'</strong><hr>'+tenders+'</body></html>';
}
