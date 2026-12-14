/** Synthetic HOA accounting acceptance fixture only; not a product import. */
import {createHash} from 'node:crypto';
import {reviewFixtureJournal} from './hoa-journal-review.mjs';
const header='period,entry_ref,source_ref,actor,fund,account,side,cents,line';
const ref=/^FIX-[A-Z0-9-]{1,32}$/;
const sha=parts=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const stop=reason=>{throw new Error(reason);};
const frozen=(value)=>Object.freeze(value);

/** Validate the entire bounded batch before exposing proposed events. The journal never persists. */
export function previewSyntheticHoaJournal(config,csv,existingEvents=[]){
 const base=reviewFixtureJournal(config,existingEvents);
 if(!base.fixtureOnly||typeof csv!=='string'||Buffer.byteLength(csv,'utf8')>32_768||csv.includes('\0'))stop('Invalid fixture input');
 const text=csv.replaceAll('\r\n','\n');
 if(text.includes('\r')||!/^[-,_0-9A-Za-z\n]+$/.test(text))stop('Only strict unquoted synthetic fixture CSV is supported');
 const rows=text.replace(/\n$/,'').split('\n');
 if(rows.shift()!==header||!rows.length||rows.length>300)stop('Expected exact fixture CSV header and bounded rows');
 const entries=new Map();
 const seenSources=new Map();
 for(const row of rows){
  const cols=row.split(',');
  if(cols.length!==9||cols.some(x=>!x))stop('Malformed fixture CSV row');
  const [period,entry,source,actor,fund,account,side,rawCents,rawLine]=cols;
  if(period!==config.period||!ref.test(entry)||!ref.test(source)||!ref.test(actor)||
     !config.approvers.includes(actor)||!['operating','reserve'].includes(fund)||!/^[-a-z]{4,32}$/.test(account)||
     !['debit','credit'].includes(side)||!/^[1-9][0-9]{0,8}$/.test(rawCents)||!/^[1-6]$/.test(rawLine))stop('Invalid fixture line fields');
  const amount=Number(rawCents),line=Number(rawLine);
  if(amount>100_000_000)stop('Fixture line exceeds exact-cent limit');
  const mapped=seenSources.get(source);
  if(mapped!==undefined&&mapped!==entry)stop('Duplicate synthetic source across entries');
  seenSources.set(source,entry);
  if(!entries.has(entry)&&entries.size===50)stop('Fixture batch exceeds 50 entries');
  const record=entries.get(entry)??{source,actor,fund,lines:new Map(),accounts:new Set()};
  if(record.source!==source||record.actor!==actor||record.fund!==fund)stop('Entry metadata differs between lines');
  if(record.lines.has(line)||record.accounts.has(account))stop('Duplicate line ordinal or account in fixture entry');
  record.lines.set(line,frozen({account,side,cents:amount}));
  record.accounts.add(account);
  entries.set(entry,record);
 }
 const events=frozen([...entries].sort(([left],[right])=>left<right?-1:left>right?1:0).map(([id,row])=>{
  if(row.lines.size<2||Array.from({length:row.lines.size},(_,index)=>index+1).some(line=>!row.lines.has(line)))
    stop('Fixture line ordinals must be contiguous starting at one');
  const lines=frozen([...row.lines].sort(([a],[b])=>a-b).map(([,line])=>line));
  return frozen({type:'propose',ref:id,source:row.source,actor:row.actor,fund:row.fund,lines});
 }));
 const rehearsal=reviewFixtureJournal(config,[...existingEvents,...events]);
 const rowsByKey=new Map(rehearsal.entries.map(entry=>[entry.ref,entry]));
 const proposalHashes=frozen(events.map(event=>frozen({entry:event.ref,expected:rowsByKey.get(event.ref).entryHash})));
 const totals=frozen(['operating','reserve'].map(fund=>{
  let debitCents=0,creditCents=0;
  for(const event of events)if(event.fund===fund)for(const line of event.lines){
   if(line.side==='debit')debitCents+=line.cents;
   else creditCents+=line.cents;
  }
  if(!Number.isSafeInteger(debitCents)||!Number.isSafeInteger(creditCents)||debitCents!==creditCents)
   stop('Batch fund totals do not balance in exact cents');
  return frozen({fund,debitCents,creditCents});
 }));
 return frozen({fixtureOnly:true,period:config.period,entryCount:events.length,lineCount:rows.length,
  fingerprint:sha(['hoa-synthetic-import-v1',config.period,base.trailHash,events,proposalHashes]),
  events,proposalHashes,proposedFundTotals:totals,reviewedTrialUnchangedByImport:base.trials,
  sourceAuthority:'unverified',approval:'not recorded',posting:'not available'});
}
