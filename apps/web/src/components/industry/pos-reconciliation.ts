/** Normalized POS CSV v1. Pure preview only: never adjusts stock, a ledger or a payout. */
import { encodeConsignmentPosEvidence, type ConsignmentPosReason } from '@operatoros/sdk/consignment-pos-evidence';
export const HEADER='source_id,line_id,kind,date,sku,gross,tax,currency,original_id,original_line';
export const MAX_BYTES=1_000_000, MAX_ROWS=1_000;
type Flag='reviewed'|'duplicate'|'conflict'|'invalid'|'unresolved';
export type Line={line:number; key:string; sku:string; flag:Flag; reason:ConsignmentPosReason; detail:string; basis:number};
type Sale={key:string; sku:string; kind:'sale'|'refund'; day:string; gross:number; tax:number; original:string};
export type Review={lines:Line[]; reviewed:number; duplicate:number; conflict:number; invalid:number; unresolved:number; saleBasisCents:number; refundBasisCents:number};
const ident=/^[a-zA-Z0-9._-]{1,64}$/;
// Preserve the legacy normalized ID format and support the actual native receiving
// tags with embedded spaces or slashes. Transaction and line IDs stay strict.
export const validPosSku=(value:string)=>ident.test(value)||/^[A-Za-z0-9][A-Za-z0-9_. /-]{0,47}$/.test(value)&&value.trim()===value;
export function consignedPosSkus(records:readonly {kind:string;data:{sku?:unknown}}[]){
 const physical=records.filter(r=>['stock_item','owned_stock_item'].includes(r.kind)&&typeof r.data.sku==='string'),counts=new Map<string,number>();
 for(const row of physical){const key=String(row.data.sku).trim().toUpperCase();counts.set(key,(counts.get(key)??0)+1);}
 return physical.filter(r=>r.kind==='stock_item').flatMap(r=>{const sku=String(r.data.sku);return (counts.get(sku.trim().toUpperCase())??0)>1?[sku,sku]:[sku];});
}
const fail=(m:string):never=>{throw new Error(m)};
function cents(s:string){
  if(!/^\d{1,7}(?:\.\d{1,2})?$/.test(s))return fail('Use unsigned decimal USD amounts with up to two decimal places.');
  const [a,b='']=s.split('.'), n=Number(a)*100+Number(b.padEnd(2,'0'));
  if(n>100_000_000)return fail('A single amount exceeds $1,000,000.');return n;
}
function rows(text:string){
  const result:string[][]=[]; let row:string[]=[],field='',mode=0,open=false;
  const end=()=>{row.push(field);result.push(row);row=[];field='';mode=0;open=false;if(result.length>MAX_ROWS+1)fail('Limit: 1,000 data rows.');};
  for(let i=0;i<text.length;i++){
    const c=text[i]; open=true;
    if(mode===1){if(c==='"'){if(text[i+1]==='"'){field+='"';i++;}else mode=2;}else if(c==='\n'||c==='\r')fail('Multiline values are not supported in this format.');else field+=c;continue;}
    if(c===','){row.push(field);field='';mode=0;if(row.length>10)fail('Too many columns.');continue;}
    if(c==='\r'||c==='\n'){if(c==='\r'&&text[i+1]==='\n')i++;end();continue;}
    if(mode===2)fail('Unexpected character after a quoted field.');
    if(c==='"'){if(field)fail('Unexpected quote inside a field.');mode=1;}else field+=c;
  }
  if(mode===1)fail('Unclosed quoted field.');if(open)end();return result;
}
function parse(r:string[]):Sale{
  if(r.length!==10)return fail('Expected exactly ten columns.');
  const [tx,line,kind,day,sku,g,t,ccy,orig,origLine]=r;
  if(![tx,line].every(v=>ident.test(v))||!validPosSku(sku))return fail('Invalid transaction ID, line ID, or SKU.');
  if(kind!=='sale'&&kind!=='refund')return fail('Kind must be sale or refund.');
  const dt=new Date(day+'T00:00:00Z');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isFinite(+dt)||dt.toISOString().slice(0,10)!==day)return fail('Use a real date in YYYY-MM-DD format.');
  if(ccy!=='USD')return fail('Only USD is supported.');
  const gross=cents(g),tax=cents(t); if(gross<=tax)return fail('Gross must exceed tax.');
  if(kind==='sale'?(orig!==''||origLine!==''):(!ident.test(orig)||!ident.test(origLine)))return fail('Sales must not reference an original; refunds must include both original IDs.');
  return {key:tx+'/'+line,sku,kind,day,gross,tax,original:kind==='refund'?orig+'/'+origLine:''};
}
export function previewPos(bytes:Uint8Array, inventorySkus:readonly string[]):Review{
  if(!bytes.length||bytes.byteLength>MAX_BYTES)fail('Choose a nonempty CSV of at most 1,000,000 bytes.');
  let csv:string;try{csv=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{return fail('CSV must be UTF-8 encoded.');}
  const [header,...input]=rows(csv);
  if(!header||header.length!==10||header.some((f,i)=>f!==HEADER.split(',')[i]))fail('Header does not match normalized POS CSV v1.');
  if(!input.length)fail('There are no transaction lines in this file.');
  const skus=new Map<string,number>();for(const s of inventorySkus)skus.set(s,(skus.get(s)??0)+1);
  const lines:Line[]=[],parsed:(Sale|undefined)[]=[],groups=new Map<string,number[]>();
  for(const [i,r] of input.entries()){
    const key=ident.test(r[0]??'')&&ident.test(r[1]??'')?r[0]+'/'+r[1]:'';
    const line:Line={line:i+2,key,sku:validPosSku(r[4]??'')?r[4]:'',flag:'reviewed',reason:'matched',detail:'File and inventory matched',basis:0};
    try{parsed[i]=parse(r);}catch(e){line.flag='invalid';line.reason='invalid';line.detail=e instanceof Error?e.message:'Invalid line.';}
    if(key){const g=groups.get(key)??[];g.push(i);groups.set(key,g);} lines.push(line);
  }
  const mark=(i:number,flag:Flag,reason:ConsignmentPosReason,detail:string)=>{lines[i].flag=flag;lines[i].reason=reason;lines[i].detail=detail;};
  for(const ids of groups.values()){
    const [first,...rest]=ids; const signature=JSON.stringify(parsed[first]);
    if(rest.length&&ids.some(i=>!parsed[i]||JSON.stringify(parsed[i])!==signature)){
      ids.forEach(i=>mark(i,'conflict','changed','Same transaction/line ID has incompatible source content.'));continue;
    }
    rest.forEach(i=>mark(i,'duplicate','repeated','Repeat of row '+(first+2)+' in this file; excluded from totals.'));
  }
  const saleBySku=new Map<string,number[]>();
  parsed.forEach((p,i)=>{if(!p||lines[i].flag!=='reviewed')return;
    if(skus.get(p.sku)!==1)mark(i,'unresolved',skus.has(p.sku)?'ambiguous_sku':'missing_sku',skus.has(p.sku)?'Multiple inventory items use this SKU.':'SKU not found in this workspace.');
    else if(p.kind==='sale'){const g=saleBySku.get(p.sku)??[];g.push(i);saleBySku.set(p.sku,g);}
  });
  for(const ids of saleBySku.values())if(ids.length>1)ids.forEach(i=>mark(i,'unresolved','resale','Multiple distinct sales use one inventory lifecycle; review the resale mapping.'));
  const refunds=new Map<string,number[]>();
  parsed.forEach((p,i)=>{if(!p||p.kind!=='refund'||lines[i].flag!=='reviewed')return;
    const n=groups.get(p.original)?.[0],s=n===undefined?undefined:parsed[n];
    if(n===undefined||!s||s.kind!=='sale'||lines[n].flag!=='reviewed'||s.sku!==p.sku||p.day<s.day){
      mark(i,'unresolved','origin','No matching, eligible original sale in this file; verify the original receipt, SKU and date.');return;
    }
    const g=refunds.get(p.original)??[];g.push(i);refunds.set(p.original,g);
  });
  for(const [k,ids] of refunds){const sale=parsed[groups.get(k)![0]]!;
    const tax=ids.reduce((v,i)=>v+parsed[i]!.tax,0);
    const basis=ids.reduce((v,i)=>v+parsed[i]!.gross-parsed[i]!.tax,0);
    if(tax>sale.tax||basis>sale.gross-sale.tax)ids.forEach(i=>mark(i,'unresolved','refund_cap','Combined refund tax or proceeds exceed the original sale.'));
  }
  const review:Review={lines,reviewed:0,duplicate:0,conflict:0,invalid:0,unresolved:0,saleBasisCents:0,refundBasisCents:0};
  lines.forEach((l,i)=>{review[l.flag]++;if(l.flag!=='reviewed')return;const p=parsed[i]!,v=p.gross-p.tax;l.basis=p.kind==='sale'?v:-v;if(p.kind==='sale')review.saleBasisCents+=v;else review.refundBasisCents+=v;});
  return review;
}
/** Reconciliation estimate only. Round each item's net (after all accepted refunds) once. */
export function estimatePosAllocation(review: Review, inventory: readonly {sku:string;shareBps:unknown}[]) {
  const shares = new Map<string, number[]>();
  for (const {sku,shareBps} of inventory) {
    const values = shares.get(sku) ?? [];
    values.push(typeof shareBps==='number' && Number.isInteger(shareBps) && shareBps>=0 && shareBps<=10_000 ? shareBps : -1);
    shares.set(sku, values);
  }
  const net = new Map<string,number>();
  for (const line of review.lines) if (line.flag==='reviewed') net.set(line.sku,(net.get(line.sku)??0)+line.basis);
  let allocatedBasisCents=0, consignorCents=0, unallocatedItems=0;
  for (const [sku,basis] of net) {
    const candidates=shares.get(sku);
    if (!candidates || candidates.length!==1 || candidates[0]<0 || basis<0) {
      unallocatedItems++;
      continue;
    }
    allocatedBasisCents+=basis;
    consignorCents+=Math.floor((basis*candidates[0]+5000)/10_000);
  }
  return {allocatedBasisCents,consignorCents,shopCents:allocatedBasisCents-consignorCents,allocatedItems:net.size-unallocatedItems,unallocatedItems};
}
export function evidenceReceiptData(p:Review,sourceSha256:string){
  return {...receiptData(p,sourceSha256),...encodeConsignmentPosEvidence(p.lines)};
}
export function receiptData(p:Review,sourceSha256:string){
  return {sourceSha256,totalRows:p.lines.length,reviewed:p.reviewed,duplicates:p.duplicate,conflicts:p.conflict,invalid:p.invalid,unresolved:p.unresolved,saleBasisCents:p.saleBasisCents,refundBasisCents:p.refundBasisCents};
}
/** Read exact positive-row identifiers after rechecking the unchanged normalized input. No raw file is uploaded. */
export function positivePosReferences(bytes:Uint8Array,inventorySkus:readonly string[]){
 const preview=previewPos(bytes,inventorySkus),[, ...input]=rows(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
 return preview.lines.filter(line=>line.flag==='reviewed'&&line.basis>0).map(line=>({rowNumber:line.line,sku:line.sku,basisCents:line.basis,sourceSaleOn:input[line.line-2][3],externalReference:input[line.line-2][0]}));
}

/** Exact original refund transaction and sale references, from the same locally verified file. */
export function negativePosReferences(bytes:Uint8Array,inventorySkus:readonly string[]){
 const preview=previewPos(bytes,inventorySkus),[, ...input]=rows(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
 return preview.lines.filter(line=>line.flag==='reviewed'&&line.basis<0).map(line=>({rowNumber:line.line,sku:line.sku,basisCents:line.basis,sourceRefundOn:input[line.line-2][3],refundReference:input[line.line-2][0],originalReference:input[line.line-2][8]}));
}

/** Compare two explicitly selected originals from the same register/account.
 * Row positions only leave this pure in-memory comparison. This is not a
 * historical ledger and does not authorize reposting or deleting transactions. */
export function comparePosOriginals(first:Uint8Array,second:Uint8Array){
 function index(bytes:Uint8Array){
  if(!bytes.length||bytes.length>MAX_BYTES)fail('Choose a nonempty normalized original of at most 1 MB.');
  const [header,...input]=rows(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  if(!header||header.join(',')!==HEADER||!input.length)fail('Both originals must use normalized POS CSV v1.');
  const matches=new Map<string,{line:number;signature:string|null}[]>();let invalid=0;
  for(const [i,r] of input.entries()){
   const key=ident.test(r[0]??'')&&ident.test(r[1]??'')?r[0]+'/'+r[1]:null;
   let signature:string|null=null;try{signature=JSON.stringify(parse(r));}catch{invalid++;}
   if(key){const group=matches.get(key)??[];group.push({line:i+2,signature});matches.set(key,group);}
  }
  return {matches,invalid,rowCount:input.length};
 }
 const a=index(first),b=index(second),overlap:{firstRows:number[];secondRows:number[];classification:'identical_source_line'|'changed_or_ambiguous'}[]=[];
 for(const [key,left] of a.matches){const right=b.matches.get(key);if(!right)continue;const all=[...left,...right],signature=all[0].signature;overlap.push({firstRows:left.map(x=>x.line),secondRows:right.map(x=>x.line),classification:signature!==null&&all.every(x=>x.signature===signature)?'identical_source_line':'changed_or_ambiguous'});}
 return {overlap,firstCount:a.rowCount,secondCount:b.rowCount,firstInvalid:a.invalid,secondInvalid:b.invalid};
}
