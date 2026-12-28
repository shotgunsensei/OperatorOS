export type PilotIdentity={tenantId:string;identityBinding:string;role:'preparer'|'reviewer'};
export type Scope={tenantId:string;fund:'operating'|'reserve';period:string};
export type Side='debit'|'credit';
export type AccountKind='asset'|'liability'|'equity'|'income'|'expense';
export type Line={accountId:string;side:Side;cents:number};
export type Opening={id:string;kind:AccountKind;bank:boolean;openingCents:number};
export type Adjustment={sourceDigest:string;cents:number};
export type Command=
 |{type:'open';chartVersion:number;policyDigest:string;openingSourceDigest:string;accounts:Opening[]}
 |{type:'review-opening';openingDigest:string}
 |{type:'entry';sourceDigest:string;lines:Line[]}
 |{type:'reverse';originalId:string;entryDigest:string;sourceDigest:string}
 |{type:'review-entry';entryId:string;entryDigest:string}
 |{type:'reconcile';accountId:string;statementDigest:string;statementEndingCents:number;adjustments:Adjustment[]}
 |{type:'prepare-close';snapshotDigest:string}
 |{type:'review-close';proposalId:string;snapshotDigest:string};
type Account=Opening&{debitCents:number;creditCents:number;balanceCents:number};
type Entry={id:string;digest:string;sourceDigest:string;reversesId:string|null;lines:Line[];reviewed:boolean};
type Reconciliation={accountId:string;bookCents:number;statementEndingCents:number|null;adjustmentCents:number|null;adjustments:Adjustment[];
 statementDigest:string|null;state:'missing'|'stale'|'balanced';receiptId:string|null};
type Seal={id:string;snapshotDigest:string};
export type Report={scope:Scope;chartVersion:number;policyDigest:string;openingSourceDigest:string;accounts:Account[];
 totals:{debits:number;credits:number};assets:number;liabilities:number;equity:number;movementIncome:number;movementExpense:number;netIncome:number;
 reviewedEntries:number;pendingEntries:number;openingDigest:string;openingReviewed:boolean;entries:Entry[];
 reconciliation:Reconciliation[];snapshotDigest:string|null;closeProposal:Seal|null;closed:Seal|null;
 status:'sealed-preview'|'ready-for-close-review'|'incomplete-preview';noPosting:true;noAccountingReplacement:true};
