import {HEADER,MAX_BYTES,MAX_ROWS,validPosSku} from './pos-reconciliation';
export type PosHeaderMap={profile:'item_detail'|'item_lines';transaction:number|null;line:number|null;sku:number|null;
  date:number|null;amount:number|null;tax:number|null;quantity:number|null;event:number|null;
  dateFormat:'utc_date'|'offset';moneyFormat:'decimal'|'usd_symbol'|'integer_cents'|'usd_grouped'|'signed_refund_decimal';amountBasis:'gross'|'net';saleEvent:string;refundEvent?:string;originalTransaction?:number|null;originalLine?:number|null};
type Delimiter=','|'\t'|';';
type Source={headers:string[];records:string[][];delimiter:Delimiter};
const maxColumns=100;
const key=/^[A-Za-z0-9._-]{1,64}$/;
const blocked=/(?:customer|client|e-?mail|phone|address|staff|employee|card|pan\b|bank|account|customer\s*name|notes?|description|item name|product name)/i;
export function eligiblePosHeader(v:string){
  return v.length>0&&v.length<=100&&!blocked.test(v)&&!/[\x00-\x1f\x7f@]/.test(v);
}
export function inspectMappedPos(bytes:Uint8Array):Source{
  if(!bytes.length||bytes.length>MAX_BYTES)throw Error('Choose a nonempty UTF-8 delimited register export no larger than 1,000,000 bytes.');
  const csv=new TextDecoder('utf-8',{fatal:true}).decode(bytes),records:string[][]=[];
  // Detect only from the original header record, never from transaction values.
  // A valid mapping needs at least seven distinct columns. Two candidate
  // delimiters are ambiguous, even if one happens to occur more often.
  const candidates:Delimiter[]=[',','\t',';'];const counts:Record<Delimiter,number>={',':0,'\t':0,';':0};let quoted=false;
  for(let i=0;i<csv.length;i++){const c=csv[i];if(c==='"'){if(quoted&&csv[i+1]==='"'){i++;continue;}quoted=!quoted;continue;}if(c==='\r'||c==='\n'){if(quoted)throw Error('Multiline source fields are unsupported. Original row numbers cannot be remapped safely.');break;}if(!quoted&&candidates.includes(c as Delimiter))counts[c as Delimiter]++;}
  const eligible=candidates.filter(c=>counts[c]>=6);if(eligible.length>1)throw Error('Ambiguous register export delimiter. Export one comma, tab or semicolon separated file with distinct headers.');
  const delimiter=eligible[0]??',';
  let row:string[]=[],field='',mode=0,open=false;
  const endField=()=>{row.push(field);field='';mode=0;if(row.length>maxColumns)throw Error('This mapping supports at most 100 source columns.');};
  const endRow=()=>{endField();records.push(row);row=[];open=false;
    if(records.length>MAX_ROWS+1)throw Error('This mapping supports at most 1,000 data records.');};
  for(let i=0;i<csv.length;i++){
    const c=csv[i];open=true;
    if(mode===1){
      if(c==='"'){if(csv[i+1]==='"'){field+='"';i++;}else mode=2;}
      else if(c==='\n'||c==='\r')throw Error('Multiline source fields are unsupported. Original row numbers cannot be remapped safely.');
      else field+=c;
      continue;
    }
    if(c===delimiter){endField();continue;}
    if(c==='\r'||c==='\n'){if(c==='\r'&&csv[i+1]==='\n')i++;endRow();continue;}
    if(mode===2)throw Error('Unexpected data after a CSV quote.');
    if(c==='"'){if(field)throw Error('Unexpected quote in the source CSV.');mode=1;}else field+=c;
  }
  if(mode===1)throw Error('Unclosed CSV quote.');
  if(open)endRow();
  const headers=records.shift();
  if(!headers||!records.length)throw Error('The source needs a header and one or more data rows.');
  if(new Set(headers.map(h=>h.trim().toLowerCase())).size!==headers.length)throw Error('Duplicate or ambiguous source header names are unsupported.');
  return {headers,records,delimiter};
}
const hints={transaction:['transaction id','transaction reference','order id','receipt number','source_id'],
  line:['line id','line item id','lineitem id','line identifier','line_id'],sku:['sku','lineitem sku','item sku','stock sku'],
  date:['utc timestamp','utc sale date','date','created at','sale date'],amount:['net sales','gross including tax','line total','item amount'],
  tax:['tax','line tax','item tax'],quantity:['qty','quantity','lineitem quantity'],event:['event type','transaction type','kind','type']};
