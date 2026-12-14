/**
 * HOA-19 synthetic rehearsal only; never import from runtime application code.
 * The data contract accepts no production people, accounts, descriptions, or evidence.
 */
import { createHash } from 'node:crypto';
const funds=Object.freeze({
  operating:Object.freeze(['operating-cash','operating-receivable','operating-liability','operating-income','operating-expense']),
  reserve:Object.freeze(['reserve-cash','reserve-liability','reserve-contribution','reserve-expense']),
});
const cents=n=>Number.isSafeInteger(n)&&n>=1&&n<=100_000_000;
const fixtureRef=/^FIX-[A-Z0-9-]{1,32}$/;
const reference=x=>typeof x==='string'&&fixtureRef.test(x);
const hash=fields=>createHash('sha256').update(JSON.stringify(fields)).digest('hex');
const fail=error=>{throw new Error(error);};
function exact(value, keys){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join('|')!==[...keys].sort().join('|'))fail('Invalid synthetic field set');
}
const digestPattern=/^[0-9a-f]{64}$/;
function linesFor(fund, lines){
  if(!Array.isArray(lines)||lines.length<2||lines.length>6)fail('Expected between two and six lines');
  const used=new Set();
  const sums={debit:0,credit:0};
  const normalized=lines.map(line=>{
    exact(line,['account','side','cents']);
    const {account,side,cents:amount}=line;
    if(!funds[fund]?.includes(account))fail('Account not allowed in this fund');
    if(!['debit','credit'].includes(side)||!cents(amount)||used.has(account))fail('Invalid side, amount, or duplicate account');
    used.add(account); sums[side]+=amount;
    return Object.freeze({account,side,cents:amount});
  }).sort((a,b)=>a.account.localeCompare(b.account,'en'));
  if(sums.debit!==sums.credit)fail('Fund entry must balance to the cent');
  return Object.freeze(normalized);
}
const inverse=lines=>lines.map(line=>({...line,side:line.side==='debit'?'credit':'debit'}));

/** Re-derive a read-only review from ordered synthetic events, not a mutable accounting store. */
export function reviewFixtureJournal(config, events){
  exact(config,['fixtureOnly','period','approvers']);
  const {fixtureOnly,period,approvers}=config;
  if(fixtureOnly!==true||typeof period!=='string'||!/^20\d{2}-(?:0[1-9]|1[0-2])$/.test(period)||
      !Array.isArray(approvers)||approvers.length<2||approvers.length>12||!approvers.every(reference)||
      new Set(approvers).size!==approvers.length||!Array.isArray(events)||events.length>1000)fail('Synthetic fixture context required');
  const entries=new Map(), receipts=new Map(), usedSources=new Set(), reversed=new Set();
  const totals={};
  for(const fund of Object.keys(funds)) totals[fund]=Object.fromEntries(funds[fund].map(id=>[id,{debitCents:0,creditCents:0}]));
  let previousHash=hash(['hoa-fixture-v1',period,[...approvers].sort()]);
  for(const event of events){
    switch(event?.type){
      case 'propose': case 'reverse': {
        const reversal=event.type==='reverse';
        exact(event,reversal?['type','ref','actor','source','original']:['type','ref','actor','source','fund','lines']);
        if(!reference(event.ref)||!reference(event.source)||!approvers.includes(event.actor)||entries.has(event.ref)||usedSources.has(event.source))
          fail('Invalid or duplicate synthetic reference');
        const old=reversal?entries.get(event.original):null;
        if(reversal&&(!old?.review||old.original||reversed.has(event.original)))fail('Reversal must point to an approved unreversed original entry');
        const fund=reversal?old.fund:event.fund;
        if(!Object.hasOwn(funds,fund))fail('Unknown fund');
        const lines=linesFor(fund,reversal?inverse(old.lines):event.lines);
        const original=reversal?old.ref:null;
        const entryHash=hash([previousHash,event.type,period,event.ref,event.actor,event.source,fund,lines,original,old?.review?.receiptHash??null]);
        entries.set(event.ref,{ref:event.ref,source:event.source,actor:event.actor,fund,lines,original,entryHash,review:null});
        usedSources.add(event.source);
        previousHash=entryHash;break;
      }
      case 'approve': {
        exact(event,['type','entry','reviewRef','actor','expected']);
        const entry=entries.get(event.entry);
        if(!entry||!reference(event.reviewRef)||!approvers.includes(event.actor)||entry.actor===event.actor||
            typeof event.expected!=='string'||!digestPattern.test(event.expected)||event.expected!==entry.entryHash)fail('Independent exact-entry approval required');
        const retry=receipts.get(event.reviewRef);
        if(retry){
          if(retry.entry!==event.entry||retry.actor!==event.actor||retry.expected!==event.expected)fail('Review reference is already used');
          break;
        }
        if(entry.review||entry.original&&reversed.has(entry.original))fail('Entry or original already reviewed for this action');
        const receiptHash=hash([previousHash,event.entry,event.reviewRef,event.actor,event.expected]);
        const review=Object.freeze({entry:event.entry,ref:event.reviewRef,actor:event.actor,expected:event.expected,receiptHash});
        entry.review=review;
        receipts.set(event.reviewRef,review);
        if(entry.original)reversed.add(entry.original);
        for(const line of entry.lines)totals[entry.fund][line.account][line.side+'Cents']+=line.cents;
        previousHash=receiptHash;break;
      }
      default: fail('Unknown synthetic journal event');
    }
  }
  const trials=Object.freeze(Object.entries(totals).map(([fund,rows])=>{
    let debitCents=0,creditCents=0;
    const accounts=Object.freeze(Object.entries(rows).map(([account,row])=>{
      const debit=Math.max(row.debitCents-row.creditCents,0);
      const credit=Math.max(row.creditCents-row.debitCents,0);
      debitCents+=debit;creditCents+=credit;
      return Object.freeze({account,debitCents:debit,creditCents:credit});
    }));
    return Object.freeze({fund,debitCents,creditCents,accounts});
  }));
  return Object.freeze({period,fixtureOnly:true,sourceVerification:'unverified',openingBalances:'not provided',closePolicy:'unverified',bookkeeperApproval:'not provided',
    entries:Object.freeze([...entries.values()].map(entry=>Object.freeze({...entry}))),trials,trailHash:previousHash});
}
