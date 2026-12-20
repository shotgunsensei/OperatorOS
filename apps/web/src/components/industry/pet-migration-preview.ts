export const PET_PREVIEW_MAX_BYTES=256*1024;
const MAX_ROWS=500;
const columns={
  kind:['type','record_type'],
  ref:['reference','external_ref'],
  household:['household_ref','household_reference'],
  pet:['pet_ref','pet_reference'],
  name:['name','display_name'],
  species:['species','pet_species'],
  credits:['opening_credits','open_credits'],
} as const;
type Column=keyof typeof columns;
type PreviewRow={line:number;reference:string;kind:string;status:'ready'|'duplicate'|'blocked'|'incomplete';detail:string};
type Source={line:number;raw:Record<Column,string>;preview:PreviewRow;reason:string};
type CsvRow={line:number;fields:string[]};
const refPattern=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
function readCsv(input:string):CsvRow[]{
  const text=input.replace(/^\uFEFF/,'');
  if(text.length>PET_PREVIEW_MAX_BYTES)throw new Error('Use a CSV file no larger than 256 KiB.');
  const rows:CsvRow[]=[];
  let fields:string[]=[],field='',line=1,start=1,quoted=false,closed=false;
  const cell=()=>{
    fields.push(field);field='';closed=false;
    if(fields.length>7)throw new Error('Unexpected columns on CSV line '+start+'.');
  };
  const record=()=>{
    cell();
    if(fields.some(value=>value.trim()!=='')){
      rows.push({line:start,fields});
      if(rows.length>MAX_ROWS+1)throw new Error('Preview up to 500 data rows at a time.');
    }
    fields=[];start=line+1;
  };
  for(let i=0;i<text.length;i++){
    const ch=text[i];
    if(quoted){
      if(ch==='"'&&text[i+1]==='"'){field+='"';i++;}
      else if(ch==='"'){quoted=false;closed=true;}
      else{field+=ch;if(ch==='\n'||(ch==='\r'&&text[i+1]!=='\n'))line++;}
      continue;
    }
    if(ch==='"'&&!closed&&!field){quoted=true;continue;}
    if(ch===','){cell();continue;}
    if(ch==='\r'||ch==='\n'){
      if(ch==='\r'&&text[i+1]==='\n')i++;
      record();line++;continue;
    }
    if(closed||ch==='"')throw new Error('Malformed CSV quoting on line '+start+'.');
    field+=ch;
  }
  if(quoted)throw new Error('Unfinished quoted field on CSV line '+start+'.');
  if(fields.length||field||closed)record();
  return rows;
}
function validName(value:string){
  return value.trim().length>0&&value.trim().length<=100&&!/[\x00-\x1f\x7f]/.test(value)&&!/^[=+@-]/.test(value.trim());
}
function explain(row:Record<Column,string>){
  if(!refPattern.test(row.ref))return 'Supply a case-sensitive source reference of 1–64 letters, numbers, dots, dashes, or underscores.';
  if(row.kind==='household'){
    if(!validName(row.name))return 'Supply a plain household display name (1–100 characters).';
    if(row.household||row.pet||row.species||row.credits)return 'Households must leave pet, species, credit, and parent columns empty.';
  }else if(row.kind==='pet'){
    if(!validName(row.name))return 'Supply a plain pet display name (1–100 characters).';
    if(!refPattern.test(row.household))return 'A pet needs its household source reference.';
    if(!['Dog','Cat','Other'].includes(row.species))return 'Pet species must be Dog, Cat, or Other.';
    if(row.pet||row.credits)return 'Pets must leave pet-reference and opening-credit columns empty.';
  }else if(row.kind==='open_credit'){
    if(!refPattern.test(row.pet))return 'Opening credits need the pet source reference.';
    if(!/^(?:[1-9]\d{0,2}|1000)$/.test(row.credits))return 'Opening credits must be a positive whole number from 1 to 1000.';
    if(row.household||row.name||row.species)return 'Opening-credit rows must leave household, name, and species columns empty.';
  }else return 'Use record type household, pet, or open_credit.';
  return '';
}

