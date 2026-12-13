export const permitEvidenceMaxBytes=5*1024*1024;
const supported=['application/pdf','image/jpeg','image/png'] as const;
type Mime=typeof supported[number];
export type EvidenceFile={id:string;fileName:string;mime:Mime;sizeBytes:number;sha256:string;scanStatus:'clean';version:number};
export type FileAnnotation={id:string;fileId:string;fileVersion:number;fileSha256:string;annotationSha256:string;edition:number;
  previousAnnotationId:string|null;previousAnnotationSha256:string|null;text:string;recordedAt:string};
export type PermitEvidenceTransport={
  list:(signal?:AbortSignal)=>Promise<EvidenceFile[]>;
  upload:(file:File,signal?:AbortSignal)=>Promise<{file:EvidenceFile;replayed:boolean}>;
  download:(file:EvidenceFile,signal?:AbortSignal)=>Promise<Blob>;
  listAnnotations:(file:EvidenceFile,signal?:AbortSignal)=>Promise<FileAnnotation[]>;
  annotate:(file:EvidenceFile,input:{requestId:string;previousAnnotationId:string|null;text:string},signal?:AbortSignal)=>Promise<FileAnnotation>;
};
const legalId=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const validDigest=/^[0-9a-f]{64}$/;
const nameOk=(name:string)=>name.length>0&&name.length<=124&&!/[/\\\x00-\x1f\x7f]/.test(name)&&name!=='.'&&name!=='..';
function isMime(input:unknown):input is Mime{return supported.includes(input as Mime);}
function checkMetadata(input:unknown):EvidenceFile {
  if(!input||typeof input!=='object')throw new Error('The file response could not be verified.');
  const f=input as EvidenceFile;
  if(!legalId.test(f.id)||typeof f.fileName!=='string'||!nameOk(f.fileName)||!isMime(f.mime)||!Number.isSafeInteger(f.sizeBytes)||
    f.sizeBytes<1||f.sizeBytes>permitEvidenceMaxBytes||!validDigest.test(f.sha256)||f.scanStatus!=='clean'||
    !Number.isSafeInteger(f.version)||f.version<1)throw new Error('The file response could not be verified.');
  return f;
}
function checkAnnotation(input:unknown,file:EvidenceFile):FileAnnotation{
  if(!input||typeof input!=='object')throw new Error('The annotation did not match this exact file.');
  const r=input as FileAnnotation;
  if(!legalId.test(r.id)||r.fileId!==file.id||r.fileSha256!==file.sha256||r.fileVersion!==file.version||
    !validDigest.test(r.annotationSha256)||!Number.isSafeInteger(r.edition)||r.edition<1||
    typeof r.text!=='string'||r.text.length<4||r.text.length>1000||typeof r.recordedAt!=='string'||
    (r.previousAnnotationId!==null&&!legalId.test(r.previousAnnotationId))||
    (r.previousAnnotationSha256!==null&&!validDigest.test(r.previousAnnotationSha256)))
    throw new Error('The annotation did not match this exact file.');
  return r;
}
function validateMagic(mime:Mime,bytes:Uint8Array){
  const magic=mime==='application/pdf'?[0x25,0x50,0x44,0x46,0x2d]:mime==='image/jpeg'?[0xff,0xd8,0xff]:[0x89,0x50,0x4e,0x47,13,10,26,10];
  if(!magic.every((b,i)=>bytes[i]===b))throw new Error('The bytes do not match the selected PDF, JPEG or PNG format.');
}
async function sha(buffer:ArrayBuffer){return [...new Uint8Array(await crypto.subtle.digest('SHA-256',buffer))].map(b=>b.toString(16).padStart(2,'0')).join('');}
function b64(bytes:Uint8Array){
  let raw='';for(let i=0;i<bytes.length;i+=24576)raw+=String.fromCharCode(...bytes.subarray(i,i+24576));return btoa(raw);
}
async function bounded(response:Response,exact:number){
  if(!response.body)throw new Error('The verified download is empty.');
  const reader=response.body.getReader(),data=new Uint8Array(exact);let offset=0;
  try{
    while(true){
      const {value,done}=await reader.read();if(done)break;
      if(offset+value.length>exact){await reader.cancel();throw new Error('The download exceeded the recorded size.');}
      data.set(value,offset);offset+=value.length;
    }
  }finally{reader.releaseLock();}
  if(offset!==exact)throw new Error('The download does not match the recorded size.');
  return data;
}

