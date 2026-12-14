/** Synthetic-only cutover proof, reusing the canonical fixture journal. */
import {createHash} from 'node:crypto';
import {reviewFixtureJournal} from './hoa-journal-review.mjs';
const sha=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const ref=/^FIX-[A-Z0-9-]{1,32}$/;
const okRef=v=>typeof v==='string'&&ref.test(v);
const fail=message=>{throw new Error(message);};
const frozen=Object.freeze;
const add=(a,b)=>{const c=a+b;if(!Number.isSafeInteger(c))fail('Exact-cent sum out of range');return c;};
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const nextPeriod=period=>{
 const [year,month]=period.split('-').map(Number);
 return new Date(Date.UTC(year,month,1)).toISOString().slice(0,7);
};
function exactJournal(context,activity){
 const {scope,fund}=context;
 const {config,events,expectedSources}=activity;
 if(!okRef(scope)||!['operating','reserve'].includes(fund)||!Array.isArray(expectedSources)
  ||!expectedSources.length||expectedSources.length>50||!expectedSources.every(okRef)
  ||new Set(expectedSources).size!==expectedSources.length)fail('Exact synthetic scope and finite source set required');
 const journal=reviewFixtureJournal(config,events);
 if(journal.entries.some(row=>row.fund!==fund))fail('Journal crosses the selected fund');
 const actual=new Set(journal.entries.map(row=>row.source));
 if(actual.size!==expectedSources.length||expectedSources.some(source=>!actual.has(source))||
   journal.entries.some(entry=>!entry.review))fail('Complete independent journal evidence required');
 const trial=journal.trials.find(entry=>entry.fund===fund);
 if(!trial||trial.debitCents!==trial.creditCents)fail('Exact trial does not balance');
 return {journal,trial,chartHash:sha(['hoa-synthetic-chart-v1',fund,trial.accounts.map(row=>row.account)])};
}
const vector=trial=>trial.accounts.map(row=>[row.account,add(row.debitCents,-row.creditCents)]);
const balanced=values=>values.reduce((sum,[,amount])=>add(sum,amount),0)===0;
const freezeVector=values=>frozen(values.map(row=>frozen(row)));

/** A fixture close fingerprint is not a signature from an outside bookkeeper. */
export function sealSyntheticPriorClose(context,prior,reviewer){
 const {journal,trial,chartHash}=exactJournal(context,prior);
 if(!prior.config.approvers.includes(reviewer)||journal.entries.some(e=>e.actor===reviewer||e.review.actor===reviewer))
  fail('Independent prior close reviewer required');
 const closing=vector(trial);
 if(!balanced(closing))fail('Prior close does not balance');
 const payload=['hoa-synthetic-prior-close-v1',context.scope,context.fund,journal.period,chartHash,
  [...prior.expectedSources].sort(),journal.trailHash,closing,reviewer];
 return frozen({scope:context.scope,fund:context.fund,period:journal.period,chartHash,closing:freezeVector(closing),
  reviewer,closeFingerprint:sha(payload)});
}
function verifyPrior(context,prior,priorSeal){
 if(!priorSeal)fail('Exact prior close fingerprint mismatch');
 const exact=sealSyntheticPriorClose(context,prior,priorSeal.reviewer);
 if(!same(exact,priorSeal))fail('Exact prior close fingerprint mismatch');
 return exact;
}
function candidate(context,prior,currentPeriod,config,assertedBy,claimedOpening,expectedPrior){
 if(!config||config.fixtureOnly!==true||config.period!==currentPeriod||
    !Array.isArray(config.approvers)||!config.approvers.every(okRef)||
    new Set(config.approvers).size!==config.approvers.length||!config.approvers.includes(assertedBy)||
    prior.reviewer===assertedBy||nextPeriod(prior.period)!==currentPeriod)fail('Authorized adjacent synthetic cutover assertion required');
 if(expectedPrior!==prior.closeFingerprint||!same(claimedOpening,prior.closing))fail('Opening must match the exact prior closing vector');
 if(!balanced(claimedOpening))fail('Opening is not balanced');
 return frozen({fixtureOnly:true,scope:context.scope,fund:context.fund,chartHash:prior.chartHash,
  priorCloseFingerprint:prior.closeFingerprint,period:currentPeriod,assertedBy,opening:freezeVector(claimedOpening.map(row=>[...row])),
  assertionHash:sha(['hoa-synthetic-opening-v1',context.scope,context.fund,prior.chartHash,currentPeriod,prior.closeFingerprint,assertedBy,claimedOpening])});
}

export function assertSyntheticOpening(context,prior,priorSeal,config,assertedBy,claimedOpening,expectedPrior){
 const exact=verifyPrior(context,prior,priorSeal);
 return candidate(context,exact,config.period,config,assertedBy,claimedOpening,expectedPrior);
}
export function previewSyntheticClosingContinuity(context,prior,priorSeal,opening,current,review){
 const exact=verifyPrior(context,prior,priorSeal);
 if(!opening||!review)fail('Independent opening reviewer required');
 const reconstructed=candidate(context,exact,current.config.period,current.config,opening.assertedBy,opening.opening,opening.priorCloseFingerprint);
 if(!same(reconstructed,opening)||review.expectedAssertionHash!==reconstructed.assertionHash)fail('Exact opening assertion changed');
 if(!current.config.approvers.includes(review.actor)||review.actor===opening.assertedBy||review.actor===exact.reviewer)
  fail('Independent opening reviewer required');
 const {journal,trial,chartHash}=exactJournal(context,current);
 if(chartHash!==reconstructed.chartHash)fail('Current chart does not match opening chart');
 const actual=vector(trial);
 const closing=actual.map(([account,activity],index)=>{
  if(reconstructed.opening[index]?.[0]!==account)fail('Opening chart account mismatch');
  return [account,add(reconstructed.opening[index][1],activity)];
 });
 if(!balanced(actual)||!balanced(closing))fail('Opening plus activity does not balance');
 const total=closing.reduce((s,[,v])=>v>0?add(s,v):s,0);
 const credits=closing.reduce((s,[,v])=>v<0?add(s,-v):s,0);
 return frozen({fixtureOnly:true,scope:context.scope,fund:context.fund,period:journal.period,chartHash,
  priorCloseFingerprint:exact.closeFingerprint,openingAssertionHash:opening.assertionHash,
  openingReviewReceipt:sha(['hoa-synthetic-opening-review-v1',opening.assertionHash,review.actor]),
  currentActivityFingerprint:journal.trailHash,closing:freezeVector(closing),debitCents:total,creditCents:credits,
  closingFingerprint:sha(['hoa-synthetic-closing-continuity-v1',scopeKey(context),opening.assertionHash,review.actor,journal.trailHash,closing]),
  financialAuthority:'unverified',bookkeeperApproval:'not provided',posting:'not available'});
}
const scopeKey=context=>[context.scope,context.fund];
