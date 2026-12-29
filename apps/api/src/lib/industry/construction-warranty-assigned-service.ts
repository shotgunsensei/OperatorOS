import {completedTriageForDispatch,Refusal as TriageRefusal} from '../../routes/construction-callback-triage-routes.js';
import {constructionContract} from './construction.js';
import {createHash} from 'node:crypto';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items,tenantUsers,users} from '../../schema.js';
import {resolveTenantModuleAccess} from '../tenant-entitlements.js';
import {z} from 'zod';

const slug='permit-warranty';
const type='construction_warranty_service_v1';
const activeStates=['assigned','arrived','proof_submitted'];
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
type Scope={tenantId:string;projectId:string;claimId:string;actorId:string;manager:boolean};
type Dispatch={requestId:string;assigneeId:string;startsAt:string;endsAt:string;workNote:string};
type Reopen={id:string;expectedVersion:number;reason:string;replaceUnstarted?:{expectedAssigneeId:string;expectedClaimVersion:number}; recurrence?:{expectedClaimVersion:number;reportReference:string;reportDate:string}};
export const handbackReasons=['access_unavailable','parts_required','unsafe_to_continue','outside_assigned_scope','scheduled_window_missed'] as const;
type HandbackReason=typeof handbackReasons[number];
type Update={action:'acknowledge_dispatch';expectedVersion:number}|{action:'hand_back';expectedVersion:number;reasonCode:HandbackReason;detail:string}|{action:'arrive';expectedVersion:number}|{action:'submit_proof';expectedVersion:number;repairSummary:string;proofReference:string}|
  {action:'accept';expectedVersion:number;ackReference:string;ackDate:string}|{action:'decline';expectedVersion:number;expectedClaimVersion:number;ackReference:string;ackDate:string;declineReason:string};
export class WarrantyServiceError extends Error{
  constructor(readonly status:403|404|409,message:string){super(message);}
}
const missing=()=>new WarrantyServiceError(404,'Warranty claim or service visit not found.');
const blocked=(message:string)=>new WarrantyServiceError(409,message);
const rootScope=(s:Scope)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt));
const visitScope=(s:Scope)=>and(rootScope(s),eq(items.itemType,type),sql`${items.data}->>'projectId'=${s.projectId}`,
  sql`${items.data}->>'claimId'=${s.claimId}`);
