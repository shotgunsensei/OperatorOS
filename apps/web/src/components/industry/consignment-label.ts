// Full-ASCII emulation is intentionally out of scope: use standard Code 39.
const alphabet='0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%';
const codes=[
  0x034,0x121,0x061,0x160,0x031,0x130,0x070,0x025,0x124,0x064,
  0x109,0x049,0x148,0x019,0x118,0x058,0x00d,0x10c,0x04c,0x01c,
  0x103,0x043,0x142,0x013,0x112,0x052,0x007,0x106,0x046,0x016,
  0x181,0x0c1,0x1c0,0x091,0x190,0x0d0,0x085,0x184,0x0c4,0x0a8,0x0a2,0x08a,0x02a,
];
const normalize=(value:string)=>value.trim().toUpperCase();
export function matchConsignmentTag<T extends {data: {sku?:unknown}}>(rows: readonly T[], input:string) {
  const sku=normalize(input);
  return sku ? rows.filter(row=>typeof row.data.sku==='string'&&normalize(row.data.sku)===sku) : [];
}
export function stockTagBarcode(input:string) {
  const value=normalize(input);
  if(!/^[0-9A-Z. $/+%\-]{1,32}$/.test(value)||!/^[\x20-\x7e]+$/.test(input))return null;
  let width=12;
  const bars:Array<{x:number;width:number}>=[];
  const framed=[0x094,...[...value].map(ch=>codes[alphabet.indexOf(ch)]),0x094];
  for(const [index,code] of framed.entries()){
    for(let position=0;position<9;position++){
      const size=code&(1<<(8-position))?3:1;
      if(position%2===0)bars.push({x:width,width:size});
      width+=size;
    }
    if(index!==framed.length-1)width+=1;
  }
  return { value, width:width+12, bars };
}
const html=(value:string)=> value.replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]??char));
// A 4 × 2-inch sheet with 3 mm margins has 95.6 mm of usable width.
const thermalContentWidthMm=95.6;
export function canPrintThermalStockTag(sku:string):boolean {
  const barcode=stockTagBarcode(sku);
  return barcode!==null&&barcode.width/4<=thermalContentWidthMm;
}
function labelArticle(name:string,sku:string,price:string){
  const barcode=stockTagBarcode(sku);
  const image=barcode ? '<svg role="img" aria-label="Code 39 barcode" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '+barcode.width+' 48" width="'+(barcode.width/4)+'mm" height="12mm" shape-rendering="crispEdges">'+
    barcode.bars.map(bar=>'<rect x="'+bar.x+'" y="0" width="'+bar.width+'" height="48"/>').join('')+'</svg>'
    : '<small>Text-only tag. A barcode requires 1–32 standard Code 39 characters.</small>';
  return '<article><strong>'+html(name)+'</strong><span>SKU '+html(sku)+'</span>'+image+'<strong>'+html(price)+'</strong></article>';
}
function labelEnvelope(articles:string,format:'standard'|'thermal',batch:boolean){
  const standardStyle='html{color:#000;background:#fff;font:14px system-ui}body{margin:12mm}article{border:1px solid;display:inline-grid;gap:2mm;padding:3mm;justify-items:start}strong,span{overflow-wrap:anywhere;max-width:90mm}svg{display:block}p{margin:0 0 4mm}@media print{body{margin:0}p{display:none}article{break-inside:avoid}}';
  const thermalStyle='@page{size:101.6mm 50.8mm;margin:0}html{color:#000;background:#fff;font:12px system-ui}body{margin:0}article{box-sizing:border-box;width:101.6mm;height:50.8mm;padding:3mm;display:grid;gap:1.5mm;align-content:center;justify-items:start;break-inside:avoid;overflow:hidden}strong,span{overflow-wrap:anywhere}strong:first-child{line-height:4mm;max-height:8mm;overflow:hidden}span{font:11px monospace}svg{display:block}p{margin:3mm}@media print{p{display:none}}';
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'+
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">'+
    '<title>Consignment stock tag</title><style>'+(format==='thermal'?thermalStyle:standardStyle)+(batch?'@media print{article:not(:last-child){break-after:page}}':'')+'</style></head><body>'+
    (format==='thermal'?'<p>Select 4 × 2-inch label stock and print at 100%. Check alignment on one label first.</p>':'<p>Print at actual size (100%).</p>')+articles+'</body></html>';
}
export function consignmentLabelDocument(name:string,sku:string,price:string):string;
export function consignmentLabelDocument(name:string,sku:string,price:string,format:'standard'|'thermal'):string|null;
export function consignmentLabelDocument(name:string,sku:string,price:string,format:'standard'|'thermal'='standard') {
  if(format==='thermal'&&!canPrintThermalStockTag(sku))return null;
  return labelEnvelope(labelArticle(name,sku,price),format,false);
}
export type BatchLabelFormat='standard'|'thermal'|'letter';
const letterCss='@page{size:letter;margin:12.7mm 6.35mm}html{color:#000;background:#fff;font:12px system-ui}body{margin:0}p{margin:3mm}section.sheet{display:grid;grid-template-columns:repeat(2,101.6mm);grid-auto-rows:50.8mm;justify-content:center;gap:0;margin:0 auto;width:203.2mm}article,.empty,.calibration{box-sizing:border-box;width:101.6mm;height:50.8mm;padding:3mm;display:grid;gap:1.5mm;align-content:center;justify-items:start;break-inside:avoid;overflow:hidden}article{outline:1px dotted #999;outline-offset:-1px}strong,span{overflow-wrap:anywhere}strong:first-child{line-height:4mm;max-height:8mm;overflow:hidden}span{font:11px monospace}svg{display:block}.calibration{border:1px dashed #555;align-content:start}section.sheet:not(:last-child){break-after:page}@media print{p.screen{display:none}}';
function letterEnvelope(sheets:string,calibration=false){
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; style-src &apos;unsafe-inline&apos;; base-uri &apos;none&apos;; form-action &apos;none&apos;"><title>Consignment '+(calibration?'label calibration':'Letter cut-sheet')+'</title><style>'+letterCss+'</style></head><body><p class="screen">US Letter, portrait, at 100% actual size. Disable browser headers and footers; use the document margins. This is a generic 2-column cut-sheet, not a guaranteed pre-cut label product. Print and measure a blank calibration sheet first. Only use matching stock after checking its physical alignment.</p>'+sheets+'</body></html>';
}
/** Local ruler/outline only: no stock identifier or barcode can be mistaken for an item. */
export function consignmentLetterCalibrationDocument(){
 const cells=Array.from({length:10},(_,i)=>'<div class="calibration"><strong>Calibration cell '+(i+1)+'</strong><small>4 × 2 in · not a stock tag</small><svg width="80mm" height="18mm" viewBox="0 0 80 18" xmlns="http://www.w3.org/2000/svg" aria-label="One inch ruler"><path d="M3 5H28.4M3 2V8M28.4 2V8" stroke="#000" stroke-width=".25" fill="none"/><text x="3" y="13" font-size="3.2">25.4 mm / one inch</text></svg></div>').join('');
 return letterEnvelope('<section class="sheet">'+cells+'</section>',true);
}
export function consignmentLabelBatchDocument(lines:ReadonlyArray<{title:string;sku:string;price:string}>,format:BatchLabelFormat='thermal',firstCell=1,minimum:1|2=2):string|null {
  if(lines.length<minimum||lines.length>(format==='letter'?12:8)||(format!=='standard'&&lines.some(line=>!canPrintThermalStockTag(line.sku)))||
    new Set(lines.map(line=>normalize(line.sku))).size!==lines.length)return null;
  if(format==='letter'){
    if(!Number.isInteger(firstCell)||firstCell<1||firstCell>10)return null;
    const cells=[...Array.from({length:firstCell-1},()=>'<div class="empty" aria-hidden="true"></div>'),...lines.map(line=>labelArticle(line.title,line.sku,line.price))];
    const sheets=[];for(let i=0;i<cells.length;i+=10)sheets.push('<section class="sheet">'+cells.slice(i,i+10).join('')+'</section>');
    return letterEnvelope(sheets.join(''));
  }
  return labelEnvelope(lines.map(line=>labelArticle(line.title,line.sku,line.price)).join(''),format,true);
}

