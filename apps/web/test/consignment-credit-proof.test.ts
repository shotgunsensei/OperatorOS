import assert from 'node:assert/strict';
import test from 'node:test';
import {exactCreditEntry,readCreditLedger,type CreditCommand} from '../src/components/industry/consignment-credit-proof';

const accountCode='CR-0123456789ABCDEF';
const command:CreditCommand={kind:'issue',reference:'00000000-0000-4000-8000-000000000001',cents:2501,
 reason:'approved_adjustment',revision:0,originalId:null,reviewed:true};
const entry={...command,revision:1,id:'00000000-0000-4000-8000-000000000014',delta:2501,recordedAt:'2026-12-19T17:00:00Z'};
const ledger={accountCode,entries:[entry],revision:1,balance:2501};

test('credit history rejects a different account, broken revision, or inconsistent displayed balance',()=>{
 assert.ok(readCreditLedger(ledger,accountCode));
 assert.equal(readCreditLedger(ledger,'CR-0000000000000000'),null);
 assert.equal(readCreditLedger({...ledger,balance:2500},accountCode),null);
 assert.equal(readCreditLedger({...ledger,revision:2},accountCode),null);
 assert.equal(readCreditLedger({...ledger,entries:[{...entry,delta:-2501}]},accountCode),null);
 assert.equal(readCreditLedger({balance:0,revision:0,entries:[]},accountCode),null);
});

test('credit proof requires the exact recorded intent and agrees with both ledger and write receipt',()=>{
 const current=readCreditLedger(ledger,accountCode)!;
 assert.equal(exactCreditEntry(current,command,entry),true);
 assert.equal(exactCreditEntry(current,command),true);
 assert.equal(exactCreditEntry(current,{...command,cents:2500}),false);
 assert.equal(exactCreditEntry(current,{...command,revision:1}),false);
 assert.equal(exactCreditEntry(current,command,{...entry,reference:'00000000-0000-4000-8000-000000000002'}),false);
 assert.equal(exactCreditEntry(current,command,null),false);
});
