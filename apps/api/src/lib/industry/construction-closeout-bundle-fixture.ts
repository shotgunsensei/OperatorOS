import {createHash} from 'node:crypto';
import {z} from 'zod';
import {verifyConstructionCloseoutV2} from './construction-closeout-manifest.js';

const packetLimit=64*1024, maxFiles=6, byteLimit=1024*1024, manifestPartLimit=16*1024;
const uuid=z.string().uuid(), digest=z.string().regex(/^[a-f0-9]{64}$/), version=z.number().int().positive().max(2_147_483_647);
const binding=z.object({entryId:z.string().min(1).max(100),entrySha256:digest,sourceId:uuid,sourceVersion:version,
  receiptId:uuid,receiptVersion:version,fileSha256:digest}).strict();
const supplement=z.object({format:z.literal('permit-file-bindings-v1'),tenantId:uuid,projectId:uuid,packetSha256:digest,
  files:z.array(binding).min(1).max(maxFiles)}).strict();
const entry=z.object({id:z.string().min(1).max(100),entrySha256:digest,fileContent:z.enum(['not_applicable','no_original_file']),
  source:z.object({id:uuid,version}).passthrough()}).passthrough();
const packet=z.object({format:z.literal('operatoros-permit-closeout-v2'),tenantId:uuid,projectId:uuid,
  version,entries:z.array(entry).max(800)}).passthrough();
const request=z.object({tenantId:uuid,projectId:uuid,packetSha256:digest,supplementSha256:digest}).strict();
const sha=(body:string|Buffer)=>createHash('sha256').update(body).digest('hex');
type Binding=z.output<typeof binding>;
type Target=z.output<typeof request>;
type File={
  tenantId:string;projectId:string;sourceId:string;sourceVersion:number;receiptId:string;receiptVersion:number;fileSha256:string;
  checkedState:'current_reviewed'|'stale'|'revoked'|'unreviewed';mime:string;bytes?:Buffer;
};
export type PermitBundleFixtureRead={
  // Must read only immutable protected records via the already signed job context,
  // not rehydrate the records from user-supplied strings or use independent checks.
  target:Target;manifest:string;supplement:string;files:ReadonlyMap<string,File>;
  validateReviewedPng:(bytes:Buffer)=>void;
};
export class PermitBundleFixtureError extends Error {
  constructor(){super('The exact private bundle could not be verified. No bytes were released.');}
}
const denied=():never=>{throw new PermitBundleFixtureError();};
function bounded(body:string,limit:number,expected:string){
  if(typeof body!=='string'||Buffer.byteLength(body,'utf8')>limit||sha(body)!==expected)return denied();
  try{return JSON.parse(body) as unknown;}catch{return denied();}
}

/** Not a mounted HTTP surface, runtime storage adapter, archival format, or production authorization check.
 * The future mounted adapter must acquire all records under a single signed exact-job transactional snapshot,
 * verify independent review and revocation there, and issue private/no-store attachment bytes to that actor only.
 * Fixtures pass only generated data; this verifier cannot manufacture an attestation or grant access.
 */
export function verifyDisposablePermitBundle(input:PermitBundleFixtureRead){
  if(process.env.NODE_ENV!=='test'||process.env.APP_ENV==='production'||process.env.PARITY_DATABASE_IS_DISPOSABLE!=='1')return denied();
  const target=request.safeParse(input.target);if(!target.success)return denied();
  const scope=target.data;
  const raw=bounded(input.manifest,packetLimit,scope.packetSha256), parsed=packet.safeParse(raw);
  if(!parsed.success||!verifyConstructionCloseoutV2(raw as Record<string,unknown>)||parsed.data.projectId!==scope.projectId||parsed.data.tenantId!==scope.tenantId)return denied();
  const links=supplement.safeParse(bounded(input.supplement,manifestPartLimit,scope.supplementSha256));
  if(!links.success||links.data.projectId!==scope.projectId||links.data.tenantId!==scope.tenantId||
    links.data.packetSha256!==scope.packetSha256)return denied();
  const required=parsed.data.entries.filter(e=>e.fileContent==='no_original_file');
  if(required.length!==links.data.files.length||required.length!==input.files.size)return denied();
  const uniqueEntries=new Set<string>(),uniqueReceipts=new Set<string>(),output:{entryId:string;receiptId:string;sha256:string;base64:string}[]=[];
  let bytesTotal=0;
  for(const link of links.data.files){
    if(uniqueEntries.has(link.entryId)||uniqueReceipts.has(link.receiptId))return denied();
    uniqueEntries.add(link.entryId);uniqueReceipts.add(link.receiptId);
    const match=required.filter(e=>e.id===link.entryId);
    if(match.length!==1||match[0].entrySha256!==link.entrySha256||match[0].source.id!==link.sourceId||match[0].source.version!==link.sourceVersion)return denied();
    const row=input.files.get(link.receiptId);
    if(!row||row.checkedState!=='current_reviewed'||row.tenantId!==scope.tenantId||row.projectId!==scope.projectId||row.sourceId!==link.sourceId||
      row.sourceVersion!==link.sourceVersion||row.receiptId!==link.receiptId||row.receiptVersion!==link.receiptVersion||row.fileSha256!==link.fileSha256||
      row.mime!=='image/png'||!Buffer.isBuffer(row.bytes))return denied();
    bytesTotal+=row.bytes.length;
    if(!row.bytes.length||bytesTotal>byteLimit||sha(row.bytes)!==link.fileSha256)return denied();
    try{input.validateReviewedPng(Buffer.from(row.bytes));}catch{return denied();}
    output.push({entryId:link.entryId,receiptId:link.receiptId,sha256:row.fileSha256,base64:row.bytes.toString('base64')});
  }
  // No filename, URLs, ZIP entries or extraction support. JSON is sorted and contains only verified synthetic bytes.
  const content=JSON.stringify({format:'permit-private-bundle-fixture-v1',packetVersion:parsed.data.version,
    packetSha256:scope.packetSha256,supplementSha256:scope.supplementSha256,files:output.sort((a,b)=>a.entryId.localeCompare(b.entryId))});
  return {content,sha256:sha(content),files:output.length,byteLength:Buffer.byteLength(content,'utf8')};
}
