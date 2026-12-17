import assert from 'node:assert/strict';
import test from 'node:test';
import { mapChurchRosterCsv, guessChurchRosterColumns, parseChurchRosterCsv, planChurchRoster } from '../../../packages/sdk/src/church-roster-import.js';

test('CSV maps allowed columns, handles BOM/quoted values and never carries optional private columns',()=>{
  const parsed=parseChurchRosterCsv('\uFEFFFull_Name,Ministry,Email\r\n"Taylor, M.",Hospitality,taylor@fixture.invalid\r\n"Jules ""J"" Kim","Children\r\nMinistry",discard\r\n');
  const columns=guessChurchRosterColumns(parsed.headers);
  assert.deepEqual(columns,{name:0,team:1});
  assert.deepEqual(mapChurchRosterCsv(parsed,{name:0,team:1}),[
    {name:'Taylor, M.',team:'Hospitality'},{name:'Jules "J" Kim',team:'Children Ministry'},
  ]);
  assert.throws(()=>parseChurchRosterCsv('Name,Team\n"Unclosed,Hospitality'));
  assert.throws(()=>mapChurchRosterCsv(parsed,{name:0,team:0}));
});
test('nonstandard/ambiguous aliases require a reviewer mapping rather than selecting a look-alike column',()=>{
  const ambiguous=parseChurchRosterCsv('Person,Name,Assign group\nTaylor,Taylor,Hospitality');
  assert.deepEqual(guessChurchRosterColumns(ambiguous.headers),{name:null,team:null});
  assert.deepEqual(mapChurchRosterCsv(ambiguous,{name:1,team:2}),[{name:'Taylor',team:'Hospitality'}]);
  assert.throws(()=>parseChurchRosterCsv('Name,Team\nTaylor,Hospitality,Extra'));
  assert.throws(()=>mapChurchRosterCsv(parseChurchRosterCsv('Name,Team\nTaylor,'),{name:0,team:1}));
});
test('planner skips canonical duplicates and existing records without mutating input',()=>{
  const existing=[{name:'Taylor Example',team:'Hospitality'}];
  const rows=[{name:'  Ｔaylor Example  ',team:'HOSPITALITY'},{name:'Jules Kim',team:'Media'},
    {name:'jules kim',team:' media '},{name:'Jules Kim',team:'Worship'}];
  assert.deepEqual(planChurchRoster(rows,existing).map(row=>row.action),['existing','add','repeated','add']);
  assert.equal(rows[0].name,'  Ｔaylor Example  ');
  assert.deepEqual(existing,[{name:'Taylor Example',team:'Hospitality'}]);
});
