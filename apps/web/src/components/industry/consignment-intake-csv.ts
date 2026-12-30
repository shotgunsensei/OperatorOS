export type ConsignedDraft={title:string;sku:string;price:string;category:string;condition:string};
export type OwnedDraft={title:string;sku:string;condition:string;binCode:string;asking:string;cost:string};
const headers={consigned:['sku','title','asking_usd','condition','category'],owned:['sku','title','asking_usd','condition','bin','acquisition_cost_usd']} as const;
export function intakeCsvHeader(mode:'consigned'|'owned'){return headers[mode].join(',');}
function cells(text:string){
 const lines:string[][]=[];let row:string[]=[],cell='',quoted=false,ended=false;
 const push=()=>{row.push(cell.trim());cell='';ended=false;};
 const newline=()=>{push();lines.push(row);row=[];};
 for(let i=0;i<text.length;i++){
  const ch=text[i];
  if(quoted){if(ch==='"'){if(text[i+1]==='"'){cell+='"';i++;}else{quoted=false;ended=true;}}else{if(ch==='\r'||ch==='\n')throw Error('Multiline item fields are not supported.');cell+=ch;}continue;}
  if(ch===','){push();continue;}
  if(ch==='\r'||ch==='\n'){if(ch==='\r'&&text[i+1]==='\n')i++;newline();continue;}
  if(ended){if(ch===' ')continue;throw Error('Unexpected text after a quoted field.');}
  if(ch==='"'){if(cell.trim())throw Error('Quote must begin a CSV field.');quoted=true;continue;}
  cell+=ch;
 }
 if(quoted)throw Error('A CSV field is missing its closing quote.');
 if(cell||row.length||ended)newline();
 return lines;
}
export function parseIntakeCsv(raw:string,mode:'consigned',existingTags:readonly string[]):ConsignedDraft[];
export function parseIntakeCsv(raw:string,mode:'owned',existingTags:readonly string[]):OwnedDraft[];
export function parseIntakeCsv(raw:string,mode:'consigned'|'owned',existingTags:readonly string[]):(ConsignedDraft|OwnedDraft)[];
export function parseIntakeCsv(raw:string,mode:'consigned'|'owned',existingTags:readonly string[]):(ConsignedDraft|OwnedDraft)[]{
 if(new TextEncoder().encode(raw).length>32_768)throw Error('CSV is too large. Use at most eight rows per intake.');
 const lines=cells(raw.replace(/^\uFEFF/,''));
 if(lines.length<2||lines.length>9||lines[0].join(',')!==intakeCsvHeader(mode))throw Error('Use the exact '+mode+' column header and one to eight item rows.');
 const seen=new Set(existingTags.map(t=>t.trim().toUpperCase()));
 const text=(v:string,min:number,max:number)=>v.length>=min&&v.length<=max&&!/[\x00-\x1f\x7f]/.test(v);
 const price=(v:string,zero=false)=>/^\d{1,6}(?:\.\d{1,2})?$/.test(v)&&(zero||Number(v)>0);
 return lines.slice(1).map((line,i)=>{
  if(line.length!==headers[mode].length)throw Error('Row '+(i+2)+': wrong number of columns.');
  const [rawSku,title,asking,condition,extra,cost='']=line,sku=rawSku.toUpperCase();
  if(!/^[A-Z0-9][A-Z0-9_. /-]{0,47}$/.test(sku)||seen.has(sku)||!text(title,2,96)||!price(asking)||!['new','excellent','good','fair','needs_review'].includes(condition))throw Error('Row '+(i+2)+': check unique tag, actual title, exact price and condition. Existing shop tags cannot be reused.');
  seen.add(sku);
  if(mode==='consigned'){if(!text(extra,2,32))throw Error('Row '+(i+2)+': enter actual item category.');return {sku,title,price:asking,condition,category:extra};}
  const binCode=extra.toUpperCase();
  if(!/^[A-Z0-9][A-Z0-9_-]{0,11}(?:\/[A-Z0-9][A-Z0-9_-]{0,11}){0,3}$/.test(binCode)||!price(cost,true))throw Error('Row '+(i+2)+': enter exact receiving bin and recorded acquisition cost, including explicit zero where appropriate.');
  return {sku,title,asking,condition,binCode,cost};
 });
}
