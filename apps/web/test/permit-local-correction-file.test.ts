import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import {checkLocalCorrectionFile,MAX_LOCAL_CORRECTION_FILE_BYTES} from '../src/components/industry/construction-local-correction-file.ts';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP1sAAAAASUVORK5CYII=','base64');
const check=(buf:Buffer,name:string,type:string)=>checkLocalCorrectionFile({name,type,size:buf.length,
  async arrayBuffer(){return Uint8Array.from(buf).buffer;}});
test('fingerprints generated PNG, JPEG-framed and PDF-framed fixtures without claiming that they are safe',async()=>{
  const jpg=Buffer.from([255,216,255,224,0,8,0,1,2,3,255,217]);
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
