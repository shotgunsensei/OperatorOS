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
export function consignmentLabelBatchDocument(lines:ReadonlyArray<{title:string;sku:string;price:string}>,format:'standard'|'thermal'='thermal'):string|null {
  if(lines.length<2||lines.length>8||(format==='thermal'&&lines.some(line=>!canPrintThermalStockTag(line.sku)))||
    new Set(lines.map(line=>normalize(line.sku))).size!==lines.length)return null;
  return labelEnvelope(lines.map(line=>labelArticle(line.title,line.sku,line.price)).join(''),format,true);
}
