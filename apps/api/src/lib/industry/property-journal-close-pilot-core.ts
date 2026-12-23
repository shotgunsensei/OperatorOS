import {createHash} from 'node:crypto';

export type Scope={tenantId:string;fund:'operating'|'reserve';period:string};
export type Role='preparer'|'reviewer';
export type Kind='asset'|'liability'|'equity'|'income'|'expense';
export type Account={id:string;kind:Kind;bank:boolean;openingCents:number};
export type Line={accountId:string;side:'debit'|'credit';cents:number};
export type Adjustment={sourceDigest:string;cents:number};
export type Command=
 |{type:'open';chartVersion:number;policyDigest:string;openingSourceDigest:string;accounts:Account[]}
 |{type:'review-opening';openingDigest:string}
 |{type:'entry';sourceDigest:string;lines:Line[]}
 |{type:'reverse';originalId:string;entryDigest:string;sourceDigest:string}
 |{type:'review-entry';entryId:string;entryDigest:string}
 |{type:'reconcile';accountId:string;statementDigest:string;statementEndingCents:number;adjustments:Adjustment[]}
 |{type:'prepare-close';snapshotDigest:string}
 |{type:'review-close';proposalId:string;snapshotDigest:string};
export type Event={id:string;actorId:string;role:Role;command:Command};
type Entry={id:string;actorId:string;sourceDigest:string;lines:Line[];reversesId:string|null;reviewedBy:string|null;digest:string};
type Reconciliation={id:string;actorId:string;accountId:string;statementDigest:string;statementEndingCents:number;adjustments:Adjustment[];balanceDigest:string};
type State={opening:Extract<Command,{type:'open'}>;openingActor:string;openingDigest:string;openingReviewer:string|null;entries:Entry[];reconciliations:Reconciliation[];closeProposal:{id:string;actorId:string;snapshotDigest:string}|null;closed:{id:string;reviewerId:string;snapshotDigest:string}|null};
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(v);
export const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const digest=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const cap=999_999_999;
const amount=(x:unknown):x is number=>Number.isSafeInteger(x)&&Math.abs(x as number)<=cap;
const object=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==='object'&&!Array.isArray(x);
const keys=(x:Record<string,unknown>,names:string[])=>Object.keys(x).length===names.length&&names.every(k=>Object.hasOwn(x,k));
const asc=(a:string,b:string)=>a<b?-1:a>b?1:0;
const canon=(x:unknown):string=>{
 if(Array.isArray(x))return '['+x.map(canon).join(',')+']';
 if(object(x))return '{'+Object.keys(x).sort(asc).map(k=>JSON.stringify(k)+':'+canon(x[k])).join(',')+'}';
 const encoded=JSON.stringify(x);if(encoded===undefined)throw Error('Invalid journal value.');return encoded;
};
export const journalDigest=(x:unknown)=>createHash('sha256').update(canon(x)).digest('hex');
export function validScope(scope:Scope){return id(scope.tenantId)&&['operating','reserve'].includes(scope.fund)&&/^20\d\d-(0[1-9]|1[0-2])$/.test(scope.period);}
function chart(input:unknown):Account[]|null{
 if(!Array.isArray(input)||input.length<2||input.length>100)return null;
 const seen=new Set<string>();const result:Account[]=[];
 for(const x of input){
  if(!object(x)||!keys(x,['id','kind','bank','openingCents'])||!id(x.id)||seen.has(x.id)||!['asset','liability','equity','income','expense'].includes(String(x.kind))||typeof x.bank!=='boolean'||!amount(x.openingCents)||
   x.bank&&x.kind!=='asset'||(['income','expense'].includes(String(x.kind))&&x.openingCents!==0))return null;
  seen.add(x.id);result.push(x as Account);
 }
 if(!result.some(row=>row.bank)||result.reduce((s,x)=>s+x.openingCents,0)!==0)return null;
 return [...result].sort((a,b)=>asc(a.id,b.id));
}
function lines(input:unknown,accounts:Account[]):Line[]|null{
 if(!Array.isArray(input)||input.length<2||input.length>8)return null;
 const seen=new Set<string>(),result:Line[]=[];
 for(const x of input){
  if(!object(x)||!keys(x,['accountId','side','cents'])||!id(x.accountId)||seen.has(x.accountId)||!accounts.some(a=>a.id===x.accountId)||
    !['debit','credit'].includes(String(x.side))||!amount(x.cents)||x.cents<=0)return null;
  seen.add(x.accountId);result.push(x as Line);
 }
 const debits=result.filter(x=>x.side==='debit').reduce((s,x)=>s+x.cents,0),credits=result.filter(x=>x.side==='credit').reduce((s,x)=>s+x.cents,0);
 return debits===credits&&debits<=cap?[...result].sort((a,b)=>asc(a.accountId,b.accountId)):null;
}
/** Strict canonical input. Only valid, bounded fields enter the immutable event log. */
export function normalizeCommand(input:unknown,accounts?:Account[]):Command|null{
 if(!object(input)||typeof input.type!=='string')return null;
 switch(input.type){
 case 'open':{
  if(!keys(input,['type','chartVersion','policyDigest','openingSourceDigest','accounts'])||!Number.isSafeInteger(input.chartVersion)||
    (input.chartVersion as number)<1||(input.chartVersion as number)>2_147_483_647||!digest(input.policyDigest)||!digest(input.openingSourceDigest))return null;
  const valid=chart(input.accounts);return valid?{...input,accounts:valid} as Command:null;
 }
 case 'review-opening':return keys(input,['type','openingDigest'])&&digest(input.openingDigest)?input as Command:null;
 case 'entry':{if(!keys(input,['type','sourceDigest','lines'])||!digest(input.sourceDigest)||!accounts)return null;
  const valid=lines(input.lines,accounts);return valid?{...input,lines:valid} as Command:null;}
 case 'reverse':return keys(input,['type','originalId','sourceDigest','entryDigest'])&&uuid(input.originalId)&&digest(input.sourceDigest)&&digest(input.entryDigest)?input as Command:null;
 case 'review-entry':return keys(input,['type','entryId','entryDigest'])&&uuid(input.entryId)&&digest(input.entryDigest)?input as Command:null;
 case 'reconcile':{
  if(!keys(input,['type','accountId','statementDigest','statementEndingCents','adjustments'])||!id(input.accountId)||!digest(input.statementDigest)||!amount(input.statementEndingCents)||!Array.isArray(input.adjustments)||input.adjustments.length>30)return null;
  const used=new Set<string>([input.statementDigest]),adj:Adjustment[]=[];
  for(const x of input.adjustments){if(!object(x)||!keys(x,['sourceDigest','cents'])||!digest(x.sourceDigest)||used.has(x.sourceDigest)||!amount(x.cents)||x.cents===0)return null;used.add(x.sourceDigest);adj.push(x as Adjustment);}
  return {...input,adjustments:adj.sort((a,b)=>asc(a.sourceDigest,b.sourceDigest))} as Command;
 }
 case 'prepare-close':return keys(input,['type','snapshotDigest'])&&digest(input.snapshotDigest)?input as Command:null;
 case 'review-close':return keys(input,['type','proposalId','snapshotDigest'])&&uuid(input.proposalId)&&digest(input.snapshotDigest)?input as Command:null;
 default:return null;
 }
}
function balance(scope:Scope,state:State){
 const approved=state.entries.filter(x=>x.reviewedBy!==null);
 const movement=new Map<string,{debitCents:number;creditCents:number}>();
 for(const entry of approved)for(const line of entry.lines){
  const total=movement.get(line.accountId)??{debitCents:0,creditCents:0};
  if(line.side==='debit')total.debitCents+=line.cents;else total.creditCents+=line.cents;
  movement.set(line.accountId,total);
 }
 const accounts=state.opening.accounts.map(a=>{
  const {debitCents,creditCents}=movement.get(a.id)??{debitCents:0,creditCents:0};
  return {...a,debitCents,creditCents,balanceCents:a.openingCents+debitCents-creditCents};
 });
 const kind=(type:Kind)=>accounts.filter(a=>a.kind===type).reduce((s,a)=>s+a.balanceCents,0);
 const movementIncome=-kind('income'),movementExpense=kind('expense');
 const totals={debits:accounts.reduce((s,a)=>s+Math.max(0,a.balanceCents),0),credits:accounts.reduce((s,a)=>s+Math.max(0,-a.balanceCents),0)};
 return {scope,accounts,totals,assets:kind('asset'),liabilities:-kind('liability'),equity:-kind('equity'),
  movementIncome,movementExpense,netIncome:movementIncome-movementExpense,
  reviewedEntries:approved.length,pendingEntries:state.entries.length-approved.length};
}
function bankDigest(scope:Scope,state:State,accountId:string){
 const report=balance(scope,state),account=report.accounts.find(a=>a.id===accountId&&a.bank);
 return account?journalDigest([scope,state.openingDigest,account,state.entries.filter(e=>e.reviewedBy&&e.lines.some(l=>l.accountId===accountId)).map(e=>[e.id,e.digest,e.reviewedBy])]):null;
}
export function journalReport(scope:Scope,state:State){
 const report=balance(scope,state);
 const reconciliation=report.accounts.filter(a=>a.bank).map(a=>{
  const r=[...state.reconciliations].reverse().find(x=>x.accountId===a.id);
  const current=bankDigest(scope,state,a.id);
  return {accountId:a.id,bookCents:a.balanceCents,statementEndingCents:r?.statementEndingCents??null,
   adjustmentCents:r?.adjustments.reduce((s,x)=>s+x.cents,0)??null,adjustments:r?.adjustments??[],statementDigest:r?.statementDigest??null,
   state:!r?'missing':r.balanceDigest!==current?'stale':'balanced',receiptId:r?.id??null};
 });
 const unready=!state.openingReviewer||report.pendingEntries>0||reconciliation.some(r=>r.state!=='balanced')||report.totals.debits!==report.totals.credits||
   report.assets!==report.liabilities+report.equity+report.netIncome;
 const snapshotDigest=unready?null:journalDigest([scope,state.openingDigest,state.openingReviewer,report,
  state.entries.map(e=>[e.id,e.digest,e.reviewedBy]),reconciliation]);
 return {...report,chartVersion:state.opening.chartVersion,policyDigest:state.opening.policyDigest,openingSourceDigest:state.opening.openingSourceDigest,
  openingDigest:state.openingDigest,openingReviewed:!!state.openingReviewer,
  entries:state.entries.map(e=>({id:e.id,digest:e.digest,sourceDigest:e.sourceDigest,reversesId:e.reversesId,lines:e.lines,reviewed:!!e.reviewedBy})),
  reconciliation,snapshotDigest,closeProposal:state.closeProposal?{id:state.closeProposal.id,snapshotDigest:state.closeProposal.snapshotDigest}:null,
  closed:state.closed?{id:state.closed.id,snapshotDigest:state.closed.snapshotDigest}:null,
  status:state.closed?'sealed-preview':unready?'incomplete-preview':'ready-for-close-review',
  noPosting:true as const,noAccountingReplacement:true as const};
}
/** Replay one immutable, server-scoped event. A null result must never persist. */
export function applyJournalEvent(scope:Scope,state:State|null,event:Event):State|null{
 if(!validScope(scope)||!uuid(event.id)||!id(event.actorId)||!['preparer','reviewer'].includes(event.role))return null;
 const cmd=normalizeCommand(event.command,state?.opening.accounts);if(!cmd)return null;
 const actor=event.actorId,role=event.role;
 if(cmd.type==='open'){
  if(state||role!=='preparer')return null;
  return {opening:cmd,openingActor:actor,openingDigest:journalDigest([scope,cmd,actor]),openingReviewer:null,
   entries:[],reconciliations:[],closeProposal:null,closed:null};
 }
 if(!state||state.closed)return null;
 if(cmd.type==='review-opening'){
  if(role!=='reviewer'||actor===state.openingActor||state.openingReviewer||cmd.openingDigest!==state.openingDigest)return null;
  return {...state,openingReviewer:actor};
 }
 if(!state.openingReviewer)return null;
 if(cmd.type==='entry'||cmd.type==='reverse'){
  if(role!=='preparer'||state.entries.length>=2000||state.entries.some(e=>e.sourceDigest===cmd.sourceDigest||e.id===event.id))return null;
  let actual:Line[],reversesId:string|null=null;
  if(cmd.type==='entry')actual=cmd.lines;
  else{
   const original=state.entries.find(e=>e.id===cmd.originalId);
   if(!original?.reviewedBy||original.reversesId||original.digest!==cmd.entryDigest||state.entries.some(e=>e.reversesId===cmd.originalId))return null;
   actual=original.lines.map(l=>({...l,side:l.side==='debit'?'credit':'debit'}));reversesId=original.id;
  }
  const entry={id:event.id,actorId:actor,sourceDigest:cmd.sourceDigest,lines:actual,reversesId,reviewedBy:null,
   digest:journalDigest([scope,state.opening.chartVersion,event.id,cmd.sourceDigest,actual,reversesId,actor])};
  return {...state,entries:[...state.entries,entry]};
 }
 if(cmd.type==='review-entry'){
  const entry=state.entries.find(e=>e.id===cmd.entryId);
  if(role!=='reviewer'||!entry||entry.actorId===actor||entry.reviewedBy||entry.digest!==cmd.entryDigest)return null;
  return {...state,entries:state.entries.map(e=>e.id===cmd.entryId?{...e,reviewedBy:actor}:e)};
 }
 if(cmd.type==='reconcile'){
  const account=balance(scope,state).accounts.find(a=>a.id===cmd.accountId&&a.bank);
  if(role!=='preparer'||!account||state.entries.some(e=>!e.reviewedBy)||state.reconciliations.length>=1000||
   state.reconciliations.some(r=>r.accountId===cmd.accountId&&r.statementDigest===cmd.statementDigest&&r.statementEndingCents!==cmd.statementEndingCents||
    r.accountId!==cmd.accountId&&(r.statementDigest===cmd.statementDigest||r.adjustments.some(a=>a.sourceDigest===cmd.statementDigest)||
      cmd.adjustments.some(a=>a.sourceDigest===r.statementDigest||r.adjustments.some(old=>old.sourceDigest===a.sourceDigest))))||
   cmd.statementEndingCents+cmd.adjustments.reduce((s,a)=>s+a.cents,0)!==account.balanceCents)return null;
  const binding=bankDigest(scope,state,cmd.accountId);if(!binding)return null;
  if(state.reconciliations.some(r=>r.accountId===cmd.accountId&&r.balanceDigest===binding&&r.statementDigest===cmd.statementDigest&&
   r.statementEndingCents===cmd.statementEndingCents&&journalDigest(r.adjustments)===journalDigest(cmd.adjustments)))return null;
  return {...state,reconciliations:[...state.reconciliations,{...cmd,id:event.id,actorId:actor,balanceDigest:binding}]};
 }
 if(cmd.type==='prepare-close'){
  const report=journalReport(scope,state);
  if(role!=='preparer'||!report.snapshotDigest||cmd.snapshotDigest!==report.snapshotDigest||state.closeProposal?.snapshotDigest===cmd.snapshotDigest)return null;
  return {...state,closeProposal:{id:event.id,actorId:actor,snapshotDigest:cmd.snapshotDigest}};
 }
 if(cmd.type==='review-close'){
  const proposal=state.closeProposal,report=journalReport(scope,state);
  if(role!=='reviewer'||!proposal||actor===proposal.actorId||actor===state.openingActor||state.entries.some(e=>e.actorId===actor)||
   state.reconciliations.some(r=>r.actorId===actor)||proposal.id!==cmd.proposalId||proposal.snapshotDigest!==cmd.snapshotDigest||
   report.snapshotDigest!==cmd.snapshotDigest)return null;
  return {...state,closed:{id:event.id,reviewerId:actor,snapshotDigest:cmd.snapshotDigest}};
 }
 return null;
}
export function replayJournal(scope:Scope,events:readonly Event[]):State|null{
 let state:State|null=null;const ids=new Set<string>();
 if(events.length>5000)return null;
 for(const event of events){if(ids.has(event.id))return null;ids.add(event.id);state=applyJournalEvent(scope,state,event);if(!state)return null;}
 return state;
}
