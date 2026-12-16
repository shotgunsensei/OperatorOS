import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {and,desc,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {ConstructionCloseoutError,readConstructionCloseout} from '../lib/industry/construction-closeout-store.js';
import {constructionEquipmentWarrantyEditionType,verifiesConstructionEquipmentEdition} from '../lib/industry/construction-equipment-register-integrity.js';

const slug='permit-warranty',reviewType='construction_warranty_claim_evidence_review_v1';
const coordinationType='construction_warranty_same_asset_coordination_v1';
const url='/v1/modules/'+slug+'/projects/:projectId/warranty/:claimId/evidence-review';
const uuid=z.string().uuid().transform(s=>s.toLowerCase()),path=z.object({projectId:uuid,claimId:uuid}).strict();
const query=z.object({assetId:uuid.optional(),entryId:uuid.optional()}).strict().refine(x=>!x.entryId||!!x.assetId);
const empty=z.object({}).strict(),sha=z.string().regex(/^[a-f0-9]{64}$/);
const command=z.object({requestId:uuid,assetId:uuid,entryId:uuid,expectedSourceSha256:sha,previousReviewId:uuid.nullable(),
  decision:z.enum(['ready_for_manual_review','needs_follow_up']),reason:z.string().trim().min(6).max(750),confirmed:z.literal(true)}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;
type Scope={tenantId:string;projectId:string;claimId:string;actorId:string};
type Install={id:string;title:string;entrySha256:string;reference:string};
class Conflict extends Error {}
class Missing extends Error {}
const noStore=async (_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
const reject=(reply:FastifyReply,status:number,error:string)=>reply.code(status).send({code:'PERMIT_WARRANTY_EVIDENCE_REVIEW_REJECTED',error});
const missing=(reply:FastifyReply)=>reject(reply,404,'Warranty callback, equipment, or scoped review not found.');
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
const view=(row:Row,key:string)=>String(row.data[key]??'');
const date=(v:unknown):v is string=>{
  if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v))return false;
  const d=new Date(v+'T00:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===v;
};
const tenant=(s:Scope)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt));
const jobItems=(s:Scope)=>and(tenant(s),sql`${items.data}->>'projectId'=${s.projectId}`);
const lock=(tx:Tx,s:Scope)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
function safeReview(row:Row){
  const {payload,reviewSha256}=row.data;
  if(typeof payload!=='string'||typeof reviewSha256!=='string'||hash(payload)!==reviewSha256)throw new Conflict('A saved evidence review could not be verified.');
  const p=JSON.parse(payload);
  if(p?.reviewerId!==row.createdByUserId||p?.projectId!==row.data.projectId||p?.claimId!==row.data.claimId||p?.edition!==row.data.edition||
    p?.legalCoverageDetermined!==false)throw new Conflict('A saved evidence review could not be verified.');
  return {...p,id:row.id,recordedAt:row.createdAt.toISOString(),reviewSha256};
}
function assetMetadata(asset:Row){
  return {id:asset.id,assetTag:view(asset,'assetTag'),name:view(asset,'equipment'),edition:Number(asset.data.edition)};
}
async function sources(tx:Tx,s:Scope){
  const [job]=await tx.select({id:items.id}).from(items).where(and(tenant(s),eq(items.itemType,'industry_v1:project'),eq(items.id,s.projectId))).limit(1);
  const [claim]=await tx.select().from(items).where(and(jobItems(s),eq(items.itemType,'industry_v1:warranty'),eq(items.id,s.claimId))).limit(1);
  if(!job||!claim)throw new Missing();
  const register=await tx.select().from(items).where(and(jobItems(s),eq(items.itemType,constructionEquipmentWarrantyEditionType),eq(items.status,'recorded'))).limit(201);
  const rows=await tx.select().from(items).where(and(jobItems(s),eq(items.itemType,reviewType),
    sql`${items.data}->>'claimId'=${s.claimId}`)).orderBy(desc(sql`(${items.data}->>'edition')::integer`),desc(items.id)).limit(26);
  if(register.length>200||rows.length>25)throw new Conflict('This job or callback exceeds the exact evidence review limit.');
  const active=new Map<string,Row>();
  for(const asset of [...register].sort((a,b)=>Number(a.data.edition)-Number(b.data.edition))){
    const key=view(asset,'assetTag'),older=active.get(key);
    if(!key||!verifiesConstructionEquipmentEdition(asset.data,asset.createdByUserId)||asset.data.edition!==Number(older?.data.edition??0)+1||
      asset.data.previousId!==(older?.id??null)||asset.data.previousSha256!==(older?.data.editionSha256??null))
      throw new Conflict('An equipment edition or its exact predecessor could not be verified.');
    active.set(key,asset);
  }
  return {claim,register,rows,assets:[...active.values()].sort((a,b)=>view(a,'assetTag').localeCompare(view(b,'assetTag')))};
}
async function installation(tx:Tx,s:Scope,asset:Row){
  const start=asset.data.startsOn,end=asset.data.endsOn,packetId=view(asset,'sourceId');
  if(!date(start)||!date(end)||end<start||!packetId)throw new Conflict('The recorded equipment dates or turnover source require review.');
  const packet=await readConstructionCloseout(s,packetId,tx);
  if(packet.digest!==asset.data.sourceSha256||packet.serial!==asset.data.sourceSerial||packet.format!=='operatoros-permit-closeout-v2')
    throw new Conflict('This current equipment edition has no verified attested turnover source.');
  const original=JSON.parse(packet.manifest) as {entries:Record<string,unknown>[]};
  const installEntries=original.entries.filter(r=>r.kind==='turnover_signoff'&&typeof r.id==='string'&&typeof r.title==='string'&&
    typeof r.reference==='string'&&r.reference.trim()&&typeof r.entrySha256==='string'&&/^[a-f0-9]{64}$/.test(r.entrySha256)).map(r=>({
      id:r.id,title:r.title,entrySha256:r.entrySha256,reference:r.reference,
    }) as Install);
  return {installEntries,packet,start,end};
}
function compare(s:Scope,claim:Row,asset:Row,source:Awaited<ReturnType<typeof installation>>,entryId:string){
  const installed=source.installEntries.find(r=>r.id===entryId);
  if(!installed)throw new Conflict('Choose a referenced signed turnover entry from this exact asset source.');
  const {start,end,packet}=source,reported=claim.data.reported;
  const dateFinding=!date(reported)?'invalid_reported_date':reported<start?'before_recorded_start':reported>end?'after_recorded_end':'within_recorded_dates';
  const snapshot={projectId:s.projectId,claim:{id:claim.id,version:claim.version,reported:typeof reported==='string'?reported:null},
    asset:{...assetMetadata(asset),sha256:view(asset,'editionSha256'),startsOn:start,endsOn:end,writtenReference:view(asset,'warrantyReference')},
    installation:{packetId:packet.id,packetVersion:packet.serial,packetSha256:packet.digest,entryId:installed.id,
      entrySha256:installed.entrySha256,reference:installed.reference,title:installed.title},
    dateFinding,legalCoverageDetermined:false as const};
  return {...snapshot,sha256:hash(JSON.stringify(snapshot))};
}
const openClaim=(row:Row)=>['reported','scheduled'].includes(row.status);
const coordinate=z.object({requestId:uuid,candidateId:uuid,sourceReviewId:uuid,candidateReviewId:uuid,
  decision:z.enum(['review_together','keep_separate']),confirmed:z.literal(true)}).strict();
