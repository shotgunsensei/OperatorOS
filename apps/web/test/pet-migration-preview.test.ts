import assert from 'node:assert/strict';
import test from 'node:test';
import {PET_PREVIEW_MAX_BYTES,comparePetMigrationTotals,petMigrationCorrectionsCsv,previewPetMigration,selectPetMigrationRows} from '../src/components/industry/pet-migration-preview.js';

const header='type,reference,household_ref,pet_ref,name,species,opening_credits';
const csv=(...lines:string[])=>[header,...lines].join('\n');

test('Pet migration dry run maps aliases in any order, handles quoted CSV/BOM, and retains only one exact reference',()=>{
  const alias='open_credits,display_name,record_type,pet_reference,external_ref,pet_species,household_reference';
  const parsed=previewPetMigration('\uFEFF'+[alias,',"Public, ""Synthetic"" name",household,,HH,,',
    ',Synthetic pet,pet,,PetA,Dog,HH','7,,open_credit,PetA,C-7,,','7,,open_credit,PetA,C-7,,'].join('\r\n'));
  assert.deepEqual(parsed.counts,{ready:3,duplicate:1,blocked:0,incomplete:0});
  assert.deepEqual(parsed.totals,{households:1,pets:1,openingCredits:7});
  assert.equal(parsed.headers.find(item=>item.canonical==='opening_credits')?.header,'open_credits');
  assert.doesNotMatch(JSON.stringify(parsed),/Public|Synthetic/);
});

test('Pet migration dry run leaves conflicting identity and multiple balance evidence unresolved',()=>{
  const parsed=previewPetMigration(csv('household,HH,,,Willow,,','household,HH,,,Other,,','pet,PetA,HH,,Moss,Dog,',
    'open_credit,C-1,,PetA,,,20','household,hH,,,Independent,,','pet,PetB,hH,,Birch,Cat,',
    'open_credit,C-2,,PetB,,,4','open_credit,C-3,,PetB,,,4','pet,PetC,Hh,,Cedar,Dog,',
    'open_credit,C-4,,PetC,,,1.5'));
  assert.deepEqual(parsed.totals,{households:1,pets:1,openingCredits:0});
  assert.deepEqual(parsed.counts,{ready:2,duplicate:0,blocked:5,incomplete:3});
  assert.equal(parsed.rows.find(row=>row.reference==='PetA')?.status,'incomplete');
  assert.equal(parsed.rows.find(row=>row.reference==='C-3')?.detail,'Multiple opening balances for this pet. Provide one documented balance.');
});

test('Pet migration dry run rejects oversized, malformed CSV and unsupported or duplicate columns',()=>{
  assert.throws(()=>previewPetMigration('a'.repeat(PET_PREVIEW_MAX_BYTES+1)),/256 KiB/);
  assert.throws(()=>previewPetMigration(csv(...Array.from({length:501},(_,i)=>'household,H'+i+',,,Example,,'))),/500 data rows/);
  assert.throws(()=>previewPetMigration(csv('household,HH,,,"unterminated,,')),/Unfinished quoted/);
  assert.throws(()=>previewPetMigration(csv('household,HH,,,"Name"bad,,')),/Malformed CSV quoting/);
  assert.throws(()=>previewPetMigration(header.replace('species','address')+'\nhousehold,H,,,Demo,,'),/species column/);
  assert.throws(()=>previewPetMigration(header.replace('species','external_ref')+'\nhousehold,H,,,Demo,,'),/ambiguous reference/);
  assert.throws(()=>previewPetMigration(header+',access_code\nhousehold,H,,,Demo,,,SECRET'),/Unexpected columns/);
});

test('Pet migration dry run blocks shifted rows, invalid name boundaries and large opening balances',()=>{
  const parsed=previewPetMigration(csv('household, HH,,,Name,,','household,HH,,,=formula,,','household,HH,,,Name,,',
    'pet,Pet-missing,HH,,Moss,Dog','pet,PetA,HH,,Moss,Dog,','open_credit,CR1,,PetA,,,1001','open_credit,CR2,,PetA,,,001'));
  assert.deepEqual(parsed.counts,{ready:0,duplicate:0,blocked:6,incomplete:1});
  assert.equal(parsed.totals.openingCredits,0);
});


