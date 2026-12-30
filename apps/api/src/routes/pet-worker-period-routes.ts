import {createHash,randomUUID} from 'node:crypto';
import type {FastifyInstance,FastifyRequest,FastifyReply,preHandlerHookHandler} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import {boundedPetTimeDates,readPetObservedTimeEvidence} from '../lib/industry/pet-observed-time-export.js';
import type {TenantContext} from '../lib/tenant-auth.js';

const slug='pet-service-manager',prefix='industry_v1:',claimKind=prefix+'private_visit_mileage_claim',decisionKind=prefix+'private_visit_mileage_decision',periodKind=prefix+'private_worker_period_review',challengeKind=prefix+'private_approved_mileage_challenge',resolutionKind=prefix+'private_approved_mileage_resolution';
const id=z.string().uuid(),version=z.number().int().min(1).max(2147483646),digest=z.string().regex(/^[a-f0-9]{64}$/),stamp=z.string().refine(s=>Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s);
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s);
const visitPin=z.object({visitId:id,visitVersion:version}).strict(),visitQuery=visitPin.extend({visitVersion:z.coerce.number().int().min(1).max(2147483646)}).strict();
const mileageShape={mode:z.enum(['no_travel','odometer']),meterRef:z.string().regex(/^[a-z0-9][a-z0-9-]{1,23}$/).nullable(),startTenths:z.number().int().min(0).max(9999999).nullable(),endTenths:z.number().int().min(0).max(9999999).nullable()};
const claimInput=visitPin.extend({action:z.literal('claim'),sourceDigest:digest,...mileageShape,confirmed:z.literal(true)}).strict();
const decisionInput=visitPin.extend({action:z.literal('decide'),claimId:id,claimDigest:digest,outcome:z.enum(['approved','declined']),confirmed:z.literal(true)}).strict();
const ownMileageSelection=visitPin.extend({sourceDigest:digest,...mileageShape}).strict();
const ownMileageBatch=z.object({date,commandId:id,selection:z.array(ownMileageSelection).min(2).max(12),confirmed:z.literal(true)}).strict().refine(p=>new Set(p.selection.map(x=>x.visitId)).size===p.selection.length);
const ownMileageReceiptEntry=ownMileageSelection.extend({claimId:id,claimDigest:digest,milesTenths:z.number().int().min(0).max(5000)}).strict();
const ownMileageReceipt=z.object({date,commandId:id,entriesJson:z.string().max(6000),recordedAt:stamp}).strict(),ownMileageKind=prefix+'private_worker_day_mileage_claims';
const correctionReason=z.enum(['odometer_entry_error','wrong_internal_meter','travel_method_correction']);
const correctInput=visitPin.extend({action:z.literal('correct'),sourceDigest:digest,claimId:id,claimDigest:digest,reason:correctionReason,...mileageShape,confirmed:z.literal(true)}).strict();
const challengeReason=z.enum(['odometer_entry_error','wrong_internal_meter','travel_method_correction','duplicate_trip']);
const challengePin=visitPin.extend({claimId:id,claimDigest:digest,approvalId:id}).strict();
const flagInput=challengePin.extend({action:z.literal('challenge'),reason:challengeReason,confirmed:z.literal(true)}).strict();
const resolveInput=challengePin.extend({action:z.literal('resolve_challenge'),challengeId:id,outcome:z.enum(['retain','exclude']),confirmed:z.literal(true)}).strict();
const challengeStored=challengePin.extend({reason:challengeReason,recordedAt:stamp}).strict();
const resolutionStored=challengePin.extend({challengeId:id,outcome:z.enum(['retain','exclude']),recordedAt:stamp}).strict();
const input=z.discriminatedUnion('action',[claimInput,decisionInput,correctInput,flagInput,resolveInput]);
const claimStored=visitPin.extend({sourceDigest:digest,claimDigest:digest,workerId:id,membershipId:id,qualificationId:id,qualificationVersion:version,revision:z.number().int().min(1).max(3),
 ...mileageShape,milesTenths:z.number().int().min(0).max(5000),recordedAt:stamp}).strict();
const decisionStored=visitPin.extend({claimId:id,claimDigest:digest,recordedAt:stamp,reason:correctionReason.optional(),replacementClaimId:id.optional()}).strict();
const periodPin=z.object({workerId:id,from:date,through:date}).strict(),periodCommand=periodPin.extend({commandId:id,reviewDigest:digest,confirmed:z.literal(true)}).strict();
const selectedMileage=visitPin.extend({claimId:id,claimDigest:digest}).strict();
const mileageBatch=periodPin.extend({reviewDigest:digest,selected:z.array(selectedMileage).min(1).max(12),confirmed:z.literal(true)}).strict();
type PendingReview={id:string;digest:string;mode:'odometer'|'no_travel';meterRef:string|null;startTenths:number|null;endTenths:number|null;milesTenths:number;canApprove:boolean};
const exportRow=z.object({visitId:id,visitVersion:version,date,observedMilliseconds:z.number().int().min(0).max(86400000),
 mileageTenths:z.number().int().min(0).max(5000),mileageClaimId:id,approvalId:id}).strict();
