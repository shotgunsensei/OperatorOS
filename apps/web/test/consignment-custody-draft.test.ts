import assert from 'node:assert/strict';
import test from 'node:test';
import {recoverUnsavedCustodyDraft} from '../src/components/industry/consignment-custody-draft';

test('unchanged quarantine read restores only the original date and reference, never attestation',()=>{
 const scope={tenantId:'shop',returnId:'return-a'};
 const reference='00000000-0000-4000-8000-000000000003',handoffOn='2026-12-19';
 const original={...scope,returnVersion:1,stockVersion:2,reference,handoffOn,reviewed:true};
 const fresh={returnId:'return-a',returnVersion:1,stockVersion:2,canRecord:true,handoff:null};
 assert.deepEqual(recoverUnsavedCustodyDraft(fresh,original,scope),{reference,handoffOn});
 for(const changed of [{stockVersion:3},{returnVersion:2},{returnId:'return-b'},{canRecord:false},{handoff:{id:'other'}}])
   assert.equal(recoverUnsavedCustodyDraft({...fresh,...changed},original,scope),null);
 assert.equal(recoverUnsavedCustodyDraft(fresh,original,{...scope,tenantId:'other'}),null);
 assert.equal(recoverUnsavedCustodyDraft(fresh,{...original,reference:null},scope),null);
});
