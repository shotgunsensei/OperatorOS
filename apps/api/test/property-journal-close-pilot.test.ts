import assert from 'node:assert/strict';
import test from 'node:test';
import {applyJournalEvent,journalReport,journalDigest,replayJournal,normalizeCommand,type Scope,type Event,type Command} from '../src/lib/industry/property-journal-close-pilot-core.js';

const scope:Scope={tenantId:'tenant',fund:'reserve',period:'2026-12'};
const id=(n:number)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const hash=(s:string)=>journalDigest(s);
const opening:Command={type:'open',chartVersion:1,policyDigest:hash('approved policy'),openingSourceDigest:hash('reviewed opening balances'),
 accounts:[{id:'bank',kind:'asset',bank:true,openingCents:10000},{id:'equity',kind:'equity',bank:false,openingCents:-10000},
 {id:'dues',kind:'income',bank:false,openingCents:0},{id:'repair',kind:'expense',bank:false,openingCents:0}]};
const make=(n:number,actorId:string,role:Event['role'],command:Command):Event=>({id:id(n),actorId,role,command});
function ledger(){
 let events:Event[]=[];
 const add=(command:Command,role:Event['role']='preparer',actorId=role==='preparer'?'prep':'reviewer')=>{
  const event=make(events.length+1,actorId,role,command);const next=replayJournal(scope,[...events,event]);assert.ok(next,JSON.stringify(command));
  events=[...events,event];return journalReport(scope,next);
 };
 const refuse=(command:Command,role:Event['role']='preparer',actorId=role==='preparer'?'prep':'reviewer')=>{
  assert.equal(replayJournal(scope,[...events,make(events.length+1,actorId,role,command)]),null);
 };
 const read=()=>journalReport(scope,replayJournal(scope,events)!);
 return {add,refuse,read,events:()=>events};
}
test('exact reserve journal rolls independent opening, approved movement, immutable reversal, reconciliation and closed preview into one auditable balance',()=>{
 const l=ledger();
 let r=l.add(opening);
 assert.equal(r.openingReviewed,false);assert.equal(r.snapshotDigest,null);
 l.refuse({type:'review-opening',openingDigest:r.openingDigest},'reviewer','prep');
 l.refuse({type:'review-opening',openingDigest:hash('stale opening')},'reviewer');
 r=l.add({type:'review-opening',openingDigest:r.openingDigest},'reviewer');
 assert.equal(r.openingReviewed,true);
 const entry:Command={type:'entry',sourceDigest:hash('receipt'),lines:[{accountId:'bank',side:'debit',cents:2000},{accountId:'dues',side:'credit',cents:2000}]};
 r=l.add(entry);
 assert.equal(r.pendingEntries,1);assert.equal(r.assets,10000);
 l.refuse(entry);
 const credit=r.entries[0];
 l.refuse({type:'review-entry',entryId:credit.id,entryDigest:credit.digest},'reviewer','prep');
 r=l.add({type:'review-entry',entryId:credit.id,entryDigest:credit.digest},'reviewer');
 assert.equal(r.assets,12000);assert.equal(r.movementIncome,2000);assert.equal(r.totals.debits,12000);assert.equal(r.totals.credits,12000);
 r=l.add({type:'entry',sourceDigest:hash('repair'),lines:[{accountId:'repair',side:'debit',cents:500},{accountId:'bank',side:'credit',cents:500}]});
 const repair=r.entries[1];r=l.add({type:'review-entry',entryId:repair.id,entryDigest:repair.digest},'reviewer');
 assert.equal(r.movementExpense,500);assert.equal(r.netIncome,1500);assert.equal(r.assets,11500);
 r=l.add({type:'reverse',originalId:repair.id,entryDigest:repair.digest,sourceDigest:hash('correction')});
 assert.equal(r.pendingEntries,1);assert.equal(r.assets,11500);
 const reversal=r.entries[2];assert.equal(reversal.reversesId,repair.id);assert.deepEqual(reversal.lines,[{accountId:'bank',side:'debit',cents:500},{accountId:'repair',side:'credit',cents:500}]);
 l.refuse({type:'reverse',originalId:repair.id,entryDigest:repair.digest,sourceDigest:hash('duplicate correction')});
 r=l.add({type:'review-entry',entryId:reversal.id,entryDigest:reversal.digest},'reviewer');
 assert.equal(r.assets,12000);assert.equal(r.movementExpense,0);assert.equal(r.netIncome,2000);
 l.refuse({type:'reconcile',accountId:'bank',statementDigest:hash('statement'),statementEndingCents:11900,adjustments:[]});
 r=l.add({type:'reconcile',accountId:'bank',statementDigest:hash('statement'),statementEndingCents:11900,adjustments:[{sourceDigest:hash('deposit in transit'),cents:100}]});
 assert.equal(r.reconciliation[0].state,'balanced');assert.ok(r.snapshotDigest);
 r=l.add({type:'prepare-close',snapshotDigest:r.snapshotDigest!});
 const proposal=r.closeProposal!;assert.equal(r.closed,null);
 l.refuse({type:'review-close',proposalId:proposal.id,snapshotDigest:proposal.snapshotDigest},'reviewer','prep');
 r=l.add({type:'review-close',proposalId:proposal.id,snapshotDigest:proposal.snapshotDigest},'reviewer');
 assert.equal(r.status,'sealed-preview');assert.equal(r.noPosting,true);assert.equal(r.noAccountingReplacement,true);
 assert.deepEqual(l.read(),r);
 l.refuse({type:'entry',sourceDigest:hash('late'),lines:entry.lines});
 l.refuse({type:'reverse',originalId:credit.id,entryDigest:credit.digest,sourceDigest:hash('late correction')});
});
test('an added approved movement invalidates prior reconciliation and close, with no stale approval or cross-fund replay',()=>{
 const l=ledger();let r=l.add(opening);r=l.add({type:'review-opening',openingDigest:r.openingDigest},'reviewer');
 r=l.add({type:'reconcile',accountId:'bank',statementDigest:hash('statement'),statementEndingCents:10000,adjustments:[]});
 r=l.add({type:'prepare-close',snapshotDigest:r.snapshotDigest!});const old=r.closeProposal!;
 r=l.add({type:'entry',sourceDigest:hash('deposit'),lines:[{accountId:'bank',side:'debit',cents:100},{accountId:'dues',side:'credit',cents:100}]});
 const entry=r.entries[0];r=l.add({type:'review-entry',entryId:entry.id,entryDigest:entry.digest},'reviewer');
 assert.equal(r.reconciliation[0].state,'stale');assert.equal(r.snapshotDigest,null);
 l.refuse({type:'review-close',proposalId:old.id,snapshotDigest:old.snapshotDigest},'reviewer');
 r=l.add({type:'reconcile',accountId:'bank',statementDigest:hash('statement'),statementEndingCents:10000,adjustments:[{sourceDigest:hash('new deposit in transit'),cents:100}]});
 assert.notEqual(r.snapshotDigest,old.snapshotDigest);assert.equal(r.reconciliation[0].state,'balanced');
 assert.equal(replayJournal({...scope,fund:'operating'},l.events()),null);
 assert.equal(replayJournal({...scope,tenantId:'other'},l.events()),null);
 assert.equal(replayJournal(scope,[...l.events(),l.events()[0]]),null);
});
test('reject malformed amounts, mixed chart, arbitrary labels, nonzero income opening and stale source references',()=>{
 const a=opening.type==='open'?opening.accounts:[];
 assert.equal(normalizeCommand({...opening,accounts:a.map(x=>x.id==='dues'?{...x,openingCents:1}:x)}),null);
 assert.equal(normalizeCommand({...opening,accounts:a.map(x=>x.id==='bank'?{...x,openingCents:10001}:x)}),null);
 assert.equal(normalizeCommand({...opening,accounts:[...a,a[0]]}),null);
 const base={type:'entry',sourceDigest:hash('source'),lines:[{accountId:'bank',side:'debit',cents:500},{accountId:'dues',side:'credit',cents:500}]};
 assert.ok(normalizeCommand(base,a));
 for(const change of [{...base,lines:[base.lines[0],{...base.lines[1],cents:499}]},{...base,lines:[base.lines[0],{...base.lines[1],cents:500.1}]},
 {...base,lines:[base.lines[0],{...base.lines[1],accountId:'another fund'}]},{...base,lines:[base.lines[0],{...base.lines[1],memo:'private'}]},
 {...base,sourceDigest:'unknown'}])assert.equal(normalizeCommand(change,a),null);
});
