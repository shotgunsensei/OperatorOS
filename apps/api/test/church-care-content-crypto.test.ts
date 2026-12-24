import assert from 'node:assert/strict';
import test from 'node:test';
import {randomBytes} from 'node:crypto';
import {churchCareKeyring,sealChurchCare,unsealChurchCare} from '../src/lib/industry/church-care-consent-store.js';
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

test('dedicated care rotation selects the exact version; new writes never use historical keys',()=>{
 const old=randomBytes(32),next=randomBytes(32);
 const dedicated={CHURCH_CARE_ENCRYPTION_KEY:next.toString('base64url'),CHURCH_CARE_ENCRYPTION_KEY_VERSION:'fixture-v2'};
 const original=sealChurchCare('old synthetic intake','tenant-a','case-a','subject-a',{value:old,version:'fixture-v1'});
 const keyring=churchCareKeyring({...dedicated,CHURCH_CARE_PREVIOUS_READ_KEYS:JSON.stringify([['fixture-v1',old.toString('base64')]])});
 assert.ok(keyring);
 assert.equal(keyring.current.version,'fixture-v2');
 assert.equal(unsealChurchCare({...original,key_version:original.keyVersion},'tenant-a','case-a','subject-a',keyring.read.get('fixture-v1')!),'old synthetic intake');
 const newWrite=sealChurchCare('new synthetic intake','tenant-a','case-b','subject-a',keyring.current);
 assert.equal(newWrite.keyVersion,'fixture-v2');
 assert.throws(()=>unsealChurchCare({...newWrite,key_version:newWrite.keyVersion},'tenant-a','case-b','subject-a',keyring.read.get('fixture-v1')!));
 assert.throws(()=>unsealChurchCare({...original,key_version:original.keyVersion},'tenant-b','case-a','subject-a',keyring.read.get('fixture-v1')!));
 assert.equal(keyring.read.get('unknown'),undefined);
 assert.equal(churchCareKeyring(dedicated)?.read.get('fixture-v1'),undefined);
 assert.equal(churchCareKeyring({SHARED_SECRET_ENCRYPTION_KEY:next.toString('hex')}),null);
 assert.equal(churchCareKeyring({...dedicated,CHURCH_CARE_ENCRYPTION_KEY:next.toString('base64')+'!'}),null);
 for(const malformed of [
  '', '{', '{}', JSON.stringify([['fixture-v1']]), JSON.stringify([['fixture-v2',old.toString('hex')]]),
  JSON.stringify([['fixture-v1',next.toString('hex')]]),
  JSON.stringify([['fixture-v1',old.toString('hex')],['fixture-v1',randomBytes(32).toString('hex')]]),
  JSON.stringify([['fixture-v1',old.toString('hex')],['fixture-v0',old.toString('base64')]]),
  JSON.stringify([['bad version',old.toString('hex')]]),
  JSON.stringify([['fixture-v1','invalid']]),
  JSON.stringify(Array.from({length:17},(_,i)=>['fixture-'+i,randomBytes(32).toString('hex')])),
 ])assert.equal(churchCareKeyring({...dedicated,CHURCH_CARE_PREVIOUS_READ_KEYS:malformed}),null);
 assert.equal(churchCareKeyring({...dedicated,CHURCH_CARE_PREVIOUS_READ_KEYS:'[]'})?.read.size,1);
});
