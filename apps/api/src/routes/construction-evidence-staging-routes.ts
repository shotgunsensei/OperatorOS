import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {permitReviewedPngMaxBytes,permitReviewedPngName} from '../lib/industry/construction-private-review-png.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {assertPermitEvidenceStaging,listStagedPermitEvidence,PERMIT_EVIDENCE_MAX_BYTES,PermitEvidenceStageError,
  putStagedPermitEvidence,readStagedPermitEvidence,removeStagedPermitEvidence} from '../lib/industry/construction-evidence-staging.js';

const slug='permit-warranty';
const basePath='/v1/modules/'+slug+'/projects/:projectId/corrections/:correctionId/';
type UploadInput={fileName:string;mime:'application/pdf'|'image/jpeg'|'image/png';contentBase64:string;expectedSha256?:string;expectedCorrectionVersion?:number};
type TestBackend={
  list:typeof listStagedPermitEvidence;put:(scope:Parameters<typeof putStagedPermitEvidence>[0],input:UploadInput)=>ReturnType<typeof putStagedPermitEvidence>;
  read:typeof readStagedPermitEvidence;remove:typeof removeStagedPermitEvidence;
};
type DedicatedTestBackend=TestBackend&Pick<ReturnType<typeof import('../lib/industry/construction-evidence-dedicated-staging.js').dedicatedPermitEvidenceStaging>,
  'profile'|'listAnnotations'|'annotate'>;
const sharedStage:TestBackend={list:listStagedPermitEvidence,put:putStagedPermitEvidence,read:readStagedPermitEvidence,remove:removeStagedPermitEvidence};
const uuid=z.string().uuid().transform(value=>value.toLowerCase());
const scopePath=z.object({projectId:uuid,correctionId:uuid}).strict();
const filePath=scopePath.extend({id:uuid});
const query=z.object({}).strict();
const upload=z.object({fileName:z.string().min(1).max(124),mime:z.enum(['application/pdf','image/jpeg','image/png']),contentBase64:z.string().min(4)}).strict();
const dedicatedUpload=upload.extend({expectedSha256:z.string().regex(/^[a-f0-9]{64}$/)});
const pngUpload=dedicatedUpload.extend({fileName:z.literal(permitReviewedPngName),mime:z.literal('image/png'),
  expectedCorrectionVersion:z.number().int().positive().max(Number.MAX_SAFE_INTEGER)});
