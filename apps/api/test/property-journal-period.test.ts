import test from 'node:test';
import assert from 'node:assert/strict';
import {calculatePropertyPeriodMovement} from '../src/lib/industry/property-journal-period.js';

const scope={tenantId:'hoa-a',fundId:'reserve',periodId:'december',chartVersion:4};
const chart=[{id:'repair',normalSide:'debit'},{id:'roof',normalSide:'debit'},{id:'cash',normalSide:'debit'},
  {id:'payable',normalSide:'credit'}] as const;
const make=(entryId:string,credit=7502)=>({...scope,entryId,lines:[
  {accountId:'repair',side:'debit',cents:1201},{accountId:'roof',side:'debit',cents:6301},
  {accountId:'payable',side:'credit',cents:credit},
]} as const);
const close={...scope,entryId:'close',lines:[
  {accountId:'payable',side:'debit',cents:7502},{accountId:'cash',side:'credit',cents:7502},
]} as const;

test('posted-period movement keeps split expenses and clearing entries in exact cents',()=>{
 assert.deepEqual(calculatePropertyPeriodMovement(scope,chart,[make('one'),close],2),{
  state:'movement-totals',entryCount:2,debits:15004,credits:15004,
  accounts:[{id:'repair',debits:1201,credits:0,netOnNormalSide:1201},
   {id:'roof',debits:6301,credits:0,netOnNormalSide:6301},{id:'cash',debits:0,credits:7502,netOnNormalSide:-7502},
   {id:'payable',debits:7502,credits:7502,netOnNormalSide:0}]});
});
test('partial period, wrong scope and obsolete chart withhold all totals',()=>{
 assert.deepEqual(calculatePropertyPeriodMovement(scope,chart,[close],2),{state:'incomplete'});
 for(const changed of [{tenantId:'hoa-b'},{fundId:'operating'},{periodId:'january'},{chartVersion:3}]){
  assert.deepEqual(calculatePropertyPeriodMovement(scope,chart,[{...close,...changed}],1),{state:'scope-mismatch'});
 }
});
test('a net-balanced pair cannot conceal individually unbalanced entries, duplicates or out-of-chart accounts',()=>{
 for(const rows of [[make('one',7501),make('two',7503)],[make('one'),make('one')],
   [{...close,lines:[{...close.lines[0],accountId:'unknown'},close.lines[1]]}]]){
  assert.deepEqual(calculatePropertyPeriodMovement(scope,chart,rows,rows.length),{state:'entry-invalid'});
 }
 assert.deepEqual(calculatePropertyPeriodMovement(scope,[...chart,chart[0]],[close],1),{state:'chart-invalid'});
});
test('an independently known empty period reports zero activity, not a starting balance',()=>{
 const result=calculatePropertyPeriodMovement(scope,chart,[],0);
 assert.equal(result.state,'movement-totals');
 if(result.state==='movement-totals'){
  assert.equal(result.debits,0);assert.equal(result.credits,0);
  assert.equal(result.accounts.every(account=>account.netOnNormalSide===0),true);
  assert.equal('openingBalances' in result,false);
 }
});
