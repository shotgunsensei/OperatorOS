import type {FastifyInstance} from 'fastify';
import {requireTenantModuleAccess,requireTenantModuleWriteAccess,requireTenantAdmin} from '../lib/tenant-auth.js';
import {listSecurityAssociations,listSecurityLines,parseSecurityAssociation,saveSecurityAssociation,revokeSecurityAssociation,securityUuid,setSecurityLine,parseSecurityEnrollment,enrollSecurityAssociations,securityEnrollmentReceipt,parseSecurityRotation,rotateSecurityAssociations,securityRotationReceipt,parseSecurityRetirement,retireSecurityAssociations,parseSecurityLineBatch,enableSecurityLineBatch,reviewSecurityPreservingAssignment,saveSecurityPreservingAssignment} from '../lib/callcommand-security-confirmation-service.js';

const base='/v1/modules/callcommand-ai/product/security-confirmation';
const admins=[requireTenantModuleAccess('callcommand-ai'),requireTenantModuleWriteAccess,requireTenantAdmin];
const auth=(r:unknown)=>{const req=r as {tenantContext:{tenantId:string};user:{id:string};params:{id?:string}};return {tenant:req.tenantContext.tenantId,actor:req.user.id,id:req.params?.id};};
export function registerCallCommandSecurityConfirmationRoutes(app:FastifyInstance){
  app.get(base,{preHandler:admins},async(req,reply)=>{reply.header('Cache-Control','private, no-store');const {tenant}=auth(req);return {name:'Security Confirmation',associations:await listSecurityAssociations(tenant),lines:await listSecurityLines(tenant)};});
  const save=async(req:any,reply:any)=>{reply.header('Cache-Control','private, no-store');const {tenant,actor,id}=auth(req),input=parseSecurityAssociation(req.body);
    if(!input||id&&!securityUuid(id))return reply.code(400).send({error:'Enter a name, company, email and exactly six digits.'});
    try{const saved=await saveSecurityAssociation(tenant,actor,id??null,input);return saved?reply.code(id?200:201).send(saved):reply.code(409).send({error:'Code unavailable or association changed. Review and choose a different code.'});}
    catch(error){if(['SHARED_SECRET_ENCRYPTION_UNAVAILABLE','SHARED_SECRET_ENCRYPTION_INVALID'].includes(String((error as {code?:string}).code)))return reply.code(503).send({error:'Secure association indexing must be configured before codes can be saved.'});throw error;}};
  app.post(base+'/associations',{preHandler:admins,bodyLimit:1500},save);
  app.post(base+'/associations/enroll',{preHandler:admins,bodyLimit:16384},async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');const {tenant,actor}=auth(req),input=parseSecurityEnrollment(req.body);
    if(!input)return reply.code(400).send({error:'Review 2 to 12 separate callers with distinct emails and six-digit codes.'});
    try{const result=await enrollSecurityAssociations(tenant,actor,input);return result?reply.code(201).send(result):reply.code(409).send({error:'Enrollment not saved or reference already used. Check the original receipt and current associations before starting again.'});}
    catch(error){if(['SHARED_SECRET_ENCRYPTION_UNAVAILABLE','SHARED_SECRET_ENCRYPTION_INVALID'].includes(String((error as {code?:string}).code)))return reply.code(503).send({error:'Secure association indexing must be configured before codes can be saved.'});throw error;}
  });
  app.get(base+'/associations/enroll/:id',{preHandler:admins},async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');const {tenant,actor,id}=auth(req);
    if(!securityUuid(id))return reply.code(400).send({error:'Invalid enrollment reference.'});
    return await securityEnrollmentReceipt(tenant,actor,id)??reply.code(404).send({error:'No current exact enrollment receipt is available. Refresh the caller directory before making changes.'});
  });
  app.post(base+'/associations/rotate-batch',{preHandler:admins,bodyLimit:4096},async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');const {tenant,actor}=auth(req),input=parseSecurityRotation(req.body);
    if(!input)return reply.code(400).send({error:'Review two to twelve distinct active caller associations with new unique six-digit codes.'});
    try{return await rotateSecurityAssociations(tenant,actor,input)??reply.code(409).send({error:'A code is unavailable, an association changed, or the request already exists. Check the original receipt; no partial rotation was saved.'});}
    catch(error){if(['SHARED_SECRET_ENCRYPTION_UNAVAILABLE','SHARED_SECRET_ENCRYPTION_INVALID'].includes(String((error as {code?:string}).code)))return reply.code(503).send({error:'Secure association indexing must be configured before codes can be saved.'});return reply.code(409).send({error:'Exact rotation unconfirmed. Check the original receipt before sharing codes.'});}
  });
  app.get(base+'/associations/rotate-batch/:id',{preHandler:admins},async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');const {tenant,actor,id}=auth(req);
    if(!securityUuid(id))return reply.code(400).send({error:'Invalid rotation reference.'});
    return await securityRotationReceipt(tenant,actor,id)??reply.code(404).send({error:'No current exact rotation receipt. Refresh the caller directory before preparing any new codes.'});
  });
  app.post(base+'/associations/revoke-batch',{preHandler:admins,bodyLimit:4096},async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');const {tenant,actor}=auth(req),input=parseSecurityRetirement(req.body);
    if(!input)return reply.code(400).send({error:'Review two to twelve exact active caller associations and the remaining active directory count.'});
    return await retireSecurityAssociations(tenant,actor,input)??reply.code(409).send({error:'Caller directory, exact revisions or original request changed. Refresh before starting another revocation.'});
  });
  app.put(base+'/associations/:id',{preHandler:admins,bodyLimit:1500},save);
  app.post(base+'/associations/:id/revoke',{preHandler:admins,bodyLimit:500},async(req,reply)=>{reply.header('Cache-Control','private, no-store');const {tenant,actor,id}=auth(req),raw=req.body as {expectedRevision?:unknown};if(!securityUuid(id)||!raw||Object.keys(raw).length!==1||!Number.isSafeInteger(raw.expectedRevision)||Number(raw.expectedRevision)<1)return reply.code(400).send({error:'Select the exact association revision.'});return await revokeSecurityAssociation(tenant,actor,id,Number(raw.expectedRevision))??reply.code(409).send({error:'Association changed or unavailable.'});});
  app.post(base+'/lines/enable-batch',{preHandler:admins,bodyLimit:8192},async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');const {tenant,actor}=auth(req),input=parseSecurityLineBatch(req.body);
    if(!input)return reply.code(400).send({error:'Review two to twelve exact current business lines and their published workflow revisions.'});
    try{return await enableSecurityLineBatch(tenant,actor,input)??reply.code(409).send({error:'Current line, workflow, caller directory or exact original request changed, or an inbound call is unfinished. Refresh before another change.'});}
    catch(error){if(['SHARED_SECRET_ENCRYPTION_UNAVAILABLE','SHARED_SECRET_ENCRYPTION_INVALID'].includes(String((error as {code?:string}).code)))return reply.code(503).send({error:'Secure association indexing is unavailable.'});return reply.code(409).send({error:'Exact line policy batch unconfirmed. Check the original reviewed request.'});}
  });
  app.get(base+'/lines/:id/preserve-assignment',{preHandler:admins},async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');const {tenant,id}=auth(req),raw=req.query as {profileId?:unknown;flowId?:unknown};
    if(!securityUuid(id)||!raw||Object.keys(raw).length!==2||!securityUuid(raw.profileId)||!securityUuid(raw.flowId))return reply.code(400).send({error:'Choose an exact current line, receptionist and replacement workflow.'});
    try{return await reviewSecurityPreservingAssignment(tenant,id,raw.profileId,raw.flowId)??reply.code(409).send({error:'The current caller confirmation and exact workflow assignment are unavailable. Review existing Security Confirmation settings first.'});}
    catch{return reply.code(409).send({error:'Another current line change is being reviewed. Refresh before continuing.'});}
  });
  app.post(base+'/lines/:id/preserve-assignment',{preHandler:admins,bodyLimit:1024},async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');const {tenant,actor,id}=auth(req);
    if(!securityUuid(id))return reply.code(400).send({error:'Choose an exact current line.'});
    try{return await saveSecurityPreservingAssignment(tenant,actor,id,req.body)??reply.code(409).send({error:'The saved line, caller directory, workflow revision or unfinished call changed. Review again before saving.'});}
    catch{return reply.code(409).send({error:'Neither the exact new assignment nor caller policy carry-forward could be confirmed. Refresh saved line settings.'});}
  });
  app.put(base+'/lines/:id',{preHandler:admins,bodyLimit:1000},async(req,reply)=>{reply.header('Cache-Control','private, no-store');const {tenant,actor,id}=auth(req);if(!securityUuid(id))return reply.code(400).send({error:'Select a published line.'});try{return await setSecurityLine(tenant,actor,id,req.body)??reply.code(409).send({error:'Line, workflow revision or settings changed, an inbound call is unfinished, or no active code exists. Refresh and review.'});}catch(error){if(['SHARED_SECRET_ENCRYPTION_UNAVAILABLE','SHARED_SECRET_ENCRYPTION_INVALID'].includes(String((error as {code?:string}).code)))return reply.code(503).send({error:'Secure association indexing is unavailable.'});if((error as {code?:string}).code==='CALLCOMMAND_ROUTING_BUSY')return reply.code(409).send({error:'Another line configuration change is in progress. Refresh and review.'});throw error;}});
}