type Coordinate=z.output<typeof coordinate>;
type PairFocus={id:string;version:number;reported:string;reviewId:string;reviewSha256:string};
function sameKey(left:PairFocus,right:PairFocus){
  return hash(JSON.stringify([left,right].sort((a,b)=>a.id.localeCompare(b.id)).map(row=>[row.id,row.version,row.reviewId,row.reviewSha256])));
}
function coordinationReceipt(row:Row,key:string){
  const {digest,decision,pairKey}=row.data;
  if(pairKey!==key||!['review_together','keep_separate'].includes(String(decision))||row.status!=='recorded'||
    digest!==hash(JSON.stringify([pairKey,decision,row.createdByUserId,row.data.requestId])))
    throw new Conflict('A saved coordination decision could not be verified.');
  return {id:row.id,decision,recordedAt:row.createdAt.toISOString()};
}
async function pairCandidates(tx:Tx,s:Scope){
  const ctx=await sources(tx,s);
  const root=ctx.rows[0]?safeReview(ctx.rows[0]):null;
  const asset=ctx.assets.find(row=>row.id===root?.snapshot?.asset?.id);
  if(!root||!asset||!openClaim(ctx.claim))return {current:null,candidates:[]};
  let installed:Awaited<ReturnType<typeof installation>>;
  try{
    installed=await installation(tx,s,asset);
    if(compare(s,ctx.claim,asset,installed,root.snapshot.installation.entryId).sha256!==root.sourceSha256)
      return {current:null,candidates:[]};
  }catch(e){if(e instanceof Conflict||e instanceof ConstructionCloseoutError)return {current:null,candidates:[]};throw e;}
  const focus=(claim:Row,signed:ReturnType<typeof safeReview>):PairFocus=>({
    id:claim.id,version:claim.version,reported:view(claim,'reported'),reviewId:signed.id,reviewSha256:signed.reviewSha256,
  });
  const current=focus(ctx.claim,root);
  const claims=await tx.select().from(items).where(and(jobItems(s),eq(items.itemType,'industry_v1:warranty'),
    sql`${items.status} in ('reported','scheduled') AND ${items.id}<>${s.claimId}`)).orderBy(items.id).limit(51);
  if(claims.length>50)throw new Conflict('Narrow the job before comparing same-asset callbacks.');
  const historical=await tx.select().from(items).where(and(jobItems(s),eq(items.itemType,coordinationType))).limit(201);
  if(historical.length>200)throw new Conflict('The job exceeded the same-asset coordination history limit.');
  const candidates=[];
  for(const claim of claims){
    const [head]=await tx.select().from(items).where(and(jobItems(s),eq(items.itemType,reviewType),
      sql`${items.data}->>'claimId'=${claim.id}`)).orderBy(desc(sql`(${items.data}->>'edition')::integer`),desc(items.id)).limit(1);
    if(!head)continue;
    const saved=safeReview(head);
    if(saved.snapshot?.asset?.id!==asset.id||saved.snapshot?.installation?.entryId!==root.snapshot.installation.entryId)continue;
    const checked=compare(s,claim,asset,installed,saved.snapshot.installation.entryId);
    if(checked.sha256!==saved.sourceSha256)continue;
    const row=focus(claim,saved),key=sameKey(current,row),decisions=historical.filter(v=>v.data.pairKey===key);
    if(decisions.length>1)throw new Conflict('The exact coordination decision could not be verified.');
    candidates.push({...row,coordination:decisions[0]?coordinationReceipt(decisions[0],key):null});
  }
  return {current,candidates};
}
async function recordPair(tx:Tx,s:Scope,input:Coordinate){
  const report=await pairCandidates(tx,s);
  if(input.candidateId===s.claimId)throw new Conflict('Choose a different open callback.');
  const [candidate]=await tx.select({id:items.id}).from(items).where(and(jobItems(s),eq(items.itemType,'industry_v1:warranty'),eq(items.id,input.candidateId))).limit(1);
  if(!candidate)throw new Missing();
  const target=report.candidates.find(row=>row.id===input.candidateId),current=report.current;
  if(!current||!target||current.reviewId!==input.sourceReviewId||target.reviewId!==input.candidateReviewId)
    throw new Conflict('The current exact equipment evidence changed. Recheck both callbacks.');
  const key=sameKey(current,target);
  const [prior]=await tx.select().from(items).where(and(jobItems(s),eq(items.itemType,coordinationType),
    sql`(${items.data}->>'requestId'=${input.requestId} OR ${items.data}->>'pairKey'=${key})`)).limit(1);
  if(prior){
    if(prior.createdByUserId!==s.actorId||prior.data.requestId!==input.requestId||prior.data.pairKey!==key||prior.data.decision!==input.decision)
      throw new Conflict('This comparison already has a coordination decision.');
    return {receipt:coordinationReceipt(prior,key),replayed:true};
  }
  const [count]=(await tx.execute<{total:number}>(sql`SELECT COUNT(*)::int AS total FROM ${items} WHERE ${jobItems(s)} AND ${items.itemType}=${coordinationType}`)).rows;
  if(!count||count.total>=200)throw new Conflict('The job reached the same-asset coordination history limit.');
  const digest=hash(JSON.stringify([key,input.decision,s.actorId,input.requestId]));
  const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:coordinationType,status:'recorded',
    createdByUserId:s.actorId,title:'Internal same-asset callback coordination',data:{projectId:s.projectId,pairKey:key,digest,
      decision:input.decision,requestId:input.requestId,firstClaimId:current.id,firstReviewId:current.reviewId,
      secondClaimId:target.id,secondReviewId:target.reviewId}}).returning();
  await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:coordinationType,entityId:saved.id,
    action:'permit_warranty_same_asset_coordinated',metadata:{projectId:s.projectId}});
  return {receipt:coordinationReceipt(saved,key),replayed:false};
}
export function registerConstructionWarrantyEvidenceReview(app:FastifyInstance,manager:(r:unknown)=>boolean){
  const read=[requireTenantMember,requireTenantModuleAccess(slug)],write=[...read,requireTenantModuleWriteAccess];
  for(const method of ['GET','POST'] as const)app.route({method,url:url+'/same-asset',onRequest:noStore,
    preHandler:method==='GET'?read:write,...(method==='POST'?{bodyLimit:2048}:{}),handler:async(r,reply)=>{
      if(!manager(r))return method==='GET'?missing(reply):reject(reply,403,'A Permit manager must coordinate warranty callbacks.');
      const p=path.safeParse(r.params),command=method==='POST'?coordinate.safeParse(r.body):null;
      if(!p.success||command?.success===false||!empty.safeParse(r.query).success)return reject(reply,400,'Choose two exact current callback evidence reviews.');
      const {tenantContext:{tenantId},user:{id:actorId}}=r as unknown as {tenantContext:{tenantId:string};user:{id:string}};
      const s={...p.data,tenantId,actorId};
      try{
        const result=await db.transaction(async tx=>{
          await lock(tx,s);
          return command?.success?recordPair(tx,s,command.data):pairCandidates(tx,s);
        });
        return reply.code('replayed' in result&&!result.replayed?201:200).send(result);
      }catch(e){
        if(e instanceof Missing)return missing(reply);
        if(e instanceof Conflict||e instanceof ConstructionCloseoutError)return reject(reply,409,'The current exact callback or coordination evidence could not be verified.');
        r.log.error('Unexpected error checking same-asset warranty evidence.');
        return reply.code(500).send({error:'The internal callback comparison is unavailable.'});
      }
  }});
  for(const method of ['GET','POST'] as const)app.route({method,url,onRequest:noStore,preHandler:method==='GET'?read:write,
    ...(method==='POST'?{bodyLimit:4096}:{}),handler:async(r,reply)=>{
      if(!manager(r))return method==='GET'?missing(reply):reject(reply,403,'A Permit manager must review warranty evidence.');
      const p=path.safeParse(r.params),get=method==='GET'?query.safeParse(r.query):null,send=method==='POST'?command.safeParse(r.body):null;
      if(!p.success||get?.success===false||send?.success===false||(send&&!empty.safeParse(r.query).success))
        return reject(reply,400,'Choose exact same-job records and include the internal reason.');
      const {tenantContext:{tenantId},user:{id:actorId}}=r as unknown as {tenantContext:{tenantId:string};user:{id:string}};
      const s={...p.data,tenantId,actorId};
      try{
        const result=await db.transaction(async tx=>{
          await lock(tx,s);const ctx=await sources(tx,s),history=ctx.rows.map(safeReview),head=history[0];
          const requested=(get?.data??send?.data),assetRow=requested?.assetId?ctx.register.find(a=>a.id===requested.assetId):undefined;
          if(requested?.assetId&&!assetRow)throw new Missing();
          if(send){
            const input=send.data,inputSha256=hash(JSON.stringify(input));
            const replay=ctx.rows.find(row=>row.data.requestId===input.requestId);
            if(replay){
              if(replay.createdByUserId!==actorId||replay.data.inputSha256!==inputSha256)throw new Conflict('This request already recorded different details.');
              return {review:safeReview(replay),replayed:true};
            }
            if(!assetRow||!ctx.assets.some(a=>a.id===assetRow.id))throw new Conflict('The selected equipment edition is historical. Reopen the exact current edition.');
            const evidence=compare(s,ctx.claim,assetRow,await installation(tx,s,assetRow),input.entryId);
            if(evidence.sha256!==input.expectedSourceSha256||(head?.id??null)!==input.previousReviewId)
              throw new Conflict('The claim, equipment edition, turnover evidence or prior review changed.');
            if(input.decision==='ready_for_manual_review'&&evidence.dateFinding!=='within_recorded_dates')
              throw new Conflict('A date discrepancy requires internal follow-up. Eligibility is withheld.');
            if(head?.sourceSha256===evidence.sha256&&head.decision===input.decision&&head.reason===input.reason)
              throw new Conflict('This exact internal evidence review is already recorded.');
            if(history.length>=25)throw new Conflict('This callback reached the immutable evidence review limit.');
            const binding={projectId:s.projectId,claimId:s.claimId,edition:history.length+1};
            const payload=JSON.stringify({...binding,reviewerId:actorId,sourceSha256:evidence.sha256,snapshot:evidence,decision:input.decision,
              previousReviewId:head?.id??null,previousSha256:head?.reviewSha256??null,reason:input.reason,legalCoverageDetermined:false});
            const [saved]=await tx.insert(items).values({tenantId,moduleSlug:slug,itemType:reviewType,createdByUserId:actorId,
              title:'Internal warranty evidence review',status:'recorded',data:{...binding,requestId:input.requestId,inputSha256,payload,reviewSha256:hash(payload)}}).returning();
            await tx.insert(activityFeed).values({tenantId,userId:actorId,entityType:reviewType,entityId:saved.id,
              action:'permit_warranty_claim_evidence_reviewed',metadata:{projectId:s.projectId,claimId:s.claimId,edition:binding.edition}});
            return {review:safeReview(saved),replayed:false};
          }
          let current=null,comparison=null,installEntries:Install[]=[];
          if(head){
            const priorAsset=ctx.assets.find(a=>a.id===head.snapshot?.asset?.id);
            if(priorAsset){
              try{
                const checked=compare(s,ctx.claim,priorAsset,await installation(tx,s,priorAsset),head.snapshot.installation.entryId);
                if(checked.sha256===head.sourceSha256)current=head;
              }catch(error){if(!(error instanceof Conflict)&&!(error instanceof ConstructionCloseoutError))throw error;}
            }
          }
          if(assetRow){
            if(!ctx.assets.some(a=>a.id===assetRow.id))throw new Conflict('The selected equipment edition is historical. Choose the latest edition.');
            const evidence=await installation(tx,s,assetRow);
            installEntries=evidence.installEntries;
            if(get?.data.entryId)comparison=compare(s,ctx.claim,assetRow,evidence,get.data.entryId);
          }
          return {claim:{id:ctx.claim.id,version:ctx.claim.version,reported:view(ctx.claim,'reported')},
            assets:ctx.assets.map(assetMetadata),installEntries,comparison,current,history};
        });
        return reply.code('replayed' in result&&!result.replayed?201:200).send(result);
      }catch(error){
        if(error instanceof Missing)return missing(reply);
        if(error instanceof Conflict)return reject(reply,409,error.message);
        if(error instanceof ConstructionCloseoutError)return reject(reply,409,'The exact stored turnover evidence could not be verified.');
        r.log.error('Unexpected error loading or saving protected Permit warranty evidence.');
        return reply.code(500).send({code:'PERMIT_WARRANTY_EVIDENCE_REVIEW_UNAVAILABLE',error:'Warranty evidence review is temporarily unavailable.'});
      }
    }});
}