export type Pending={requestId:string;commandDigest:string;identity:PilotIdentity;scope:Scope};
export const hash=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
export const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
export const month=(v:unknown):v is string=>typeof v==='string'&&/^20\d\d-(0[1-9]|1[0-2])$/.test(v);
export const code=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(v);
const integer=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v);
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const kinds=['asset','liability','equity','income','expense'];
const asc=(a:string,b:string)=>a<b?-1:a>b?1:0;
const sorted=<T>(rows:T[],key:(row:T)=>string)=>[...rows].sort((a,b)=>asc(key(a),key(b)));
export const sameScope=(a:unknown,b:Scope)=>object(a)&&a.tenantId===b.tenantId&&a.fund===b.fund&&a.period===b.period;
export const sameIdentity=(a:PilotIdentity|null,b:PilotIdentity)=>a?.tenantId===b.tenantId&&a.identityBinding===b.identityBinding&&a.role===b.role;
export const validPilotIdentity=(a:unknown):a is PilotIdentity=>object(a)&&uuid(a.tenantId)&&code(a.identityBinding)&&['preparer','reviewer'].includes(String(a.role));
export const validScope=(a:Scope)=>uuid(a.tenantId)&&['operating','reserve'].includes(a.fund)&&month(a.period);
export function cents(value:string,allowNegative=false):number|null{
 const pattern=allowNegative?/^-?(?:0|[1-9]\d{0,6})(?:\.\d{1,2})?$/:/^(?:0|[1-9]\d{0,6})(?:\.\d{1,2})?$/;
 if(!pattern.test(value.trim()))return null;
 const neg=value.trim().startsWith('-'),[whole,frac='']=value.trim().replace(/^-/,'').split('.');
 const n=Number(whole)*100+Number(frac.padEnd(2,'0'));return Number.isSafeInteger(n)&&n<=999999999?(neg?-n:n):null;
}
const canonical=(x:unknown):string=>{
 if(Array.isArray(x))return '['+x.map(canonical).join(',')+']';
 if(object(x))return '{'+Object.keys(x).sort(asc).map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}';
 const value=JSON.stringify(x);if(value===undefined)throw Error('Invalid command');return value;
};
export function canonicalCommand(command:Command){
 if(command.type==='open')return {...command,accounts:sorted(command.accounts,x=>x.id)};
 if(command.type==='entry')return {...command,lines:sorted(command.lines,x=>x.accountId)};
 if(command.type==='reconcile')return {...command,adjustments:sorted(command.adjustments,x=>x.sourceDigest)};
 return command;
}
export async function commandDigest(command:Command){
 const data=new TextEncoder().encode(canonical(canonicalCommand(command)));
 const digest=await crypto.subtle.digest('SHA-256',data);return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
}
export function markerKey(scope:Scope){return 'operatoros:hoa-journal-close:'+JSON.stringify([scope.tenantId,scope.fund,scope.period]);}
export function parseMarker(raw:string|null,scope:Scope,identity:PilotIdentity):Pending|null{
 if(raw===null)return null;const item:unknown=JSON.parse(raw);
 if(!object(item)||Object.keys(item).length!==4||!uuid(item.requestId)||!hash(item.commandDigest)||!sameScope(item.scope,scope)||
  !validPilotIdentity(item.identity)||!sameIdentity(item.identity,identity))throw Error('Original request belongs to another scope or identity.');
 return {requestId:item.requestId,commandDigest:item.commandDigest,identity,scope};
}
const bounded=(v:unknown):v is number=>integer(v)&&Math.abs(v)<=999999999;
export function normalizeOpening(rows:Opening[]):Opening[]|null{
 if(rows.length<2||rows.length>100||new Set(rows.map(r=>r.id)).size!==rows.length||
   rows.some(r=>!code(r.id)||!kinds.includes(r.kind)||typeof r.bank!=='boolean'||r.bank&&r.kind!=='asset'||!bounded(r.openingCents)||
     (['income','expense'].includes(r.kind)&&r.openingCents!==0))||!rows.some(r=>r.bank)||rows.reduce((s,r)=>s+r.openingCents,0)!==0)return null;
 return sorted(rows,x=>x.id);
}
export function normalizeLines(rows:Line[],accounts:Account[]):Line[]|null{
 if(rows.length<2||rows.length>8||new Set(rows.map(r=>r.accountId)).size!==rows.length||
   rows.some(r=>!r||typeof r!=='object'||!accounts.some(a=>a.id===r.accountId)||!['debit','credit'].includes(r.side)||!bounded(r.cents)||r.cents<=0))return null;
 const debits=rows.filter(r=>r.side==='debit').reduce((n,r)=>n+r.cents,0);
 return debits<=999999999&&debits===rows.filter(r=>r.side==='credit').reduce((n,r)=>n+r.cents,0)?sorted(rows,x=>x.accountId):null;
}
export function normalizeAdjustments(rows:Adjustment[],statementDigest:string):Adjustment[]|null{
 if(rows.length>30||new Set(rows.map(r=>r.sourceDigest)).size!==rows.length||
  rows.some(r=>!hash(r.sourceDigest)||r.sourceDigest===statementDigest||!bounded(r.cents)||r.cents===0))return null;
 return sorted(rows,x=>x.sourceDigest);
}
const seal=(v:unknown)=>v===null||object(v)&&uuid(v.id)&&hash(v.snapshotDigest);
function typedAccount(x:unknown):x is Account{return object(x)&&code(x.id)&&kinds.includes(String(x.kind))&&typeof x.bank==='boolean'&&(!x.bank||x.kind==='asset')&&
 bounded(x.openingCents)&&integer(x.debitCents)&&x.debitCents>=0&&integer(x.creditCents)&&x.creditCents>=0&&integer(x.balanceCents)&&
 x.balanceCents===x.openingCents+x.debitCents-x.creditCents;}