export function suggestPosHeaderMap(source:Source,profile:PosHeaderMap['profile']):PosHeaderMap{
  const find=(name:keyof typeof hints)=>{
    const found=source.headers.flatMap((h,i)=>hints[name].includes(h.trim().toLowerCase())&&eligiblePosHeader(h)?[i]:[]);
    return found.length===1?found[0]:null;
  };
  const amount=find('amount');
  return {profile,transaction:find('transaction'),line:profile==='item_lines'?find('line'):null,sku:find('sku'),date:find('date'),
    amount,tax:find('tax'),quantity:find('quantity'),event:find('event'),saleEvent:profile==='item_detail'?'Payment':'sale',
    dateFormat:'utc_date',moneyFormat:'decimal',amountBasis:amount!==null&&source.headers[amount].trim().toLowerCase()==='net sales'?'net':'gross'};
}
const dateDay=(value:string)=>{
  if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return null;
  const d=new Date(value+'T00:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===value?value:null;
};
function utc(value:string,format:PosHeaderMap['dateFormat']){
  if(format==='utc_date')return dateDay(value);
  const m=/^(\d{4}-\d{2}-\d{2})[T ]([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(\.\d{1,3})?(?: ?)(Z|[+-](?:0\d|1[0-4]):?[0-5]\d)$/.exec(value);
  if(!m||!dateDay(m[1]))return null;
  const explicit=m[6].replace(':','');
  if(/^[+-]14/.test(explicit)&&! /^[+-]1400$/.test(explicit))return null;
  const zone=m[6].length===5?m[6].slice(0,3)+':'+m[6].slice(3):m[6];
  const d=new Date(m[1]+'T'+m[2]+':'+m[3]+':'+m[4]+(m[5]??'')+zone);
  return Number.isFinite(+d)?d.toISOString().slice(0,10):null;
}
function amount(value:string,format:PosHeaderMap['moneyFormat'],refund=false,tax=false){
  if(format==='integer_cents'){if(!/^\d{1,9}$/.test(value))return null;const n=Number(value);return n<=100_000_000?n:null;}
  let v=format==='usd_symbol'?(value.startsWith('$')?value.slice(1):''):value;
  // Explicit source format, never infer the currency convention from the row.
  if(format==='usd_grouped'){
    if(v.startsWith('$'))v=v.slice(1);
    if(!/^(?:\d{1,7}|[1-9]\d{0,2}(?:,\d{3}){1,2})(?:\.\d{1,2})?$/.test(v))return null;
    v=v.replaceAll(',','');
  }
  if(format==='signed_refund_decimal'){
    if(refund){
      if(v.startsWith('-'))v=v.slice(1);
      else if(!(tax&&/^0(?:\.0{1,2})?$/.test(v)))return null;
    }else if(v.startsWith('-'))return null;
  }
  if(!/^\d{1,7}(?:\.\d{1,2})?$/.test(v))return null;
  const [a,b='']=v.split('.'),n=Number(a)*100+Number(b.padEnd(2,'0'));
  return n<=100_000_000?n:null;
}
const dollars=(n:number)=>String(Math.floor(n/100))+'.'+String(n%100).padStart(2,'0');
export function normalizeMappedPos(source:Source,map:PosHeaderMap){
  const refunds=map.profile==='item_lines'&&!!map.refundEvent;
  if(map.refundEvent&&(!refunds||map.refundEvent===map.saleEvent||! /^[A-Za-z0-9 _-]{1,32}$/.test(map.refundEvent)))throw Error('Choose a distinct exact refund event and explicit original line references.');
  const indices=[map.transaction,map.sku,map.date,map.amount,map.tax,map.quantity,map.event,
    ...(map.profile==='item_lines'?[map.line]:[]),...(refunds?[map.originalTransaction,map.originalLine]:[])];
  if(indices.some(i=>typeof i!=='number'||!Number.isSafeInteger(i)||!eligiblePosHeader(source.headers[i]??''))||
    new Set(indices).size!==indices.length||!map.saleEvent.trim()||map.saleEvent.length>32||
    !/^[A-Za-z0-9 _-]+$/.test(map.saleEvent))throw Error('Select distinct non-contact columns for all required fields and an exact sales event.');
  // Exclude known transaction summary/quantity-dependent amounts. The operator
  // must select the actual one-item line total after discounts, not a unit price.
  if(/^(?:total|order total|total collected|lineitem price|gross sales|discounts|tip|fees|payment amount)$/i.test(source.headers[map.amount!].trim()))
    throw Error('Use the final one-item amount after discounts, not an order total, gross sales before discounts or a unit price.');
  const tzIndex=source.headers.findIndex(h=>['time zone','timezone','tz'].includes(h.trim().toLowerCase()));
  const currencyIndex=source.headers.findIndex(h=>['currency','currency code'].includes(h.trim().toLowerCase()));
  const repeats=new Map<string,{count:number;signatures:Set<string>}>();
  const picked=source.records.map(row=>{
    const get=(i:number|null)=>i===null?'':row[i]??'';
    const tx=get(map.transaction),sku=get(map.sku),line=map.profile==='item_detail'?sku:get(map.line);
    const selected=[tx,line,sku,get(map.date),get(map.amount),get(map.tax),get(map.quantity),get(map.event),row[tzIndex]??'',row[currencyIndex]??'',...(refunds?[get(map.originalTransaction??null),get(map.originalLine??null)]:[])];
    const shape=row.length===source.headers.length;
    if(key.test(tx)&&key.test(line)){
      const g=tx+'/'+line,prior=repeats.get(g)??{count:0,signatures:new Set<string>()};
      prior.count++;prior.signatures.add(JSON.stringify({selected,shape}));repeats.set(g,prior);
    }
    return {selected,shape};
  });
  const rowRefusals:Array<string|null>=[];
  const normalized=picked.map(({selected,shape})=>{
    const [tx,line,sku,soldOn,g,t,qty,event,tz,currency,originalTx,originalLine]=selected;
    const isRefund=refunds&&event===map.refundEvent;
    const day=utc(soldOn,map.dateFormat),amountCents=amount(g,map.moneyFormat,isRefund===true),taxCents=amount(t,map.moneyFormat,isRefund===true,true);
    const gross=amountCents!==null&&taxCents!==null?(map.amountBasis==='net'?amountCents+taxCents:amountCents):null;
    const group=repeats.get(tx+'/'+line);
    const unproven=!!group&&(group.signatures.size>1||(map.profile==='item_detail'&&group.count>1));
    // Preserve the same transaction grouping and logical row ordinal even for
    // invalid data. Repeated derived identities remain a conflict, not a dedup.
    const refusal=unproven?'Repeated source identity cannot prove one original line. Check the original references.':
      !shape?'Column count does not match the chosen header. Check this source row in the export.':
      currency&&currency!=='USD'?'Source currency is not USD. Use a USD item-detail export.':
      map.dateFormat!=='offset'&&tz&&!['UTC','GMT','+00:00','Z'].includes(tz)?'Calendar date is not declared UTC. Use a timestamp with its UTC offset.':
      qty!=='1'?'Quantity is not exactly one. Keep this row excluded.':
      event!==map.saleEvent&&!isRefund?'Event does not match a selected sale or supported refund value. Other events stay excluded.':
      isRefund&&(!key.test(originalTx??'')||!key.test(originalLine??''))?'Refund needs exact original transaction and line references.':
      !isRefund&&refunds&&(originalTx||originalLine)?'A sale must not have an original refund reference.':
      day===null?'Date does not match the selected UTC format. Check the original date column.':
      amountCents===null?(map.moneyFormat==='signed_refund_decimal'?'Item amount does not match the selected USD format and event sign. Check the source amount column.':'Item amount is not in the selected unsigned USD format. Check the source amount column.'):
      taxCents===null?(map.moneyFormat==='signed_refund_decimal'?'Tax does not match the selected USD format and event sign. Check the source tax column.':'Tax is not in the selected unsigned USD format. Check the source tax column.'):
      gross===null||gross>100_000_000||gross<=taxCents?'Item total is out of range or does not exceed tax. Verify the amount and tax basis.':
      !key.test(tx)||!key.test(line)||!validPosSku(sku)?'Transaction, line or SKU is missing or not an exact supported reference.':null;
    rowRefusals.push(refusal);
    const valid=refusal===null;
    return [key.test(tx)?tx:'',key.test(line)?line:'',valid?(isRefund?'refund':'sale'):'unsupported',day??'',validPosSku(sku)?sku:'',
      valid?dollars(gross!):'',valid?dollars(taxCents!):'','USD',valid&&isRefund?originalTx:'',valid&&isRefund?originalLine:''].join(',');
  });
  const bytes=new TextEncoder().encode([HEADER,...normalized].join('\n'));
  return {bytes,normalized,picked,rowRefusals};
}
async function sha(value:string){
  const result=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
  return Array.from(new Uint8Array(result),b=>b.toString(16).padStart(2,'0')).join('');
}
export async function buildMappedPosCommitment(source:Source,map:PosHeaderMap,mapped:ReturnType<typeof normalizeMappedPos>){
  // Field names, choices and any unmapped content stay local; the server
  // receives only commitments and the existing redacted review classifications.
  const mappingSha256=await sha(JSON.stringify({headers:source.headers,map,...(source.delimiter!==','?{delimiter:source.delimiter}:{})}));
  const rowHashes=await Promise.all(mapped.normalized.map((row,i)=>sha(JSON.stringify([mappingSha256,i+2,mapped.picked[i],row]))));
  const normalizedRowsSha256=await sha(JSON.stringify(rowHashes));
  return {mappingSha256,normalizedRowsSha256,rowHashes};
}

// Portable mapping definition for repeat exports; only specifically selected
// header names and explicit format choices, never rows, values, file names,
// source IDs, commitments or a claim that the next file has been reviewed.
const templateFields=['transaction','line','sku','date','amount','tax','quantity','event','originalTransaction','originalLine'] as const;
type TemplateField=typeof templateFields[number];
export type PosMappingTemplate={format:'consignment-pos-mapping-v1';profile:PosHeaderMap['profile'];columns:Record<TemplateField,string|null>;dateFormat:PosHeaderMap['dateFormat'];moneyFormat:PosHeaderMap['moneyFormat'];amountBasis:PosHeaderMap['amountBasis'];saleEvent:string;refundEvent:string|null};
const templateKeys=['format','profile','columns','dateFormat','moneyFormat','amountBasis','saleEvent','refundEvent'].sort().join(',');
const fieldKeys=[...templateFields].sort().join(',');
function templateShape(raw:unknown):PosMappingTemplate {
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).sort().join(',')!==templateKeys)throw Error('Choose a supported register mapping template.');
 const t=raw as PosMappingTemplate;
 if(t.format!=='consignment-pos-mapping-v1'||!['item_detail','item_lines'].includes(t.profile)||!['utc_date','offset'].includes(t.dateFormat)||!['decimal','usd_symbol','integer_cents','usd_grouped','signed_refund_decimal'].includes(t.moneyFormat)||!['gross','net'].includes(t.amountBasis)||typeof t.saleEvent!=='string'||!/^[A-Za-z0-9 _-]{1,32}$/.test(t.saleEvent)||!t.saleEvent.trim()||t.refundEvent!==null&&(t.profile!=='item_lines'||typeof t.refundEvent!=='string'||!/^[A-Za-z0-9 _-]{1,32}$/.test(t.refundEvent)||!t.refundEvent.trim()||t.refundEvent===t.saleEvent)||!t.columns||typeof t.columns!=='object'||Array.isArray(t.columns)||Object.keys(t.columns).sort().join(',')!==fieldKeys)throw Error('Mapping template contains an unsupported profile or format.');
 const required=new Set<TemplateField>(['transaction','sku','date','amount','tax','quantity','event',...(t.profile==='item_lines'?['line' as const]:[]),...(t.refundEvent?['originalTransaction' as const,'originalLine' as const]:[])]);
 const names:string[]=[];
 for(const k of templateFields){const v=t.columns[k];if(required.has(k)){if(typeof v!=='string'||!eligiblePosHeader(v))throw Error('A required selected header is absent or unsupported.');names.push(v.trim().toLowerCase());}else if(v!==null)throw Error('Mapping template contains an unexpected column.');}
 if(new Set(names).size!==names.length)throw Error('Mapping template contains duplicate source identities.');
 return t;
}
export function createPosMappingTemplate(source:Source,map:PosHeaderMap):PosMappingTemplate {
 // Use the same native parser as fresh review before a template can be saved.
 normalizeMappedPos(source,map);
 const required=new Set<TemplateField>(['transaction','sku','date','amount','tax','quantity','event',...(map.profile==='item_lines'?['line' as const]:[]),...(map.refundEvent?['originalTransaction' as const,'originalLine' as const]:[])]);
 const columns=Object.fromEntries(templateFields.map(k=>[k,required.has(k)?source.headers[map[k] as number]:null])) as PosMappingTemplate['columns'];
 return templateShape({format:'consignment-pos-mapping-v1',profile:map.profile,columns,dateFormat:map.dateFormat,moneyFormat:map.moneyFormat,amountBasis:map.amountBasis,saleEvent:map.saleEvent,refundEvent:map.refundEvent||null});
}
export function readPosMappingTemplate(text:string):PosMappingTemplate {
 if(text.length<1||text.length>16_384)throw Error('Choose a nonempty register mapping JSON no larger than 16 KB.');
 try{return templateShape(JSON.parse(text));}catch(e){throw Error(e instanceof Error&&!(e instanceof SyntaxError)?e.message:'Invalid register mapping JSON.');}
}
export function applyPosMappingTemplate(source:Source,raw:PosMappingTemplate):PosHeaderMap {
 const t=templateShape(raw),selected=Object.fromEntries(templateFields.map(k=>{
  const h=t.columns[k];if(h===null)return [k,null];
  // Exact labels only. Accept reordered columns but never fuzzy-match or
  // substitute a different financial field.
  const matches=source.headers.flatMap((name,index)=>name===h&&eligiblePosHeader(name)?[index]:[]);
  if(matches.length!==1)throw Error('Exact selected header missing or ambiguous: '+h+'. Review the new file manually.');
  return [k,matches[0]];
 })) as Record<TemplateField,number|null>;
 const map:PosHeaderMap={profile:t.profile,...selected,dateFormat:t.dateFormat,moneyFormat:t.moneyFormat,amountBasis:t.amountBasis,saleEvent:t.saleEvent,...(t.refundEvent?{refundEvent:t.refundEvent}:{})};
 normalizeMappedPos(source,map);return map;
}
