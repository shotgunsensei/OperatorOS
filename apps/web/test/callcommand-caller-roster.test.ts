import assert from 'node:assert/strict';
import test from 'node:test';
import {parseCallerRoster} from '../src/components/module-shells/callcommand-caller-roster.ts';

test('spreadsheet caller roster prepares distinct identities for different companies with no codes',()=>{
 const result=parseCallerRoster('Caller name\tEmail address\tCompany\r\nJane Fixture\tJANE@example.invalid\tFixture A\r\nBob, Junior\tbob@example.invalid\tFixture B\r\n',[],12);
 assert.deepEqual(result,{ok:true,contacts:[{name:'Jane Fixture',email:'jane@example.invalid',company:'Fixture A'},{name:'Bob, Junior',email:'bob@example.invalid',company:'Fixture B'}]});
});
test('invalid or duplicate roster is rejected in full, without returning partial contact rows',()=>{
 for(const [text,existing,available] of [
  ['Jane\tjane@example.invalid\tCompany\t012345',[],12],
  ['Jane\tjane@example.invalid\tCompany\nDuplicate\tJANE@example.invalid\tDifferent',[],12],
  ['Jane\tjane@example.invalid\tCompany',['JANE@example.invalid'],12],
  ['Jane\tmissing-email\tCompany',[],12],
  ['Jane\tjane@example.invalid\tCompany\nBob\tbob@example.invalid\tCompany',[],1],
  ['Jane\tjane@example.invalid\t',[],12],
 ] as [string,string[],number][]){
  const result=parseCallerRoster(text,existing,available);
  assert.equal(result.ok,false);assert.equal(Object.hasOwn(result,'contacts'),false);
  assert.doesNotMatch(JSON.stringify(result),/012345|jane@example\.invalid/);
 }
});