// Standard Code 128 symbol widths (indices are symbol values 0–106).
// Set B preserves the printable original SKU; no transformation or alias.
const code128Widths='212222,222122,222221,121223,121322,131222,122213,122312,132212,221213,221312,231212,112232,122132,122231,113222,123122,123221,223211,221132,221231,213212,223112,312131,311222,321122,321221,312212,322112,322211,212123,212321,232121,111323,131123,131321,112313,132113,132311,211313,231113,231311,112133,112331,132131,113123,113321,133121,313121,211331,231131,213113,213311,213131,311123,311321,331121,312113,312311,332111,314111,221411,431111,111224,111422,121124,121421,141122,141221,112214,112412,122114,122411,142112,142211,241211,221114,413111,241112,134111,111242,121142,121241,114212,124112,124211,411212,421112,421211,212141,214121,412121,111143,111341,131141,114113,114311,411113,411311,113141,114131,311141,411131,211412,211214,211232,2331112'.split(',');
export function stockTagCode128(sku:string){
 if(!/^[\x20-\x7e]{1,48}$/.test(sku)||sku.trim()!==sku)return null;
 const data=Array.from(sku,ch=>ch.charCodeAt(0)-32),start=104;
 const checksum=(start+data.reduce((sum,value,i)=>sum+value*(i+1),0))%103;
 const symbols=[start,...data,checksum,106],bars:Array<{x:number;width:number}>=[];let width=10;
 for(const value of symbols){const pattern=code128Widths[value];if(!pattern)return null;for(const [i,n] of Array.from(pattern).entries()){const size=Number(n);if(i%2===0)bars.push({x:width,width:size});width+=size;}}
 return {value:sku,width:width+10,bars,checksum};
}
/** Wide paper label only. Preserve .25mm modules plus quiet zones; do not
 * shrink to fit narrow media, and do not claim printer/reader acceptance. */
