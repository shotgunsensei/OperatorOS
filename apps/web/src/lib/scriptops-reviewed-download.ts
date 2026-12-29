export function reviewedScriptIdentity(script:Record<string,unknown>|null|undefined){
  if(!script||script.status!=='approved'||script.syncState!=='active'||typeof script.id!=='string'||!script.id||
    typeof script.currentVersionNumber!=='number'||!Number.isSafeInteger(script.currentVersionNumber)||script.currentVersionNumber<1||
    typeof script.contentSha256!=='string'||!/^[a-f0-9]{64}$/i.test(script.contentSha256))return null;
  return {id:script.id,expectedVersion:script.currentVersionNumber,expectedSha256:script.contentSha256.toLowerCase()};
}
export async function verifyReviewedScriptBlob(blob:Blob,expectedSha256:string):Promise<boolean>{
  if(!globalThis.crypto?.subtle||!/^[a-f0-9]{64}$/i.test(expectedSha256))return false;
  const digest=await globalThis.crypto.subtle.digest('SHA-256',await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('')===expectedSha256.toLowerCase();
}

// Browser-side stored ZIP: no execution, no new network request or provider.
type ReviewedEdition=NonNullable<ReturnType<typeof reviewedScriptIdentity>>;
function crc32(bytes:Uint8Array){let crc=0xffffffff;for(const byte of bytes){crc^=byte;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return (crc^0xffffffff)>>>0;}
function storedZip(entries:{name:string;content:ArrayBuffer}[]):Blob{
 const enc=new TextEncoder(),locals:BlobPart[]=[],central:BlobPart[]=[];let offset=0,centralSize=0;
 for(const entry of entries){
  const name=enc.encode(entry.name),data=new Uint8Array(entry.content),crc=crc32(data),local=new Uint8Array(30+name.length),l=new DataView(local.buffer);
  l.setUint32(0,0x04034b50,true);l.setUint16(4,20,true);l.setUint16(6,0x0800,true);l.setUint16(12,0x0021,true);l.setUint32(14,crc,true);l.setUint32(18,data.length,true);l.setUint32(22,data.length,true);l.setUint16(26,name.length,true);local.set(name,30);
  const header=new Uint8Array(46+name.length),h=new DataView(header.buffer);h.setUint32(0,0x02014b50,true);h.setUint16(4,20,true);h.setUint16(6,20,true);h.setUint16(8,0x0800,true);h.setUint16(14,0x0021,true);h.setUint32(16,crc,true);h.setUint32(20,data.length,true);h.setUint32(24,data.length,true);h.setUint16(28,name.length,true);h.setUint32(42,offset,true);header.set(name,46);
  locals.push(local.buffer,entry.content);central.push(header.buffer);offset+=local.length+data.length;centralSize+=header.length;
 }
 const end=new Uint8Array(22),e=new DataView(end.buffer);e.setUint32(0,0x06054b50,true);e.setUint16(8,entries.length,true);e.setUint16(10,entries.length,true);e.setUint32(12,centralSize,true);e.setUint32(16,offset,true);
 return new Blob([...locals,...central,end.buffer],{type:'application/zip'});
}
export const safeScriptHandoffFilename=(filename:string)=>/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/.test(filename)&&!filename.endsWith('.')&&!/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(filename);
export async function buildReviewedScriptHandoff(blob:Blob,edition:ReviewedEdition,filename:string){
 if(!Number.isSafeInteger(edition.expectedVersion)||edition.expectedVersion<1||!/^[a-f0-9]{64}$/i.test(edition.expectedSha256)||blob.size<1||blob.size>16*1024*1024)throw Error('Exact reviewed source metadata is unavailable for a handoff package.');
 if(!safeScriptHandoffFilename(filename))throw Error('The reviewed filename is not safe for an offline package. Download the verified source normally.');
 const content=await blob.arrayBuffer(),hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',content)),b=>b.toString(16).padStart(2,'0')).join('');
 if(hash!==edition.expectedSha256.toLowerCase())throw Error('The received file does not match the reviewed SHA-256. No package was saved.');
 const path='source/'+filename,enc=new TextEncoder();const encode=(s:string)=>enc.encode(s).buffer as ArrayBuffer;
 const manifest={schema:'operatoros.scriptops.local-handoff.v1',scriptId:edition.id,reviewedVersion:edition.expectedVersion,sourceFile:path,byteLength:content.byteLength,sha256:hash,approvalScope:'Exact source bytes returned by approved download; not endpoint execution authorization'};
 const readme=['SCRIPT OPS - REVIEWED SOURCE HANDOFF','',`Reviewed version: ${edition.expectedVersion}`,`Source: ${path}`,`SHA-256: ${hash}`,'', 'Extract to a private authorized work folder. The archive contains no launcher or auto-run mechanism.','Compare the source file SHA-256 with SHA256SUMS.txt before using your organization-approved procedure.','This is an offline copy of the reviewed edition, not proof that approval remains current, that an endpoint is safe, or that execution is authorized.','Reopen the current ScriptOps record to check approval and safety notes before handing the script to an authorized technician.','Do not distribute this private source outside authorized recipients.',''].join('\r\n');
 const zip=storedZip([{name:path,content},{name:'SHA256SUMS.txt',content:encode(hash+'  '+path+'\n')},{name:'manifest.json',content:encode(JSON.stringify(manifest,null,2)+'\n')},{name:'README.txt',content:encode(readme)}]);
 return {blob:zip,filename:'scriptops-'+filename.replace(/\.[^.]*$/,'')+'-v'+edition.expectedVersion+'-handoff.zip',sha256:hash};
}

// Accept only our exact deterministic stored package. Never extract paths, inflate
// compressed data, execute source, or trust a manifest/checksum from the archive.
export async function verifyReviewedScriptHandoff(archive:Blob,edition:ReviewedEdition){
 const limit=16*1024*1024+16*1024;
 if(archive.size<100||archive.size>limit)throw Error('Choose a non-empty ScriptOps offline handoff package up to 16 MB plus manifest overhead.');
 const data=await archive.arrayBuffer(),bytes=new Uint8Array(data),view=new DataView(data);
 if(view.getUint32(0,true)!==0x04034b50||view.getUint16(6,true)!==0x0800||view.getUint16(8,true)!==0||view.getUint16(28,true)!==0)throw Error('This is not an exact stored ScriptOps handoff package.');
 const size=view.getUint32(18,true),nameLength=view.getUint16(26,true),start=30+nameLength;
 if(size<1||size>16*1024*1024||view.getUint32(22,true)!==size||nameLength<8||nameLength>168||start+size>=bytes.length)throw Error('The stored package structure does not match.');
 let path:string;try{path=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(30,start));}catch{throw Error('The source package path is invalid.');}
 if(!path.startsWith('source/')||!safeScriptHandoffFilename(path.slice(7)))throw Error('The source package path is not a safe exact ScriptOps path.');
 const canonical=await buildReviewedScriptHandoff(archive.slice(start,start+size),edition,path.slice(7));
 const expected=new Uint8Array(await canonical.blob.arrayBuffer());
 if(expected.length!==bytes.length||expected.some((byte,i)=>byte!==bytes[i]))throw Error('Package content or manifest does not match the exact reviewed handoff.');
 return {sourceFile:path,sourceBytes:size,sha256:canonical.sha256};
}
