import type {FastifyInstance} from 'fastify';
import {requireTenantModuleAccess,requireTenantModuleWriteAccess,requireTenantAdmin} from '../lib/tenant-auth.js';
import {listSecurityAssociations,listSecurityLines,parseSecurityAssociation,saveSecurityAssociation,revokeSecurityAssociation,securityUuid,setSecurityLine} from '../lib/callcommand-security-confirmation-service.js';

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
  app.put(base+'/associations/:id',{preHandler:admins,bodyLimit:1500},save);
  app.post(base+'/associations/:id/revoke',{preHandler:admins,bodyLimit:500},async(req,reply)=>{reply.header('Cache-Control','private, no-store');const {tenant,actor,id}=auth(req),raw=req.body as {expectedRevision?:unknown};if(!securityUuid(id)||!raw||Object.keys(raw).length!==1||!Number.isSafeInteger(raw.expectedRevision)||Number(raw.expectedRevision)<1)return reply.code(400).send({error:'Select the exact association revision.'});return await revokeSecurityAssociation(tenant,actor,id,Number(raw.expectedRevision))??reply.code(409).send({error:'Association changed or unavailable.'});});
  app.put(base+'/lines/:id',{preHandler:admins,bodyLimit:1000},async(req,reply)=>{reply.header('Cache-Control','private, no-store');const {tenant,actor,id}=auth(req);if(!securityUuid(id))return reply.code(400).send({error:'Select a published line.'});try{return await setSecurityLine(tenant,actor,id,req.body)??reply.code(409).send({error:'Line, workflow revision or settings changed, or no active code exists. Refresh and review.'});}catch(error){if(['SHARED_SECRET_ENCRYPTION_UNAVAILABLE','SHARED_SECRET_ENCRYPTION_INVALID'].includes(String((error as {code?:string}).code)))return reply.code(503).send({error:'Secure association indexing is unavailable.'});throw error;}});
}