const periodStored=periodPin.extend({commandId:id,reviewDigest:digest,recordedAt:stamp,rowsJson:z.string().min(2).max(80000),rowsDigest:digest,totalMilliseconds:z.number().int().min(0).max(8640000000),totalMileageTenths:z.number().int().min(0).max(500000)}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Item=typeof items.$inferSelect;type Actor={tenantId:string;userId:string;manager:boolean};type Pin=z.infer<typeof visitPin>;
type Claim=z.infer<typeof claimStored>;
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,k),isNull(items.deletedAt));
const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const missing=()=>new Refusal(404,'Exact visit mileage or worker period authorization unavailable.');
const changed=(s='Current mileage, visit time or worker review evidence changed. Reopen the exact current records.')=>new Refusal(409,s);
async function now(tx:Tx){const r=await tx.execute<{at:string}>(sql`select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at`);return stamp.parse(r.rows[0]?.at);}
function units(p:{mode:'odometer'|'no_travel';meterRef:string|null;startTenths:number|null;endTenths:number|null}){
 if(p.mode==='no_travel'){if(p.meterRef!==null||p.startTenths!==null||p.endTenths!==null)throw changed('No-travel attestation cannot contain odometer readings.');return 0;}
 if(p.meterRef===null||p.startTenths===null||p.endTenths===null||p.endTenths<=p.startTenths||p.endTenths-p.startTenths>5000)throw changed('Enter actual increasing odometer readings, in tenths of a mile, up to 500 miles per visit.');
 return p.endTenths-p.startTenths;
}
async function source(tx:Tx,t:string,p:Pin){
 const [visit]=await tx.select().from(items).where(and(scope(t,prefix+'service_booking'),eq(items.id,p.visitId),eq(items.version,p.visitVersion),eq(items.status,'completed'))).limit(1).for('share');
 if(!visit||!id.safeParse(visit.data.actualCompletionWorkerId).success||visit.data.actualArrivalWorkerId!==visit.data.actualCompletionWorkerId||
  !id.safeParse(visit.data.workerQualificationId).success||!stamp.safeParse(visit.data.actualArrivedAt).success||!stamp.safeParse(visit.data.actualCompletedAt).success||
  String(visit.data.actualCompletedAt)<String(visit.data.actualArrivedAt)||Date.parse(String(visit.data.actualCompletedAt))-Date.parse(String(visit.data.actualArrivedAt))>86400000||!date.safeParse(visit.data.date).success)throw missing();
 const worker=String(visit.data.actualCompletionWorkerId);
 const [q]=await tx.select().from(items).where(and(scope(t,prefix+'worker_qualification'),eq(items.id,String(visit.data.workerQualificationId)))).limit(1).for('share');
 if(!q||q.data.workerId!==worker)throw missing();
 const sourceDigest=hash(['pet-business-mileage-v1',t,visit.id,visit.version,visit.data.date,worker,q.id,visit.data.actualArrivedAt,visit.data.actualCompletedAt]);
 return {visit,worker,q,sourceDigest};
}
async function activeWorker(tx:Tx,t:string,s:Awaited<ReturnType<typeof source>>){
 const q=s.q,day=String(s.visit.data.date),today=(await now(tx)).slice(0,10);
 if(q.status!=='qualified'||!date.safeParse(q.data.effectiveFrom).success||!date.safeParse(q.data.validThrough).success||String(q.data.effectiveFrom)>day||String(q.data.validThrough)<day||String(q.data.effectiveFrom)>today||String(q.data.validThrough)<today)return null;
 const m=await tx.execute<{id:string}>(sql`select m.id from tenant_users m join users u on u.id=m.user_id where m.tenant_id=${t} and m.user_id=${s.worker} and m.role in ('owner','admin','member') and u.status='active' and u.deleted_at is null and u.platform_role='user' for share of m,u`);
 await tx.execute(sql`select a.id from tenant_user_module_access a join modules mod on mod.id=a.module_id where a.tenant_id=${t} and a.user_id=${s.worker} and mod.slug=${slug} for share of a`);
 const access=await resolveTenantModuleAccess(s.worker,t,slug);
 return m.rows.length===1&&access.hasAccess&&!access.viaPlatformRole&&['user','manager'].includes(access.accessLevel)?{membershipId:m.rows[0].id,qualificationId:q.id,qualificationVersion:q.version}:null;
}
const claimHash=(p:Omit<Claim,'claimDigest'|'recordedAt'>)=>hash(['pet-mileage-claim-v1',p.visitId,p.visitVersion,p.sourceDigest,p.workerId,p.membershipId,p.qualificationId,p.qualificationVersion,p.revision,p.mode,p.meterRef,p.startTenths,p.endTenths,p.milesTenths]);
function checkedClaim(row:Item){
 const p=claimStored.safeParse(row.data);if(!p.success||row.deletedAt||row.status!=='recorded'||row.version!==1||row.createdByUserId!==p.data.workerId||units(p.data)!==p.data.milesTenths||claimHash(p.data)!==p.data.claimDigest)throw changed();
 return {row,data:p.data};
}
function checkedDecision(row:Item,c:ReturnType<typeof checkedClaim>){
 const d=decisionStored.safeParse(row.data);if(!d.success||row.deletedAt||row.version!==1||!['approved','declined','withdrawn'].includes(row.status)||!id.safeParse(row.createdByUserId).success||
  (row.status==='withdrawn'?(row.createdByUserId!==c.data.workerId||!d.data.reason||!d.data.replacementClaimId):(row.createdByUserId===c.data.workerId||d.data.reason!==undefined||d.data.replacementClaimId!==undefined))||
  d.data.claimId!==c.row.id||d.data.claimDigest!==c.data.claimDigest||d.data.visitId!==c.data.visitId||d.data.visitVersion!==c.data.visitVersion||d.data.recordedAt<c.data.recordedAt)throw changed();
 return {row,data:d.data};
}
async function history(tx:Tx,t:string,s:Awaited<ReturnType<typeof source>>){
 const rows=await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),inArray(items.itemType,[claimKind,decisionKind]),sql`${items.data}->>'visitId'=${s.visit.id}`)).limit(7).for('share');
 const claims=rows.filter(r=>r.itemType===claimKind).map(checkedClaim).sort((a,b)=>a.data.revision-b.data.revision),decisions=rows.filter(r=>r.itemType===decisionKind);
 if(claims.length>3||decisions.length>3||claims.some((c,i)=>c.data.revision!==i+1||c.data.visitVersion!==s.visit.version||c.data.sourceDigest!==s.sourceDigest||c.data.workerId!==s.worker||c.data.qualificationId!==s.q.id||
  c.data.recordedAt<String(s.visit.data.actualCompletedAt))||decisions.some(d=>!claims.some(c=>d.data.claimId===c.row.id)))throw changed();
 let current:null|ReturnType<typeof checkedClaim>=null,decision:null|ReturnType<typeof checkedDecision>=null;
 for(const [i,c] of claims.entries()){
  const ds=decisions.filter(d=>d.data.claimId===c.row.id);if(ds.length>1)throw changed();
  current=c;decision=ds[0]?checkedDecision(ds[0],c):null;
  if(i<claims.length-1&&decision?.row.status!=='declined'&&
   !(decision?.row.status==='withdrawn'&&decision.data.replacementClaimId===claims[i+1].row.id&&claims[i+1].data.recordedAt>=decision.data.recordedAt))throw changed();
  if(i===claims.length-1&&decision?.row.status==='withdrawn')throw changed();
 }
 return {current,decision,claims,decisions};
}
// Historical approval is never edited. A later explicit challenge is a distinct
// evidence gate for new worker period reviews, not a mileage reimbursement or reversal.
async function approvedChallenge(tx:Tx,t:string,s:Awaited<ReturnType<typeof source>>,h:Awaited<ReturnType<typeof history>>){
 const rows=await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),inArray(items.itemType,[challengeKind,resolutionKind]),sql`${items.data}->>'visitId'=${s.visit.id}`)).limit(3).for('share');
 if(!rows.length)return {flag:null,resolution:null};
 const flags=rows.filter(r=>r.itemType===challengeKind),resolves=rows.filter(r=>r.itemType===resolutionKind),c=h.current,d=h.decision;
 if(!c||d?.row.status!=='approved'||flags.length!==1||resolves.length>1||rows.length>2)throw changed('Approved mileage challenge history cannot be verified.');
 const pins={visitId:s.visit.id,visitVersion:s.visit.version,claimId:c.row.id,claimDigest:c.data.claimDigest,approvalId:d.row.id};
 const exact=(r:Item,q:typeof pins)=>!r.deletedAt&&r.status==='recorded'&&r.version===1&&Object.entries(pins).every(([k,v])=>q[k as keyof typeof pins]===v);
 const f=flags[0],fd=challengeStored.safeParse(f.data);if(!fd.success||!exact(f,fd.data)||f.createdByUserId!==s.worker||fd.data.recordedAt<d.data.recordedAt)throw changed();
 if(!resolves.length)return {flag:{row:f,data:fd.data},resolution:null};
 const r=resolves[0],rd=resolutionStored.safeParse(r.data);if(!rd.success||!exact(r,rd.data)||rd.data.challengeId!==f.id||!id.safeParse(r.createdByUserId).success||r.createdByUserId===s.worker||r.createdByUserId===d.row.createdByUserId||rd.data.recordedAt<fd.data.recordedAt)throw changed();
 return {flag:{row:f,data:fd.data},resolution:{row:r,data:rd.data}};
}
async function overlappingApproved(tx:Tx,t:string,c:ReturnType<typeof checkedClaim>){
 if(c.data.mode==='no_travel')return false;
 const claims=await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,claimKind),sql`${items.data}->>'meterRef'=${c.data.meterRef}`)).limit(1001).for('share');
 if(claims.length>1000)throw changed('Too much odometer history for this vehicle reference; individual review required.');
 const relevant=claims.map(checkedClaim).filter(x=>x.row.id!==c.row.id&&x.data.mode==='odometer'&&Number(x.data.startTenths)<Number(c.data.endTenths)&&Number(c.data.startTenths)<Number(x.data.endTenths));
 if(!relevant.length)return false;
 const decisions=await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,decisionKind),
  sql`${items.data}->>'claimId' in (${sql.join(relevant.map(x=>sql`${x.row.id}`),sql`,`)})`)).limit(1001).for('share');
 if(decisions.length>1000)throw changed();
 return relevant.some(x=>{const ds=decisions.filter(d=>d.data.claimId===x.row.id);if(ds.length>1)throw changed();return ds.length===1&&checkedDecision(ds[0],x).row.status==='approved';});
}
function matchesWorker(c:ReturnType<typeof checkedClaim>,a:Awaited<ReturnType<typeof activeWorker>>){return !!a&&c.data.membershipId===a.membershipId&&c.data.qualificationVersion===a.qualificationVersion&&c.data.qualificationId===a.qualificationId;}
async function period(tx:Tx,a:Actor,p:z.infer<typeof periodPin>){
 if(!boundedPetTimeDates(p.from,p.through))throw changed('Choose 1–14 service dates.');
 const time=await readPetObservedTimeEvidence(tx,a.tenantId,p.workerId,p.from,p.through,missing,changed);
 const selected=time.evidence.filter(r=>r.date>=p.from&&r.date<=p.through);
 if(selected.length>100)throw changed('Review a shorter worker period with at most 100 visit records.');
 const retainedChallenges:{visitId:string;flagId:string;resolutionId:string}[]=[];
 const rows:{visitId:string;visitVersion:number;date:string;observedMilliseconds:number|null;mileageTenths:number|null;mileageClaimId:string|null;approvalId:string|null;pendingReview?:PendingReview;state:'ready'|'time_excluded'|'mileage_missing'|'mileage_pending'|'mileage_declined'|'mileage_conflict'|'mileage_challenge_pending'|'mileage_challenge_excluded';challengeId?:string;challengeResolutionId?:string}[]=[];
 for(const r of selected){
  const base={visitId:r.id,visitVersion:r.version,date:r.date,observedMilliseconds:r.excluded?null:r.end-r.start,mileageTenths:null,mileageClaimId:null,approvalId:null};
  if(r.excluded){rows.push({...base,state:'time_excluded'});continue;}
  const s=await source(tx,a.tenantId,{visitId:r.id,visitVersion:r.version}),h=await history(tx,a.tenantId,s),challenge=await approvedChallenge(tx,a.tenantId,s,h);
  if(!h.current){rows.push({...base,state:'mileage_missing'});continue;}
  if(!h.decision||h.decision.row.status!=='approved'){
   const c=h.current,worker=h.decision?null:await activeWorker(tx,a.tenantId,s);
   const pendingReview:PendingReview|undefined=h.decision?undefined:{id:c.row.id,digest:c.data.claimDigest,mode:c.data.mode,meterRef:c.data.meterRef,startTenths:c.data.startTenths,endTenths:c.data.endTenths,milesTenths:c.data.milesTenths,
    canApprove:a.userId!==s.worker&&matchesWorker(c,worker)&&!await overlappingApproved(tx,a.tenantId,c)};
   rows.push({...base,mileageClaimId:c.row.id,state:h.decision?'mileage_declined':'mileage_pending',...(pendingReview?{pendingReview}:{})});continue;}
  if(challenge.flag&&challenge.resolution?.data.outcome!=='retain'){rows.push({...base,mileageClaimId:h.current.row.id,approvalId:h.decision.row.id,challengeId:challenge.flag.row.id,...(challenge.resolution?{challengeResolutionId:challenge.resolution.row.id}:{}),state:challenge.resolution?'mileage_challenge_excluded':'mileage_challenge_pending'});continue;}
  if(await overlappingApproved(tx,a.tenantId,h.current)){rows.push({...base,mileageClaimId:h.current.row.id,approvalId:h.decision.row.id,state:'mileage_conflict'});continue;}
  if(challenge.flag&&challenge.resolution)retainedChallenges.push({visitId:r.id,flagId:challenge.flag.row.id,resolutionId:challenge.resolution.row.id});
  rows.push({...base,mileageTenths:h.current.data.milesTenths,mileageClaimId:h.current.row.id,approvalId:h.decision.row.id,state:'ready'});
 }
 rows.sort((x,y)=>x.date.localeCompare(y.date)||x.visitId.localeCompare(y.visitId));
 const verifiedTime=rows.reduce((n,r)=>n+(r.observedMilliseconds??0),0),verifiedMileage=rows.reduce((n,r)=>n+(r.mileageTenths??0),0),canSeal=!time.oversized&&time.unplaced===0&&rows.length>0&&rows.every(r=>r.state==='ready');
 const view={tenantId:a.tenantId,...p,rows,unplaced:time.unplaced,oversized:time.oversized,verifiedTime,verifiedMileage,canSeal,reviewDigest:hash(['pet-worker-period-v1',a.userId,time.digest,p,rows,time.unplaced,time.oversized,...(retainedChallenges.length?[retainedChallenges.sort((x,y)=>x.visitId.localeCompare(y.visitId))]:[])])};
 return view;
}
async function savedPeriod(tx:Tx,a:Actor,commandId:string,expected?:z.infer<typeof periodPin>&{reviewDigest:string}){
 const all=await tx.select().from(items).where(and(scope(a.tenantId,periodKind),sql`${items.data}->>'commandId'=${commandId}`)).limit(2);
 if(!all.length)return null;
 const row=all[0],p=periodStored.safeParse(row.data);
 if(all.length!==1||row.status!=='recorded'||row.version!==1||row.createdByUserId!==a.userId||!p.success||expected&&Object.keys(expected).some(k=>expected[k as keyof typeof expected]!==p.data[k as keyof typeof p.data]))throw changed();
 const d=p.data,rows=z.array(exportRow).min(1).max(100).parse(JSON.parse(d.rowsJson));
 if(hash(rows)!==d.rowsDigest||new Set(rows.map(r=>r.visitId)).size!==rows.length||rows.some(r=>r.date<d.from||r.date>d.through)||rows.reduce((n,r)=>n+r.observedMilliseconds,0)!==d.totalMilliseconds||rows.reduce((n,r)=>n+r.mileageTenths,0)!==d.totalMileageTenths)throw changed();
 const {rowsJson:_json,rowsDigest:_digest,...rest}=d;void _json;void _digest;return {...rest,receiptId:row.id,rows};
}
export function registerPetWorkerPeriod(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>){
 const options={preHandler:guards,bodyLimit:4096,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(request:FastifyRequest):Actor{
  const r=request as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  const c=r.tenantContext;if(!c||c.status!=='active'||c.viaPlatformRole||!['owner','admin','member'].includes(String(c.membershipRole))||!r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||
   (r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();
  return {tenantId:c.tenantId,userId:r.user.id,manager:canManage(request)};
 }
 function fail(reply:FastifyReply,e:unknown){return e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Check exact visit, odometer readings, worker period and confirmation.'}):reply.code(503).send({error:'Review unavailable. Reopen the exact current receipt before another write.'});}
 async function mileage(tx:Tx,a:Actor,p:Pin|z.infer<typeof input>){
  await lock(tx,a.tenantId);const s=await source(tx,a.tenantId,p),worker=await activeWorker(tx,a.tenantId,s),isWorker=!!worker&&s.worker===a.userId;
  if(a.manager)await verifyCurrentManager(tx,a.tenantId,a.userId);else if(!isWorker)throw missing();
  const h=await history(tx,a.tenantId,s);
  const view=async()=>{const x=await history(tx,a.tenantId,s),c=x.current,d=x.decision,f=await approvedChallenge(tx,a.tenantId,s,x);
   const prior=x.claims.length>1?x.claims[x.claims.length-2]:null;
   const priorDecision=prior?x.decisions.find(r=>r.data.claimId===prior.row.id&&r.status==='withdrawn'):null;
   const correction=prior&&priorDecision?{previousClaimId:prior.row.id,previousMilesTenths:prior.data.milesTenths,reason:checkedDecision(priorDecision,prior).data.reason}:null;
   return {tenantId:a.tenantId,visitId:s.visit.id,visitVersion:s.visit.version,date:s.visit.data.date,sourceDigest:s.sourceDigest,state:d?.row.status??(c?'pending':'none'),
    canClaim:isWorker&&(!c||d?.row.status==='declined'&&x.claims.length<3),canCorrect:isWorker&&!!c&&!d&&x.claims.length<3&&matchesWorker(c,worker),canApprove:a.manager&&a.userId!==s.worker&&!!c&&!d&&matchesWorker(c,worker),canDecline:a.manager&&a.userId!==s.worker&&!!c&&!d,canChallenge:isWorker&&!!c&&d?.row.status==='approved'&&!f.flag&&matchesWorker(c,worker),canResolveChallenge:a.manager&&a.userId!==s.worker&&a.userId!==d?.row.createdByUserId&&!!f.flag&&!f.resolution,
    claim:c?{id:c.row.id,digest:c.data.claimDigest,revision:c.data.revision,mode:c.data.mode,meterRef:c.data.meterRef,startTenths:c.data.startTenths,endTenths:c.data.endTenths,milesTenths:c.data.milesTenths,recordedAt:c.data.recordedAt}:null,
    decision:d?{id:d.row.id,recordedAt:d.data.recordedAt}:null,...(f.flag?{challenge:{id:f.flag.row.id,reason:f.flag.data.reason,recordedAt:f.flag.data.recordedAt,actorOwns:f.flag.row.createdByUserId===a.userId,resolution:f.resolution?{id:f.resolution.row.id,outcome:f.resolution.data.outcome,recordedAt:f.resolution.data.recordedAt,actorOwns:f.resolution.row.createdByUserId===a.userId}:null}}:{}),...(correction?{correction}:{})};};
  if(!('action' in p))return {status:200,body:await view()};
  if(p.action==='challenge'||p.action==='resolve_challenge'){
   const c=h.current,d=h.decision;if(!c||d?.row.status!=='approved'||p.claimId!==c.row.id||p.claimDigest!==c.data.claimDigest||p.approvalId!==d.row.id)throw changed();
   const f=await approvedChallenge(tx,a.tenantId,s,h),base={visitId:s.visit.id,visitVersion:s.visit.version,claimId:c.row.id,claimDigest:c.data.claimDigest,approvalId:d.row.id,recordedAt:await now(tx)};
   if(p.action==='challenge'){
    if(!isWorker||!matchesWorker(c,worker))throw missing();
    if(f.flag){if(f.flag.row.createdByUserId!==a.userId||f.flag.data.reason!==p.reason)throw changed();return {status:200,body:await view()};}
    const [recorded]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:challengeKind,createdByUserId:a.userId,status:'recorded',title:'Private challenge to approved mileage evidence',data:challengeStored.parse({...base,reason:p.reason})}).returning();
    await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'pet_approved_mileage_challenged',entityType:challengeKind,entityId:recorded.id,metadata:{moduleSlug:slug,visitId:s.visit.id}});
   }else{
    if(!a.manager||a.userId===s.worker||a.userId===d.row.createdByUserId)throw missing();
    if(!f.flag||p.challengeId!==f.flag.row.id)throw changed();
    if(f.resolution){if(f.resolution.row.createdByUserId!==a.userId||f.resolution.data.outcome!==p.outcome)throw changed();return {status:200,body:await view()};}
    const [recorded]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:resolutionKind,createdByUserId:a.userId,status:'recorded',title:'Independent approved mileage challenge resolution',data:resolutionStored.parse({...base,challengeId:p.challengeId,outcome:p.outcome})}).returning();
    await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'pet_approved_mileage_challenge_resolved',entityType:resolutionKind,entityId:recorded.id,metadata:{moduleSlug:slug,visitId:s.visit.id,outcome:p.outcome}});
   }
   return {status:201,body:await view()};
  }
  if(p.action==='claim'){
   if(!isWorker||!worker||p.sourceDigest!==s.sourceDigest)throw missing();const milesTenths=units(p);
   if(h.current&&h.current.data.mode===p.mode&&h.current.data.meterRef===p.meterRef&&h.current.data.startTenths===p.startTenths&&h.current.data.endTenths===p.endTenths){
    if(!matchesWorker(h.current,worker))throw changed();return {status:200,body:await view()};
   }
   if(h.current&&(h.decision?.row.status!=='declined'||h.claims.length>=3))throw changed('An unresolved or approved mileage claim already exists.');
   const body={visitId:s.visit.id,visitVersion:s.visit.version,sourceDigest:s.sourceDigest,workerId:s.worker,...worker,revision:h.claims.length+1,mode:p.mode,meterRef:p.meterRef,startTenths:p.startTenths,endTenths:p.endTenths,milesTenths};
   const [row]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:claimKind,createdByUserId:a.userId,status:'recorded',title:'Private business travel mileage attestation',data:{...body,claimDigest:claimHash(body),recordedAt:await now(tx)}}).returning();
   await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'pet_visit_mileage_claimed',entityType:claimKind,entityId:row.id,metadata:{moduleSlug:slug,visitId:s.visit.id}});
   return {status:201,body:await view()};
  }
  if(p.action==='correct'){
   if(!isWorker||!worker||p.sourceDigest!==s.sourceDigest||!h.current)throw missing();
   const milesTenths=units(p),previous=h.claims.find(c=>c.row.id===p.claimId&&c.data.claimDigest===p.claimDigest);
   if(!previous||!matchesWorker(previous,worker))throw missing();
   const sameValues=(c:ReturnType<typeof checkedClaim>)=>c.data.mode===p.mode&&c.data.meterRef===p.meterRef&&c.data.startTenths===p.startTenths&&c.data.endTenths===p.endTenths;
   // Exact retry identifies original withdrawal and its exact current successor.
   if(h.current.row.id!==previous.row.id){
    const d=h.decisions.find(x=>x.data.claimId===previous.row.id),decision=d?checkedDecision(d,previous):null;
    if(decision?.row.status!=='withdrawn'||decision.data.reason!==p.reason||decision.data.replacementClaimId!==h.current.row.id||!sameValues(h.current)||!matchesWorker(h.current,worker))throw changed();
    return {status:200,body:await view()};
   }
   if(h.decision||h.claims.length>=3||sameValues(previous))throw changed('Only changed, unresolved mileage evidence can be corrected by its original worker.');
   const replacementId=randomUUID(),recordedAt=await now(tx);
   const [withdrawal]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:decisionKind,createdByUserId:a.userId,status:'withdrawn',title:'Private pending mileage withdrawal for correction',
    data:decisionStored.parse({visitId:s.visit.id,visitVersion:s.visit.version,claimId:previous.row.id,claimDigest:previous.data.claimDigest,recordedAt,reason:p.reason,replacementClaimId:replacementId})}).returning();
   const body={visitId:s.visit.id,visitVersion:s.visit.version,sourceDigest:s.sourceDigest,workerId:s.worker,...worker,revision:h.claims.length+1,mode:p.mode,meterRef:p.meterRef,startTenths:p.startTenths,endTenths:p.endTenths,milesTenths};
   const [replacement]=await tx.insert(items).values({id:replacementId,tenantId:a.tenantId,moduleSlug:slug,itemType:claimKind,createdByUserId:a.userId,status:'recorded',title:'Private corrected business mileage attestation',
    data:{...body,claimDigest:claimHash(body),recordedAt}}).returning();
   if(!withdrawal||!replacement)throw changed();
   await tx.insert(activityFeed).values([{tenantId:a.tenantId,userId:a.userId,action:'pet_visit_mileage_withdrawn_for_correction',entityType:decisionKind,entityId:withdrawal.id,metadata:{moduleSlug:slug,visitId:s.visit.id}},
    {tenantId:a.tenantId,userId:a.userId,action:'pet_visit_mileage_claimed',entityType:claimKind,entityId:replacement.id,metadata:{moduleSlug:slug,visitId:s.visit.id,source:'worker_pending_correction'}}]);
   return {status:201,body:await view()};
  }
  if(!a.manager||a.userId===s.worker||!h.current||h.current.row.id!==p.claimId||h.current.data.claimDigest!==p.claimDigest)throw missing();
  if(h.decision){if(h.decision.row.status!==p.outcome)throw changed();return {status:200,body:await view()};}
  if(p.outcome==='approved'&&(!matchesWorker(h.current,worker)||await overlappingApproved(tx,a.tenantId,h.current)))throw changed('Exact worker authority changed or the odometer interval overlaps an approved trip.');
  const [d]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:decisionKind,createdByUserId:a.userId,status:p.outcome,title:'Independent business mileage decision',
   data:{visitId:s.visit.id,visitVersion:s.visit.version,claimId:h.current.row.id,claimDigest:h.current.data.claimDigest,recordedAt:await now(tx)}}).returning();
  await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'pet_visit_mileage_reviewed',entityType:decisionKind,entityId:d.id,metadata:{moduleSlug:slug,visitId:s.visit.id,outcome:p.outcome}});
  return {status:201,body:await view()};
 }
 // Own actual day claims, never inferred mileage or approved travel. The exact
 // native first-claim path is reused atomically for each explicitly selected visit.
 async function ownMileageReceiptRead(tx:Tx,a:Actor,commandId:string,expected?:z.infer<typeof ownMileageBatch>){
  const rows=await tx.select().from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,ownMileageKind),sql`${items.data}->>'commandId'=${commandId}`)).limit(2).for('share');
  if(!rows.length)return null;const r=rows[0],p=ownMileageReceipt.safeParse(r.data);
  if(rows.length!==1||r.deletedAt||r.version!==1||r.status!=='recorded'||r.createdByUserId!==a.userId||!p.success)throw missing();
  const entries=z.array(ownMileageReceiptEntry).min(2).max(12).parse(JSON.parse(p.data.entriesJson));
  if(new Set(entries.map(e=>e.visitId)).size!==entries.length||new Set(entries.map(e=>e.claimId)).size!==entries.length||expected&&(expected.date!==p.data.date||expected.selection.length!==entries.length||expected.selection.some((e,i)=>JSON.stringify(e)!==JSON.stringify(ownMileageSelection.parse(Object.fromEntries(Object.entries(entries[i]).filter(([k])=>!['claimId','claimDigest','milesTenths'].includes(k))))))))throw changed();
  for(const e of entries){const src=await source(tx,a.tenantId,e),worker=await activeWorker(tx,a.tenantId,src),h=await history(tx,a.tenantId,src),claim=h.claims.find(c=>c.row.id===e.claimId);
   if(!worker||src.worker!==a.userId||src.visit.data.date!==p.data.date||!claim||!matchesWorker(claim,worker)||claim.data.revision!==1||claim.data.claimDigest!==e.claimDigest||claim.data.sourceDigest!==e.sourceDigest||claim.data.mode!==e.mode||claim.data.meterRef!==e.meterRef||claim.data.startTenths!==e.startTenths||claim.data.endTenths!==e.endTenths||claim.data.milesTenths!==e.milesTenths)throw changed();}
  return {id:r.id,date:p.data.date,commandId:p.data.commandId,recordedAt:p.data.recordedAt,entries};
 }
 app.get(path+'/my-mileage-day',options,async(req,reply)=>{try{const a=actor(req),p=z.object({date}).strict().parse(req.query);return await db.transaction(async tx=>{
  await lock(tx,a.tenantId);const rows=await tx.select().from(items).where(and(scope(a.tenantId,prefix+'service_booking'),eq(items.status,'completed'),sql`${items.data}->>'date'=${p.date} and ${items.data}->>'actualCompletionWorkerId'=${a.userId}`)).limit(51).for('share');
  if(rows.length>50)throw changed('Choose individual visit claims; this day is too large for a bounded review.');
  const entries:{visitId:string;visitVersion:number;sourceDigest:string;time:string;canClaim:boolean}[]=[];
  for(const r of rows){const src=await source(tx,a.tenantId,{visitId:r.id,visitVersion:r.version}),worker=await activeWorker(tx,a.tenantId,src);if(!worker||src.worker!==a.userId)continue;const h=await history(tx,a.tenantId,src);
   const time=String(r.data.startTime);if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(time))continue;entries.push({visitId:r.id,visitVersion:r.version,sourceDigest:src.sourceDigest,time,canClaim:!h.current});}
  return {tenantId:a.tenantId,date:p.date,entries};
 });}catch(e){return fail(reply,e);}});
 app.get(path+'/my-mileage-day/receipt',options,async(req,reply)=>{try{const a=actor(req),p=z.object({commandId:id}).strict().parse(req.query);return await db.transaction(async tx=>{await lock(tx,a.tenantId);return {tenantId:a.tenantId,receipt:await ownMileageReceiptRead(tx,a,p.commandId)};});}catch(e){return fail(reply,e);}});
 app.post(path+'/my-mileage-day',options,async(req,reply)=>{try{const a=actor(req),p=ownMileageBatch.parse(req.body);return await db.transaction(async tx=>{
  await lock(tx,a.tenantId);const prior=await ownMileageReceiptRead(tx,a,p.commandId,p);if(prior)return {tenantId:a.tenantId,receipt:prior};
  const entries:z.infer<typeof ownMileageReceiptEntry>[]=[];
  if(p.selection.some((e,i)=>e.mode==='odometer'&&p.selection.slice(0,i).some(x=>x.mode==='odometer'&&x.meterRef===e.meterRef&&x.startTenths!==null&&x.endTenths!==null&&e.startTenths!==null&&e.endTenths!==null&&x.startTenths<e.endTenths&&e.startTenths<x.endTenths)))throw changed('Selected odometer intervals overlap. Review the actual allocated travel.');
  for(const e of p.selection){const src=await source(tx,a.tenantId,e),worker=await activeWorker(tx,a.tenantId,src),h=await history(tx,a.tenantId,src);if(!worker||src.worker!==a.userId||src.visit.data.date!==p.date||e.sourceDigest!==src.sourceDigest||h.current)throw changed();
   const native=await mileage(tx,a,{...e,action:'claim',confirmed:true}),after=await history(tx,a.tenantId,src),c=after.current;if(native.status!==201||!c||after.decision||c.data.revision!==1||c.data.milesTenths!==units(e))throw changed();entries.push({...e,claimId:c.row.id,claimDigest:c.data.claimDigest,milesTenths:c.data.milesTenths});}
  await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:ownMileageKind,status:'recorded',title:'Private exact worker-day mileage claims',createdByUserId:a.userId,data:ownMileageReceipt.parse({date:p.date,commandId:p.commandId,entriesJson:JSON.stringify(entries),recordedAt:await now(tx)})});
  return {tenantId:a.tenantId,receipt:await ownMileageReceiptRead(tx,a,p.commandId,p)};
 });}catch(e){return fail(reply,e);}});
 app.get(path+'/mileage',options,async(req,reply)=>{try{const a=actor(req),p=visitQuery.parse(req.query),r=await db.transaction(tx=>mileage(tx,a,p));return reply.code(r.status).send(r.body);}catch(e){return fail(reply,e);}});
 app.post(path+'/mileage',options,async(req,reply)=>{try{const a=actor(req),p=input.parse(req.body),r=await db.transaction(tx=>mileage(tx,a,p));return reply.code(r.status).send(r.body);}catch(e){return fail(reply,e);}});
 app.post(path+'/preview',options,async(req,reply)=>{try{const a=actor(req),p=periodPin.parse(req.body);if(!a.manager)throw missing();return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);return period(tx,a,p);});}catch(e){return fail(reply,e);}});
 // All explicitly selected claims must still be current, independently reviewable
 // and part of this exact observed-time period. Reuse the native single-claim
 // guard in the same transaction; overlaps within the selected batch abort all.
 app.post(path+'/approve-mileage',options,async(req,reply)=>{try{
  const a=actor(req),p=mileageBatch.parse(req.body);if(!a.manager)throw missing();
  if(new Set(p.selected.map(x=>x.visitId)).size!==p.selected.length)throw changed();
  return await db.transaction(async tx=>{
   await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);
   const {workerId,from,through}=p,pin={workerId,from,through},view=await period(tx,a,pin);
   if(view.reviewDigest!==p.reviewDigest||view.oversized||view.unplaced!==0)throw changed('The exact worker period changed or contains unplaced evidence. Review again.');
   for(const c of p.selected){const row=view.rows.find(r=>r.visitId===c.visitId);
    if(!row||row.visitVersion!==c.visitVersion||row.state!=='mileage_pending'||!row.pendingReview?.canApprove||row.pendingReview.id!==c.claimId||row.pendingReview.digest!==c.claimDigest)throw changed('Every selected mileage claim must still be independently reviewable.');}
   for(const c of p.selected){const result=await mileage(tx,a,{...c,action:'decide',outcome:'approved',confirmed:true});if(result.status!==201)throw changed();}
   return period(tx,a,pin);
  });
 }catch(e){return fail(reply,e);}});
 app.post(path+'/seal',options,async(req,reply)=>{try{const a=actor(req),p=periodCommand.parse(req.body);if(!a.manager)throw missing();
  const r=await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);const {commandId,reviewDigest,confirmed,...pin}=p;void confirmed;
   const prior=await savedPeriod(tx,a,commandId,{...pin,reviewDigest});if(prior)return {receipt:prior,replayed:true};
   const view=await period(tx,a,pin);if(!view.canSeal||view.reviewDigest!==reviewDigest)throw changed('Every visit needs verified recorded interval and independent mileage approval. No incomplete handoff sealed.');
   const rows=view.rows.map(({state:_state,...row})=>{void _state;return exportRow.parse(row);});
   const data={...pin,commandId,reviewDigest,recordedAt:await now(tx),rowsJson:JSON.stringify(rows),rowsDigest:hash(rows),totalMilliseconds:view.verifiedTime,totalMileageTenths:view.verifiedMileage};
   const [saved]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:periodKind,createdByUserId:a.userId,status:'recorded',title:'Private verified worker visit-time and mileage handoff',data}).returning();
   await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'pet_worker_period_sealed',entityType:periodKind,entityId:saved.id,metadata:{moduleSlug:slug,workerId:pin.workerId,from:pin.from,through:pin.through,count:rows.length}});
   const receipt=await savedPeriod(tx,a,commandId,{...pin,reviewDigest});if(!receipt)throw changed();return {receipt,replayed:false};
  });return reply.code(r.replayed?200:201).send({tenantId:a.tenantId,...r});
 }catch(e){return fail(reply,e);}});

 // Consolidate independently sealed worker periods into a single current
 // operational payroll handoff. Previously sealed history stays immutable;
 // a later challenge, stale record or excluded interval blocks the whole
 // current cohort. No rates, wages, payment or reimbursement are calculated.
 app.post(path+'/cohort-handoff',options,async(req,reply)=>{try{const a=actor(req),p=z.object({commandIds:z.array(id).min(2).max(12)}).strict().parse(req.body);if(!a.manager||new Set(p.commandIds).size!==p.commandIds.length)throw changed();
  return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);const periods:NonNullable<Awaited<ReturnType<typeof savedPeriod>>>[]=[];
   for(const commandId of p.commandIds){const r=await savedPeriod(tx,a,commandId);if(!r)throw missing();const current=await period(tx,a,{workerId:r.workerId,from:r.from,through:r.through});if(!current.canSeal||current.reviewDigest!==r.reviewDigest)throw changed('At least one selected sealed period now has changed or excluded evidence. Review it independently before exporting the cohort.');periods.push(r);}
   if(new Set(periods.map(r=>r.workerId)).size!==periods.length||periods.some(r=>r.from!==periods[0].from||r.through!==periods[0].through))throw changed('Choose different workers with the same exact dates.');
   const rows=periods.flatMap(r=>r.rows.map(x=>({workerId:r.workerId,receiptId:r.receiptId,...x})));
   if(rows.length>1200||new Set(rows.map(r=>r.visitId)).size!==rows.length)throw changed('A visit appears in multiple worker periods. Resolve evidence before exporting.');
   return {tenantId:a.tenantId,from:periods[0].from,through:periods[0].through,commandIds:p.commandIds,workers:periods.length,rows,totalMilliseconds:rows.reduce((n,r)=>n+r.observedMilliseconds,0),totalMileageTenths:rows.reduce((n,r)=>n+r.mileageTenths,0)};
  });
 }catch(e){return fail(reply,e);}});
 app.get(path+'/receipt',options,async(req,reply)=>{try{const a=actor(req),p=z.object({commandId:id}).strict().parse(req.query);if(!a.manager)throw missing();
  return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);const r=await savedPeriod(tx,a,p.commandId);if(!r)throw missing();return {tenantId:a.tenantId,receipt:r};});
 }catch(e){return fail(reply,e);}});
}