const lock=(tx:Tx,s:Scope)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
function utcInstant(value:unknown){
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value))return NaN;
 const ms=Date.parse(value);
 return Number.isFinite(ms)&&new Date(ms).toISOString()===value?ms:NaN;
}
function missedWindow(status:string,data:Record<string,unknown>,now:number){
 const start=utcInstant(data.startsAt),end=utcInstant(data.endsAt);
 const noArrival=data.arrivedAt==null&&data.arrivedBy==null;
 return status==='assigned'&&noArrival&&start<end&&end<=now;
}
function unstarted(row:Row){
  return row.status==='assigned'&&typeof row.data.assigneeId==='string'&&
    ['arrivedAt','arrivedBy','proofReference','proofSubmittedAt','proofSubmittedBy','repairSummary','ackReference','ackDate',
     'acceptedAt','acceptedBy','handbackAt','handbackBy','successorId'].every(key=>row.data[key]==null);
}
function view(row:Row,s:Scope,holdReview?:ReturnType<typeof holdView>,holdHistory:ReturnType<typeof holdView>[]=[],holdActor?:string){
  const {requestId:_,commandDigest:__,...data}=row.data;
  const canReviewHold=row.status==='handed_back'&&s.manager&&row.data.assigneeId!==s.actorId;
  const held=holdReview?.action==='hold';
  return {id:row.id,title:row.title,status:row.status,version:row.version,data,
    // The authenticated manager identity binds acceptance readback to the original reviewer.
    reviewActorId:s.manager?s.actorId:null,
    canAcknowledgeDispatch:row.status==='assigned'&&row.data.assigneeId===s.actorId&&row.data.dispatchAcknowledgedAt==null&&row.data.dispatchAcknowledgedBy==null,
    canArrive:row.status==='assigned'&&row.data.assigneeId===s.actorId,
    canReportMissedWindow:row.data.assigneeId===s.actorId&&missedWindow(row.status,row.data,Date.now()),
    canHandBack:['assigned','arrived'].includes(row.status)&&row.data.assigneeId===s.actorId,
    canSubmit:row.status==='arrived'&&row.data.assigneeId===s.actorId,
    canResolve:row.status==='accepted'&&s.manager&&row.data.assigneeId!==s.actorId,
    canAccept:row.status==='proof_submitted'&&s.manager&&row.data.assigneeId!==s.actorId,
    canDecline:row.status==='proof_submitted'&&s.manager&&row.data.assigneeId!==s.actorId,
    holdReview:holdReview??null,holdHistory,canReviewHold,canAmendHold:canReviewHold&&(!held||holdActor===s.actorId),
    canReleaseHold:canReviewHold&&held&&!!holdActor&&holdActor!==s.actorId,
    canReplaceUnstarted:s.manager&&row.data.assigneeId!==s.actorId&&unstarted(row),
    canReopen:['proof_submitted','accepted','handed_back','declined'].includes(row.status)&&s.manager&&row.data.assigneeId!==s.actorId&&holdReview?.action!=='hold'};
}
async function claim(tx:Tx,s:Scope){
  const [job]=await tx.select({id:items.id}).from(items).where(and(rootScope(s),eq(items.id,s.projectId),eq(items.itemType,'industry_v1:project'))).limit(1);
  const [source]=await tx.select().from(items).where(and(rootScope(s),eq(items.id,s.claimId),eq(items.itemType,'industry_v1:warranty'),
    sql`${items.data}->>'projectId'=${s.projectId}`)).limit(1);
  if(!job||!source)throw missing();
  return source;
}
async function visit(tx:Tx,s:Scope,id:string){
  const [row]=await tx.select().from(items).where(and(visitScope(s),eq(items.id,id))).limit(1);
  if(!row||(!s.manager&&row.data.assigneeId!==s.actorId))throw missing();
  return row;
}
async function audit(tx:Tx,s:Scope,r:Row,stage:string){
  await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:type,entityId:r.id,
    action:'permit_warranty_service_'+stage,metadata:{projectId:s.projectId,claimId:s.claimId,version:r.version}});
}
export async function listWarrantyService(s:Scope){
  return db.transaction(async tx=>{
    if(s.manager)await claim(tx,s);
    const rows=await tx.select().from(items).where(and(visitScope(s),s.manager?undefined:sql`${items.data}->>'assigneeId'=${s.actorId}`))
      .orderBy(sql`${items.createdAt} DESC`,items.id).limit(51);
    if(rows.length>50)throw blocked('This warranty claim has reached the service review limit.');
    const controls=s.manager?await holds(tx,s):[];
    return Promise.all(rows.map(async r=>{
      const active=r.status==='handed_back'?currentHoldRow(controls,r):undefined;
      const returned=r.data.proofReturnId?await proofReturnHistory(tx,s,r):[];
      const parts=s.manager&&r.status==='handed_back'&&r.data.handbackReasonCode==='parts_required'?await partsHistory(tx,s,r):undefined;
      return {...view(r,s,active?holdView(active):undefined,controls.filter(h=>h.data.visitId===r.id).map(holdView),active?.createdByUserId),...(parts?.state.plan&&!parts.state.ready?{partsPending:true,canReopen:false}:{}),...(returned.length?{proofReturns:returned.map(h=>({id:h.id,proofReference:h.proofReference,repairSummary:h.repairSummary,proofSubmittedAt:h.proofSubmittedAt,reason:h.reason,recordedAt:h.recordedAt,returnedVersion:h.returnedVersion}))}: {})};
    }));
  });
}
// Personal field service is restricted to the actual current worker, including manager accounts with their own visit.
export async function listMyWarrantyService(tenantId:string,actorId:string){
 const root={tenantId,actorId,manager:false,projectId:'',claimId:''};
 const access=await resolveTenantModuleAccess(actorId,tenantId,slug,{requireTenantGrants:true});
 if(!access.hasAccess||access.viaPlatformRole||!['user','manager'].includes(access.accessLevel))throw missing();
 return db.transaction(async tx=>{
  await lock(tx,root);
  const [member]=await tx.select({role:tenantUsers.role}).from(tenantUsers).innerJoin(users,eq(tenantUsers.userId,users.id))
   .where(and(eq(tenantUsers.tenantId,tenantId),eq(tenantUsers.userId,actorId),eq(users.status,'active'),isNull(users.deletedAt),eq(users.platformRole,'user'))).limit(1).for('share');
  if(!member||member.role==='viewer')throw missing();
  const rows=await tx.execute<{projectId:string;projectTitle:string;claimId:string;visitId:string}>(sql`
   SELECT p.id AS "projectId",p.title AS "projectTitle",c.id AS "claimId",v.id AS "visitId"
   FROM module_workflow_items c JOIN module_workflow_items p ON p.id::text=c.data->>'projectId' AND p.tenant_id=c.tenant_id AND p.module_slug=c.module_slug AND p.item_type='industry_v1:project' AND p.deleted_at IS NULL
   JOIN LATERAL(SELECT x.id,x.status,x.data FROM module_workflow_items x WHERE x.tenant_id=c.tenant_id AND x.module_slug=c.module_slug
     AND x.item_type=${type} AND x.deleted_at IS NULL AND x.data->>'projectId'=p.id::text AND x.data->>'claimId'=c.id::text
     ORDER BY x.created_at DESC,x.id DESC LIMIT 1)v ON v.status IN ('assigned','arrived','proof_submitted','handed_back')
   WHERE c.tenant_id=${tenantId} AND c.module_slug=${slug} AND c.item_type='industry_v1:warranty' AND c.deleted_at IS NULL
     AND c.status IN ('reported','scheduled') AND v.data->>'assigneeId'=${actorId}
   ORDER BY v.data->>'startsAt',c.id LIMIT 101`);
  const work=[];let unverified=0;
  for(const candidate of rows.rows.slice(0,100)){
   const s={...root,projectId:candidate.projectId,claimId:candidate.claimId};
   try{
    const source=await claim(tx,s),row=await visit(tx,s,candidate.visitId),start=utcInstant(row.data.startsAt),end=utcInstant(row.data.endsAt);
    if(!['reported','scheduled'].includes(source.status)||!['assigned','arrived','proof_submitted','handed_back'].includes(row.status)||row.data.assigneeId!==actorId||!(start<end)||typeof row.data.workNote!=='string'){unverified++;continue;}
    const own=view(row,s);
    work.push({projectId:s.projectId,projectTitle:candidate.projectTitle,claimId:s.claimId,claimTitle:source.title,claimVersion:source.version,claimStatus:source.status,visitId:row.id,visitVersion:row.version,status:row.status,
     startsAt:row.data.startsAt,endsAt:row.data.endsAt,workNote:row.data.workNote,canAcknowledgeDispatch:own.canAcknowledgeDispatch,dispatchAcknowledgedAt:row.data.dispatchAcknowledgedAt??null,canArrive:own.canArrive&&start-2*3600000<=Date.now(),
     canReportMissedWindow:own.canReportMissedWindow,canHandBack:own.canHandBack,canSubmit:own.canSubmit,...(row.status==='arrived'&&row.data.proofReturnId?{proofRecheckReason:String(row.data.proofReturnReason??'')}: {})});
   }catch(e){if(!(e instanceof WarrantyServiceError))throw e;unverified++;}
  }
  return {work,truncated:rows.rows.length>100,unverified};
 });
}
type TriageDispatchBasis={expectedClaimVersion:number;triageId:string;triageSha256:string;confirmedInternalDispatch:true};
export async function assignWarrantyService(s:Scope,c:Dispatch,reopen?:Reopen,triage?:TriageDispatchBasis){
  if(!s.manager)throw new WarrantyServiceError(403,'A manager dispatches or reopens warranty visits.');
  const span=Date.parse(c.endsAt)-Date.parse(c.startsAt);
  if(!Number.isFinite(span)||span<=0||span>16*3600000)throw blocked('Choose a positive service window of no more than 16 hours.');
  await db.transaction(tx=>claim(tx,s));
  const access=await resolveTenantModuleAccess(c.assigneeId,s.tenantId,slug);
  if(!access.hasAccess||!['user','manager'].includes(access.accessLevel))throw blocked('Choose a team member with Permit & Warranty write access.');
  const commandDigest=createHash('sha256').update(JSON.stringify({c,reopen:reopen??null,...(triage?{triage}:{})})).digest('hex');
  return db.transaction(async tx=>{
    await lock(tx,s);
    const source=await claim(tx,s),replacement=reopen?.replaceUnstarted,recurrence=reopen?.recurrence;if(triage)await exactWarrantyProofActor(tx,s,s.actorId,true);
    const [retry]=await tx.select().from(items).where(and(visitScope(s),sql`${items.data}->>'requestId'=${c.requestId}`)).limit(1);
    if(retry){
      if(retry.createdByUserId!==s.actorId||retry.data.commandDigest!==commandDigest)throw blocked('That service dispatch request was already used.');
      return {visit:view(retry,s),replayed:true};
    }
    let reviewedTriage:Awaited<ReturnType<typeof completedTriageForDispatch>>=null;
    if(triage){
      if(reopen||!triage.confirmedInternalDispatch||source.status!=='reported'||source.version!==triage.expectedClaimVersion||Date.parse(c.startsAt)<Date.now()||!c.workNote.trim())throw blocked('Review the exact currently reported callback and choose a future internal diagnosis visit with instructions.');
      await exactWarrantyProofActor(tx,s,s.actorId,true);await exactWarrantyProofActor(tx,s,c.assigneeId,false);
      try{reviewedTriage=await completedTriageForDispatch(tx,s,source.version);}catch(e){if(e instanceof TriageRefusal)throw blocked(e.message);throw e;}
      if(!reviewedTriage||reviewedTriage.id!==triage.triageId||reviewedTriage.sha256!==triage.triageSha256)throw blocked('The exact completed dispatch-oriented triage changed.');
      await exactWarrantyProofActor(tx,s,reviewedTriage.reviewerId,true);
    }
    const count=await tx.execute<{total:number}>(sql`SELECT COUNT(*)::int AS total FROM module_workflow_items WHERE ${visitScope(s)}`);
    if((count.rows[0]?.total??0)>=50)throw blocked('This warranty claim has reached the service review limit.');
    if(!reopen&&(count.rows[0]?.total??0)>0)throw blocked('Use the recorded visit’s reopen action for a follow-up.');
    const prior=reopen?await visit(tx,s,reopen.id):undefined;
    if(replacement&&(!prior||prior.version!==reopen?.expectedVersion||source.version!==replacement.expectedClaimVersion||
      !['reported','scheduled'].includes(source.status)||!unstarted(prior)||prior.data.assigneeId!==replacement.expectedAssigneeId||
      prior.data.assigneeId===c.assigneeId||Date.parse(c.startsAt)<Date.now()))
      throw blocked('Review the current open callback, exact unstarted visit and a different technician with a future window.');
    if(!replacement&&reopen&&prior&&(prior.version!==reopen.expectedVersion||!['proof_submitted','accepted','handed_back','declined'].includes(prior.status)))
      throw blocked('Only the current handed-back visit or submitted, declined or accepted service proof can receive a follow-up.');
    if(prior){
      const [latest]=await tx.select({id:items.id}).from(items).where(visitScope(s))
        .orderBy(sql`${items.createdAt} DESC`,sql`${items.id} DESC`).limit(1);
      if(latest?.id!==prior.id)throw blocked('Reopen the latest recorded service visit.');
    }
    let recurrenceReceipt: ReturnType<typeof storedResolution>|undefined;
    if(recurrence){
      if(!prior||prior.status!=='accepted'||source.status!=='resolved'||source.version!==recurrence.expectedClaimVersion||
        Date.parse(c.startsAt)<Date.now()||recurrence.reportDate<String(prior.data.ackDate)||recurrence.reportDate>new Date().toISOString().slice(0,10))
        throw blocked('Review the exact resolved callback and accepted repair, with an actual recurrence report date and future visit window.');
      const closures=await tx.select().from(items).where(and(resolutionScope(s),sql`${items.data}->>'visitId'=${prior.id}`)).limit(2);
      if(closures.length!==1)throw blocked('The original native closure receipt is unavailable. Review reported concern manually.');
      recurrenceReceipt=storedResolution(closures[0]);
      if(recurrenceReceipt.claimVersion!==source.version||!String(source.data.resolution).includes(recurrenceReceipt.id))
        throw blocked('The closure receipt no longer matches this exact resolved callback.');
    }else if(source.status==='resolved')throw blocked('Record the actual recurrence using the resolved callback and original native closure receipt.');
    const followupParts=prior?.status==='handed_back'&&prior.data.handbackReasonCode==='parts_required'?await partsHistory(tx,s,prior):undefined;
    if(followupParts?.state.plan&&!followupParts.state.ready)throw blocked('Complete and independently review the actual parts preparation before assigning a follow-up visit.');
    if(prior?.status==='handed_back'&&currentHold(await holds(tx,s),prior)?.action==='hold')
      throw blocked('Release the current manager hold before assigning a follow-up visit.');
    if(prior?.data.assigneeId===s.actorId)throw blocked('A manager other than the technician must review this visit.');
    const [member]=await tx.select({role:tenantUsers.role}).from(tenantUsers).where(and(eq(tenantUsers.tenantId,s.tenantId),eq(tenantUsers.userId,c.assigneeId))).limit(1);
    if(!member||member.role==='viewer')throw blocked('Choose a team member with Permit & Warranty write access.');
    if(replacement){
      const [eligible]=await tx.select({id:users.id}).from(users)
        .where(and(eq(users.id,c.assigneeId),eq(users.status,'active'),isNull(users.deletedAt))).limit(1);
      if(!eligible)throw blocked('Choose an active technician for the replacement.');
    }
    {
      const [crew]=await tx.select({id:items.id}).from(items).where(and(rootScope(s),eq(items.itemType,'construction_crew_dispatch_v1'),
        sql`${items.status} in ('scheduled','acknowledged')`,sql`${items.data}->>'assigneeId'=${c.assigneeId}`,
        sql`(${items.data}->>'startsAt') < ${c.endsAt} AND (${items.data}->>'endsAt') > ${c.startsAt}`)).limit(1);
      if(crew)throw blocked('The technician already has a scheduled crew assignment during that time.');
    }
    const [sameClaim]=await tx.select({id:items.id}).from(items).where(and(visitScope(s),
      sql`${items.status} in ('assigned','arrived','proof_submitted')`,prior?sql`${items.id}<>${prior.id}`:undefined)).limit(1);
    if(sameClaim)throw blocked('This claim already has an active service visit.');
    const [sameWorker]=await tx.select({id:items.id}).from(items).where(and(rootScope(s),eq(items.itemType,type),
      sql`${items.status} in ('assigned','arrived','proof_submitted')`,sql`${items.data}->>'assigneeId'=${c.assigneeId}`,
      sql`(${items.data}->>'startsAt') < ${c.endsAt} AND (${items.data}->>'endsAt') > ${c.startsAt}`,
      prior?sql`${items.id}<>${prior.id}`:undefined)).limit(1);
    if(sameWorker)throw blocked('The technician already has a warranty visit during that time.');
    const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:type,title:'Private warranty service visit',status:'assigned',
      createdByUserId:s.actorId,data:{projectId:s.projectId,claimId:s.claimId,...c,commandDigest,dispatchBy:s.actorId,
        dispatchAt:new Date().toISOString(),reopensVisitId:prior?.id??null,...(reviewedTriage?{triageCompletionId:reviewedTriage.id,triageSha256:reviewedTriage.sha256,triageClaimVersionBefore:source.version,triageClaimVersionAfter:source.version+1}:{}),...(followupParts?.state.ready?{preparedPartsSummary:followupParts.state.lines.filter(l=>l.expected>0).map(l=>l.label+' × '+l.expected).join('; '),preparedPartsReviewId:followupParts.chain.at(-1)!.id}:{}),...(replacement?{replacesUnstarted:true}:{}),
        ...(recurrence&&recurrenceReceipt?{recurrenceReference:recurrence.reportReference,recurrenceDate:recurrence.reportDate,
          priorResolutionReceiptId:recurrenceReceipt.id,recurrenceFromClaimVersion:source.version,recurrenceClaimVersion:source.version+1}: {})}}).returning();
    if(triage&&reviewedTriage){
      const data=constructionContract.warranty.parse(source.data);constructionContract.warranty.validateState({status:'scheduled',data},undefined);
      const [scheduled]=await tx.update(items).set({data,status:'scheduled',version:source.version+1,updatedAt:new Date()}).where(and(rootScope(s),eq(items.id,source.id),eq(items.itemType,'industry_v1:warranty'),eq(items.version,source.version),eq(items.status,'reported'))).returning();
      if(!scheduled)throw blocked('The reported native callback changed before dispatch.');
      await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:scheduled.itemType,entityId:scheduled.id,action:slug+'_industry_updated',metadata:{moduleSlug:slug,status:'scheduled'}});
      await audit(tx,s,saved,'triage_dispatched');
    }
    if(recurrence&&recurrenceReceipt){
      const {resolution:_,...openData}=source.data;
      const [opened]=await tx.update(items).set({status:'reported',version:source.version+1,updatedAt:new Date(),data:openData})
        .where(and(rootScope(s),eq(items.id,source.id),eq(items.version,source.version),eq(items.status,'resolved'))).returning();
      if(!opened)throw blocked('The resolved callback changed before recurrence could be recorded.');
      await audit(tx,s,saved,'recurrence_reopened');
    }
    if(prior&&reopen){
      const [old]=await tx.update(items).set({status:'reopened',version:prior.version+1,updatedAt:new Date(),data:{...prior.data,
        reopenReason:reopen.reason,reopenedBy:s.actorId,reopenedAt:new Date().toISOString(),successorId:saved.id,
        ...(replacement?{supersessionKind:'manager_replaced_unstarted'}:{})}})
        .where(and(visitScope(s),eq(items.id,prior.id),eq(items.version,prior.version))).returning();
      if(!old)throw blocked('The prior service visit changed. Reload before reopening.');
      await audit(tx,s,old,replacement?'replaced_unstarted':'reopened');
    }
    await audit(tx,s,saved,'dispatched');
    return {visit:view(saved,s),replayed:false};
  });
}
export async function updateWarrantyService(s:Scope,id:string,c:Update){
  if((c.action==='accept'||c.action==='decline')&&!s.manager)throw new WarrantyServiceError(403,'An independent manager records the external service response.');
  return db.transaction(async tx=>{await lock(tx,s);return updateWarrantyServiceLocked(tx,s,id,c);});
}
async function updateWarrantyServiceLocked(tx:Tx,s:Scope,id:string,c:Update){
    const source=await claim(tx,s);
    const row=await visit(tx,s,id);
    if(c.action==='decline'){
      if(!['reported','scheduled'].includes(source.status)||source.version!==c.expectedClaimVersion)
        throw blocked('The open callback changed. Reload before recording the homeowner response.');
      const [latest]=await tx.select({id:items.id}).from(items).where(visitScope(s)).orderBy(sql`${items.createdAt} DESC`,sql`${items.id} DESC`).limit(1);
      if(latest?.id!==row.id)throw blocked('Review the latest exact service visit.');
      if(row.status==='declined'&&row.data.declinedBy===s.actorId&&row.data.declineFromVersion===c.expectedVersion&&
        row.data.declineClaimVersion===c.expectedClaimVersion&&row.data.declineReference===c.ackReference&&row.data.declineDate===c.ackDate&&row.data.declineReason===c.declineReason)
        return view(row,s);
    }
    if(c.action==='hand_back'&&row.status==='handed_back'&&row.data.assigneeId===s.actorId&&row.data.handbackBy===s.actorId&&
      row.data.handbackFromVersion===c.expectedVersion&&row.data.handbackReasonCode===c.reasonCode&&row.data.handbackDetail===c.detail)
      return view(row,s);
    if(c.action==='acknowledge_dispatch'){
      if(row.data.assigneeId!==s.actorId)throw new WarrantyServiceError(403,'Only the named technician can acknowledge dispatch.');
      if(row.data.dispatchAcknowledgedBy===s.actorId&&row.data.dispatchAcknowledgedFromVersion===c.expectedVersion&&typeof row.data.dispatchAcknowledgedAt==='string')return view(row,s);
      const [latest]=await tx.select({id:items.id}).from(items).where(visitScope(s)).orderBy(sql`${items.createdAt} DESC`,sql`${items.id} DESC`).limit(1);
      if(latest?.id!==row.id||!['reported','scheduled'].includes(source.status)||row.status!=='assigned'||row.data.dispatchAcknowledgedAt!=null||row.data.dispatchAcknowledgedBy!=null)throw blocked('Review your exact active dispatch before acknowledging it.');
    }
    if(row.version!==c.expectedVersion)throw blocked('The service visit changed. Reload before retrying.');
    const data={...row.data};
    if(c.action==='hand_back'){
      if(data.assigneeId!==s.actorId)throw new WarrantyServiceError(403,'Only the assigned technician can hand back this visit.');
      const [member]=await tx.select({role:tenantUsers.role}).from(tenantUsers)
        .where(and(eq(tenantUsers.tenantId,s.tenantId),eq(tenantUsers.userId,s.actorId))).limit(1);
      if(!member||member.role==='viewer')throw missing();
    }
    const time=new Date();
    if(c.action==='acknowledge_dispatch'){
      Object.assign(data,{dispatchAcknowledgedAt:time.toISOString(),dispatchAcknowledgedBy:s.actorId,dispatchAcknowledgedFromVersion:row.version});
    }else if(c.action==='arrive'){
      if(data.assigneeId!==s.actorId)throw new WarrantyServiceError(403,'Only the assigned technician can record their arrival.');
      if(row.status!=='assigned')throw blocked('This service visit is not awaiting arrival.');
      if(time.getTime()<Date.parse(String(data.startsAt))-2*3600000)throw blocked('An arrival can be recorded no earlier than two hours before the scheduled start.');
      Object.assign(data,{arrivedAt:time.toISOString(),arrivedBy:s.actorId});
    }else if(c.action==='hand_back'){
      if(!['assigned','arrived'].includes(row.status))throw blocked('Only an assigned or arrived visit can be handed back.');
      if(c.reasonCode==='scheduled_window_missed'&&!missedWindow(row.status,data,time.getTime()))
        throw blocked('A missed window needs an elapsed scheduled window with no recorded arrival.');
      Object.assign(data,{handbackReasonCode:c.reasonCode,handbackDetail:c.detail,handbackAt:time.toISOString(),handbackBy:s.actorId,
        handbackFromState:row.status,handbackFromVersion:row.version});
    }else if(c.action==='submit_proof'){
      if(data.assigneeId!==s.actorId)throw new WarrantyServiceError(403,'Only the assigned technician can submit repair evidence.');
      if(row.status!=='arrived'||data.arrivedBy!==s.actorId)throw blocked('Record this visit’s actual arrival before submitting service proof.');
      if(data.proofReturnId){
        await exactWarrantyProofActor(tx,s,s.actorId,false);
        const [latest]=await tx.select({id:items.id}).from(items).where(visitScope(s)).orderBy(sql`${items.createdAt} DESC`,sql`${items.id} DESC`).limit(1);
        const history=await proofReturnHistory(tx,s,row),last=history.at(-1);
        if(!last||last.id!==data.proofReturnId||latest?.id!==row.id||!['reported','scheduled'].includes(source.status)||last.returnedVersion!==row.version||
          history.some(h=>normalizeProofReference(h.proofReference)===normalizeProofReference(c.proofReference)))throw blocked('Review the exact returned repair and submit a distinct actual corrected proof reference. The original proof remains in history.');
      }
      Object.assign(data,{repairSummary:c.repairSummary,proofReference:c.proofReference,proofSubmittedBy:s.actorId,proofSubmittedAt:time.toISOString()});
    }else{
      if(row.status!=='proof_submitted'||!data.proofReference||!data.proofSubmittedAt)throw blocked('The technician must submit service proof before acceptance.');
      if(data.assigneeId===s.actorId||data.proofSubmittedBy===s.actorId)throw blocked('A manager other than the technician must record this homeowner response.');
      if(c.ackDate<String(data.proofSubmittedAt).slice(0,10)||c.ackDate>time.toISOString().slice(0,10))
        throw blocked('The recorded acknowledgment date must be between the proof date and today.');
      if(c.action==='decline'){
        if(data.proofSubmittedBy!==data.assigneeId||data.arrivedBy!==data.assigneeId||!data.arrivedAt||!data.repairSummary||
          data.acceptedBy!=null||data.acceptedAt!=null||data.ackReference!=null||data.ackDate!=null||data.declinedBy!=null)
          throw blocked('Review the exact original technician repair proof before recording a decline.');
        Object.assign(data,{declineReference:c.ackReference,declineDate:c.ackDate,declineReason:c.declineReason,
          declinedBy:s.actorId,declinedAt:time.toISOString(),declineFromVersion:row.version,declineClaimVersion:source.version});
      }else Object.assign(data,{ackReference:c.ackReference,ackDate:c.ackDate,acceptedBy:s.actorId,acceptedAt:time.toISOString()});
    }
    const status=c.action==='acknowledge_dispatch'?'assigned':c.action==='arrive'?'arrived':c.action==='submit_proof'?'proof_submitted':c.action==='hand_back'?'handed_back':c.action==='decline'?'declined':'accepted';
    if(!activeStates.includes(row.status))throw blocked('Closed service proof cannot be rewritten.');
    const [updated]=await tx.update(items).set({data,status,version:row.version+1,updatedAt:time})
      .where(and(visitScope(s),eq(items.id,id),eq(items.version,row.version))).returning();
    if(!updated)throw blocked('The service visit changed. Reload before retrying.');
    await audit(tx,s,updated,c.action==='acknowledge_dispatch'?'dispatch_acknowledged':status);
    return view(updated,s);
}

