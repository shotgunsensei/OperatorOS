import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {preparePrivateRepairFile,privateFileStatusPath,readPrivateFileReceipt} from '../src/components/industry/construction-correction-private-file';

test('private upload bytes and fingerprint match without transmitting the selected name',async()=>{
  const bytes=Buffer.from('%PDF-1.7\n% Fictional local repair file\n%%EOF\n');
  const file=new File([bytes],'private-name-should-stay-local.pdf',{type:'application/pdf'});
  const draft=await preparePrivateRepairFile(file,4);
  assert.equal(draft.expectedVersion,4);
  assert.equal(draft.sha256,createHash('sha256').update(bytes).digest('hex'));
  assert.deepEqual(Buffer.from(draft.contentBase64,'base64'),bytes);
  assert.doesNotMatch(JSON.stringify(draft),/private-name/);
  await assert.rejects(preparePrivateRepairFile(new File([new Uint8Array(2*1024*1024+1)],'big.pdf',{type:'application/pdf'}),4),/2 MiB/);
});

test('scan status receipt cannot substitute a different file, revision or unchanged attachment generation',()=>{
  const draft={expectedVersion:4,sha256:'c'.repeat(64),mimeType:'application/pdf' as const,sizeBytes:48};
  const pending={id:'12345678-1111-2222-3333-123456789abc',attachmentVersion:1,sha256:draft.sha256,correctionVersion:4,
    mimeType:draft.mimeType,sizeBytes:48,scanStatus:'pending' as const};
  const clean={...pending,scanStatus:'clean' as const,attachmentVersion:2};
  assert.deepEqual(readPrivateFileReceipt(pending,draft),pending);
  assert.deepEqual(readPrivateFileReceipt(clean,draft,pending),clean);
  for(const change of [{id:'22345678-1111-2222-3333-123456789abc'},{correctionVersion:5},{attachmentVersion:1},
    {sha256:'f'.repeat(64)},{sizeBytes:47},{mimeType:'image/png'}]){
    assert.equal(readPrivateFileReceipt({...clean,...change},draft,pending),null);
  }
  assert.match(privateFileStatusPath('safe',clean,4,'status'),/^\/safe\/private-files\/[a-f0-9-]+\/status\?revision=4&sha256=[a-f0-9]{64}$/);
});