const remove=z.object({expectedVersion:z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)}).strict();
const annotation=z.object({requestId:uuid,expectedFileVersion:z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  expectedSha256:z.string().regex(/^[a-f0-9]{64}$/),previousAnnotationId:uuid.nullable(),text:z.string().trim().min(4).max(1000)}).strict();
const maxBody=4*Math.ceil(PERMIT_EVIDENCE_MAX_BYTES/3)+1024;
const invalid=(reply:FastifyReply)=>reply.code(400).send({code:'PERMIT_STAGED_EVIDENCE_INVALID',error:'Check the test evidence request.'});
const noStore=async (_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
function failure(reply:FastifyReply,error:unknown){
  if(error instanceof PermitEvidenceStageError)return reply.code(error.status).send({code:'PERMIT_STAGED_EVIDENCE_REJECTED',error:error.message});
  const code=(error as {code?:string}|null)?.code;
  if(code?.startsWith('ATTACHMENT_'))return reply.code(409).send({code:'PERMIT_STAGED_EVIDENCE_BLOCKED',error:'Test evidence could not pass the file safety or integrity check.'});
  throw error;
}

/** Registered by a disposable signed test only, intentionally not registered by the app. */
export function registerConstructionEvidenceStagingRoutes(app:FastifyInstance,manager:(r:unknown)=>boolean,dedicated?:DedicatedTestBackend){
  assertPermitEvidenceStaging();
  const backend=dedicated??sharedStage;
  const pngOnly=dedicated?.profile==='strict_single_png';
  const base=basePath+(pngOnly?'single-png-evidence-test':dedicated?'dedicated-evidence-test':'staged-evidence');
  const read=[requireTenantMember,requireTenantModuleAccess(slug)],write=[...read,requireTenantModuleWriteAccess];
  const scope=(r:FastifyRequest,p:z.output<typeof scopePath>)=>{
    const actor=r as unknown as {tenantContext:{tenantId:string};user:{id:string}};
    return {...p,tenantId:actor.tenantContext.tenantId,actorId:actor.user.id,manager:manager(r)};
  };
  app.get(base,{onRequest:noStore,preHandler:read},async(r,reply)=>{
    const p=scopePath.safeParse(r.params);if(!p.success||!query.safeParse(r.query).success)return invalid(reply);
    try{return reply.send({files:await backend.list(scope(r,p.data))});}
    catch(e){return failure(reply,e);}
  });
  app.post(base,{onRequest:noStore,preHandler:write,bodyLimit:pngOnly?4*Math.ceil(permitReviewedPngMaxBytes/3)+1024:maxBody},async(r,reply)=>{
    const p=scopePath.safeParse(r.params),f=(pngOnly?pngUpload:dedicated?dedicatedUpload:upload).safeParse(r.body);
    if(!p.success||!f.success||!query.safeParse(r.query).success)return invalid(reply);
    try{const result=await backend.put(scope(r,p.data),f.data);return reply.code(result.replayed?200:dedicated?201:202).send(result);}
    catch(e){return failure(reply,e);}
  });
  app.get(base+'/:id/content',{onRequest:noStore,preHandler:read},async(r,reply)=>{
    const p=filePath.safeParse(r.params);if(!p.success||!query.safeParse(r.query).success)return invalid(reply);
    try{
      const {id,...parent}=p.data,file=await backend.read(scope(r,parent),id);
      const safeName=encodeURIComponent(file.fileName).replace(/['()*]/g,x=>'%'+x.charCodeAt(0).toString(16).toUpperCase());
      return reply.type(file.mime).header('Content-Length',String(file.bytes.length)).header('X-Content-Type-Options','nosniff')
        .header('Content-Security-Policy',"default-src 'none'; sandbox").header('Content-Disposition',`attachment; filename*=UTF-8''${safeName}`)
        .header('X-Evidence-Sha256',file.sha256).send(file.bytes);
    }catch(e){return failure(reply,e);}
  });
  if(dedicated){
    app.get(base+'/:id/annotations',{onRequest:noStore,preHandler:read},async(r,reply)=>{
      const p=filePath.safeParse(r.params);if(!p.success||!query.safeParse(r.query).success)return invalid(reply);
      try{const {id,...parent}=p.data;return reply.send(await dedicated.listAnnotations(scope(r,parent),id));}
      catch(e){return failure(reply,e);}
    });
    app.post(base+'/:id/annotations',{onRequest:noStore,preHandler:write,bodyLimit:8192},async(r,reply)=>{
      const p=filePath.safeParse(r.params),a=annotation.safeParse(r.body);
      if(!p.success||!a.success||!query.safeParse(r.query).success)return invalid(reply);
      try{const {id,...parent}=p.data,result=await dedicated.annotate(scope(r,parent),id,a.data);
        return reply.code(result.replayed?200:201).send(result);
      }catch(e){return failure(reply,e);}
    });
  }
  app.delete(base+'/:id',{onRequest:noStore,preHandler:write,bodyLimit:1024},async(r,reply)=>{
    const p=filePath.safeParse(r.params),f=remove.safeParse(r.body);
    if(!p.success||!f.success||!query.safeParse(r.query).success)return invalid(reply);
    try{const {id,...parent}=p.data;return reply.send(await backend.remove(scope(r,parent),id,f.data.expectedVersion));}
    catch(e){return failure(reply,e);}
  });
}
