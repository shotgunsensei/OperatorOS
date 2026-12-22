import { createHash } from 'node:crypto';

// Keep the upload below the route JSON limit after Base64 overhead.
export const maxPrivateCorrectionFileBytes = 2 * 1024 * 1024;
export const privateCorrectionFileBodyLimit = Math.ceil(maxPrivateCorrectionFileBytes / 3) * 4 + 1024;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const digest = /^[a-f0-9]{64}$/;
const mimeNames = {
  'application/pdf': 'inspection-proof.pdf',
  'image/jpeg': 'inspection-proof.jpg',
  'image/png': 'inspection-proof.png',
} as const;
type ProofMime = keyof typeof mimeNames;
const limit = 2_147_483_647;
const expectedFields = ['contentBase64', 'expectedVersion', 'mimeType', 'requestId', 'sha256'] as const;
export class PrivateCorrectionFileInputError extends Error {
  constructor() { super('Choose an exact PDF, PNG or JPEG proof file up to 2 MB and retry.'); }
}
const reject = (): never => { throw new PrivateCorrectionFileInputError(); };

export function parsePrivateCorrectionFile(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return reject();
  const input = value as Record<string, unknown>;
  if (Object.keys(input).length !== expectedFields.length || expectedFields.some(name => !Object.hasOwn(input, name))) return reject();
  const { expectedVersion, requestId, mimeType, sha256, contentBase64 } = input;
  if (typeof requestId !== 'string' || !uuid.test(requestId) ||
      typeof expectedVersion !== 'number' || !Number.isInteger(expectedVersion) || expectedVersion < 1 || expectedVersion > limit ||
      typeof mimeType !== 'string' || !Object.hasOwn(mimeNames, mimeType) ||
      typeof sha256 !== 'string' || !digest.test(sha256) ||
      typeof contentBase64 !== 'string' || contentBase64.length === 0 ||
      contentBase64.length > Math.ceil(maxPrivateCorrectionFileBytes / 3) * 4 || contentBase64.length % 4 !== 0) return reject();
  const content = Buffer.from(contentBase64, 'base64');
  if (!content.length || content.length > maxPrivateCorrectionFileBytes || content.toString('base64') !== contentBase64) return reject();
  const confirmedSha256 = createHash('sha256').update(content).digest('hex');
  if (confirmedSha256 !== sha256) return reject();
  return { expectedVersion, requestId, declaredMimeType: mimeType as ProofMime, confirmedSha256, content,
    originalName: mimeNames[mimeType as ProofMime] };
}

// Business authorization is required before both replay lookup and blob reads.
// Never use a cached grant or infer a worker from a client-supplied file field.
export function canStagePrivateCorrectionFile(input: {
  currentAssigneeId: string; currentStatus: string; currentVersion: number;
  actorId: string; expectedVersion: number;
}) {
  return input.currentAssigneeId === input.actorId
    && input.currentStatus === 'assigned'
    && input.currentVersion === input.expectedVersion;
}

export type PrivateCorrectionSelection={id:string;attachmentVersion:number;sha256:string};
export type PrivateCorrectionPin=PrivateCorrectionSelection & {stagedRevision:number};

/** Stored pointer data must still match the finite, typed custody contract. */
export function readPrivateCorrectionPin(encoded:unknown,currentRevision:number):PrivateCorrectionPin|null {
  if(typeof encoded!=='string'||encoded.length>255)return null;
  try {
    const v=JSON.parse(encoded);
    if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length!==4||
      typeof v.id!=='string'||!uuid.test(v.id)||typeof v.sha256!=='string'||!digest.test(v.sha256)||
      !Number.isInteger(v.attachmentVersion)||v.attachmentVersion<1||v.attachmentVersion>limit||
      !Number.isInteger(v.stagedRevision)||v.stagedRevision<1||v.stagedRevision>=currentRevision)return null;
    return {id:v.id,attachmentVersion:v.attachmentVersion,sha256:v.sha256,stagedRevision:v.stagedRevision};
  } catch { return null; }
}

/**
 * Read-only classification, never a deletion authorization. If the assignment
 * has ever changed since staging, preserve the bytes for regulated review.
 */
export function reviewAbandonedPrivateCorrectionFile(input:{
  correctionId:string; currentVersion:number; status:string; assigneeId:string;
  hasSubmittedPin:boolean; objectId:string; createdBy:string; expired:boolean;
}):'expired_unsubmitted_current_draft'|'preserve' {
  if(!uuid.test(input.correctionId)||!uuid.test(input.assigneeId)||!Number.isInteger(input.currentVersion)||
    input.currentVersion<1||input.currentVersion>limit||input.status!=='assigned'||input.hasSubmittedPin||
    !input.expired||input.createdBy!==input.assigneeId||
    input.objectId!==`correction:${input.correctionId}:${input.currentVersion}:${input.assigneeId}`)return 'preserve';
  return 'expired_unsubmitted_current_draft';
}