export function previewPetMigration(input:string){
  const [header,...raw]=readCsv(input);
  if(!header||!raw.length)throw new Error('Add a mapped header and at least one data row.');
  const names=header.fields.map(value=>value.trim().toLowerCase());
  const mapped=(Object.entries(columns) as [Column,readonly string[]][]).map(([key,aliases])=>{
    const indices=names.flatMap((n,index)=>aliases.includes(n)?[index]:[]);
    if(indices.length!==1)throw new Error('Missing or ambiguous '+aliases[0]+' column. Use one approved header per field.');
    return {key,index:indices[0],header:names[indices[0]],canonical:aliases[0]};
  });
  if(names.length!==mapped.length)throw new Error('Remove unsupported columns before previewing.');
  const sources:Source[]=raw.map(row=>{
    const values=Object.fromEntries(mapped.map(({key,index})=>[key,row.fields[index]??''])) as Record<Column,string>;
    const reason=row.fields.length!==mapped.length?'This line does not have seven fields.':explain(values);
    return {line:row.line,raw:values,preview:{line:row.line,kind:['household','pet','open_credit'].includes(values.kind)?values.kind:'Unknown',
      reference:refPattern.test(values.ref)?values.ref:'—',status:reason?'blocked':'ready',detail:reason},reason};
  });
  const candidates=new Map<string,Source[]>();
  for(const source of sources){
    if(!refPattern.test(source.raw.ref))continue;
    const group=candidates.get(source.raw.ref)??[];
    group.push(source);candidates.set(source.raw.ref,group);
  }
  const retained=new Map<string,Source>();
  for(const [ref,group] of candidates){
    const [first,...repeats]=group;
    const match=(other:Source)=>!first.reason&&!other.reason&&JSON.stringify(first.raw)===JSON.stringify(other.raw);
    if(repeats.some(row=>!match(row))){
      for(const item of group)Object.assign(item.preview,{status:'blocked',detail:'Conflicting rows use the same exact source reference.'});
      continue;
    }
    if(!first.reason)retained.set(ref,first);
    for(const item of repeats)Object.assign(item.preview,{status:'duplicate',detail:'Exact repeat of line '+first.line+'; not counted twice.'});
  }
  const incomplete=(item:Source,detail:string)=>Object.assign(item.preview,{status:'incomplete',detail});
  for(const item of retained.values()){
    if(item.raw.kind!=='pet')continue;
    const parent=retained.get(item.raw.household);
    if(parent?.raw.kind!=='household')incomplete(item,'No consistent household row with that exact reference.');
  }
  const byPet=new Map<string,Source[]>();
  for(const item of retained.values()){
    if(item.raw.kind!=='open_credit')continue;
    const pet=retained.get(item.raw.pet);
    if(pet?.raw.kind!=='pet'||pet.preview.status!=='ready'){
      incomplete(item,'No complete pet and household evidence for that exact reference.');
      continue;
    }
    const group=byPet.get(item.raw.pet)??[];
    group.push(item);byPet.set(item.raw.pet,group);
  }
  for(const group of byPet.values())if(group.length>1)
    for(const item of group)Object.assign(item.preview,{status:'blocked',detail:'Multiple opening balances for this pet. Provide one documented balance.'});
  for(const item of retained.values()){
    if(item.preview.status!=='ready')continue;
    item.preview.detail=item.raw.kind==='open_credit'?'Opening balance present; source funds/service terms not verified.':'Source reference and required fields are consistent.';
  }
  const rows=sources.map(({preview})=>preview);
  const counts={ready:0,duplicate:0,blocked:0,incomplete:0};
  for(const row of rows)counts[row.status]++;
  const totals={households:0,pets:0,openingCredits:0};
  for(const item of retained.values())if(item.preview.status==='ready'){
    if(item.raw.kind==='household')totals.households++;
    if(item.raw.kind==='pet')totals.pets++;
    if(item.raw.kind==='open_credit')totals.openingCredits+=Number(item.raw.credits);
  }
  return {rows,counts,totals,headers:mapped.map(({header,canonical})=>({header,canonical}))};
}


// Use only parser-derived line numbers, status and its static diagnostic text.
// References, filenames, display names, amounts and tenant data stay out.
export function petMigrationCorrectionsCsv(preview:ReturnType<typeof previewPetMigration>){
  const quote=(value:string)=>'"'+value.replaceAll('"','""')+'"';
  const rows=preview.rows.filter(row=>row.status==='blocked'||row.status==='incomplete');
  return ['source_line,review_status,correction',
    ...rows.map(row=>[row.line,row.status,quote(row.detail)].join(','))].join('\r\n')+'\r\n';
}

export const petMigrationControlKeys=['households','pets','openingCredits'] as const;
type ControlKey=typeof petMigrationControlKeys[number];
export type PetMigrationControls=Record<ControlKey,string>;

/** Compare against independently obtained source control totals, never tenant data. */
export function comparePetMigrationTotals(preview:Pick<ReturnType<typeof previewPetMigration>,'counts'|'totals'>,
  expected:PetMigrationControls){
  const value=(key:ControlKey)=>Number(expected[key]);
  if(petMigrationControlKeys.some(key=>!/^(?:0|[1-9][0-9]*)$/.test(expected[key])||expected[key].trim()!==expected[key]||!Number.isSafeInteger(value(key))))
    return {status:'invalid'} as const;
  const difference={
    households:preview.totals.households-value('households'),
    pets:preview.totals.pets-value('pets'),
    openingCredits:preview.totals.openingCredits-value('openingCredits'),
  };
  if(preview.counts.incomplete||preview.counts.blocked)return {status:'unresolved',difference} as const;
  return {status:petMigrationControlKeys.some(key=>difference[key]!==0)?'different':'matched',difference} as const;
}

export type PetMigrationRowFilter=ReturnType<typeof previewPetMigration>['rows'][number]['status']|'all'|'corrections';
export function selectPetMigrationRows(preview:Pick<ReturnType<typeof previewPetMigration>,'rows'>,
  filter:PetMigrationRowFilter,sourceLine:string){
  const line=Number(sourceLine);
  if(sourceLine!==''&&(!/^[1-9][0-9]*$/.test(sourceLine)||!Number.isSafeInteger(line)||line<2))
    return {invalidLine:true,rows:[]};
  const rows=preview.rows.filter(row=>(sourceLine===''||row.line===line)&&
    (filter==='all'||(filter==='corrections'?(row.status==='blocked'||row.status==='incomplete'):row.status===filter)));
  return {invalidLine:false,rows};
}
