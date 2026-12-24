import {checkLocalCorrectionFile} from './construction-local-correction-file';

export const MAX_PRIVATE_REPAIR_BYTES=2*1024*1024;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const hex=/^[a-f0-9]{64}$/;
const allowed=['application/pdf','image/jpeg','image/png'] as const;
type Mime=typeof allowed[number];
export type PrivateFileSelection={id:string;attachmentVersion:number;sha256:string};
export type PrivateFilePin=PrivateFileSelection & {stagedRevision:number};
type Scan='pending'|'clean'|'infected'|'unavailable'|'error';
const scans:readonly Scan[]=['pending','clean','infected','unavailable','error'];
export type PrivateFileReceipt=PrivateFileSelection & {correctionVersion:number;mimeType:Mime;sizeBytes:number;scanStatus:Scan;scanRetryAvailable?:true};
export type PrivateFileDraft={requestId:string;expectedVersion:number;sha256:string;mimeType:Mime;contentBase64:string;sizeBytes:number};
const revision=(n:unknown):n is number=>typeof n==='number'&&Number.isInteger(n)&&n>0&&n<=2_147_483_647;
const map=(value:unknown):Record<string,unknown>|null=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
const mime=(value:unknown):value is Mime=>allowed.some(type=>type===value);
const scan=(value:unknown):value is Scan=>scans.some(type=>type===value);

function readSelection(value:Record<string,unknown>):PrivateFileSelection|null{
  const {id,attachmentVersion,sha256}=value;
  return typeof id==='string'&&uuid.test(id)&&revision(attachmentVersion)&&typeof sha256==='string'&&hex.test(sha256)
    ?{id,attachmentVersion,sha256}:null;
}

export async function preparePrivateRepairFile(file:File,version:number):Promise<PrivateFileDraft>{
  if(!revision(version)||!Number.isInteger(file.size)||file.size<1||file.size>MAX_PRIVATE_REPAIR_BYTES||!mime(file.type))
    throw new Error('Choose one PDF, JPEG or PNG no larger than 2 MiB.');
  const raw=await file.arrayBuffer(),bytes=new Uint8Array(raw);
  try{
    if(raw.byteLength!==file.size)throw new Error('The selected file changed. Choose it again.');
    // The local checker validates a scratch copy (which it zeroes). The payload
    // is made from the same captured File bytes that were fingerprinted.
    const checked=await checkLocalCorrectionFile({name:file.name,size:file.size,type:file.type,arrayBuffer:async()=>raw.slice(0)});
    let data='';
    for(let offset=0;offset<bytes.length;offset+=8192)data+=String.fromCharCode(...bytes.subarray(offset,offset+8192));
    return {requestId:crypto.randomUUID(),expectedVersion:version,sha256:checked.sha256,mimeType:file.type,
      contentBase64:btoa(data),sizeBytes:bytes.length};
  }finally{bytes.fill(0);}
}
export function readPrivateFileReceipt(value:unknown,draft:Pick<PrivateFileDraft,'expectedVersion'|'sha256'|'mimeType'|'sizeBytes'>,
  previous?:PrivateFileReceipt):PrivateFileReceipt|null{
  const record=map(value);
  if(!record)return null;
  const selection=readSelection(record);
  const {correctionVersion,mimeType,sizeBytes,scanStatus,scanRetryAvailable}=record;
  if(!selection||selection.sha256!==draft.sha256||correctionVersion!==draft.expectedVersion||
    mimeType!==draft.mimeType||sizeBytes!==draft.sizeBytes||!scan(scanStatus)||
    (Object.hasOwn(record,'scanRetryAvailable')&&(scanRetryAvailable!==true||!['pending','unavailable'].includes(scanStatus)))||
    (previous&&(previous.id!==selection.id||selection.attachmentVersion<previous.attachmentVersion||
      (previous.attachmentVersion===selection.attachmentVersion&&previous.scanStatus!==scanStatus))))return null;
  return {...selection,correctionVersion:draft.expectedVersion,mimeType:draft.mimeType,sizeBytes:draft.sizeBytes,scanStatus,...(scanRetryAvailable===true?{scanRetryAvailable:true as const}:{})};
}
// Submitted manager review must match the exact immutable clean pin. Unlike
// a worker's staged list, a newer receipt is not interchangeable here.
export function readSubmittedPrivateFileReceipt(value:unknown,selection:PrivateFileSelection,version:number):PrivateFileReceipt|null {
  const packet=map(value),row=map(packet?.file);
  if(!packet||Object.keys(packet).length!==1||!row||
    Object.keys(row).sort().join(',')!=='attachmentVersion,correctionVersion,id,mimeType,scanStatus,sha256,sizeBytes'||
    !revision(version)||!mime(row.mimeType)||typeof row.sizeBytes!=='number'||!Number.isInteger(row.sizeBytes)||
    row.sizeBytes<1||row.sizeBytes>MAX_PRIVATE_REPAIR_BYTES||row.scanStatus!=='clean')return null;
  const parsed=readPrivateFileReceipt(row,{expectedVersion:version,sha256:selection.sha256,mimeType:row.mimeType,sizeBytes:row.sizeBytes});
  return parsed&&parsed.id===selection.id&&parsed.attachmentVersion===selection.attachmentVersion?parsed:null;
}
export function readPrivateFilePin(value:unknown,version:number):PrivateFilePin|null{
  if(typeof value!=='string'||value.length>255)return null;
  try{
    const record=map(JSON.parse(value));
    if(!record||Object.keys(record).length!==4||!revision(record.stagedRevision)||record.stagedRevision>=version)return null;
    const p=readSelection(record);
    return p?{...p,stagedRevision:record.stagedRevision}:null;
  }catch{return null;}
}
export function privateFileStatusPath(correctionId:string,selection:PrivateFileSelection,correctionVersion:number,mode:'status'|'download'|'retry-scan'){
  return '/'+encodeURIComponent(correctionId)+'/private-files/'+encodeURIComponent(selection.id)+'/'+mode+
    '?'+new URLSearchParams({revision:String(correctionVersion),sha256:selection.sha256}).toString();
}