/** Test only. This factory never creates a production transport or accepts an arbitrary URL. */
export function createLoopbackPermitEvidenceTransport({tenantId,projectId,correctionId,getTenantId}:{
  tenantId:string;projectId:string;correctionId:string;getTenantId:()=>string|null|undefined;
}):PermitEvidenceTransport {
  const loopback=()=>typeof window!=='undefined'&&['127.0.0.1','localhost','[::1]'].includes(window.location.hostname);
  if(!loopback()||![tenantId,projectId,correctionId].every(id=>legalId.test(id)))throw new Error('The disposable Permit file workspace is unavailable.');
  const base='/api/modules/permit-warranty/projects/'+projectId+'/corrections/'+correctionId+'/dedicated-evidence-test';
  const scope=()=>{if(!loopback()||getTenantId()!==tenantId)throw new Error('The job scope changed. Reopen the disposable evidence workspace.');};
  async function call(path:string,options:RequestInit={}){
    scope();
    const res=await fetch(base+path,{...options,credentials:'same-origin',mode:'same-origin',redirect:'error',cache:'no-store',
      headers:{'X-Tenant-Id':tenantId,...(options.method==='POST'?{'Content-Type':'application/json'}:{})}});
    scope();
    if(!res.ok){
      if(res.status===404||res.status===403)throw new Error('This assigned correction or file is not available to your account.');
      if(res.status===503)throw new Error('The safety check is unavailable. No upload was confirmed.');
      throw new Error('The file request could not be verified.');
    }
    return res;
  }
  return {
    async list(signal){
      const result=await (await call('',{signal})).json();
      scope();if(!Array.isArray(result.files)||result.files.length>12)throw new Error('The file list could not be verified.');
      return result.files.map(checkMetadata);
    },
    async upload(file,signal){
      scope();
      if(!nameOk(file.name)||!isMime(file.type)||file.size<1||file.size>permitEvidenceMaxBytes)
        throw new Error('Choose a named PDF, JPEG or PNG no larger than 5 MiB.');
      const buffer=await file.arrayBuffer(),bytes=new Uint8Array(buffer);validateMagic(file.type,bytes);
      const expectedSha256=await sha(buffer);
      const result=await (await call('',{method:'POST',signal,body:JSON.stringify({fileName:file.name,mime:file.type,contentBase64:b64(bytes),expectedSha256})})).json();
      scope();
      const saved=checkMetadata(result.file);
      if(saved.sha256!==expectedSha256||saved.sizeBytes!==file.size||saved.mime!==file.type||typeof result.replayed!=='boolean')
        throw new Error('The server receipt does not match the selected file. Reload before retrying.');
      return {file:saved,replayed:result.replayed};
    },
    async listAnnotations(file,signal){
      const meta=checkMetadata(file);
      const result=await (await call('/'+meta.id+'/annotations',{signal})).json();
      scope();
      if(!Array.isArray(result.annotations)||result.annotations.length>20)throw new Error('The annotation list could not be verified.');
      const annotations=result.annotations.map((r:unknown)=>checkAnnotation(r,meta)) as FileAnnotation[];
      for(const [i,row] of annotations.entries()){
        const prior=annotations[i+1];
        if(row.edition!==(prior?.edition??0)+1||row.previousAnnotationId!==(prior?.id??null)||
          row.previousAnnotationSha256!==(prior?.annotationSha256??null))throw new Error('The exact annotation history could not be verified.');
      }
      return annotations;
    },
    async annotate(file,input,signal){
      const meta=checkMetadata(file);const text=input.text.trim();
      if(!legalId.test(input.requestId)||text.length<4||text.length>1000)throw new Error('Enter an annotation of 4 to 1,000 characters.');
      const result=await (await call('/'+meta.id+'/annotations',{method:'POST',signal,body:JSON.stringify({...input,text,
        expectedFileVersion:meta.version,expectedSha256:meta.sha256})})).json();
      scope();
      const saved=checkAnnotation(result.annotation,meta);
      if(saved.previousAnnotationId!==input.previousAnnotationId||saved.text!==text)
        throw new Error('The saved annotation did not match the reviewed revision.');
      return saved;
    },
    async download(file,signal){
      scope();const meta=checkMetadata(file),res=await call('/'+meta.id+'/content',{signal});
      if(res.headers.get('content-type')!==meta.mime||res.headers.get('x-evidence-sha256')!==meta.sha256||
        res.headers.get('content-length')!==String(meta.sizeBytes)||!/^attachment(?:;|$)/i.test(res.headers.get('content-disposition')??'')||
        res.headers.get('x-content-type-options')!=='nosniff'||!res.headers.get('cache-control')?.includes('no-store'))
        throw new Error('The private response does not match the recorded file.');
      const bytes=await bounded(res,meta.sizeBytes);validateMagic(meta.mime,bytes);
      if(await sha(bytes.buffer)!==meta.sha256)throw new Error('The download checksum did not match. Nothing was saved.');
      scope();
      return new Blob([bytes],{type:'application/octet-stream'});
    },
  };
}