const resolutionType='construction_warranty_service_resolution_v1';
type Resolve={requestId:string;expectedClaimVersion:number;expectedVisitVersion:number};
const resolutionScope=(s:Scope)=>and(rootScope(s),eq(items.itemType,resolutionType),sql`${items.data}->>'projectId'=${s.projectId}`,
  sql`${items.data}->>'claimId'=${s.claimId}`);
const resolutionFingerprint=(payload:string)=>createHash('sha256').update(payload).digest('hex');
function storedResolution(row:Row){
  const {payload,sha256}=row.data;
  if(typeof payload!=='string'||typeof sha256!=='string'||resolutionFingerprint(payload)!==sha256)throw blocked('The saved resolution could not be verified.');
  const facts=JSON.parse(payload);
  if(facts.visitId!==row.data.visitId||facts.claimId!==row.data.claimId||facts.projectId!==row.data.projectId||
    facts.actorId!==row.createdByUserId)throw blocked('The saved resolution could not be verified.');
  return {id:row.id,visitId:facts.visitId as string,claimVersion:facts.claimVersionAfter as number,recordedAt:row.createdAt.toISOString()};
}
/** Record an internal callback closure from already accepted repair evidence, never coverage. */
export async function resolveWarrantyFromVisit(s:Scope,id:string,c:Resolve){
  if(!s.manager)throw new WarrantyServiceError(403,'A manager must resolve this callback from reviewed service.');
  return db.transaction(async tx=>{await lock(tx,s);return resolveWarrantyFromVisitLocked(tx,s,id,c);});
}
async function resolveWarrantyFromVisitLocked(tx:Tx,s:Scope,id:string,c:Resolve){
    const source=await claim(tx,s),v=await visit(tx,s,id);
    const commandDigest=resolutionFingerprint(JSON.stringify(c));
    const [prior]=await tx.select().from(items).where(and(resolutionScope(s),sql`${items.data}->>'requestId'=${c.requestId}`)).limit(1);
    if(prior){
      if(prior.createdByUserId!==s.actorId||prior.data.visitId!==v.id||prior.data.commandDigest!==commandDigest)
        throw blocked('This resolution request already recorded different evidence.');
      return {receipt:storedResolution(prior),replayed:true};
    }
    const [latest]=await tx.select({id:items.id}).from(items).where(visitScope(s))
      .orderBy(sql`${items.createdAt} DESC`,sql`${items.id} DESC`).limit(1);
    if(source.version!==c.expectedClaimVersion||!['reported','scheduled'].includes(source.status)||v.version!==c.expectedVisitVersion||
      latest?.id!==v.id||v.status!=='accepted'||typeof v.data.proofReference!=='string'||!v.data.proofReference||
      typeof v.data.ackReference!=='string'||!v.data.ackReference||!v.data.acceptedAt||!v.data.acceptedBy||
      v.data.acceptedBy===v.data.assigneeId||v.data.assigneeId===s.actorId)
      throw blocked('Use the current latest independently accepted visit and exact open callback versions.');
    const [consumed]=await tx.select({id:items.id}).from(items).where(and(resolutionScope(s),sql`${items.data}->>'visitId'=${v.id}`)).limit(1);
    if(consumed)throw blocked('This accepted visit already resolved an earlier callback edition; use a separately reviewed follow-up.');
    const at=new Date();
    const proofSha256=resolutionFingerprint(JSON.stringify([v.id,v.version,v.data.proofReference,v.data.proofSubmittedAt,
      v.data.ackReference,v.data.ackDate,v.data.acceptedBy,v.data.acceptedAt]));
    const payload=JSON.stringify({projectId:s.projectId,claimId:s.claimId,visitId:v.id,visitVersion:v.version,proofSha256,
      actorId:s.actorId,claimVersionBefore:source.version,claimVersionAfter:source.version+1,coverageChanged:false});
    const [receipt]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:resolutionType,
      title:'Internal callback resolved from accepted service',status:'recorded',createdByUserId:s.actorId,
      data:{projectId:s.projectId,claimId:s.claimId,visitId:v.id,requestId:c.requestId,commandDigest,payload,sha256:resolutionFingerprint(payload)}}).returning();
    const [updated]=await tx.update(items).set({status:'resolved',version:source.version+1,updatedAt:at,
      data:{...source.data,resolution:'Resolved from independently accepted service. Receipt '+receipt.id+'.'}})
      .where(and(rootScope(s),eq(items.id,source.id),eq(items.version,source.version))).returning();
    if(!updated)throw blocked('The callback changed. Reload before resolving it.');
    await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:resolutionType,entityId:receipt.id,
      action:'permit_warranty_callback_resolved_from_service',metadata:{projectId:s.projectId,claimId:s.claimId,visitId:v.id,version:updated.version}});
    return {receipt:storedResolution(receipt),replayed:false};
}

