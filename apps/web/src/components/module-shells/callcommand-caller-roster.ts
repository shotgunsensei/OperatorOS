/** Parse only an operator-pasted identity roster locally, never an existing code.
 * TSV matches spreadsheet copy/paste and avoids ambiguous comma-containing names.
 * Nothing is enrolled until the existing reviewed batch is submitted. */
export type CallerRosterIdentity={name:string;email:string;company:string};
const identityText=(value:string,max:number)=>value.length>=1&&value.length<=max&&!/[\x00-\x1f\x7f]/.test(value);
export function parseCallerRoster(text:string,existingEmails:string[],available:number):{ok:true;contacts:CallerRosterIdentity[]}|{ok:false;message:string}{
 if(!Number.isSafeInteger(available)||available<1||available>12||text.length>12*550+100)return {ok:false,message:'Paste no more than the remaining twelve-row enrollment limit.'};
 const lines=text.split(/\r?\n/).map(line=>line.trimEnd()).filter(line=>line.trim()!=='');
 const first=lines[0]?.split('\t').map(value=>value.trim().toLowerCase());
 if(first?.length===3&&['name','caller name'].includes(first[0])&&['email','email address'].includes(first[1])&&['company','company name'].includes(first[2]))lines.shift();
 if(lines.length<1||lines.length>available)return {ok:false,message:'Paste one to '+available+' available identity rows.'};
 const seen=new Set(existingEmails.map(email=>email.trim().toLowerCase())),contacts:CallerRosterIdentity[]=[];
 for(const [index,line] of lines.entries()){
  const fields=line.split('\t').map(value=>value.trim());
  if(fields.length!==3)return {ok:false,message:'Row '+(index+1)+': expected only name, email and company in three tab-separated columns. Do not include support codes.'};
  const [name,rawEmail,company]=fields,email=rawEmail.toLowerCase();
  if(!identityText(name,120)||!identityText(email,254)||!identityText(company,160)||!(/^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(email)))return {ok:false,message:'Row '+(index+1)+': enter a valid caller name, email and company.'};
  if(seen.has(email))return {ok:false,message:'Row '+(index+1)+': duplicate email in this batch or current active directory.'};
  seen.add(email);contacts.push({name,email,company});
 }
 return {ok:true,contacts};
}
