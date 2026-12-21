export const MAX_LOCAL_CORRECTION_FILE_BYTES=5*1024*1024;
type LocalFile={name:string;size:number;type:string;arrayBuffer():Promise<ArrayBuffer>};
type Kind='PNG'|'JPEG'|'PDF';
const types={PNG:{mime:'image/png',ext:/\.png$/i},JPEG:{mime:'image/jpeg',ext:/\.jpe?g$/i},PDF:{mime:'application/pdf',ext:/\.pdf$/i}};
const matches=(bytes:Uint8Array,seq:number[],at:number)=>at>=0&&seq.every((b,i)=>bytes[at+i]===b);
const malformed=()=>new Error('The file ending, header or declared format does not match a supported type.');
const supportedRaster=(width:number,height:number)=>
  width>0&&height>0&&width<=8192&&height<=8192&&width*height<=24_000_000;
const jpegFrameMarkers=new Set([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf]);
function jpegHasBoundedFrame(bytes:Uint8Array){
  if(!matches(bytes,[255,216],0)||!matches(bytes,[255,217],bytes.length-2))return false;
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  let i=2,frame=false;
  const end=bytes.length-2;
  while(i<end&&bytes[i++]===0xff){
    while(i<end&&bytes[i]===0xff)i++;
    if(i+3>end)return false;
    const marker=bytes[i++];
    if(marker===0||marker===1||(marker>=0xd0&&marker<=0xd9))return false;
    const length=view.getUint16(i);
    if(length<2||i+length>end)return false;
    if(marker===0xda)return frame&&length>=8&&i+length<end;
    if(jpegFrameMarkers.has(marker)){
      if(frame||length<11||length!==8+3*bytes[i+7]||
        !supportedRaster(view.getUint16(i+5),view.getUint16(i+3)))return false;
      frame=true;
    }
    i+=length;
  }
  return false;
}
function detect(bytes:Uint8Array):Kind{
  if(bytes.length>=45&&matches(bytes,[137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82],0)&&
    matches(bytes,[0,0,0,0,73,69,78,68,174,66,96,130],bytes.length-12)){
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    const width=view.getUint32(16),height=view.getUint32(20);
    if(supportedRaster(width,height))return 'PNG';
    throw malformed();
  }
  if(jpegHasBoundedFrame(bytes))return 'JPEG';
  if(bytes.length>=32&&matches(bytes,[37,80,68,70,45],0)){
    const decoder=new TextDecoder('ascii');
    if(/^%PDF-(?:1\.[0-7]|2\.0)(?:\r\n?|\n)/.test(decoder.decode(bytes.subarray(0,12)))&&
      /(?:\r|\n)%%EOF[\x09\x0A\x0C\x0D\x20]*$/.test(decoder.decode(bytes.subarray(Math.max(0,bytes.length-1024)))))return 'PDF';
  }
  throw malformed();
}

/** A local container sanity check and fingerprint only, never safety scanning or file custody. */
export async function checkLocalCorrectionFile(file:LocalFile,subtle:Pick<SubtleCrypto,'digest'>=crypto.subtle){
  if(!Number.isSafeInteger(file.size)||file.size<=0||file.size>MAX_LOCAL_CORRECTION_FILE_BYTES)
    throw new Error('Choose a nonempty file no larger than 5 MiB.');
  const raw=await file.arrayBuffer();
  const bytes=new Uint8Array(raw);
  try{
    if(bytes.byteLength!==file.size)throw malformed();
    const kind=detect(bytes);
    if(types[kind].mime!==file.type||!types[kind].ext.test(file.name))throw malformed();
    const digest=new Uint8Array(await subtle.digest('SHA-256',raw));
    return {kind,size:file.size,sha256:Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('')};
  }finally{bytes.fill(0);}
}

export const MAX_LOCAL_CORRECTION_BATCH=4;
type Check=Awaited<ReturnType<typeof checkLocalCorrectionFile>>;
export function compareLocalCorrectionFingerprint(local:Check,reference:string){
 const cleaned=reference.trim().toLowerCase();
 if(!/^[a-f0-9]{64}$/.test(cleaned))return 'invalid';
 return local.sha256===cleaned?'match':'different';
}
type BatchRow={number:number}&({status:'invalid';message:string}|{status:'unique';check:Check}|{status:'duplicate';sameAs:number;check:Check});

export async function checkLocalCorrectionBatch(files:readonly LocalFile[],stillActive=()=>true):Promise<BatchRow[]>{
 if(!files.length||files.length>MAX_LOCAL_CORRECTION_BATCH)throw new Error('Choose up to four files for one local check.');
 const first=new Map<string,number>(),result:BatchRow[]=[];
 const assertActive=()=>{if(!stillActive())throw new Error('This local file check is no longer active.');};
 for(const [index,file] of files.entries()){
  assertActive();
  let check:Check;
  const number=index+1;
  try{check=await checkLocalCorrectionFile(file);}
  catch(error){
   assertActive();
   const message=error instanceof Error?error.message:'';
   const safe=message==='Choose a nonempty file no larger than 5 MiB.'||message===malformed().message;
   result.push({number,status:'invalid',message:safe?message:'This file could not be checked on this device.'});
   continue;
  }
  assertActive();
  const sameAs=first.get(check.sha256);
  if(sameAs!==undefined)result.push({number,status:'duplicate',sameAs,check});
  else{first.set(check.sha256,number);result.push({number,status:'unique',check});}
 }
 return result;
}