test('local correction checklist omits names, identifiers, valid amounts and exact repeat rows',()=>{
  const preview=previewPetMigration(csv('household,PRIVATE-H,,,Secret household,,',
    'pet,P-A,PRIVATE-H,,Secret pet,Dog,','open_credit,UNIQUE-C,,P-A,,,713','open_credit,UNIQUE-C,,P-A,,,713',
    'pet,BLOCKED-P,,,"=PotentialPrivateValue",Cat,','pet,ORPHAN-P,PRIVATE-UNKNOWN,,Name,Cat,'));
  const output=petMigrationCorrectionsCsv(preview);
  assert.equal(output,'source_line,review_status,correction\r\n'+
    '6,blocked,"Supply a plain pet display name (1–100 characters)."\r\n'+
    '7,incomplete,"No consistent household row with that exact reference."\r\n');
  assert.doesNotMatch(output,/PRIVATE|Secret|UNIQUE|713|PotentialPrivateValue|ORPHAN|repeat/);
});

test('source controls compare three independent quantities without marking unresolved files reconciled',()=>{
  const source=['household,H,,,Name,,','pet,P,H,,Pet,Dog,','open_credit,C,,P,,,7','open_credit,C,,P,,,7'];
  const expected={households:'1',pets:'1',openingCredits:'7'};
  const clean=previewPetMigration(csv(...source));
  assert.deepEqual(comparePetMigrationTotals(clean,expected),{status:'matched',difference:{households:0,pets:0,openingCredits:0}});
  assert.deepEqual(comparePetMigrationTotals(clean,{...expected,pets:'2',openingCredits:'5'}),
    {status:'different',difference:{households:0,pets:-1,openingCredits:2}});
  const blocked=previewPetMigration(csv(...source,'household,BAD,,,=invalid,,'));
  const incomplete=previewPetMigration(csv(...source,'pet,P2,missing,,Other,Cat,'));
  assert.equal(comparePetMigrationTotals(blocked,expected).status,'unresolved');
  assert.equal(comparePetMigrationTotals(incomplete,expected).status,'unresolved');
  assert.equal(comparePetMigrationTotals(incomplete,{...expected,pets:'2'}).status,'unresolved');
});

test('source controls reject blank, external formatting, negative and unsafe totals without estimating',()=>{
  const clean=previewPetMigration(csv('household,H,,,Only,,'));
  const expected={households:'1',pets:'0',openingCredits:'0'};
  assert.equal(comparePetMigrationTotals(clean,expected).status,'matched');
  for(const invalid of ['','-2','1e3','1.5','1,200','Infinity','1\n','9007199254740992','0001'])
    assert.equal(comparePetMigrationTotals(clean,{...expected,openingCredits:invalid}).status,'invalid');
});


test('migration row review shows both correction states and only the exact requested source line',()=>{
  const parsed=previewPetMigration(csv('household,H,,,Name,,','pet,P,H,,Pet,Dog,','',
    'pet,NO-HOUSE,missing,,Other,Cat,','open_credit,C,,P,,,0'));
  assert.deepEqual(selectPetMigrationRows(parsed,'corrections','').rows.map(row=>row.line),[5,6]);
  assert.deepEqual(selectPetMigrationRows(parsed,'corrections','5').rows.map(row=>row.reference),['NO-HOUSE']);
  assert.deepEqual(selectPetMigrationRows(parsed,'corrections','3').rows,[]);
  assert.deepEqual(selectPetMigrationRows(parsed,'all','4').rows,[]);
  assert.equal(selectPetMigrationRows(parsed,'all','05').invalidLine,true);
  assert.equal(selectPetMigrationRows(parsed,'all','1e1').invalidLine,true);
  assert.equal(selectPetMigrationRows(parsed,'all','9007199254740993').invalidLine,true);
  assert.equal(selectPetMigrationRows(parsed,'all','1').invalidLine,true);
  assert.deepEqual(selectPetMigrationRows(parsed,'all','3').rows.map(row=>row.reference),['P']);
  assert.deepEqual(parsed.counts,{ready:2,duplicate:0,blocked:1,incomplete:1});
});