// Deliberate combined native acceptance and callback closure. The technician's
// actual proof and outside acknowledgment reference are never inferred.
const acceptanceCloseType='construction_warranty_accept_close_v1';
export type AcceptanceCloseCommand={requestId:string;expectedVisitVersion:number;expectedClaimVersion:number;expectedAssigneeId:string;expectedProofReference:string;expectedRepairSummary:string;expectedProofSubmittedAt:string;ackReference:string;ackDate:string};
const acceptanceCloseScope=(s:Scope)=>and(rootScope(s),eq(items.itemType,acceptanceCloseType),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'claimId'=${s.claimId}`);
function acceptanceCloseReceipt(r:Row,s:Scope,visitId:string,requestId:string,commandDigest?:string){
 const {payload,sha256}=r.data;
 if(r.createdByUserId!==s.actorId||r.data.visitId!==visitId||r.data.requestId!==requestId||typeof payload!=='string'||typeof sha256!=='string'||resolutionFingerprint(payload)!==sha256||(commandDigest!==undefined&&r.data.commandDigest!==commandDigest))throw blocked('The original acceptance and closure receipt could not be verified.');
 let f;try{f=JSON.parse(payload);}catch{throw blocked('The original acceptance and closure receipt could not be verified.');}
 if(f.projectId!==s.projectId||f.claimId!==s.claimId||f.visitId!==visitId||f.requestId!==requestId||f.actorId!==s.actorId||f.visitStatus!=='accepted'||f.claimStatus!=='resolved'||f.coverageChanged!==false)throw blocked('The original acceptance and closure receipt could not be verified.');
 return {id:r.id,...f};
}
export async function acceptAndCloseWarrantyService(s:Scope,id:string,c:AcceptanceCloseCommand){
 const level=await verifyDailyResolutionManager(s),digest=resolutionFingerprint(JSON.stringify(c));
 return db.transaction(async tx=>{
  await lock(tx,s);await checkDailyManager(tx,s,level);
  const [prior]=await tx.select().from(items).where(and(acceptanceCloseScope(s),sql`${items.data}->>'requestId'=${c.requestId}`)).limit(1);
  if(prior)return {receipt:acceptanceCloseReceipt(prior,s,id,c.requestId,digest),replayed:true};
  const source=await claim(tx,s),v=await visit(tx,s,id),[latest]=await tx.select({id:items.id}).from(items).where(visitScope(s)).orderBy(sql`${items.createdAt} DESC`,sql`${items.id} DESC`).limit(1);
  if(source.version!==c.expectedClaimVersion||!['reported','scheduled'].includes(source.status)||v.version!==c.expectedVisitVersion||v.status!=='proof_submitted'||latest?.id!==v.id||v.data.assigneeId!==c.expectedAssigneeId||v.data.assigneeId===s.actorId||v.data.proofSubmittedBy!==v.data.assigneeId||v.data.arrivedBy!==v.data.assigneeId||typeof v.data.arrivedAt!=='string'||v.data.proofReference!==c.expectedProofReference||v.data.repairSummary!==c.expectedRepairSummary||v.data.proofSubmittedAt!==c.expectedProofSubmittedAt||!v.data.proofReference||!v.data.repairSummary||!v.data.proofSubmittedAt||v.data.ackReference!=null||v.data.ackDate!=null||v.data.acceptedBy!=null||v.data.acceptedAt!=null||v.data.declinedBy!=null)throw blocked('Review the exact current submitted technician proof and open callback before accepting and closing.');
  const accepted=await updateWarrantyServiceLocked(tx,s,id,{action:'accept',expectedVersion:v.version,ackReference:c.ackReference,ackDate:c.ackDate});
  if(accepted.status!=='accepted'||accepted.version!==v.version+1||accepted.data.acceptedBy!==s.actorId||accepted.data.ackReference!==c.ackReference||accepted.data.ackDate!==c.ackDate)throw blocked('The exact native acceptance could not be confirmed.');
  const resolved=await resolveWarrantyFromVisitLocked(tx,s,id,{requestId:c.requestId,expectedClaimVersion:source.version,expectedVisitVersion:accepted.version});
  if(resolved.replayed||resolved.receipt.claimVersion!==source.version+1||resolved.receipt.visitId!==id)throw blocked('The exact native callback closure could not be confirmed.');
  const f={requestId:c.requestId,projectId:s.projectId,claimId:s.claimId,visitId:id,actorId:s.actorId,assigneeId:c.expectedAssigneeId,previousVisitVersion:v.version,visitVersion:accepted.version,visitStatus:'accepted',previousClaimVersion:source.version,claimVersion:resolved.receipt.claimVersion,claimStatus:'resolved',proofReference:c.expectedProofReference,proofSubmittedAt:c.expectedProofSubmittedAt,repairSummary:c.expectedRepairSummary,ackReference:c.ackReference,ackDate:c.ackDate,resolutionReceiptId:resolved.receipt.id,coverageChanged:false};
  const payload=JSON.stringify(f),[saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:acceptanceCloseType,title:'Independent acceptance and internal callback closure',status:'recorded',createdByUserId:s.actorId,data:{projectId:s.projectId,claimId:s.claimId,visitId:id,requestId:c.requestId,commandDigest:digest,payload,sha256:resolutionFingerprint(payload)}}).returning();
  return {receipt:acceptanceCloseReceipt(saved,s,id,c.requestId,digest),replayed:false};
 });
}
export async function readWarrantyAcceptanceClose(s:Scope,id:string,requestId:string){
 const level=await verifyDailyResolutionManager(s);return db.transaction(async tx=>{await lock(tx,s);await checkDailyManager(tx,s,level);const [saved]=await tx.select().from(items).where(and(acceptanceCloseScope(s),eq(items.createdByUserId,s.actorId),sql`${items.data}->>'visitId'=${id} AND ${items.data}->>'requestId'=${requestId}`)).limit(1);if(!saved)throw missing();return {receipt:acceptanceCloseReceipt(saved,s,id,requestId)};});
}

type DailyResolutionItem={projectId:string;claimId:string;visitId:string;expectedClaimVersion:number;expectedVisitVersion:number;requestId:string};
type DailyResolution={requestId:string;items:DailyResolutionItem[]};
const dailyResolutionType='construction_warranty_daily_resolution_batch_v1';
async function verifyDailyResolutionManager(s:Scope){
 if(!s.manager)throw new WarrantyServiceError(403,'An independent manager resolves current accepted callbacks.');
 const access=await resolveTenantModuleAccess(s.actorId,s.tenantId,slug,{requireTenantGrants:true});
 if(!access.hasAccess||access.viaPlatformRole||!['user','manager'].includes(access.accessLevel))throw missing();
 return access.accessLevel;
}
async function checkDailyManager(tx:Tx,s:Scope,level:string){
 const [m]=await tx.select({role:tenantUsers.role}).from(tenantUsers).innerJoin(users,eq(tenantUsers.userId,users.id))
  .where(and(eq(tenantUsers.tenantId,s.tenantId),eq(tenantUsers.userId,s.actorId),eq(users.status,'active'),isNull(users.deletedAt),eq(users.platformRole,'user'))).limit(1).for('share');
 if(!m||m.role==='viewer'||!(level==='manager'||['owner','admin'].includes(m.role)))throw missing();
}
// A manager can retain a private, read-only service history from actual native
// rows. Historical closure links remain verifiable after a later recurrence.
export async function warrantyServiceHistory(s:Scope,expectedClaimVersion:number){
 const level=await verifyDailyResolutionManager(s);
 return db.transaction(async tx=>{
  await lock(tx,s);await checkDailyManager(tx,s,level);
  const source=await claim(tx,s);
  if(source.version!==expectedClaimVersion)throw blocked('The callback changed. Reload before exporting service history.');
  const visits=await tx.select().from(items).where(visitScope(s)).orderBy(items.createdAt,items.id).limit(51);
  const closures=await tx.select().from(items).where(resolutionScope(s)).orderBy(items.createdAt,items.id).limit(51);
  if(visits.length>50||closures.length>50)throw blocked('The private service history exceeds the supported record limit.');
  const unique=new Set<string>();
  const reviewed=closures.map(row=>{
   const receipt=storedResolution(row);
   const facts=JSON.parse(String(row.data.payload));
   const v=visits.find(x=>x.id===receipt.visitId);
   if(!v||unique.has(v.id)||!Number.isSafeInteger(facts.visitVersion)||facts.visitVersion<1||
     !Number.isSafeInteger(facts.claimVersionBefore)||facts.claimVersionBefore<1||facts.claimVersionAfter!==facts.claimVersionBefore+1||
     facts.claimVersionAfter>source.version||facts.coverageChanged!==false||
     !['accepted','reopened'].includes(v.status)||v.version!==facts.visitVersion+(v.status==='reopened'?1:0)||
     typeof v.data.proofReference!=='string'||!v.data.proofReference||typeof v.data.ackReference!=='string'||!v.data.ackReference||
     !v.data.acceptedBy||v.data.acceptedBy===v.data.assigneeId||
     facts.proofSha256!==resolutionFingerprint(JSON.stringify([v.id,facts.visitVersion,v.data.proofReference,v.data.proofSubmittedAt,
      v.data.ackReference,v.data.ackDate,v.data.acceptedBy,v.data.acceptedAt])))
    throw blocked('A native closure could not be matched to its retained repair evidence. No history was exported.');
   if(v.status==='reopened'){
    const successors=visits.filter(n=>n.data.reopensVisitId===v.id&&n.id===v.data.successorId);
    if(successors.length!==1||successors[0].data.priorResolutionReceiptId!==receipt.id||
      successors[0].data.recurrenceFromClaimVersion!==receipt.claimVersion)
     throw blocked('A historical closure is missing its exact recurrence link. No history was exported.');
   }else if(source.status!=='resolved'||source.version!==receipt.claimVersion||!String(source.data.resolution).includes(receipt.id))
    throw blocked('The current closure does not match the callback. No history was exported.');
   unique.add(v.id);
   return {...receipt,visitVersion:facts.visitVersion,proofSha256:facts.proofSha256,receiptSha256:row.data.sha256};
  });
  if(source.status==='resolved'&&!reviewed.some(r=>r.claimVersion===source.version))
   throw blocked('The resolved callback has no verified native closure receipt. No history was exported.');
  const records=visits.map(v=>{
   const d=v.data;
   // Allowlist actual operational fields; never expose command keys, tokens,
   // actor identities, unbound file bytes or arbitrary workflow data.
   return {visitId:v.id,version:v.version,status:v.status,scheduledFrom:d.startsAt,scheduledTo:d.endsAt,
    dispatchNote:d.workNote,dispatchAcknowledgedAt:d.dispatchAcknowledgedAt??null,arrivedAt:d.arrivedAt??null,
    repairSummary:d.repairSummary??null,repairReference:d.proofReference??null,repairSubmittedAt:d.proofSubmittedAt??null,
    acknowledgmentReference:d.ackReference??null,acknowledgmentDate:d.ackDate??null,acceptedAt:d.acceptedAt??null,
    declineReference:d.declineReference??null,declineDate:d.declineDate??null,declineReason:d.declineReason??null,
    handbackReason:d.handbackReasonCode??null,handbackDetail:d.handbackDetail??null,handbackAt:d.handbackAt??null,
    recurrenceReference:d.recurrenceReference??null,recurrenceDate:d.recurrenceDate??null,
    priorVisitId:d.reopensVisitId??null,successorVisitId:d.successorId??null,
    closure:reviewed.find(r=>r.visitId===v.id)??null};
  });
  const content=JSON.stringify({format:'permit-warranty-private-service-history-v1',classification:'Private internal manager record; not homeowner signature, coverage, authority result or original file verification',projectId:s.projectId,claimId:s.claimId,claimVersion:source.version,claimStatus:source.status,claimTitle:source.title,generatedAt:new Date().toISOString(),visits:records},null,2);
  return {projectId:s.projectId,claimId:s.claimId,claimVersion:source.version,visitCount:records.length,closureCount:reviewed.length,content,sha256:resolutionFingerprint(content)};
 });
}

async function dailyResolutionSource(tx:Tx,s:Scope,visitId:string){
 const source=await claim(tx,s),v=await visit(tx,s,visitId),[latest]=await tx.select({id:items.id}).from(items).where(visitScope(s))
  .orderBy(sql`${items.createdAt} DESC`,sql`${items.id} DESC`).limit(1);
 if(!['reported','scheduled'].includes(source.status)||latest?.id!==v.id||v.status!=='accepted'||typeof v.data.proofReference!=='string'||!v.data.proofReference||
  typeof v.data.ackReference!=='string'||!v.data.ackReference||v.data.acceptedBy===v.data.assigneeId||v.data.assigneeId===s.actorId||!v.data.acceptedAt||!v.data.acceptedBy)throw blocked('Use the current latest independently accepted visit and exact open callback.');
 const [used]=await tx.select({id:items.id}).from(items).where(and(resolutionScope(s),sql`${items.data}->>'visitId'=${v.id}`)).limit(1);
 if(used)throw blocked('This accepted visit already resolved a prior callback edition.');
 return {claimId:s.claimId,projectId:s.projectId,claimTitle:source.title,claimVersion:source.version,due:source.data.due,visitId:v.id,visitVersion:v.version,
  proofReference:v.data.proofReference,ackReference:v.data.ackReference,ackDate:v.data.ackDate,acceptedAt:v.data.acceptedAt,
  proofSha256:resolutionFingerprint(JSON.stringify([v.id,v.version,v.data.proofReference,v.data.proofSubmittedAt,v.data.ackReference,v.data.ackDate,v.data.acceptedBy,v.data.acceptedAt]))};
}
export async function listDailyWarrantyResolution(tenantId:string,actorId:string,manager:boolean){
 const s={tenantId,actorId,manager,projectId:'',claimId:''},level=await verifyDailyResolutionManager(s);
 return db.transaction(async tx=>{
  await lock(tx,s);await checkDailyManager(tx,s,level);
  const candidate=await tx.execute<{projectId:string;projectTitle:string;claimId:string;visitId:string}>(sql`
   SELECT p.id AS "projectId",p.title AS "projectTitle",c.id AS "claimId",v.id AS "visitId" FROM module_workflow_items c
   JOIN module_workflow_items p ON p.id::text=c.data->>'projectId' AND p.tenant_id=c.tenant_id AND p.module_slug=c.module_slug AND p.item_type='industry_v1:project' AND p.deleted_at IS NULL
   JOIN LATERAL(SELECT x.id,x.status,x.data FROM module_workflow_items x WHERE x.tenant_id=c.tenant_id AND x.module_slug=c.module_slug
    AND x.item_type=${type} AND x.deleted_at IS NULL AND x.data->>'projectId'=p.id::text AND x.data->>'claimId'=c.id::text ORDER BY x.created_at DESC,x.id DESC LIMIT 1)v ON v.status='accepted'
   WHERE c.tenant_id=${tenantId} AND c.module_slug=${slug} AND c.item_type='industry_v1:warranty' AND c.deleted_at IS NULL AND c.status IN ('reported','scheduled')
    AND v.data->>'assigneeId'<>${actorId}
   ORDER BY c.data->>'due',c.id LIMIT 101`);
  const work=[];let unverified=0;
  for(const x of candidate.rows.slice(0,100)){try{work.push({...await dailyResolutionSource(tx,{...s,projectId:x.projectId,claimId:x.claimId},x.visitId),projectTitle:x.projectTitle});}
   catch(e){if(!(e instanceof WarrantyServiceError))throw e;unverified++;}}
  return {work,truncated:candidate.rows.length>100,unverified};
 });
}
// Actual manager work before callback resolution: exact latest submitted proof or handback.
export async function listDailyWarrantyReview(tenantId:string,actorId:string,manager:boolean){
 const s={tenantId,actorId,manager,projectId:'',claimId:''},level=await verifyDailyResolutionManager(s);
 return db.transaction(async tx=>{
  await lock(tx,s);await checkDailyManager(tx,s,level);
  const candidate=await tx.execute<{projectId:string;projectTitle:string;claimId:string;visitId:string}>(sql`
   SELECT p.id AS "projectId",p.title AS "projectTitle",c.id AS "claimId",v.id AS "visitId" FROM module_workflow_items c
   JOIN module_workflow_items p ON p.id::text=c.data->>'projectId' AND p.tenant_id=c.tenant_id AND p.module_slug=c.module_slug AND p.item_type='industry_v1:project' AND p.deleted_at IS NULL
   JOIN LATERAL(SELECT x.id,x.status,x.data FROM module_workflow_items x WHERE x.tenant_id=c.tenant_id AND x.module_slug=c.module_slug
    AND x.item_type=${type} AND x.deleted_at IS NULL AND x.data->>'projectId'=p.id::text AND x.data->>'claimId'=c.id::text ORDER BY x.created_at DESC,x.id DESC LIMIT 1)v ON v.status IN ('proof_submitted','handed_back')
   WHERE c.tenant_id=${tenantId} AND c.module_slug=${slug} AND c.item_type='industry_v1:warranty' AND c.deleted_at IS NULL AND c.status IN ('reported','scheduled')
    AND v.data->>'assigneeId'<>${actorId}
   ORDER BY c.data->>'due',c.id LIMIT 101`);
  const work=[];let unverified=0;
  for(const x of candidate.rows.slice(0,100)){
   try{
    const scope={...s,projectId:x.projectId,claimId:x.claimId},source=await claim(tx,scope),v=await visit(tx,scope,x.visitId);
    const proof=v.status==='proof_submitted',when=proof?v.data.proofSubmittedAt:v.data.handbackAt;
    const actor=proof?v.data.proofSubmittedBy:v.data.handbackBy;
    if(!['reported','scheduled'].includes(source.status)||(!proof&&v.status!=='handed_back')||v.data.assigneeId===actorId||actor!==v.data.assigneeId||!Number.isFinite(utcInstant(when))||
      (proof?(typeof v.data.proofReference!=='string'||!v.data.proofReference||typeof v.data.repairSummary!=='string'||!v.data.repairSummary):
      (typeof v.data.handbackDetail!=='string'||!v.data.handbackDetail))){unverified++;continue;}
    work.push({projectId:x.projectId,projectTitle:x.projectTitle,claimId:x.claimId,claimTitle:source.title,claimVersion:source.version,claimStatus:source.status,
      visitId:v.id,visitVersion:v.version,status:v.status,recordedAt:when,due:source.data.due});
   }catch(e){if(!(e instanceof WarrantyServiceError))throw e;unverified++;}
  }
  return {work,truncated:candidate.rows.length>100,unverified};
 });
}
async function dailyResolutionReview(tx:Tx,s:Scope,input:DailyResolution){
 if(input.items.length<2||input.items.length>20||new Set(input.items.map(r=>r.claimId)).size!==input.items.length||new Set(input.items.map(r=>r.requestId)).size!==input.items.length)
  throw blocked('Select two to twenty distinct open callbacks and original request identities.');
 const facts=[];
 for(const r of input.items){
  const q=await dailyResolutionSource(tx,{...s,projectId:r.projectId,claimId:r.claimId},r.visitId);
  if(q.claimVersion!==r.expectedClaimVersion||q.visitVersion!==r.expectedVisitVersion)throw blocked('An exact current callback or accepted visit changed.');
  facts.push(q);
 }
 return {facts,sha256:resolutionFingerprint(JSON.stringify({input,facts}))};
}
export async function reviewDailyWarrantyResolution(tenantId:string,actorId:string,manager:boolean,input:DailyResolution){
 const s={tenantId,actorId,manager,projectId:'',claimId:''},level=await verifyDailyResolutionManager(s);
 return db.transaction(async tx=>{await lock(tx,s);await checkDailyManager(tx,s,level);return dailyResolutionReview(tx,s,input);});
}
export async function applyDailyWarrantyResolution(tenantId:string,actorId:string,manager:boolean,input:DailyResolution,expectedSha256:string){
 const s={tenantId,actorId,manager,projectId:'',claimId:''},level=await verifyDailyResolutionManager(s);
 return db.transaction(async tx=>{
  await lock(tx,s);await checkDailyManager(tx,s,level);
  const inputSha256=resolutionFingerprint(JSON.stringify({input,expectedSha256}));
  const prior=await tx.select().from(items).where(and(rootScope(s),eq(items.itemType,dailyResolutionType),sql`${items.data}->>'requestId'=${input.requestId}`)).limit(2);
  if(prior.length){
   const r=prior[0],payload=r.data.payload;
   if(prior.length!==1||r.createdByUserId!==actorId||r.data.inputSha256!==inputSha256||typeof payload!=='string'||resolutionFingerprint(payload)!==r.data.sha256)throw blocked('The exact original callback resolution batch could not be verified.');
   const receipt=JSON.parse(payload);
   if(receipt.requestId!==input.requestId||receipt.expectedSha256!==expectedSha256||receipt.inputSha256!==inputSha256||!Array.isArray(receipt.items)||receipt.items.length!==input.items.length)throw blocked('The exact original callback resolution batch could not be verified.');
   return {receipt:{...receipt,id:r.id},replayed:true};
  }
  const current=await dailyResolutionReview(tx,s,input);
  if(current.sha256!==expectedSha256)throw blocked('The exact reviewed accepted service evidence changed.');
  const resolved=[];
  for(const r of input.items){
   const scope={...s,projectId:r.projectId,claimId:r.claimId};
   const result=await resolveWarrantyFromVisitLocked(tx,scope,r.visitId,{requestId:r.requestId,expectedClaimVersion:r.expectedClaimVersion,expectedVisitVersion:r.expectedVisitVersion});
   if(result.replayed||result.receipt.visitId!==r.visitId||result.receipt.claimVersion!==r.expectedClaimVersion+1)throw blocked('The exact native resolution receipt could not be verified.');
   resolved.push({projectId:r.projectId,claimId:r.claimId,requestId:r.requestId,...result.receipt});
  }
  const receipt={requestId:input.requestId,inputSha256,expectedSha256,items:resolved},payload=JSON.stringify(receipt);
  const [saved]=await tx.insert(items).values({tenantId,moduleSlug:slug,itemType:dailyResolutionType,title:'Daily independently accepted callback resolution',status:'recorded',createdByUserId:actorId,
   data:{requestId:input.requestId,inputSha256,payload,sha256:resolutionFingerprint(payload)}}).returning();
  if(!saved)throw blocked('Exact callback resolution batch receipt not confirmed.');
  return {receipt:{...receipt,id:saved.id},replayed:false};
 });
}

const holdType='construction_warranty_service_handback_hold_v1';
type HoldCommand={requestId:string;expectedVisitVersion:number;expectedClaimVersion:number;previousReviewId:string|null;reason:string}&
  ({action:'hold';reviewOn:string}|{action:'release'});
const holdScope=(s:Scope)=>and(rootScope(s),eq(items.itemType,holdType),sql`${items.data}->>'projectId'=${s.projectId}`,
  sql`${items.data}->>'claimId'=${s.claimId}`);
async function holds(tx:Tx,s:Scope){
  const rows=await tx.select().from(items).where(holdScope(s)).orderBy(sql`${items.createdAt} DESC`,sql`${items.id} DESC`).limit(51);
  if(rows.length>50)throw blocked('This claim exceeds the internal hold review limit.');
  return rows;
}
function holdView(r:Row){
  const {payload,sha256}=r.data;
  if(typeof payload!=='string'||typeof sha256!=='string'||createHash('sha256').update(payload).digest('hex')!==sha256)
    throw blocked('The internal hold review could not be verified.');
  const f=JSON.parse(payload);
  if(!f||f.projectId!==r.data.projectId||f.claimId!==r.data.claimId||f.visitId!==r.data.visitId||f.managerId!==r.createdByUserId||
    !['hold','release'].includes(f.action)||f.action==='hold'&&typeof f.reviewOn!=='string')
    throw blocked('The internal hold review could not be verified.');
  return {id:r.id,createdAt:r.createdAt.toISOString(),action:f.action as 'hold'|'release',reviewOn:f.reviewOn as string|null,reason:f.reason as string};
}
function currentHoldRow(rows:Row[],visit:Row){
  return rows.find(r=>r.data.visitId===visit.id&&r.data.visitVersion===visit.version);
}
function currentHold(rows:Row[],visit:Row){
  const current=currentHoldRow(rows,visit);
  return current?holdView(current):undefined;
}
export async function reviewWarrantyHandbackHold(s:Scope,visitId:string,c:HoldCommand){
  if(!s.manager)throw new WarrantyServiceError(403,'An independent manager reviews a handed-back visit.');
  return db.transaction(async tx=>{
    await lock(tx,s);
    const source=await claim(tx,s),v=await visit(tx,s,visitId);
    if(v.data.assigneeId===s.actorId)throw new WarrantyServiceError(403,'The assigned technician cannot review their own handback.');
    const records=await holds(tx,s),inputSha256=createHash('sha256').update(JSON.stringify(c)).digest('hex');
    const retry=records.find(r=>r.data.requestId===c.requestId);
    if(retry){
      if(retry.createdByUserId!==s.actorId||retry.data.inputSha256!==inputSha256||retry.data.visitId!==v.id)
        throw blocked('This handback review request already records different details.');
      return {review:holdView(retry),replayed:true};
    }
    const [latest]=await tx.select({id:items.id}).from(items).where(visitScope(s))
      .orderBy(sql`${items.createdAt} DESC`,sql`${items.id} DESC`).limit(1);
    const previous=currentHold(records,v);
    if(records.length>=50||source.version!==c.expectedClaimVersion||!['reported','scheduled'].includes(source.status)||
      v.version!==c.expectedVisitVersion||v.status!=='handed_back'||v.data.handbackBy!==v.data.assigneeId||
      latest?.id!==v.id||(previous?.id??null)!==c.previousReviewId)
      throw blocked('Review the exact current open callback, latest handed-back visit and prior manager review.');
    if(c.action==='hold'&&c.reviewOn<new Date().toISOString().slice(0,10))throw blocked('Choose an internal review date on or after today.');
    if(c.action==='hold'&&previous?.action==='hold'&&previous.reviewOn===c.reviewOn&&previous.reason===c.reason)
      throw blocked('This exact hold is already recorded.');
    if(c.action==='release'&&previous?.action!=='hold')throw blocked('No current manager hold can be released.');
    const prior=currentHoldRow(records,v);
    if(previous?.action==='hold'&&prior){
      const sameReviewer=prior.createdByUserId===s.actorId;
      if(c.action==='release'&&sameReviewer)throw new WarrantyServiceError(403,'A different current manager must release this hold.');
      if(c.action==='hold'&&!sameReviewer)throw new WarrantyServiceError(403,'Only the manager who placed this hold can revise its review date.');
    }
    const reviewOn=c.action==='hold'?c.reviewOn:null;
    const payload=JSON.stringify({projectId:s.projectId,claimId:s.claimId,claimVersion:source.version,visitId:v.id,visitVersion:v.version,
      managerId:s.actorId,action:c.action,reviewOn,reason:c.reason,previousId:previous?.id??null,previousSha256:prior?.data.sha256??null,
      coverageChanged:false,noticeSent:false});
    const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:holdType,title:'Internal warranty handback review',
      status:'recorded',createdByUserId:s.actorId,data:{projectId:s.projectId,claimId:s.claimId,visitId:v.id,visitVersion:v.version,
        requestId:c.requestId,inputSha256,payload,sha256:createHash('sha256').update(payload).digest('hex')}}).returning();
    await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:holdType,entityId:saved.id,
      action:'permit_warranty_handback_'+c.action,metadata:{projectId:s.projectId,claimId:s.claimId,visitId:v.id,version:v.version}});
    return {review:holdView(saved),replayed:false};
  });
}

// Actual independently recorded repair responses across current callbacks. No closure or coverage decision.
type DailyResponseSelection={projectId:string;claimId:string;visitId:string;expectedClaimVersion:number;expectedVisitVersion:number};
type DailyResponseInput={requestId:string;selected:DailyResponseSelection[];responses:({visitId:string;action:'accept';ackReference:string;ackDate:string}|{visitId:string;action:'decline';ackReference:string;ackDate:string;declineReason:string})[]};
const responseGroupType='construction_warranty_service_response_group_v1';
const responseGroupRows=(s:Scope,requestId:string)=>and(rootScope(s),eq(items.itemType,responseGroupType),sql`${items.data}->>'requestId'=${requestId}`);
async function dailyResponseFacts(tx:Tx,s:Scope,selected:DailyResponseSelection[]){
 if(selected.length<2||selected.length>12||new Set(selected.map(x=>x.claimId)).size!==selected.length||new Set(selected.map(x=>x.visitId)).size!==selected.length)throw blocked('Choose two to twelve different current callbacks and visits.');
 const facts=[];
 for(const x of selected){const scope={...s,projectId:x.projectId,claimId:x.claimId},source=await claim(tx,scope),v=await visit(tx,scope,x.visitId),[latest]=await tx.select({id:items.id}).from(items).where(visitScope(scope)).orderBy(sql`${items.createdAt} DESC`,sql`${items.id} DESC`).limit(1);
  const d=v.data;
  if(!['reported','scheduled'].includes(source.status)||source.version!==x.expectedClaimVersion||latest?.id!==v.id||v.status!=='proof_submitted'||v.version!==x.expectedVisitVersion||typeof d.assigneeId!=='string'||d.assigneeId===s.actorId||d.proofSubmittedBy!==d.assigneeId||d.arrivedBy!==d.assigneeId||!Number.isFinite(utcInstant(d.arrivedAt))||!Number.isFinite(utcInstant(d.proofSubmittedAt))||utcInstant(d.arrivedAt)>utcInstant(d.proofSubmittedAt)||typeof d.proofReference!=='string'||!d.proofReference||typeof d.repairSummary!=='string'||!d.repairSummary||d.acceptedBy!=null||d.acceptedAt!=null||d.ackReference!=null||d.ackDate!=null||d.declinedBy!=null)throw blocked('One current exact callback or technician repair proof changed. Review all selected work again.');
  facts.push({...x,claimTitle:source.title,proofReference:d.proofReference,repairSummary:d.repairSummary,proofSubmittedAt:String(d.proofSubmittedAt),arrivedAt:String(d.arrivedAt),assigneeId:d.assigneeId,startsAt:String(d.startsAt),endsAt:String(d.endsAt)});
 }
 return {facts,sha256:resolutionFingerprint(JSON.stringify(facts))};
}
export async function reviewDailyWarrantyResponses(tenantId:string,actorId:string,manager:boolean,selected:DailyResponseSelection[]){
 const s={tenantId,actorId,manager,projectId:'',claimId:''},level=await verifyDailyResolutionManager(s);return db.transaction(async tx=>{await lock(tx,s);await checkDailyManager(tx,s,level);return dailyResponseFacts(tx,s,selected);});
}
function responseGroupReceipt(row:Row,s:Scope,requestId:string,binding?:string){const payload=row.data.payload;if(row.createdByUserId!==s.actorId||row.data.requestId!==requestId||(binding&&row.data.binding!==binding)||typeof payload!=='string'||resolutionFingerprint(payload)!==row.data.sha256)throw missing();let r;try{r=JSON.parse(payload);}catch{throw missing();}if(r.requestId!==requestId||r.binding!==row.data.binding||!Array.isArray(r.results))throw missing();return {...r,id:row.id};}
export async function readDailyWarrantyResponses(tenantId:string,actorId:string,manager:boolean,requestId:string){const s={tenantId,actorId,manager,projectId:'',claimId:''},level=await verifyDailyResolutionManager(s);return db.transaction(async tx=>{await lock(tx,s);await checkDailyManager(tx,s,level);const rows=await tx.select().from(items).where(responseGroupRows(s,requestId)).limit(2);if(rows.length!==1)throw missing();return {receipt:responseGroupReceipt(rows[0],s,requestId)};});}
export async function applyDailyWarrantyResponses(tenantId:string,actorId:string,manager:boolean,input:DailyResponseInput,expectedSha256:string){
 const s={tenantId,actorId,manager,projectId:'',claimId:''},level=await verifyDailyResolutionManager(s);return db.transaction(async tx=>{
  await lock(tx,s);await checkDailyManager(tx,s,level);const binding=resolutionFingerprint(JSON.stringify({input,expectedSha256})),prior=await tx.select().from(items).where(responseGroupRows(s,input.requestId)).limit(2);
  if(prior.length){if(prior.length!==1)throw missing();return {receipt:responseGroupReceipt(prior[0],s,input.requestId,binding),replayed:true};}
  if(input.responses.length!==input.selected.length||input.responses.some((r,i)=>r.visitId!==input.selected[i].visitId))throw blocked('Each actual independently reviewed repair must have its own recorded response.');
  const review=await dailyResponseFacts(tx,s,input.selected);if(review.sha256!==expectedSha256)throw blocked('Exact actual technician evidence changed. No responses recorded.');
  const results=[];for(const [i,f] of review.facts.entries()){
   const response=input.responses[i],scope={...s,projectId:f.projectId,claimId:f.claimId};
   const updated=await updateWarrantyServiceLocked(tx,scope,f.visitId,response.action==='accept'?{action:'accept',expectedVersion:f.expectedVisitVersion,ackReference:response.ackReference,ackDate:response.ackDate}:{action:'decline',expectedVersion:f.expectedVisitVersion,expectedClaimVersion:f.expectedClaimVersion,ackReference:response.ackReference,ackDate:response.ackDate,declineReason:response.declineReason});
   const d=updated.data;if(updated.id!==f.visitId||updated.version!==f.expectedVisitVersion+1||updated.status!==(response.action==='accept'?'accepted':'declined')||d.proofReference!==f.proofReference||d.repairSummary!==f.repairSummary||d.proofSubmittedAt!==f.proofSubmittedAt||(response.action==='accept'?(d.acceptedBy!==actorId||d.ackReference!==response.ackReference||d.ackDate!==response.ackDate):(d.declinedBy!==actorId||d.declineReference!==response.ackReference||d.declineDate!==response.ackDate||d.declineReason!==response.declineReason)))throw blocked('Exact native response receipt could not be verified.');
   results.push({projectId:f.projectId,claimId:f.claimId,visitId:f.visitId,previousVersion:f.expectedVisitVersion,version:updated.version,status:updated.status,claimVersion:f.expectedClaimVersion,proofReference:f.proofReference,proofSubmittedAt:f.proofSubmittedAt,response});
  }
  const receipt={requestId:input.requestId,binding,expectedSha256,results,coverageDecided:false,callbacksResolved:false},payload=JSON.stringify(receipt);
  const [row]=await tx.insert(items).values({tenantId, moduleSlug:slug,itemType:responseGroupType,title:'Independent actual warranty repair responses',status:'recorded',createdByUserId:actorId,data:{requestId:input.requestId,binding,payload,sha256:resolutionFingerprint(payload)}}).returning();return {receipt:{...receipt,id:row.id},replayed:false};
 });
}

// An internal manager may return inadequate repair documentation without
// fabricating a homeowner decline or creating a duplicate service visit.
const proofReturnType='construction_warranty_repair_proof_return_v1';
const returnId=z.string().uuid(),returnVersion=z.number().int().positive();
export const warrantyProofReturnCommand=z.object({requestId:returnId,expectedVisitVersion:returnVersion,expectedClaimVersion:returnVersion,expectedProofReference:z.string().trim().min(2).max(240),expectedRepairSummary:z.string().trim().min(1).max(750),expectedProofSubmittedAt:z.string().refine(v=>Number.isFinite(utcInstant(v))),reason:z.string().trim().min(6).max(400),confirmedInternalReturn:z.literal(true)}).strict();
type ProofReturnCommand=z.infer<typeof warrantyProofReturnCommand>;
const proofReturnRows=(s:Scope,id:string)=>and(rootScope(s),eq(items.itemType,proofReturnType),sql`${items.data}->>'projectId'=${s.projectId} AND ${items.data}->>'claimId'=${s.claimId} AND ${items.data}->>'visitId'=${id}`);
const normalizeProofReference=(v:string)=>v.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');
async function exactWarrantyProofActor(tx:Tx,s:Scope,actorId:string,manager:boolean){
 const [m]=await tx.select({role:tenantUsers.role}).from(tenantUsers).innerJoin(users,eq(tenantUsers.userId,users.id)).where(and(eq(tenantUsers.tenantId,s.tenantId),eq(tenantUsers.userId,actorId),eq(users.status,'active'),isNull(users.deletedAt),eq(users.platformRole,'user'))).limit(1).for('share');
 if(!m||m.role==='viewer')throw missing();await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a JOIN modules m ON m.id=a.module_id WHERE a.tenant_id=${s.tenantId} AND a.user_id=${actorId} AND m.slug=${slug} FOR SHARE OF a`);
 const a=await resolveTenantModuleAccess(actorId,s.tenantId,slug,{requireTenantGrants:true});if(!a.hasAccess||a.viaPlatformRole||!['user','manager'].includes(a.accessLevel)||manager&&a.accessLevel!=='manager'&&!['owner','admin'].includes(m.role))throw missing();
}
const proofReturnPayload=z.object({projectId:returnId,claimId:returnId,visitId:returnId,actorId:returnId,workerId:returnId,requestId:returnId,claimVersion:returnVersion,previousVersion:returnVersion,returnedVersion:returnVersion,arrivalAt:z.string().refine(v=>Number.isFinite(utcInstant(v))),proofSubmittedAt:z.string().refine(v=>Number.isFinite(utcInstant(v))),proofReference:z.string().min(2).max(240),repairSummary:z.string().min(1).max(750),reason:z.string().min(6).max(400),previousReturnId:returnId.nullable(),recordedAt:z.string().refine(v=>Number.isFinite(utcInstant(v))),status:z.literal('arrived')}).strict();
function proofReturnReceipt(row:Row,s:Scope,id:string){const raw=row.data.payload;if(typeof raw!=='string'||resolutionFingerprint(raw)!==row.data.sha256||row.status!=='recorded'||row.version!==1)throw blocked('The repair return history could not be verified.');let payload;try{payload=JSON.parse(raw);}catch{throw blocked('The repair return history could not be verified.');}
 const p=proofReturnPayload.safeParse(payload);if(!p.success||p.data.projectId!==s.projectId||p.data.claimId!==s.claimId||p.data.visitId!==id||p.data.actorId!==row.createdByUserId||p.data.actorId===p.data.workerId||p.data.requestId!==row.data.requestId||p.data.returnedVersion!==p.data.previousVersion+1||p.data.proofSubmittedAt<p.data.arrivalAt||p.data.recordedAt<p.data.proofSubmittedAt)throw blocked('The repair return history could not be verified.');return {id:row.id,...p.data};}