function typedEntry(x:unknown):x is Entry{return object(x)&&uuid(x.id)&&hash(x.digest)&&hash(x.sourceDigest)&&(x.reversesId===null||uuid(x.reversesId))&&
 typeof x.reviewed==='boolean'&&Array.isArray(x.lines);}
function typedReconciliation(x:unknown):x is Reconciliation{return object(x)&&code(x.accountId)&&integer(x.bookCents)&&
 (x.statementEndingCents===null||bounded(x.statementEndingCents))&&(x.adjustmentCents===null||integer(x.adjustmentCents))&&
 Array.isArray(x.adjustments)&&x.adjustments.every(a=>object(a)&&hash(a.sourceDigest)&&bounded(a.cents)&&a.cents!==0)&&
 (x.statementDigest===null||hash(x.statementDigest))&&(x.receiptId===null||uuid(x.receiptId))&&['missing','stale','balanced'].includes(String(x.state));}
export function parseReport(value:unknown,scope:Scope):Report|null{
 if(!object(value)||!sameScope(value.scope,scope)||value.noPosting!==true||value.noAccountingReplacement!==true||
   !integer(value.chartVersion)||value.chartVersion<1||!hash(value.policyDigest)||!hash(value.openingSourceDigest)||!hash(value.openingDigest)||typeof value.openingReviewed!=='boolean'||
   !Array.isArray(value.accounts)||value.accounts.length<2||value.accounts.length>100||!value.accounts.every(typedAccount)||
   !Array.isArray(value.entries)||value.entries.length>2000||!value.entries.every(typedEntry)||
   !Array.isArray(value.reconciliation)||!value.reconciliation.every(typedReconciliation)||!object(value.totals)||
   !integer(value.reviewedEntries)||!integer(value.pendingEntries)||!integer(value.assets)||!integer(value.liabilities)||!integer(value.equity)||
   !integer(value.movementIncome)||!integer(value.movementExpense)||!integer(value.netIncome)||!integer(value.totals.debits)||!integer(value.totals.credits)||
   !(value.snapshotDigest===null||hash(value.snapshotDigest))||!seal(value.closeProposal)||!seal(value.closed)||
   !['sealed-preview','ready-for-close-review','incomplete-preview'].includes(String(value.status)))return null;
 const r=value as unknown as Report;
 const chart=r.accounts.map(({id,kind,bank,openingCents})=>({id,kind,bank,openingCents}));
 if(!normalizeOpening(chart)||new Set(r.entries.map(e=>e.id)).size!==r.entries.length||new Set(r.entries.map(e=>e.sourceDigest)).size!==r.entries.length||
  r.entries.some(e=>!normalizeLines(e.lines,r.accounts)))return null;
 const approved=r.entries.filter(e=>e.reviewed), pending=r.entries.length-approved.length;
 if(r.pendingEntries!==pending||r.reviewedEntries!==approved.length)return null;
 for(const a of r.accounts){
  const rows=approved.flatMap(e=>e.lines).filter(l=>l.accountId===a.id);
  if(a.debitCents!==rows.filter(x=>x.side==='debit').reduce((s,x)=>s+x.cents,0)||a.creditCents!==rows.filter(x=>x.side==='credit').reduce((s,x)=>s+x.cents,0))return null;
 }
 for(const e of r.entries.filter(e=>e.reversesId!==null)){
  const original=r.entries.find(x=>x.id===e.reversesId&&x.reviewed&&x.reversesId===null);
  if(!original||r.entries.filter(x=>x.reversesId===original.id).length!==1||e.lines.length!==original.lines.length||
    e.lines.some(l=>!original.lines.some(o=>o.accountId===l.accountId&&o.cents===l.cents&&o.side!==l.side)))return null;
 }
 const banks=r.accounts.filter(a=>a.bank);
 if(banks.length!==r.reconciliation.length||new Set(r.reconciliation.map(x=>x.accountId)).size!==banks.length)return null;
 for(const bank of banks){
  const item=r.reconciliation.find(x=>x.accountId===bank.id);
  if(!item||item.bookCents!==bank.balanceCents)return null;
  if(item.state==='missing'){if(item.statementEndingCents!==null||item.adjustmentCents!==null||item.adjustments.length||item.statementDigest!==null||item.receiptId!==null)return null;}
  else if(item.statementEndingCents===null||item.adjustmentCents===null||!item.statementDigest||!item.receiptId||
   !normalizeAdjustments(item.adjustments,item.statementDigest)||item.adjustments.reduce((s,x)=>s+x.cents,0)!==item.adjustmentCents||
   item.state==='balanced'&&item.statementEndingCents+item.adjustmentCents!==item.bookCents)return null;
 }
 const kind=(k:AccountKind)=>r.accounts.filter(a=>a.kind===k).reduce((s,a)=>s+a.balanceCents,0);
 if(r.assets!==kind('asset')||r.liabilities!==-kind('liability')||r.equity!==-kind('equity')||r.movementIncome!==-kind('income')||r.movementExpense!==kind('expense')||
  r.netIncome!==r.movementIncome-r.movementExpense||r.totals.debits!==r.accounts.reduce((s,a)=>s+Math.max(0,a.balanceCents),0)||
  r.totals.credits!==r.accounts.reduce((s,a)=>s+Math.max(0,-a.balanceCents),0)||r.totals.debits!==r.totals.credits||r.assets!==r.liabilities+r.equity+r.netIncome)return null;
 const ready=r.openingReviewed&&!r.pendingEntries&&r.reconciliation.every(x=>x.state==='balanced');
 if((r.snapshotDigest!==null)!==ready||r.status!==(r.closed?'sealed-preview':ready?'ready-for-close-review':'incomplete-preview')||
  r.closed&&(!r.closeProposal||r.closed.snapshotDigest!==r.snapshotDigest||r.closeProposal.snapshotDigest!==r.closed.snapshotDigest))return null;
 return r;
}
export function acceptedReceipt(value:unknown,pending:Pending){
 if(!object(value)||!object(value.receipt)||value.receipt.id!==pending.requestId||value.receipt.commandDigest!==pending.commandDigest||
  !hash(value.receipt.digest)||!integer(value.receipt.sequence)||value.receipt.sequence<1||value.receipt.sequence>5000)return null;
 const report=parseReport(value.report,pending.scope);
 return report?{report,receipt:{id:pending.requestId,sequence:value.receipt.sequence,digest:value.receipt.digest,commandDigest:pending.commandDigest}}:null;
}