export function privateFileListPath(correctionId:string,correctionVersion:number){
  return '/'+encodeURIComponent(correctionId)+'/private-files?'+new URLSearchParams({revision:String(correctionVersion)}).toString();
}
export function readSavedPrivateRepairFiles(value:unknown,version:number):PrivateFileReceipt[]|null{
  const packet=map(value);
  if(!packet||!revision(version)||!Array.isArray(packet.files)||packet.files.length>4)return null;
  const ids=new Set<string>(),files:PrivateFileReceipt[]=[];
  for(const item of packet.files){
    const row=map(item);
    if(!row||!['attachmentVersion,correctionVersion,id,mimeType,scanStatus,sha256,sizeBytes',
      'attachmentVersion,correctionVersion,id,mimeType,scanRetryAvailable,scanStatus,sha256,sizeBytes'].includes(Object.keys(row).sort().join(','))||
      !mime(row.mimeType)||typeof row.sizeBytes!=='number'||!Number.isInteger(row.sizeBytes)||row.sizeBytes<1||row.sizeBytes>MAX_PRIVATE_REPAIR_BYTES||
      typeof row.sha256!=='string')return null;
    const parsed=readPrivateFileReceipt(row,{expectedVersion:version,sha256:row.sha256,mimeType:row.mimeType,sizeBytes:row.sizeBytes});
    if(!parsed||ids.has(parsed.id))return null;
    ids.add(parsed.id);files.push(parsed);
  }
  return files;
}

export function matchingSavedFiles(value:unknown,draft:Pick<PrivateFileDraft,'expectedVersion'|'sha256'|'mimeType'|'sizeBytes'>):PrivateFileReceipt[]|null{
  const files=readSavedPrivateRepairFiles(value,draft.expectedVersion);
  return files?.filter(item=>item.sha256===draft.sha256&&item.mimeType===draft.mimeType&&item.sizeBytes===draft.sizeBytes)??null;
}