export function consignmentWideCode128LabelDocument(name:string,sku:string,price:string){
 return consignmentWideCode128BatchDocument([{title:name,sku,price}],1);
}
export function consignmentWideCode128BatchDocument(lines:ReadonlyArray<{title:string;sku:string;price:string}>,minimum:1|2=2){
 if(lines.length<minimum||lines.length>8||new Set(lines.map(line=>normalize(line.sku))).size!==lines.length)return null;
 const articles=[];
 for(const {title,sku,price} of lines){
  const barcode=stockTagCode128(sku);if(!barcode||barcode.width/4>172)return null;
  const image='<svg role="img" aria-label="Code 128 barcode" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '+barcode.width+' 64" width="'+barcode.width/4+'mm" height="16mm" shape-rendering="crispEdges">'+barcode.bars.map(b=>'<rect x="'+b.x+'" y="0" width="'+b.width+'" height="64"/>').join('')+'</svg>';
  articles.push('<article><strong>'+html(title)+'</strong><span>SKU '+html(sku)+'</span>'+image+'<strong>'+html(price)+'</strong></article>');
 }
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; style-src &apos;unsafe-inline&apos;; base-uri &apos;none&apos;; form-action &apos;none&apos;"><title>Wide stock barcode labels</title><style>@page{size:letter;margin:10mm}body{margin:0;font:14px system-ui;color:#000;background:#fff}article{width:180mm;max-width:100%;box-sizing:border-box;border:1px solid;padding:3mm;margin:0 0 2mm;display:grid;gap:2mm;justify-items:start;overflow-wrap:anywhere;break-inside:avoid}svg{display:block}@media print{p{display:none}}</style></head><body><p>Wide Code 128 labels: print at 100% actual size on full sheet (not 4 × 2-inch stock). Verify scanner acceptance before attaching to the physical items.</p>'+articles.join('')+'</body></html>';
}
