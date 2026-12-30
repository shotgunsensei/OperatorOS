import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { CHURCH_ROSTER_LIMIT, normalizeChurchRosterRow, planChurchRoster, type ChurchRosterRow } from '../../../../packages/sdk/src/church-roster-import.js';
import { db } from '../db.js';
import { activityFeed, moduleWorkflowItems as items,tenantUsers,users } from '../schema.js';
import { requireTenantMember, requireTenantModuleAccess, requireTenantModuleWriteAccess } from '../lib/tenant-auth.js';

const slug='church-ops';
const base='/v1/modules/'+slug+'/industry-operations/roster-import';
const receiptType='industry_v1:volunteer_import_receipt';
const rows=z.array(z.object({name:z.string().max(160),team:z.string().max(90)}).strict()).min(1).max(CHURCH_ROSTER_LIMIT);
const preview=z.object({rows}).strict();
const commit=preview.extend({requestId:z.string().uuid(),previewDigest:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Actor={tenantId:string;userId:string};
type RequestAuthority={tenantContext:{tenantId:string};user:{id:string}};
type CommitReceipt={requestId:string;added:number;existing:number;repeated:number};
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const scope=(tenantId:string,itemType:string)=>[
  eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,itemType),isNull(items.deletedAt),
];
class Refusal extends Error {
  constructor(readonly status:number,readonly code:string,message:string){super(message);}
}
const stale=()=>new Refusal(409,'CHURCH_ROSTER_PREVIEW_STALE','The roster or preview changed. Run a new preview before importing.');
async function getProposal(tx:Tx,actor:Actor,mapped:ChurchRosterRow[]) {
  const roster=await tx.select({name:items.title,team:sql<string>`${items.data} ->> 'team'`})
    .from(items).where(and(...scope(actor.tenantId,'industry_v1:volunteer'),
      sql`jsonb_typeof(${items.data} -> 'team') = 'string'`)).limit(5001);
  if(roster.length>5000)throw new Refusal(409,'CHURCH_ROSTER_SIZE','This roster is too large for this import. No records were changed.');
  const proposal=planChurchRoster(mapped,roster);
  const counts={added:0,existing:0,repeated:0};
  for(const row of proposal) {
    if(row.action==='add')counts.added++;
    else if(row.action==='existing')counts.existing++;
    else counts.repeated++;
  }
  const digest=hash(['church-roster-v1',actor.tenantId,actor.userId,proposal]);
  return {previewDigest:digest,rows:proposal,...counts};
}
function validation(reply:FastifyReply,error:unknown) {
  if(error instanceof Refusal)return reply.code(error.status).send({code:error.code,error:error.message});
  if(error instanceof z.ZodError)return reply.code(400).send({code:'CHURCH_ROSTER_INVALID',error:'Check the mapped name and team fields.'});
  throw error;
}
function normalize(mapped:ChurchRosterRow[]) {
  try{return mapped.map(normalizeChurchRosterRow);}
  catch {throw new Refusal(400,'CHURCH_ROSTER_INVALID','Check the mapped name and team fields.');}
}
const authority=(request:unknown):Actor=>{
  const {tenantContext,user}=request as RequestAuthority;
  return {tenantId:tenantContext.tenantId,userId:user.id};
};

export async function registerChurchRosterImportRoutes(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean) {
  const options={bodyLimit:131072,onRequest:async (_r:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess]};
  const managerOnly=(request:unknown)=>{
    if(!hasManagerAccess(request))throw new Refusal(403,'INDUSTRY_MANAGER_REQUIRED','A manager must review and approve a roster import.');
  };
  app.post(base+'/preview',options,async(request,reply)=>{
    try {
      managerOnly(request);
      const input=preview.parse(request.body);
      return await db.transaction(tx=>getProposal(tx,authority(request),normalize(input.rows)));
    } catch(error) {return validation(reply,error);}
  });

  app.post(base+'/commit',options,async(request,reply)=>{
    try {
      managerOnly(request);
      const actor=authority(request);
      const input=commit.parse(request.body);
      const mapped=normalize(input.rows);
      const inputDigest=hash(['church-roster-request-v1',mapped]);
      const result=await db.transaction(async tx=>{
        // Serialize with manual roster writes and other Church commands.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+actor.tenantId+':'+slug},0))`);
        const [prior]=await tx.select({data:items.data,actorId:items.createdByUserId}).from(items).where(and(
          ...scope(actor.tenantId,receiptType),sql`(${items.data} ->> 'requestId') = ${input.requestId}`)).limit(1);
        if(prior) {
          if(prior.actorId!==actor.userId||prior.data.inputDigest!==inputDigest||prior.data.previewDigest!==input.previewDigest)
            throw new Refusal(409,'CHURCH_ROSTER_RECEIPT_CONFLICT','This import reference already exists with different terms.');
          const replay:CommitReceipt={requestId:input.requestId,added:Number(prior.data.added),
            existing:Number(prior.data.existing),repeated:Number(prior.data.repeated)};
          return {receipt:replay,replayed:true};
        }
        const planned=await getProposal(tx,actor,mapped);
        if(planned.previewDigest!==input.previewDigest)throw stale();
        if(!planned.added)throw new Refusal(409,'CHURCH_ROSTER_NO_NEW_ROWS','No new volunteers need importing.');
        const insert=planned.rows.filter(row=>row.action==='add');
        const created=await tx.insert(items).values(insert.map(row=>({
          tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,itemType:'industry_v1:volunteer',
          status:'active',title:row.name,data:{team:row.team,roleNotes:''},
        }))).returning({id:items.id});
        if(created.length!==insert.length)throw new Error('Roster batch insert count did not match the approved proposal.');
        const receipt:CommitReceipt={requestId:input.requestId,added:created.length,existing:planned.existing,repeated:planned.repeated};
        const [record]=await tx.insert(items).values({
          tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,itemType:receiptType,
          title:'Volunteer roster import',status:'recorded',data:{...receipt,inputDigest,previewDigest:input.previewDigest},
        }).returning({id:items.id});
        await tx.insert(activityFeed).values({tenantId:actor.tenantId,userId:actor.userId,action:'church-ops_roster_imported',
          entityType:receiptType,entityId:record.id,metadata:{...receipt,moduleSlug:slug}});
        return {receipt,replayed:false};
      });
      return reply.code(result.replayed?200:201).send(result);
    } catch(error) {return validation(reply,error);}
  });
  // Team is an existing roster label, not a qualification or workspace grant.
  // Reviewed bulk transfers preserve each roster identity and all linked facts.
  const teamBase='/v1/modules/'+slug+'/industry-operations/roster-team-change';
  const teamKind='industry_v1:volunteer_team_change';
  const rowId=z.string().uuid(),rowVersion=z.number().int().positive().max(2147483646);
  const teamPlan=z.object({team:z.string().trim().min(1).max(90),people:z.array(z.object({id:rowId,version:rowVersion}).strict()).min(1).max(12)}).strict()
    .refine(v=>new Set(v.people.map(p=>p.id)).size===v.people.length);
  const teamCommand=z.object({plan:teamPlan,digest:z.string().regex(/^[0-9a-f]{64}$/),requestId:rowId,confirmed:z.literal(true)}).strict();
  const teamStale=()=>new Refusal(409,'CHURCH_ROSTER_TEAM_STALE','Current roster labels or versions changed. Review the exact selection again.');
  function teamAuthority(req:unknown){
    managerOnly(req);
    const r=req as {authTokenFingerprint?:string;tenantContext?:{viaPlatformRole?:boolean;status?:string;membershipRole?:string}};
    if(!r.authTokenFingerprint||!r.tenantContext||r.tenantContext.viaPlatformRole||r.tenantContext.status!=='active'||!['owner','admin','member'].includes(r.tenantContext.membershipRole??''))
      throw new Refusal(403,'INDUSTRY_MANAGER_REQUIRED','A current signed Church Ops manager is required.');
    return authority(req);
  }
  async function teamMembership(tx:Tx,a:Actor){
    const found=await tx.select({id:tenantUsers.id}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(
      eq(tenantUsers.tenantId,a.tenantId),eq(tenantUsers.userId,a.userId),inArray(tenantUsers.role,['owner','admin','member']),eq(users.status,'active'),isNull(users.deletedAt))).limit(2).for('share');
    if(found.length!==1)throw new Refusal(403,'INDUSTRY_MANAGER_REQUIRED','No current exact organization membership.');
    return found[0].id;
  }
  async function teamReview(tx:Tx,a:Actor,plan:z.infer<typeof teamPlan>,membershipId:string){
    const normalizedTeam=normalize([{name:'Existing volunteer',team:plan.team}])[0].team;
    const rosterLimit=5000;
    const rows=await tx.select({id:items.id,version:items.version,name:items.title,status:items.status,team:sql<string|null>`case when jsonb_typeof(${items.data}->'team')='string' then ${items.data}->>'team' else null end`})
      .from(items).where(and(...scope(a.tenantId,'industry_v1:volunteer'))).orderBy(items.id).limit(rosterLimit+1);
    if(rows.length>rosterLimit)throw new Refusal(409,'CHURCH_ROSTER_SIZE','Roster exceeds safe label review limit.');
    const chosen=plan.people.map(p=>rows.find(r=>r.id===p.id&&r.version===p.version&&r.status==='active'));
    if(chosen.some(r=>!r||r.team===null||r.team===normalizedTeam))throw teamStale();
    const selected=chosen as NonNullable<typeof chosen[number]>[];
    const others=rows.filter(r=>!selected.some(p=>p.id===r.id)&&r.team!==null).map(r=>({name:r.name,team:r.team!}));
    const proposed=planChurchRoster(normalize(selected.map(r=>({name:r.name,team:normalizedTeam}))),others);
    if(proposed.some(r=>r.action!=='add'))throw new Refusal(409,'CHURCH_ROSTER_TEAM_DUPLICATE','The proposed team would create a duplicate name/team label. Compare the exact roster entries first; no merge is performed.');
    const facts={team:normalizedTeam,people:selected.map(r=>({id:r.id,version:r.version,name:r.name,previousTeam:r.team!}))};
    return {facts,digest:hash([a.tenantId,a.userId,membershipId,plan,facts])};
  }
  const teamLock=(tx:Tx,a:Actor)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+a.tenantId+':'+slug},0))`);
  app.post(teamBase+'/review',options,async(req,reply)=>{try{
    const a=teamAuthority(req),p=teamPlan.parse(req.body);return await db.transaction(async tx=>{await teamLock(tx,a);const m=await teamMembership(tx,a);return teamReview(tx,a,p,m);});
  }catch(e){return validation(reply,e);}});
  app.post(teamBase+'/confirm',options,async(req,reply)=>{try{
    const a=teamAuthority(req),p=teamCommand.parse(req.body);return await db.transaction(async tx=>{
      await teamLock(tx,a);const m=await teamMembership(tx,a),commandHash=hash(p);
      const existing=await tx.select().from(items).where(and(...scope(a.tenantId,teamKind),sql`${items.data}->>'requestId'=${p.requestId}`)).limit(2);
      if(existing.length){if(existing.length!==1||existing[0].createdByUserId!==a.userId||existing[0].data.membershipId!==m||existing[0].data.commandHash!==commandHash)throw teamStale();return JSON.parse(String(existing[0].data.result));}
      const checked=await teamReview(tx,a,p.plan,m);if(checked.digest!==p.digest)throw teamStale();
      const changes=[];
      for(const person of checked.facts.people){
        const [saved]=await tx.update(items).set({data:sql`jsonb_set(${items.data},'{team}',to_jsonb(${checked.facts.team}::text))`,version:person.version+1,updatedAt:new Date()})
          .where(and(...scope(a.tenantId,'industry_v1:volunteer'),eq(items.id,person.id),eq(items.version,person.version),eq(items.status,'active'))).returning({id:items.id,version:items.version});
        if(!saved)throw teamStale();
        changes.push({...saved,previousTeam:person.previousTeam});
      }
      const result={requestId:p.requestId,team:checked.facts.team,changes};
      const [receipt]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:teamKind,title:'Reviewed volunteer team label changes',status:'recorded',createdByUserId:a.userId,data:{requestId:p.requestId,membershipId:m,commandHash,result:JSON.stringify(result)}}).returning({id:items.id});
      await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:'church-ops_roster_team_changed',entityType:teamKind,entityId:receipt.id,metadata:{moduleSlug:slug,changed:changes.length}});
      return result;
    });
  }catch(e){return validation(reply,e);}});

}
