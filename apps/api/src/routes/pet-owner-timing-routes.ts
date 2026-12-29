import type {FastifyInstance,FastifyReply,FastifyRequest,preHandlerHookHandler} from 'fastify';
import {and,eq,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {authenticate} from '../lib/auth.js';
import {resolveTenantContext,type TenantContext} from '../lib/tenant-auth.js';
import {petContract} from '../lib/industry/pet.js';
import {enforcePetStaffRequestIntake} from '../lib/industry/pet-staff-request-intake.js';
import {slug,granted,requested,verified,withdrawn,corrected,declined,staffKind,id,query,manageCommand,ownerCommand,withdrawCommand,correctCommand,day,grantLife,Refusal,missing,conflict,scope,
 now,exactRecipient,verifyCurrentManager,readSource,samePair,exactGrant,matchingActive,currentGrant,requestDigest,getRequest,getWithdrawal,getDecline,getVerification,requestView,
 type Tx,type Item,type Grant,type Recipient,type Preview} from '../lib/industry/pet-owner-timing-proof.js';
import {timingResultEnabled,reviewTimingResult,releaseTimingResult,releaseTimingCommand,readTimingResults} from '../lib/industry/pet-owner-timing-outcome.js';

function signed(request:FastifyRequest,manager:boolean){
  const r=request as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;
    authSession?:{sessionType:string;moduleId?:string}};
  const c=r.tenantContext;
  if(!c||c.status!=='active'||c.viaPlatformRole||!c.membershipRole||!r.user?.id||
    !id.safeParse(r.user.id).success||!r.authTokenFingerprint||
    c.tenantId!==process.env.OPERATOROS_PET_OWNER_TIMING_PILOT_TENANT_ID||
    (manager?!['owner','admin','member'].includes(c.membershipRole):c.membershipRole!=='viewer')||
    (r.authSession?.sessionType!=='platform'&&(!manager||r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();
  return {tenantId:c.tenantId,userId:r.user.id};
}
function failure(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof Refusal)return reply.code(error.status).send({error:error.message});
  if(error instanceof z.ZodError)return reply.code(400).send({error:'Check the exact request selection and confirmation.'});
  request.log.error('Pet household timing request verification unavailable');
  return reply.code(503).send({error:'The timing request could not be verified. Reload before retrying.'});
}
async function audit(tx:Tx,tenantId:string,userId:string,action:string,entityType:string,entityId:string){
  await tx.insert(activityFeed).values({tenantId,userId,action,entityType,entityId,metadata:{moduleSlug:slug}});
}
const grantInfo=(row:Item,g:Grant)=>({id:row.id,version:row.version,expiresAt:g.expiresAt});

export function registerPetOwnerTiming(app:FastifyInstance,path:string,managerGuards:preHandlerHookHandler[],
  canManage:(request:unknown)=>boolean,lock:(tx:Tx,tenantId:string)=>Promise<void>){
  const enabled=process.env.OPERATOROS_PET_OWNER_TIMING_REQUEST_ENABLED==='1'&&
    id.safeParse(process.env.OPERATOROS_PET_OWNER_TIMING_PILOT_TENANT_ID).success;
  const noCache=async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
  const manager={onRequest:noCache,preHandler:managerGuards,bodyLimit:4096};
  const viewer={onRequest:noCache,preHandler:[authenticate],bodyLimit:1024};
  function managerActor(request:FastifyRequest){if(!canManage(request))throw missing();return signed(request,true);}
  async function viewerActor(request:FastifyRequest){
    const c=await resolveTenantContext(request);if(!c)throw missing();
    (request as FastifyRequest&{tenantContext?:TenantContext}).tenantContext=c;return signed(request,false);
  }
  // The ordinary manager workspace can check its own availability even when
  // disabled. A support/platform override is never a household grant authority.
  app.get(path+'/admin/availability',manager,async(request,reply)=>{
    try{
      const c=(request as FastifyRequest&{tenantContext?:TenantContext}).tenantContext;
      if(!canManage(request)||!c)throw missing();
      let available=false;
      if(enabled&&c.tenantId===process.env.OPERATOROS_PET_OWNER_TIMING_PILOT_TENANT_ID){
        try{signed(request,true);available=true;}catch(e){if(!(e instanceof Refusal))throw e;}
      }
      return {enabled:available,tenantId:c.tenantId};
    }catch(error){return failure(reply,request,error);}
  });
  if(!enabled)return;
  app.get(path+'/admin/outcome',manager,async(request,reply)=>{
    try{const actor=managerActor(request);if(!timingResultEnabled(actor.tenantId))throw missing();const p=z.object({staffIntakeId:id}).strict().parse(request.query);
      return await db.transaction(async tx=>{await lock(tx,actor.tenantId);await verifyCurrentManager(tx,actor.tenantId,actor.userId);return reviewTimingResult(tx,actor.tenantId,p.staffIntakeId,actor.userId);});
    }catch(error){return failure(reply,request,error);}
  });
  app.post(path+'/admin/outcome',manager,async(request,reply)=>{
    try{const actor=managerActor(request);if(!timingResultEnabled(actor.tenantId))throw missing();const p=releaseTimingCommand.parse(request.body);
      return await db.transaction(async tx=>{await lock(tx,actor.tenantId);await verifyCurrentManager(tx,actor.tenantId,actor.userId);return releaseTimingResult(tx,actor.tenantId,actor.userId,p);});
    }catch(error){return failure(reply,request,error);}
  });
  app.get(path+'/outcomes',viewer,async(request,reply)=>{
    try{const actor=await viewerActor(request);if(!timingResultEnabled(actor.tenantId))throw missing();z.object({}).strict().parse(request.query);
      return await db.transaction(async tx=>{await lock(tx,actor.tenantId);const who=await exactRecipient(tx,actor.tenantId,actor.userId);return {tenantId:actor.tenantId,recipientId:actor.userId,results:await readTimingResults(tx,actor.tenantId,who)};});
    }catch(error){return failure(reply,request,error);}
  });
  app.get(path+'/admin',manager,async(request,reply)=>{
    try{
      const actor=managerActor(request),input=query.parse(request.query);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await verifyCurrentManager(tx,actor.tenantId,actor.userId);
        const prior=await matchingActive(tx,actor.tenantId,input);
        const info=prior?grantInfo(prior.row,prior.data):null;
        let who:Recipient,source:{preview:Preview;sourceDigest:string};
        try{who=await exactRecipient(tx,actor.tenantId,input.recipientId);source=await readSource(tx,actor.tenantId,input);}
        catch(e){if(prior&&e instanceof Refusal)return {...input,tenantId:actor.tenantId,state:'stale',grant:info};throw e;}
        if(prior&&(!samePair(prior.data,input)||prior.data.membershipId!==who.membershipId||prior.data.accessId!==who.accessId||
          prior.data.sourceDigest!==source.sourceDigest||await now(tx)>=Date.parse(prior.data.expiresAt)))
          return {...input,tenantId:actor.tenantId,state:'stale',grant:info};
        return {...input,tenantId:actor.tenantId,state:prior?'granted':'available',grant:info,recipient:who,...source,
          request:prior?await requestView(tx,actor.tenantId,prior.row,prior.data,true):null};
      });
    }catch(error){return failure(reply,request,error);}
  });
  app.post(path+'/admin',manager,async(request,reply)=>{
    try{
      const actor=managerActor(request),input=manageCommand.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await verifyCurrentManager(tx,actor.tenantId,actor.userId);
        if(input.action==='revoke'){
          const [row]=await tx.select().from(items).where(and(scope(actor.tenantId,granted),eq(items.id,input.grantId))).limit(1);
          if(!row||row.data.visitId!==input.visitId||row.data.recipientId!==input.recipientId)throw missing();
          if(row.status==='revoked'&&row.version===input.expectedVersion+1)return {grantId:row.id,version:row.version,state:'revoked'};
          if(row.version!==input.expectedVersion)throw conflict();exactGrant(row);
          await tx.update(items).set({status:'revoked',version:row.version+1,updatedAt:new Date()}).where(eq(items.id,row.id));
          await audit(tx,actor.tenantId,actor.userId,'pet_owner_timing_grant_revoked',granted,row.id);
          return {grantId:row.id,version:row.version+1,state:'revoked'};
        }
        if(input.action==='verify'||input.action==='decline'){
          const [row]=await tx.select().from(items).where(and(scope(actor.tenantId,granted),eq(items.id,input.grantId),eq(items.status,'active'))).limit(1);
          if(!row)throw missing();
          const {g}=await currentGrant(tx,actor.tenantId,row);
          const req=await getRequest(tx,actor.tenantId,row,g);
          if(!req||req.row.id!==input.requestId||req.data.requestDigest!==input.requestDigest)throw conflict();
          if(await getWithdrawal(tx,actor.tenantId,row.id,req,g))throw conflict();
          const priorDecline=await getDecline(tx,actor.tenantId,row.id,req,g);
          if(input.action==='decline'){
            if(priorDecline){if(priorDecline.reason!==input.reason)throw conflict();return {grantId:row.id,request:await requestView(tx,actor.tenantId,row,g)};}
            if(req.row.status!=='pending'||await getVerification(tx,actor.tenantId,row.id,req,g))throw conflict();
            const recordedAt=new Date(await now(tx)).toISOString();if(recordedAt>=g.expiresAt)throw missing();
            const [closed]=await tx.update(items).set({status:'declined',version:req.row.version+1,updatedAt:new Date(recordedAt)}).where(and(scope(actor.tenantId,requested),eq(items.id,req.row.id),eq(items.status,'pending'),eq(items.version,req.row.version))).returning({id:items.id});
            if(!closed)throw conflict();
            const [receipt]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:declined,title:'Private household timing preference decline',status:'recorded',createdByUserId:actor.userId,data:{grantId:row.id,requestId:req.row.id,requestDigest:req.data.requestDigest,reason:input.reason,recordedAt}}).returning({id:items.id});
            await audit(tx,actor.tenantId,actor.userId,'pet_owner_timing_declined',declined,receipt.id);
            return {grantId:row.id,request:await requestView(tx,actor.tenantId,row,g)};
          }
          if(priorDecline||req.row.status!=='pending')throw conflict();
          const prior=await getVerification(tx,actor.tenantId,row.id,req,g);
          if(prior)return {grantId:row.id,requestId:req.row.id,requestDigest:req.data.requestDigest,state:'verified_for_staff',...prior};
          const data=petContract.staff_request_intake.parse({householdId:g.householdId,petId:g.petId,visitId:g.visitId,visitVersion:g.visitVersion,
            requestType:'alternate_time',source:'existing_verified_request',staffVerified:true,
            preferredDate:req.data.preferredDate,preferredWindow:req.data.preferredWindow});
          // Explicit current manager attestation, exact stored request, same
          // ordinary intake validation and lock. No direct appointment write.
          await enforcePetStaffRequestIntake({tx,tenantId:actor.tenantId,next:{status:'pending',data},actorId:actor.userId,
            badState:(m)=>new Refusal(409,m),notFound:missing});
          const recordedAt=new Date(await now(tx)).toISOString();
          if(recordedAt>=g.expiresAt)throw missing();
          const [staff]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:staffKind,
            title:'Staff-verified household timing request',status:'pending',data,createdByUserId:actor.userId}).returning({id:items.id});
          const [receipt]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:verified,
            title:'Private household timing request verification',status:'recorded',createdByUserId:actor.userId,
            data:{grantId:row.id,requestId:req.row.id,requestDigest:req.data.requestDigest,staffIntakeId:staff.id,recordedAt}}).returning({id:items.id});
          await audit(tx,actor.tenantId,actor.userId,'pet_owner_timing_verified',verified,receipt.id);
          await audit(tx,actor.tenantId,actor.userId,slug+'_industry_created',staffKind,staff.id);
          return {grantId:row.id,requestId:req.row.id,requestDigest:req.data.requestDigest,state:'verified_for_staff',
            id:receipt.id,staffIntakeId:staff.id,recordedAt};
        }
        if(actor.userId===input.recipientId)throw missing();
        const who=await exactRecipient(tx,actor.tenantId,input.recipientId),source=await readSource(tx,actor.tenantId,input);
        if(input.membershipId!==who.membershipId||input.accessId!==who.accessId||input.sourceDigest!==source.sourceDigest)throw conflict();
        const prior=await matchingActive(tx,actor.tenantId,input);
        if(prior){
          if(!samePair(prior.data,input))throw conflict();await currentGrant(tx,actor.tenantId,prior.row,who);
          return {grantId:prior.row.id,version:1,state:'granted',expiresAt:prior.data.expiresAt};
        }
        const ms=await now(tx),issuedAt=new Date(ms).toISOString(),expiresAt=new Date(ms+grantLife).toISOString();
        const {action,confirmed,...fields}=input;
        const [row]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:granted,
          title:'Private booked visit timing request grant',status:'active',createdByUserId:actor.userId,
          data:{...fields,issuedAt,expiresAt}}).returning({id:items.id});
        await audit(tx,actor.tenantId,actor.userId,'pet_owner_timing_granted',granted,row.id);
        return {grantId:row.id,version:1,state:'granted',expiresAt};
      });
    }catch(error){return failure(reply,request,error);}
  });
  app.get(path,viewer,async(request,reply)=>{
    try{
      const actor=await viewerActor(request);const query=z.object({entry:z.literal('1').optional()}).strict().parse(request.query);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);const who=await exactRecipient(tx,actor.tenantId,actor.userId);
        const rows=await tx.select().from(items).where(and(scope(actor.tenantId,granted),eq(items.status,'active'),
          sql`${items.data}->>'recipientId'=${actor.userId}`)).limit(201);
        if(rows.length>200||new Set(rows.map(r=>exactGrant(r).householdId)).size>1||
          new Set(rows.map(r=>exactGrant(r).visitId)).size!==rows.length)throw conflict();
        const grants=[];
        for(const row of rows){
          try{
            const {g,preview}=await currentGrant(tx,actor.tenantId,row,who);
            grants.push({grantId:row.id,expiresAt:g.expiresAt,preview,request:await requestView(tx,actor.tenantId,row,g)});
          }catch(e){if(!(e instanceof Refusal))throw e;/* absent on expiration, changed membership, or booking */}
        }
        if(query.entry==='1')return {tenantId:actor.tenantId,recipientId:actor.userId,active:grants.length+(timingResultEnabled(actor.tenantId)?(await readTimingResults(tx,actor.tenantId,who)).length:0),attention:grants.filter(g=>!g.request).length,pending:grants.filter(g=>g.request?.state==='pending').length};
        return {tenantId:actor.tenantId,recipientId:actor.userId,grants};
      });
    }catch(error){return failure(reply,request,error);}
  });
  app.post(path+'/withdraw',viewer,async(request,reply)=>{
    try{
      const actor=await viewerActor(request),input=withdrawCommand.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);const who=await exactRecipient(tx,actor.tenantId,actor.userId);
        const [row]=await tx.select().from(items).where(and(scope(actor.tenantId,granted),eq(items.id,input.grantId),eq(items.status,'active'),
          sql`${items.data}->>'recipientId'=${actor.userId}`)).limit(1);
        if(!row)throw missing();
        const {g}=await currentGrant(tx,actor.tenantId,row,who);
        const req=await getRequest(tx,actor.tenantId,row,g);
        if(!req||req.row.id!==input.requestId||req.data.requestDigest!==input.requestDigest)throw conflict();
        const prior=await getWithdrawal(tx,actor.tenantId,row.id,req,g);
        // The same lock serializes manager verification and owner withdrawal.
        // Once verified into staff intake, no household cancellation is implied.
        if(await getDecline(tx,actor.tenantId,row.id,req,g)||await getVerification(tx,actor.tenantId,row.id,req,g))throw conflict();
        if(!prior){
          const recordedAt=new Date(await now(tx)).toISOString();
          if(recordedAt>=g.expiresAt)throw missing();
          const [closed]=await tx.update(items).set({status:'withdrawn',version:req.row.version+1,updatedAt:new Date(recordedAt)})
            .where(and(scope(actor.tenantId,requested),eq(items.id,req.row.id),eq(items.status,'pending'),eq(items.version,req.row.version)))
            .returning({id:items.id});
          if(!closed)throw conflict();
          const [receipt]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:withdrawn,
            title:'Private household timing request withdrawal',status:'recorded',createdByUserId:actor.userId,
            data:{grantId:row.id,requestId:req.row.id,requestDigest:req.data.requestDigest,recordedAt}}).returning({id:items.id});
          await audit(tx,actor.tenantId,actor.userId,'pet_owner_timing_withdrawn',withdrawn,receipt.id);
        }
        return {grantId:row.id,request:await requestView(tx,actor.tenantId,row,g)};
      });
    }catch(error){return failure(reply,request,error);}
  });
  app.post(path+'/correct',viewer,async(request,reply)=>{
    try{
      const actor=await viewerActor(request),input=correctCommand.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);const who=await exactRecipient(tx,actor.tenantId,actor.userId);
        const [row]=await tx.select().from(items).where(and(scope(actor.tenantId,granted),eq(items.id,input.grantId),eq(items.status,'active'),
          sql`${items.data}->>'recipientId'=${actor.userId}`)).limit(1);
        if(!row)throw missing();
        const {g,preview}=await currentGrant(tx,actor.tenantId,row,who),req=await getRequest(tx,actor.tenantId,row,g);
        if(!req||req.row.id!==input.requestId||req.row.status!=='pending'||await getWithdrawal(tx,actor.tenantId,row.id,req,g)||await getVerification(tx,actor.tenantId,row.id,req,g))throw conflict();
        if(Math.abs(Date.parse(input.preferredDate+'T00:00:00Z')-Date.parse(preview.bookingDate+'T00:00:00Z'))>14*day)
          throw new Refusal(400,'Choose a preferred date within 14 days of the original visit.');
        const nextDigest=requestDigest(row.id,g,input.preferredDate,input.preferredWindow);
        if(req.correction){
          if(req.correction.priorDigest!==input.requestDigest||req.data.requestDigest!==nextDigest)throw conflict();
          return {grantId:row.id,request:await requestView(tx,actor.tenantId,row,g)};
        }
        if(req.row.version!==1||req.data.requestDigest!==input.requestDigest||nextDigest===input.requestDigest)throw conflict();
        const recordedAt=new Date(await now(tx)).toISOString();if(recordedAt>=g.expiresAt)throw missing();
        const [updated]=await tx.update(items).set({version:2,updatedAt:new Date(recordedAt),
          data:{...req.data,preferredDate:input.preferredDate,preferredWindow:input.preferredWindow,requestDigest:nextDigest}})
          .where(and(scope(actor.tenantId,requested),eq(items.id,req.row.id),eq(items.status,'pending'),eq(items.version,1))).returning({id:items.id});
        if(!updated)throw conflict();
        const [witness]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:corrected,status:'recorded',
          createdByUserId:actor.userId,title:'Private corrected household timing preference',
          data:{grantId:row.id,requestId:req.row.id,priorDigest:req.data.requestDigest,priorDate:req.data.preferredDate,priorWindow:req.data.preferredWindow,correctedDigest:nextDigest,recordedAt}}).returning({id:items.id});
        await audit(tx,actor.tenantId,actor.userId,'pet_owner_timing_corrected',corrected,witness.id);
        return {grantId:row.id,request:await requestView(tx,actor.tenantId,row,g)};
      });
    }catch(error){return failure(reply,request,error);}
  });
  app.post(path,viewer,async(request,reply)=>{
    try{
      const actor=await viewerActor(request),input=ownerCommand.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);const who=await exactRecipient(tx,actor.tenantId,actor.userId);
        const [row]=await tx.select().from(items).where(and(scope(actor.tenantId,granted),eq(items.id,input.grantId),eq(items.status,'active'),
          sql`${items.data}->>'recipientId'=${actor.userId}`)).limit(1);
        if(!row)throw missing();
        const {g,preview}=await currentGrant(tx,actor.tenantId,row,who);
        if(Math.abs(Date.parse(input.preferredDate+'T00:00:00Z')-Date.parse(preview.bookingDate+'T00:00:00Z'))>14*day)
          throw new Refusal(400,'Choose a preferred date within 14 days of the original visit.');
        const expected=requestDigest(row.id,g,input.preferredDate,input.preferredWindow),prior=await getRequest(tx,actor.tenantId,row,g);
        if(prior){
          if(prior.row.status!=='pending'||prior.data.requestDigest!==expected||await getWithdrawal(tx,actor.tenantId,row.id,prior,g))throw conflict();
          return {grantId:row.id,request:await requestView(tx,actor.tenantId,row,g)};
        }
        const recordedAt=new Date(await now(tx)).toISOString();if(recordedAt>=g.expiresAt)throw missing();
        const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:requested,
          title:'Private household timing request',status:'pending',createdByUserId:actor.userId,
          data:{grantId:row.id,recipientId:g.recipientId,membershipId:g.membershipId,sourceDigest:g.sourceDigest,
            preferredDate:input.preferredDate,preferredWindow:input.preferredWindow,requestDigest:expected,recordedAt}}).returning({id:items.id});
        await audit(tx,actor.tenantId,actor.userId,'pet_owner_timing_requested',requested,saved.id);
        return {grantId:row.id,request:await requestView(tx,actor.tenantId,row,g)};
      });
    }catch(error){return failure(reply,request,error);}
  });
}
