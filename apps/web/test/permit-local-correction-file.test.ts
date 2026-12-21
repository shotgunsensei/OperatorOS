import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import {checkLocalCorrectionBatch,checkLocalCorrectionFile,compareLocalCorrectionFingerprint,MAX_LOCAL_CORRECTION_FILE_BYTES} from '../src/components/industry/construction-local-correction-file.ts';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP1sAAAAASUVORK5CYII=','base64');
const jpg=Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAADAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABv/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJoAjEn/2Q==','base64');
const check=(buf:Buffer,name:string,type:string)=>checkLocalCorrectionFile({name,type,size:buf.length,
  async arrayBuffer(){return Uint8Array.from(buf).buffer;}});
test('compares a full local fingerprint without accepting truncated or decorated references',async()=>{
 const local=await check(png,'repair.png','image/png');
 const reference=createHash('sha256').update(png).digest('hex');
 assert.equal(compareLocalCorrectionFingerprint(local,' '+reference.toUpperCase()+'\n'),'match');
 const different=(reference[0]==='a'?'b':'a')+reference.slice(1);
 assert.equal(compareLocalCorrectionFingerprint(local,different),'different');
 for(const input of ['',reference.slice(0,-1),'sha256:'+reference,reference.slice(0,16)+' '+reference.slice(16),reference.slice(0,-1)+'g'])
   assert.equal(compareLocalCorrectionFingerprint(local,input),'invalid');
});
test('fingerprints generated PNG, JPEG-framed and PDF-framed fixtures without claiming that they are safe',async()=>{
  const pdf=Buffer.from('%PDF-1.7\n% Local structural marker fixture only\n%%EOF\n');
  for(const [name,type,kind,bytes] of [['repair.png','image/png','PNG',png],['repair.jpeg','image/jpeg','JPEG',jpg],
    ['repair.pdf','application/pdf','PDF',pdf]] as const){
    const result=await check(bytes,name,type);
    assert.deepEqual(result,{kind,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});
  }
});
test('rejects oversized before reading, MIME or extension mismatch, altered boundaries and impossible raster bounds',async()=>{
  await assert.rejects(checkLocalCorrectionFile({name:'too-big.png',type:'image/png',size:MAX_LOCAL_CORRECTION_FILE_BYTES+1,
    async arrayBuffer(){throw new Error('must not read');}}),/5 MiB/);
  await assert.rejects(check(png,'repair.pdf','application/pdf'),/does not match/);
  await assert.rejects(check(png,'repair.gif','image/png'),/does not match/);
  await assert.rejects(check(Buffer.concat([png,Buffer.from('extra')]),'repair.png','image/png'),/does not match/);
  const huge=Buffer.from(png);huge.writeUInt32BE(10000,16);
  await assert.rejects(check(huge,'repair.png','image/png'),/does not match/);
  await assert.rejects(check(Buffer.from('%PDF-1.7\n% Local structural marker fixture only\n%%EOF active suffix'),'repair.pdf','application/pdf'),/does not match/);
});


test('checks up to four local files in order without echoing filenames or treating copies as distinct',async()=>{
  const sample=(name:string,type:string)=>({name,type,size:png.length,async arrayBuffer(){return Uint8Array.from(png).buffer;}});
  const results=await checkLocalCorrectionBatch([
    sample('private-location.png','image/png'),sample('malformed.pdf','application/pdf'),sample('renamed.png','image/png'),
  ]);
  assert.deepEqual(results.map(result=>result.status),['unique','invalid','duplicate']);
  assert.deepEqual(results.map(result=>result.number),[1,2,3]);
  assert.equal(results[2].status==='duplicate'&&results[2].sameAs,1);
  assert.equal(JSON.stringify(results).includes('private-location'),false);
});

test('oversized batch is refused before reading and a retired check does not read more files',async()=>{
  let reads=0,active=true;
  const file={name:'fixture.png',type:'image/png',size:png.length,async arrayBuffer(){
    reads++;active=false;return Uint8Array.from(png).buffer;
  }};
  await assert.rejects(checkLocalCorrectionBatch(Array.from({length:5},()=>file)),/up to four/);
  assert.equal(reads,0);
  await assert.rejects(checkLocalCorrectionBatch([file,file],()=>active),/no longer active/);
  assert.equal(reads,1);
});

test('JPEG check requires bounded dimensions and a complete frame before preview',async()=>{
 const tooWide=Buffer.from(jpg),sof=tooWide.indexOf(Buffer.from([255,192]));
 assert.ok(sof>0);
 tooWide.writeUInt16BE(9000,sof+7);
 const tooMany=Buffer.from(jpg);
 tooMany.writeUInt16BE(6000,sof+5);tooMany.writeUInt16BE(6000,sof+7);
 for(const bytes of [tooWide,tooMany,Buffer.from([255,216,255,224,0,8,0,1,2,3,255,217])])
   await assert.rejects(check(bytes,'repair.jpeg','image/jpeg'),/does not match/);
});
