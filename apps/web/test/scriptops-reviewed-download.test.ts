import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {crc32} from 'node:zlib';
import {reviewedScriptIdentity,verifyReviewedScriptBlob,buildReviewedScriptHandoff} from '../src/lib/scriptops-reviewed-download.ts';
const content='Write-Output "synthetic reviewed content"';
const hash=createHash('sha256').update(content).digest('hex');
const script={id:'abc',status:'approved',syncState:'active',currentVersionNumber:3,contentSha256:hash};
test('only current active approved identified scripts are download-ready',()=>{
  assert.deepEqual(reviewedScriptIdentity(script),{id:'abc',expectedVersion:3,expectedSha256:hash});
  assert.equal(reviewedScriptIdentity({...script,status:'draft'}),null);
  assert.equal(reviewedScriptIdentity({...script,syncState:'deprecated'}),null);
  assert.equal(reviewedScriptIdentity({...script,contentSha256:'short'}),null);
});
test('downloaded blob must match exact reviewed bytes',async()=>{
  assert.equal(await verifyReviewedScriptBlob(new Blob([content]),hash),true);
  assert.equal(await verifyReviewedScriptBlob(new Blob(['not reviewed']),hash),false);
});

test('offline technician ZIP retains exact approved source, SHA256SUMS and a non-executing manifest',async()=>{
 const edition=reviewedScriptIdentity(script)!;
 const result=await buildReviewedScriptHandoff(new Blob([content]),edition,'inventory.ps1');
 assert.equal(result.filename,'scriptops-inventory-v3-handoff.zip');assert.equal(result.blob.type,'application/zip');
 const zip=Buffer.from(await result.blob.arrayBuffer()),end=zip.length-22;
 assert.equal(zip.readUInt32LE(end),0x06054b50);assert.equal(zip.readUInt16LE(end+10),4);
 const centralStart=zip.readUInt32LE(end+16),files=new Map<string,Buffer>();let cursor=centralStart;
 for(let i=0;i<4;i++){
  assert.equal(zip.readUInt32LE(cursor),0x02014b50);const size=zip.readUInt32LE(cursor+24),nameLength=zip.readUInt16LE(cursor+28),offset=zip.readUInt32LE(cursor+42);
  const name=zip.subarray(cursor+46,cursor+46+nameLength).toString();assert.equal(zip.readUInt32LE(offset),0x04034b50);assert.equal(zip.readUInt16LE(offset+8),0);assert.equal(zip.readUInt32LE(offset+22),size);assert.equal(zip.readUInt16LE(offset+26),nameLength);
  const data=zip.subarray(offset+30+nameLength,offset+30+nameLength+size);assert.equal(zip.readUInt32LE(cursor+16),crc32(data));assert.equal(zip.readUInt32LE(offset+14),crc32(data));files.set(name,data);cursor+=46+nameLength;
 }
 assert.equal(cursor,end);assert.deepEqual([...files.keys()],['source/inventory.ps1','SHA256SUMS.txt','manifest.json','README.txt']);
 assert.equal(files.get('source/inventory.ps1')!.toString(),content);assert.equal(createHash('sha256').update(files.get('source/inventory.ps1')!).digest('hex'),hash);
 assert.equal(files.get('SHA256SUMS.txt')!.toString(),hash+'  source/inventory.ps1\n');const manifest=JSON.parse(files.get('manifest.json')!.toString());assert.equal(manifest.reviewedVersion,3);assert.equal(manifest.sha256,hash);assert.equal(manifest.byteLength,Buffer.byteLength(content));
 assert.match(files.get('README.txt')!.toString(),/no launcher or auto-run mechanism/);
 await assert.rejects(buildReviewedScriptHandoff(new Blob(['changed']),edition,'inventory.ps1'),/does not match/);
 await assert.rejects(buildReviewedScriptHandoff(new Blob([content]),edition,'../escape.ps1'),/not safe/);
});