type WorksheetRow={accountId:string;kind:AccountKind;openingDebitCents:number;openingCreditCents:number;movementDebitCents:number;
 movementCreditCents:number;endingDebitCents:number;endingCreditCents:number};
type WorksheetColumns=Omit<WorksheetRow,'accountId'|'kind'>;
const columns=['openingDebitCents','openingCreditCents','movementDebitCents','movementCreditCents','endingDebitCents','endingCreditCents'] as const;
export const draftWorksheetNotice='Reviewed draft worksheet only. Unposted, not audited, not certified, not a close or accounting replacement.';
export type ReviewedWorksheet={scope:Scope;chartVersion:number;policyDigest:string;openingSourceDigest:string;openingDigest:string;
 rows:WorksheetRow[];totals:WorksheetColumns;assets:number;liabilities:number;equity:number;movementIncome:number;movementExpense:number;netIncome:number;
 reconciliationCurrent:number;reconciliationRequired:number;entries:{id:string;digest:string;sourceDigest:string}[];exactReadKey:string};
/** Projection of one exact, independently reviewed signed report. No chart mapping,
 * additional accounting policy, unreviewed movement, or bank/close action. */
export function reviewedWorksheet(value:unknown,scope:Scope):ReviewedWorksheet|null{
 const report=parseReport(value,scope);
 if(!report||!report.openingReviewed||report.pendingEntries!==0)return null;
 const rows=sorted(report.accounts,x=>x.id).map(a=>({
  accountId:a.id,kind:a.kind,openingDebitCents:Math.max(0,a.openingCents),
  openingCreditCents:Math.max(0,-a.openingCents),movementDebitCents:a.debitCents,movementCreditCents:a.creditCents,
  endingDebitCents:Math.max(0,a.balanceCents),endingCreditCents:Math.max(0,-a.balanceCents),
 }));
 const totals:WorksheetColumns={openingDebitCents:0,openingCreditCents:0,movementDebitCents:0,movementCreditCents:0,endingDebitCents:0,endingCreditCents:0};
 for(const row of rows)for(const column of columns)totals[column]+=row[column];
 if(columns.some(column=>!Number.isSafeInteger(totals[column])||totals[column]<0)||
   totals.openingDebitCents!==totals.openingCreditCents||totals.movementDebitCents!==totals.movementCreditCents||
   totals.endingDebitCents!==report.totals.debits||totals.endingCreditCents!==report.totals.credits||
   totals.endingDebitCents!==totals.endingCreditCents)return null;
 let exactReadKey:string;try{exactReadKey=canonical(report);}catch{return null;}
 return {scope,chartVersion:report.chartVersion,policyDigest:report.policyDigest,openingSourceDigest:report.openingSourceDigest,
  openingDigest:report.openingDigest,rows,totals,assets:report.assets,liabilities:report.liabilities,equity:report.equity,
  movementIncome:report.movementIncome,movementExpense:report.movementExpense,netIncome:report.netIncome,
  reconciliationCurrent:report.reconciliation.filter(x=>x.state==='balanced').length,reconciliationRequired:report.reconciliation.length,
  entries:report.entries.map(e=>({id:e.id,digest:e.digest,sourceDigest:e.sourceDigest})),
  // Memory-only exact source/state comparison. Never persist this opaque
  // canonical representation (it includes financial evidence).
  exactReadKey};
}
const csvCell=(value:string|number)=>{
 if(typeof value==='number'){
  if(!Number.isSafeInteger(value))throw Error('Invalid worksheet amount');
  return String(value);
 }
 // Account codes can legally begin with a hyphen. Prevent spreadsheet
 // formula interpretation without altering actual numeric cent fields.
 const text=/^[=+\-@\t\r\n]/.test(value)?"'"+value:value;
 return '"'+text.replaceAll('"','""')+'"';
};
/** Local-only export, constructed from an exact re-read after explicit click. */
export function reviewedWorksheetCsv(sheet:ReviewedWorksheet){
 const labels=['record','tenant_id','fund','period','chart_version','policy_sha256','opening_evidence_sha256','opening_sha256',
  'account_or_entry','account_kind','opening_debit_cents','opening_credit_cents','reviewed_debit_cents','reviewed_credit_cents',
  'ending_debit_cents','ending_credit_cents','entry_sha256','entry_source_sha256','reconciliation_current_of_required','notice'];
 const prefix=[sheet.scope.tenantId,sheet.scope.fund,sheet.scope.period,sheet.chartVersion,sheet.policyDigest,sheet.openingSourceDigest,sheet.openingDigest];
 const status=sheet.reconciliationCurrent+'/'+sheet.reconciliationRequired;
 const values=(row:WorksheetColumns)=>columns.map(c=>row[c]);
 const rows:(string|number)[][]=[labels,
  ...sheet.rows.map(row=>['account',...prefix,row.accountId,row.kind,...values(row),'','',status,draftWorksheetNotice]),
  ['totals',...prefix,'','',...values(sheet.totals),'','',status,draftWorksheetNotice],
  ...sheet.entries.map(entry=>['reviewed_entry',...prefix,entry.id,'','','','','','','',entry.digest,entry.sourceDigest,status,draftWorksheetNotice])];
 if(rows.some(row=>row.length!==labels.length))throw Error('Invalid worksheet columns');
 return rows.map(row=>row.map(csvCell).join(',')).join('\r\n')+'\r\n';
}