async function proofReturnHistory(tx:Tx,s:Scope,row:Row){const rows=await tx.select().from(items).where(proofReturnRows(s,row.id)).limit(11);if(rows.length>10)throw blocked('This visit exceeds its repair return history limit.');const ordered=rows.map(r=>proofReturnReceipt(r,s,row.id)).sort((a,b)=>a.returnedVersion-b.returnedVersion);
 if(new Set(ordered.map(r=>r.requestId)).size!==ordered.length||new Set(ordered.map(r=>normalizeProofReference(r.proofReference))).size!==ordered.length||ordered.some((r,i)=>r.workerId!==row.data.assigneeId||r.arrivalAt!==row.data.arrivedAt||r.returnedVersion>row.version||r.previousReturnId!==(i?ordered[i-1].id:null)||i>0&&r.previousVersion<=ordered[i-1].returnedVersion)||(row.data.proofReturnId??null)!==(ordered.at(-1)?.id??null))throw blocked('The repair return history could not be verified.');
 return ordered;
}
export async function readWarrantyProofReturn(s:Scope,id:string,requestId:string){return db.transaction(async tx=>{
 await lock(tx,s);if(!s.manager)throw missing();await exactWarrantyProofActor(tx,s,s.actorId,true);await claim(tx,s);const row=await visit(tx,s,id),history=await proofReturnHistory(tx,s,row),receipt=history.find(e=>e.requestId===requestId&&e.actorId===s.actorId);if(!receipt)throw missing();return {receipt};
});}
export async function returnWarrantyProof(s:Scope,id:string,c:ProofReturnCommand){return db.transaction(async tx=>{
 await lock(tx,s);if(!s.manager)throw missing();await exactWarrantyProofActor(tx,s,s.actorId,true);
 const source=await claim(tx,s),row=await visit(tx,s,id),workerId=String(row.data.assigneeId);if(workerId===s.actorId)throw new WarrantyServiceError(403,'An independent manager returns the exact repair proof.');
 const commandSha256=resolutionFingerprint(JSON.stringify(c)),history=await proofReturnHistory(tx,s,row),prior=history.find(e=>e.requestId===c.requestId);
 if(prior){const [stored]=await tx.select().from(items).where(and(proofReturnRows(s,id),eq(items.id,prior.id))).limit(1);if(!stored||prior.actorId!==s.actorId||stored.data.commandSha256!==commandSha256)throw blocked('This proof return request is already used.');return {receipt:prior,replayed:true};}
 await exactWarrantyProofActor(tx,s,workerId,false);
 const [latest]=await tx.select({id:items.id}).from(items).where(visitScope(s)).orderBy(sql`${items.createdAt} DESC`,sql`${items.id} DESC`).limit(1);
 if(latest?.id!==row.id||source.version!==c.expectedClaimVersion||!['reported','scheduled'].includes(source.status)||row.status!=='proof_submitted'||row.version!==c.expectedVisitVersion||row.data.proofSubmittedBy!==workerId||row.data.arrivedBy!==workerId||typeof row.data.arrivedAt!=='string'||!Number.isFinite(utcInstant(row.data.arrivedAt))||row.data.proofReference!==c.expectedProofReference||row.data.repairSummary!==c.expectedRepairSummary||row.data.proofSubmittedAt!==c.expectedProofSubmittedAt||history.length>=10||['acceptedBy','acceptedAt','ackReference','ackDate','declinedBy','declinedAt','successorId'].some(k=>row.data[k]!=null))throw blocked('The exact open callback or technician repair proof changed. Review the current proof.');
 const now=new Date(),payload={projectId:s.projectId,claimId:s.claimId,visitId:id,actorId:s.actorId,workerId,requestId:c.requestId,claimVersion:source.version,previousVersion:row.version,returnedVersion:row.version+1,arrivalAt:row.data.arrivedAt,proofSubmittedAt:c.expectedProofSubmittedAt,proofReference:c.expectedProofReference,repairSummary:c.expectedRepairSummary,reason:c.reason,previousReturnId:history.at(-1)?.id??null,recordedAt:now.toISOString(),status:'arrived' as const};
 const raw=JSON.stringify(payload),[receipt]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:proofReturnType,title:'Internal repair documentation returned for correction',status:'recorded',createdByUserId:s.actorId,data:{projectId:s.projectId,claimId:s.claimId,visitId:id,requestId:c.requestId,commandSha256,payload:raw,sha256:resolutionFingerprint(raw)}}).returning();
 const [saved]=await tx.update(items).set({status:'arrived',version:row.version+1,updatedAt:now,data:{...row.data,repairSummary:null,proofReference:null,proofSubmittedBy:null,proofSubmittedAt:null,proofReturnId:receipt.id,proofReturnReason:c.reason,proofReturnedAt:now.toISOString()}}).where(and(visitScope(s),eq(items.id,id),eq(items.status,'proof_submitted'),eq(items.version,row.version))).returning();
 if(!saved)throw blocked('This exact submitted proof changed.');await audit(tx,s,saved,'repair_proof_returned');return {receipt:proofReturnReceipt(receipt,s,id),replayed:false};
});}

