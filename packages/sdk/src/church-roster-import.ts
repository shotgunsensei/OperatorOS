export const CHURCH_ROSTER_LIMIT=100;
export const CHURCH_ROSTER_FILE_LIMIT=65_536;
export type ChurchRosterRow={name:string;team:string};
export type ChurchRosterColumns={name:number|null;team:number|null};
export type ChurchRosterProposal={name:string;team:string;action:'add'|'existing'|'repeated'};
type Csv={headers:string[];rows:string[][]};

function rosterField(value:string,min:number,max:number) {
  if(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value))throw new Error('Check the volunteer name and team fields.');
  const result=value.normalize('NFKC').trim().replace(/\s+/gu,' ');
  if(result.length<min||result.length>max)throw new Error('Check the volunteer name and team lengths.');
  return result;
}

export function normalizeChurchRosterRow(row:ChurchRosterRow):ChurchRosterRow {
  return {name:rosterField(row.name,2,160),team:rosterField(row.team,1,90)};
}

export function parseChurchRosterCsv(input:string):Csv {
  if(input.length>CHURCH_ROSTER_FILE_LIMIT)throw new Error('Choose a CSV no larger than 64 KB.');
  const text=input.replace(/^\uFEFF/,'');
  let field='',row:string[]=[],quoted=false,closed=false;
  const records:string[][]=[];
  const pushField=()=>{
    row.push(field);
    if(row.length>32)throw new Error('Use a CSV with at most 32 columns.');
    field='';closed=false;
  };
  const pushRecord=()=>{
    pushField();
    if(row.some(cell=>cell.trim()))records.push(row);
    if(records.length>CHURCH_ROSTER_LIMIT+1)throw new Error('Import no more than 100 volunteer rows at a time.');
    row=[];
  };
  for(let i=0;i<text.length;i++) {
    const char=text[i];
    if(quoted) {
      if(char==='"') {
        if(text[i+1]==='"') {field+='"';i++;}
        else {quoted=false;closed=true;}
      } else field+=char;
    } else if(char===',')pushField();
    else if(char==='\n'||char==='\r') {
      if(char==='\r'&&text[i+1]==='\n')i++;
      pushRecord();
    } else if(char==='"'&&!closed&&!field)quoted=true;
    else {
      if(closed||char==='"')throw new Error('Check the CSV quotes.');
      field+=char;
    }
  }
  if(quoted)throw new Error('A CSV field has an unclosed quote.');
  if(field||row.length||closed)pushRecord();
  const [headers,...rows]=records;
  if(!headers||headers.length<2||!rows.length)throw new Error('Use a CSV with headers and at least one volunteer row.');
  if(rows.some(row=>row.length!==headers.length))throw new Error('Each CSV row must have the same number of columns as the headers.');
  return {headers,rows};
}

export function guessChurchRosterColumns(headers:readonly string[]):ChurchRosterColumns {
  const canonical=headers.map(header=>header.normalize('NFKC').toLowerCase().trim().replace(/[_-]/g,' ').replace(/\s+/gu,' '));
  const pick=(names:string[])=>{
    const matches=canonical.flatMap((header,idx)=>names.includes(header)?[idx]:[]);
    return matches.length===1?matches[0]:null;
  };
  return {name:pick(['volunteer','volunteer name','name','full name','person','member']),
    team:pick(['team','ministry','serve team','department','volunteer team'])};
}

export function mapChurchRosterCsv(csv:Csv,columns:{name:number;team:number}) {
  if(![columns.name,columns.team].every(i=>Number.isInteger(i)&&i>=0&&i<csv.headers.length)||columns.name===columns.team)
    throw new Error('Choose different name and team columns.');
  return csv.rows.map((row,index)=>{
    try {return normalizeChurchRosterRow({name:row[columns.name],team:row[columns.team]});}
    catch {throw new Error('Check the name and team on volunteer row '+(index+1)+'.');}
  });
}

const rosterKey=(row:ChurchRosterRow)=>JSON.stringify([row.name.normalize('NFKC').trim().replace(/\s+/gu,' ').toLowerCase(),
  row.team.normalize('NFKC').trim().replace(/\s+/gu,' ').toLowerCase()]);

export function planChurchRoster(input:readonly ChurchRosterRow[],existing:readonly ChurchRosterRow[]):ChurchRosterProposal[] {
  if(!input.length||input.length>CHURCH_ROSTER_LIMIT)throw new Error('Choose between 1 and 100 volunteer rows.');
  const roster=new Set(existing.map(rosterKey));
  const seen=new Set<string>();
  return input.map(raw=>{
    const row=normalizeChurchRosterRow(raw);
    const key=rosterKey(row);
    const action=seen.has(key)?'repeated':roster.has(key)?'existing':'add';
    seen.add(key);
    return {...row,action};
  });
}
