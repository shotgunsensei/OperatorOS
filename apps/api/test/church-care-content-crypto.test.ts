import assert from 'node:assert/strict';
import test from 'node:test';
import {randomBytes} from 'node:crypto';
import {sealChurchCare,unsealChurchCare} from '../src/lib/industry/church-care-consent-store.js';
test('care text ciphertext cannot be replayed across tenants, cases, subjects, changed key, or tampered payload',()=>{
 const key={value:randomBytes(32),version:'fixture-v1'};
 const text='synthetic private request';
 const encoded=sealChurchCare(text,'tenant','case','subject',key);
 const copy={...encoded,key_version:encoded.keyVersion};
 assert.equal(unsealChurchCare(copy,'tenant','case','subject',key),text);
 assert.notDeepEqual(sealChurchCare(text,'tenant','case','subject',key).ciphertext,encoded.ciphertext);
 assert.deepEqual(sealChurchCare(text,'tenant','case','subject',key).digest,encoded.digest);
 assert.notDeepEqual(sealChurchCare(text,'tenant','other','subject',key).digest,encoded.digest);
 for(const [tenant,caseId,subject] of [['other','case','subject'],['tenant','other','subject'],['tenant','case','other']])assert.throws(()=>unsealChurchCare(copy,tenant,caseId,subject,key));
 assert.throws(()=>unsealChurchCare(copy,'tenant','case','subject',{value:randomBytes(32),version:key.version}));
 assert.throws(()=>unsealChurchCare(copy,'tenant','case','subject',{...key,version:'wrong-v2'}));
 const ciphertext=Buffer.from(copy.ciphertext);ciphertext[0]^=1;
 assert.throws(()=>unsealChurchCare({...copy,ciphertext},'tenant','case','subject',key));
});
