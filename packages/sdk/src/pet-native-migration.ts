/** Native intake is intentionally smaller than the local migration dry run.
 * No credit or payment data may enter this write-capable import. */
export const PET_NATIVE_IMPORT_MAX_BYTES=64*1024;
export const PET_NATIVE_IMPORT_MAX_ROWS=100;
export const petImportReference=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
export const petImportUuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const aliases={
 kind:['type','record_type'],ref:['reference','external_ref'],householdRef:['household_ref','household_reference'],
 name:['name','display_name'],species:['species','pet_species'],nativeId:['native_id'],petRef:['pet_ref','pet_reference'],
 credits:['opening_credits','open_credits'],
} as const;
type Column=keyof typeof aliases;
type Csv={line:number;fields:string[]};
export type PetImportSource={line:number;kind:'household'|'pet';ref:string;householdRef:string;name:string;species:''|'Dog'|'Cat'|'Other';nativeId:string|null};
export type PetImportPlanRow=PetImportSource&{action:'create'|'link'|'existing'|'blocked';recordId:string|null;recordVersion:number|null;reason:string};
export type PetImportPreview={tenantId:string;namespace:string;sourceDigest:string;previewDigest:string;rows:PetImportPlanRow[];
 repeated:number;households:number;pets:number;created:number;linked:number;existing:number;blocked:number;canCommit:boolean};
export type PetImportReceiptRow={ref:string;kind:'household'|'pet';nativeId:string;householdId:string|null;version:number;bindingId:string;created:boolean;newBinding:boolean};
export type PetImportReceipt={requestId:string;namespace:string;sourceDigest:string;previewDigest:string;recordedAt:string;receiptId:string;
 households:number;pets:number;repeated:number;created:number;linked:number;existing:number;rows:PetImportReceiptRow[]};

export function parseBoundedPetCsv(input:string):Csv[]{
 if(new TextEncoder().encode(input).length>PET_NATIVE_IMPORT_MAX_BYTES)throw Error('Use no more than 64 KiB of native intake CSV.');
 const text=input.replace(/^\uFEFF/,'');const rows:Csv[]=[];
 let row:string[]=[],field='',line=1,start=1,quoted=false,closed=false;
 function cell(){row.push(field);field='';closed=false;if(row.length>8)throw Error('Too many columns on source line '+start+'.');}
 function record(){cell();if(row.some(value=>value.trim()!=='')){rows.push({line:start,fields:row});if(rows.length>PET_NATIVE_IMPORT_MAX_ROWS+1)throw Error('Use at most 100 source rows per reviewed import.');}row=[];start=line+1;}
 for(let i=0;i<text.length;i++){
  const ch=text[i];
  if(quoted){if(ch==='"'&&text[i+1]==='"'){field+='"';i++;}else if(ch==='"'){quoted=false;closed=true;}else{field+=ch;if(ch==='\n'||ch==='\r'&&text[i+1]!=='\n')line++;}continue;}
  if(ch==='"'&&!closed&&!field){quoted=true;continue;}
  if(ch===','){cell();continue;}
  if(ch==='\r'||ch==='\n'){if(ch==='\r'&&text[i+1]==='\n')i++;record();line++;continue;}
  if(closed||ch==='"')throw Error('Malformed CSV quoting on source line '+start+'.');
  field+=ch;
 }
 if(quoted)throw Error('Unfinished quote on source line '+start+'.');
 if(row.length||field||closed)record();
 return rows;
}
const validName=(s:string)=>s.length>0&&s.length<=100&&!/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(s)&&!/^[=+@-]/.test(s);
export function parsePetNativeImport(input:string){
 const [header,...raw]=parseBoundedPetCsv(input);
 if(!header||!raw.length)throw Error('Add a supported header and at least one household or pet row.');
 const fields=header.fields.map(name=>name.trim().toLowerCase()),mapped=new Map<Column,number>();
 for(const [i,name] of fields.entries()){
  const key=(Object.keys(aliases) as Column[]).find(k=>(aliases[k] as readonly string[]).includes(name));
  if(!key||mapped.has(key))throw Error('Unsupported or duplicate native intake header. Remove ambiguous columns.');
  mapped.set(key,i);
 }
 if((['kind','ref','householdRef','name','species'] as Column[]).some(k=>!mapped.has(k)))throw Error('Use type, reference, household_ref, name, and species headers; native_id is optional.');
 const rows:PetImportSource[]=[],byRef=new Map<string,PetImportSource>();let repeated=0;
 for(const row of raw){
  if(row.fields.length!==fields.length)throw Error('Incorrect column count on source line '+row.line+'.');
  const get=(k:Column)=>mapped.has(k)?row.fields[mapped.get(k)!].trim():'';
  const kind=get('kind'),ref=get('ref'),householdRef=get('householdRef'),name=get('name'),species=get('species'),nativeId=get('nativeId').toLowerCase()||null;
  if(kind==='open_credit'||get('credits')||get('petRef'))throw Error('Opening credit and financial rows require separate reconciliation; remove them from this native intake batch.');
  if(!petImportReference.test(ref)||!validName(name)||nativeId&&!petImportUuid.test(nativeId))throw Error('Invalid exact source reference, plain display name or native UUID on line '+row.line+'.');
  if(kind==='household'?(householdRef!==''||species!==''):(kind!=='pet'||!petImportReference.test(householdRef)||!['Dog','Cat','Other'].includes(species)))
   throw Error('Invalid household/pet relationship or species on source line '+row.line+'.');
  const item:PetImportSource={line:row.line,kind:kind as PetImportSource['kind'],ref,householdRef,name,species:species as PetImportSource['species'],nativeId};
  const prior=byRef.get(ref);
  if(prior){
   const stable=(v:PetImportSource)=>[v.kind,v.ref,v.householdRef,v.name,v.species,v.nativeId];
   if(JSON.stringify(stable(prior))!==JSON.stringify(stable(item)))throw Error('Conflicting exact source reference on line '+row.line+'.');
   repeated++;continue;
  }
  byRef.set(ref,item);rows.push(item);
 }
 for(const row of rows)if(row.kind==='pet'&&byRef.get(row.householdRef)?.kind!=='household')throw Error('Missing exact household source row for pet on line '+row.line+'.');
 return {rows:rows.sort((a,b)=>a.kind===b.kind?(a.ref<b.ref?-1:a.ref>b.ref?1:0):a.kind==='household'?-1:1),repeated,
  households:rows.filter(row=>row.kind==='household').length,pets:rows.filter(row=>row.kind==='pet').length};
}
