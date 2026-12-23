import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readSavedPrivateRepairFiles,privateFileListPath,readPrivateFileReceipt,matchingSavedFiles} from '../src/components/industry/construction-correction-private-file.ts';
const first={id:'11111111-1111-4111-8111-111111111111',correctionVersion:3,attachmentVersion:1,sha256:'a'.repeat(64),mimeType:'image/png',sizeBytes:32,scanStatus:'pending'};
test('staged file recovery lists at most four current exact metadata receipts and never accepts bytes or other revisions',()=>{
 assert.deepEqual(readSavedPrivateRepairFiles({files:[first]},3),[first]);
 for(const files of [[{...first,correctionVersion:2}],[first,first],[{...first,contentBase64:'abcd'}],[{...first,sizeBytes:0}],[{...first,sha256:'invalid'}],[{...first,scanStatus:'unknown'}]])
  assert.equal(readSavedPrivateRepairFiles({files},3),null);
 assert.deepEqual(readSavedPrivateRepairFiles({files:[]},3),[]);
 assert.equal(privateFileListPath('job correction',3),'/job%20correction/private-files?revision=3');
});
test('restored staged metadata can be refreshed without a local byte draft and only exact same file can turn clean',()=>{
 const basis={expectedVersion:3,sha256:first.sha256,mimeType:'image/png' as const,sizeBytes:32};
 const prior=readSavedPrivateRepairFiles({files:[first]},3)![0];
 assert.equal(readPrivateFileReceipt({...first,attachmentVersion:2,scanStatus:'clean'},basis,prior)?.scanStatus,'clean');
 assert.equal(readPrivateFileReceipt({...first,scanStatus:'clean'},basis,prior),null);
 assert.equal(readPrivateFileReceipt({...first,id:'22222222-2222-4222-8222-222222222222',attachmentVersion:2,scanStatus:'clean'},basis,prior),null);
});

test('duplicate preflight matches only same checksum, byte length, MIME and current correction revision',()=>{
 const basis={expectedVersion:3,sha256:first.sha256,mimeType:'image/png' as const,sizeBytes:32};
 assert.deepEqual(matchingSavedFiles({files:[first]},basis),[first]);
 assert.deepEqual(matchingSavedFiles({files:[{...first,sha256:'b'.repeat(64)}]},basis),[]);
 assert.deepEqual(matchingSavedFiles({files:[{...first,sizeBytes:33}]},basis),[]);
 assert.deepEqual(matchingSavedFiles({files:[{...first,mimeType:'image/jpeg'}]},basis),[]);
 assert.equal(matchingSavedFiles({files:[{...first,correctionVersion:2}]},basis),null);
 assert.equal(matchingSavedFiles({files:[first,first]},basis),null);
});
