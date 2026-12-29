import {MAX_PRIVATE_REPAIR_BYTES,preparePrivateRepairFile,type PrivateFileDraft} from './construction-correction-private-file';
export type PrivateDraftScope={tenantId:string;actorId:string;correctionId:string;version:number};
const schema='operatoros.permit.private-draft.v1',iterations=600000,maxEnvelope=4*1024*1024,lifetime=7*24*60*60*1000;
const encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{fatal:true});
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
function b64(bytes:Uint8Array){let s='';for(let i=0;i<bytes.length;i+=8192)s+=String.fromCharCode(...bytes.subarray(i,i+8192));return btoa(s);}
function decodeB64(value:unknown,max:number){
 if(typeof value!=='string'||value.length>4*Math.ceil(max/3)||value.length%4!==0||!/^[A-Za-z0-9+/]*={0,2}$/.test(value))throw Error('Invalid encrypted package encoding.');
 const text=atob(value),bytes=new Uint8Array(text.length);if(bytes.length>max||btoa(text)!==value)throw Error('Invalid encrypted package length.');for(let i=0;i<text.length;i++)bytes[i]=text.charCodeAt(i);return bytes;
}
function basis(scope:PrivateDraftScope){
 if(!scope.tenantId||!scope.actorId||!scope.correctionId||!Number.isSafeInteger(scope.version)||scope.version<1)throw Error('Reopen your exact assigned correction.');
 return encoder.encode(JSON.stringify([schema,scope.tenantId,scope.actorId,scope.correctionId,scope.version]));
}
async function key(passphrase:string,salt:Uint8Array){
 if(passphrase.length<12||passphrase.length>256)throw Error('Use a separate passphrase of 12 to 256 characters.');
 const raw=encoder.encode(passphrase);
 try{const base=await crypto.subtle.importKey('raw',raw.buffer as ArrayBuffer,'PBKDF2',false,['deriveKey']);return await crypto.subtle.deriveKey({name:'PBKDF2',salt:salt.buffer as ArrayBuffer,iterations,hash:'SHA-256'},base,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);}finally{raw.fill(0);}
}
export async function encryptPrivateCorrectionDraft(draft:PrivateFileDraft,scope:PrivateDraftScope,passphrase:string){
 if(draft.expectedVersion!==scope.version||!uuid.test(draft.requestId)||draft.sizeBytes<1||draft.sizeBytes>MAX_PRIVATE_REPAIR_BYTES)throw Error('Exact prepared draft unavailable.');
 const aad=basis(scope),salt=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12));
 const payload=encoder.encode(JSON.stringify({draft,createdAt:Date.now()}));
 try{const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad.buffer as ArrayBuffer,tagLength:128},await key(passphrase,salt),payload.buffer as ArrayBuffer);
 const blob=new Blob([JSON.stringify({schema,kdf:'PBKDF2-SHA256-600000',salt:b64(salt),iv:b64(iv),ciphertext:b64(new Uint8Array(ciphertext))})],{type:'application/json'});if(blob.size>maxEnvelope)throw Error('Encrypted draft exceeds local limit.');return blob;
 }finally{payload.fill(0);}
}
export async function decryptPrivateCorrectionDraft(blob:Blob,scope:PrivateDraftScope,passphrase:string):Promise<PrivateFileDraft>{
 if(blob.size<100||blob.size>maxEnvelope)throw Error('Choose one encrypted private draft under 4 MiB.');
 let envelope;try{envelope=JSON.parse(await blob.text());}catch{throw Error('Not a supported encrypted private draft.');}if(!envelope||typeof envelope!=='object'||Object.keys(envelope).sort().join(',')!=='ciphertext,iv,kdf,salt,schema'||envelope.schema!==schema||envelope.kdf!=='PBKDF2-SHA256-600000')throw Error('Not a supported encrypted private draft.');
 const salt=decodeB64(envelope.salt,16),iv=decodeB64(envelope.iv,12),ciphertext=decodeB64(envelope.ciphertext,maxEnvelope);
 if(salt.length!==16||iv.length!==12||ciphertext.length<17)throw Error('Encrypted private draft structure is invalid.');
 let plain:ArrayBuffer;
 try{plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:iv.buffer as ArrayBuffer,additionalData:basis(scope).buffer as ArrayBuffer,tagLength:128},await key(passphrase,salt),ciphertext.buffer as ArrayBuffer);}
 catch{throw Error('Draft cannot be unlocked for this exact account, assignment revision and passphrase.');}
 finally{ciphertext.fill(0);}
 const scratch=new Uint8Array(plain);
 try{
  let parsed;try{parsed=JSON.parse(decoder.decode(scratch));}catch{throw Error('Encrypted draft content is invalid.');}const d=parsed?.draft;
  if(!parsed||Object.keys(parsed).sort().join(',')!=='createdAt,draft'||typeof parsed.createdAt!=='number'||!Number.isSafeInteger(parsed.createdAt)||parsed.createdAt>Date.now()+60000||Date.now()-parsed.createdAt>lifetime||!d||Object.keys(d).sort().join(',')!=='contentBase64,expectedVersion,mimeType,requestId,sha256,sizeBytes'||!uuid.test(d.requestId)||d.expectedVersion!==scope.version||!['application/pdf','image/jpeg','image/png'].includes(d.mimeType)||!Number.isSafeInteger(d.sizeBytes)||d.sizeBytes<1||d.sizeBytes>MAX_PRIVATE_REPAIR_BYTES||!(/^[a-f0-9]{64}$/.test(d.sha256)))throw Error('Encrypted draft expired or does not match the exact assignment revision.');
  const fileBytes=decodeB64(d.contentBase64,MAX_PRIVATE_REPAIR_BYTES);
  try{
   const checked=await preparePrivateRepairFile(new File([fileBytes.buffer as ArrayBuffer],'recovered-private-draft'+(d.mimeType==='image/png'?'.png':d.mimeType==='image/jpeg'?'.jpg':'.pdf'),{type:d.mimeType}),scope.version);
   if(checked.sha256!==d.sha256||checked.sizeBytes!==d.sizeBytes||checked.contentBase64!==d.contentBase64)throw Error('Original draft bytes could not be confirmed.');
   return {...checked,requestId:d.requestId};
  }finally{fileBytes.fill(0);}
 }finally{scratch.fill(0);}
}