// Internal preparation after a real parts-required handback. No procurement,
// inventory/cost posting, coverage decision, external notice, or auto dispatch.
const partsType='construction_warranty_service_parts_preparation_v1';
const partsBase=z.object({requestId:returnId,expectedVisitVersion:returnVersion,expectedClaimVersion:returnVersion,previousId:returnId.nullable()});
const partLine=z.object({label:z.string().trim().min(2).max(100),expected:z.number().int().min(1).max(1000)}).strict();
const partDay=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v=>Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v);
export const warrantyPartsCommand=z.discriminatedUnion('action',[
 partsBase.extend({action:z.literal('plan'),lines:z.array(partLine).min(1).max(8),note:z.string().trim().min(6).max(400),confirmedActualNeed:z.literal(true)}).strict(),
 partsBase.extend({action:z.literal('receive'),receivedOn:partDay,reference:z.string().trim().min(3).max(160),lines:z.array(z.object({index:z.number().int().min(0).max(7),count:z.number().int().min(1).max(1000)}).strict()).min(1).max(8),confirmedActualParts:z.literal(true)}).strict(),
 partsBase.extend({action:z.literal('revise_count'),index:z.number().int().min(0).max(7),expected:z.number().int().min(0).max(1000),note:z.string().trim().min(6).max(400)}).strict(),
 partsBase.extend({action:z.literal('review'),note:z.string().trim().min(6).max(400),confirmedActualReadiness:z.literal(true)}).strict()
]);
type PartsCommand=z.infer<typeof warrantyPartsCommand>;
type PartsFact={projectId:string;claimId:string;visitId:string;workerId:string;actorId:string;handbackAt:string;command:PartsCommand};
const partRows=(s:Scope,id:string)=>and(rootScope(s),eq(items.itemType,partsType),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'claimId'=${s.claimId}`,sql`${items.data}->>'visitId'=${id}`);
const partNorm=(s:string)=>s.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');
function partsState(chain:{id:string;at:string;fact:PartsFact}[]){
 let plan=false,ready=false;const authors=new Set<string>(),refs=new Set<string>();let lines:{label:string;expected:number;received:number}[]=[];
 for(const e of chain){const f=e.fact,c=f.command;if(ready)throw blocked('Parts preparation history is inconsistent.');
  if(c.action==='plan'){if(plan||new Set(c.lines.map(l=>partNorm(l.label))).size!==c.lines.length)throw blocked('Select distinct actual required parts.');plan=true;lines=c.lines.map(l=>({...l,received:0}));authors.add(f.actorId);}
  else if(!plan)throw blocked('An actual parts plan is required.');
  else if(c.action==='receive'){const key=partNorm(c.reference);if(refs.has(key)||c.receivedOn<f.handbackAt.slice(0,10)||c.receivedOn>e.at.slice(0,10)||new Set(c.lines.map(l=>l.index)).size!==c.lines.length)throw blocked('Use a distinct actual receiving reference and date after handback.');
   for(const l of c.lines){const line=lines[l.index];if(!line||l.count>line.expected-line.received)throw blocked('Actual received count exceeds the outstanding planned amount.');line.received+=l.count;}refs.add(key);authors.add(f.actorId);}
  else if(c.action==='revise_count'){const line=lines[c.index];if(!line||c.expected<line.received||c.expected===line.expected)throw blocked('A corrected requirement count cannot erase actual received parts or be unchanged.');line.expected=c.expected;authors.add(f.actorId);}
  else if(c.action==='review'){if(authors.has(f.actorId)||!lines.every(l=>l.received===l.expected))throw blocked('A different manager must review actual complete parts preparation or documented corrected quantities.');ready=true;}
 }
 return {plan,ready,lines,authors,complete:plan&&lines.every(l=>l.received===l.expected)};
}
async function partsHistory(tx:Tx,s:Scope,v:Row){
 const rows=await tx.select().from(items).where(partRows(s,v.id)).limit(61);if(rows.length>60)throw blocked('Parts preparation history limit reached.');
 const all=rows.map(r=>{const p=r.data.payload;if(typeof p!=='string'||resolutionFingerprint(p)!==r.data.sha256||r.version!==1)throw blocked('Stored parts preparation invalid.');let f:PartsFact;try{f=JSON.parse(p);}catch{throw blocked('Stored parts preparation invalid.');}
  const c=warrantyPartsCommand.safeParse(f?.command);if(!c.success||f.projectId!==s.projectId||f.claimId!==s.claimId||f.visitId!==v.id||f.workerId!==v.data.assigneeId||f.handbackAt!==v.data.handbackAt||f.actorId!==r.createdByUserId||f.actorId===f.workerId||c.data.requestId!==r.data.requestId||c.data.action!==r.status||c.data.expectedVisitVersion!==(v.status==='reopened'&&v.data.successorId?v.version-1:v.version))throw blocked('Stored parts preparation invalid.');return{id:r.id,at:r.createdAt.toISOString(),fact:{...f,command:c.data}};});
 const chain:typeof all=[];while(chain.length<all.length){const next=all.filter(e=>e.fact.command.previousId===(chain.at(-1)?.id??null));if(next.length!==1||chain.includes(next[0]))throw blocked('Stored parts preparation sequence invalid.');chain.push(next[0]);}
 if(new Set(chain.map(e=>e.fact.command.requestId)).size!==chain.length)throw blocked('Stored parts preparation request repeated.');return {chain,state:partsState(chain)};
}
async function partsContext(tx:Tx,s:Scope,id:string){
 if(!s.manager)throw missing();await exactWarrantyProofActor(tx,s,s.actorId,true);
 const source=await claim(tx,s),v=await visit(tx,s,id);if(v.data.assigneeId===s.actorId||!(v.status==='handed_back'||v.status==='reopened'&&v.data.successorId)||v.data.handbackReasonCode!=='parts_required'||v.data.handbackBy!==v.data.assigneeId||!Number.isFinite(utcInstant(v.data.handbackAt)))throw missing();
 const [latest]=await tx.select({id:items.id}).from(items).where(visitScope(s)).orderBy(sql`${items.createdAt} DESC`,sql`${items.id} DESC`).limit(1);
 const b=await partsHistory(tx,s,v),available=v.status==='handed_back'&&latest?.id===id&&['reported','scheduled'].includes(source.status)&&b.chain.length<60&&!b.state.ready;
 return {...b,source,v,canPlan:available&&!b.state.plan,canReceive:available&&b.state.plan&&!b.state.complete,canRevise:available&&b.state.plan,canReview:available&&b.state.complete&&!b.state.authors.has(s.actorId)};
}
function partsView(s:Scope,id:string,b:Awaited<ReturnType<typeof partsContext>>){return {projectId:s.projectId,claimId:s.claimId,visitId:id,claimVersion:b.source.version,visitVersion:b.v.version,handbackAt:b.v.data.handbackAt,handbackDetail:b.v.data.handbackDetail,lines:b.state.lines,ready:b.state.ready,canPlan:b.canPlan,canReceive:b.canReceive,canRevise:b.canRevise,canReview:b.canReview,history:b.chain.map(e=>({id:e.id,at:e.at,own:e.fact.actorId===s.actorId,command:{...e.fact.command,requestId:e.fact.actorId===s.actorId?e.fact.command.requestId:null}}))};}
export function readWarrantyParts(s:Scope,id:string){return db.transaction(async tx=>{await lock(tx,s);return partsView(s,id,await partsContext(tx,s,id));});}
export function writeWarrantyParts(s:Scope,id:string,c:PartsCommand){return db.transaction(async tx=>{await lock(tx,s);const b=await partsContext(tx,s,id),prior=b.chain.find(e=>e.fact.command.requestId===c.requestId);
 if(prior){if(prior.fact.actorId!==s.actorId||resolutionFingerprint(JSON.stringify(prior.fact.command))!==resolutionFingerprint(JSON.stringify(c)))throw blocked('Original preparation request differs.');return partsView(s,id,b);}
 if(c.expectedClaimVersion!==b.source.version||c.expectedVisitVersion!==b.v.version||c.previousId!==(b.chain.at(-1)?.id??null)||!(c.action==='plan'?b.canPlan:c.action==='receive'?b.canReceive:c.action==='revise_count'?b.canRevise:b.canReview))throw blocked('The current native parts preparation changed. Reload before continuing.');
 const fact:PartsFact={projectId:s.projectId,claimId:s.claimId,visitId:id,workerId:String(b.v.data.assigneeId),actorId:s.actorId,handbackAt:String(b.v.data.handbackAt),command:c};partsState([...b.chain,{id:'preview',at:new Date().toISOString(),fact}]);
 const p=JSON.stringify(fact),[saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:partsType,title:'Actual internal warranty parts preparation',status:c.action,createdByUserId:s.actorId,data:{projectId:s.projectId,claimId:s.claimId,visitId:id,requestId:c.requestId,payload:p,sha256:resolutionFingerprint(p)}}).returning({id:items.id});
 await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:partsType,entityId:saved.id,action:'permit_warranty_parts_'+c.action,metadata:{projectId:s.projectId,claimId:s.claimId,visitId:id}});
 return partsView(s,id,await partsContext(tx,s,id));
});}

export async function readTriageDispatchBasis(s:Scope){if(!s.manager)throw missing();return db.transaction(async tx=>{await lock(tx,s);await exactWarrantyProofActor(tx,s,s.actorId,true);const source=await claim(tx,s);
 const [existing]=await tx.select({id:items.id}).from(items).where(visitScope(s)).limit(1);if(existing||source.status!=='reported')throw blocked('The callback already has service work or no longer awaits a first visit.');
 let triage;try{triage=await completedTriageForDispatch(tx,s,source.version);}catch(e){if(e instanceof TriageRefusal)throw blocked(e.message);throw e;}
 if(!triage)throw blocked('Complete current triage with review of site conditions or possible dispatch before assigning this linked visit.');
 await exactWarrantyProofActor(tx,s,triage.reviewerId,true);const {reviewerId:_,...safe}=triage;return {projectId:s.projectId,claimId:s.claimId,claimVersion:source.version,claimStatus:source.status,triage:safe,coverageDetermined:false,dispatchRecorded:false};});}
export function readTriageDispatchReceipt(s:Scope,requestId:string){if(!s.manager)throw missing();return db.transaction(async tx=>{await lock(tx,s);await exactWarrantyProofActor(tx,s,s.actorId,true);const source=await claim(tx,s);
 const r=await tx.select().from(items).where(and(visitScope(s),sql`${items.data}->>'requestId'=${requestId}`,eq(items.createdByUserId,s.actorId))).limit(2);if(r.length!==1)throw missing();const v=r[0],d=v.data;
 if(typeof d.triageCompletionId!=='string'||typeof d.triageSha256!=='string'||!/^[a-f0-9]{64}$/.test(d.triageSha256)||typeof d.triageClaimVersionBefore!=='number'||typeof d.triageClaimVersionAfter!=='number'||d.triageClaimVersionAfter!==d.triageClaimVersionBefore+1||source.version<d.triageClaimVersionAfter||d.dispatchBy!==s.actorId||d.requestId!==requestId)throw blocked('The exact original linked dispatch receipt is unavailable.');
 return {requestId,projectId:s.projectId,claimId:s.claimId,visitId:v.id,triageId:d.triageCompletionId,triageSha256:d.triageSha256,claimVersionBefore:d.triageClaimVersionBefore,claimVersionAfter:d.triageClaimVersionAfter,assigneeId:d.assigneeId,startsAt:d.startsAt,endsAt:d.endsAt,workNote:d.workNote,coverageDetermined:false,providerContacted:false};});}
