import type { FastifyInstance, FastifyReply } from 'fastify';
import {registerChurchRoleTemplateRoutes} from './church-role-template-routes.js';
import { registerChurchFutureRoleReleaseRoutes } from './church-future-role-release-routes.js';
import { registerChurchCoverageShortlistRoutes } from './church-coverage-shortlist-routes.js';
import { and,asc,eq,inArray,sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db.js';
import { moduleWorkflowItems as items } from '../schema.js';
import { requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess } from '../lib/tenant-auth.js';
import { churchScope } from '../lib/industry/church-service-handoff.js';
import { churchVolunteerWindow } from '@operatoros/sdk/church-volunteer-window';

const slug='church-ops',limit=250,proofLimit=2500;
const validDate=(value:string|null):value is string=>{
  if(!value||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const instant=new Date(value+'T00:00:00Z');
  return Number.isFinite(instant.valueOf())&&instant.toISOString().slice(0,10)===value;
};
const base='/v1/modules/'+slug+'/industry-operations/coverage-review';
const query=z.object({serviceId:z.string().uuid(),serviceVersion:z.coerce.number().int().positive().max(2_147_483_647)}).strict();
class Refusal extends Error {constructor(readonly status:number,message:string){super(message);}}
type Status='open'|'awaiting-confirmation'|'proof-missing'|'proof-expires-before-end'|'proof-ends-final-day'|'roster-inactive';

export async function registerChurchCoverageReviewRoutes(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean) {
  await registerChurchCoverageShortlistRoutes(app,hasManagerAccess);
  registerChurchFutureRoleReleaseRoutes(app,hasManagerAccess);
  registerChurchRoleTemplateRoutes(app,hasManagerAccess);
  app.get(base,{
    onRequest:async (_:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],
  },async(request,reply)=>{
    const missing=()=>new Refusal(404,'No coverage review is available to this account.');
    try{
      if(!hasManagerAccess(request)||(request as unknown as {tenantContext?:{viaPlatformRole?:boolean}}).tenantContext?.viaPlatformRole)throw missing();
      const parsed=query.safeParse(request.query);
      if(!parsed.success)throw new Refusal(400,'Select an exact service and version.');
      const {serviceId,serviceVersion}=parsed.data;
      const {tenantId}=(request as unknown as {tenantContext:{tenantId:string}}).tenantContext;
      return await db.transaction(async tx=>{
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenantId+':'+slug}, 0))`);
        const [service]=await tx.select().from(items).where(and(...churchScope(tenantId,'service'),eq(items.id,serviceId))).limit(1);
        if(!service)throw missing();
        if(service.version!==serviceVersion||service.status!=='planned')throw new Refusal(409,'This service changed or is no longer planned. Refresh before reviewing staffing.');
        const unverified=()=>new Refusal(409,'This service requires a verified campus clock and full recorded duration to review qualifications.');
        if(typeof service.data.recurringCampusId!=='string')throw unverified();
        const [campus]=await tx.select().from(items).where(and(...churchScope(tenantId,'church_campus'),
          eq(items.id,service.data.recurringCampusId),eq(items.status,'active'))).limit(1);
        if(typeof campus?.data.timeZone!=='string')throw unverified();
        const window=churchVolunteerWindow(service.data,campus.data.timeZone);
        if(!window?.knownZone||!window.duration)throw unverified();
        const checkedAt=new Date();
        if(window.instant<=checkedAt.getTime())throw new Refusal(409,'This service already started. Existing staffing receipts were not changed.');
        const slots=await tx.select({id:items.id,title:items.title,status:items.status,version:items.version,data:items.data}).from(items).where(and(
          ...churchScope(tenantId,'coverage'),inArray(items.status,['open','assigned','confirmed']),sql`(${items.data} ->> 'serviceId')=${serviceId}`,
        )).orderBy(asc(items.title),asc(items.id)).limit(limit+1);
        if(slots.length>limit)throw new Refusal(409,'Too many coverage slots to review as one complete service.');
        const volunteers=[...new Set(slots.flatMap(slot=>typeof slot.data.volunteerId==='string'&&slot.data.volunteerId?[slot.data.volunteerId]:[]))];
        const proofKey=sql<string>`(${items.data} ->> 'volunteerId') || '|' || (${items.data} ->> 'code')`;
        const pairs=[...new Set(slots.flatMap(slot=>typeof slot.data.volunteerId==='string'&&slot.data.volunteerId&&
          typeof slot.data.qualificationCode==='string'&&slot.data.qualificationCode?[slot.data.volunteerId+'|'+slot.data.qualificationCode]:[]))];
        const proofFrom=sql<string|null>`${items.data} ->> 'from'`;
        const proofThrough=sql<string|null>`${items.data} ->> 'through'`;
        // Same exact volunteer and role, verified on or before the first occupied day. One proof must cover the entire window.
        const proofRows=pairs.length?await tx.select({pair:proofKey,from:proofFrom,through:proofThrough}).from(items).where(and(
          ...churchScope(tenantId,'volunteer_qualification'),eq(items.status,'verified'),inArray(proofKey,pairs),
          sql`(${items.data} ->> 'from')<=${window.from}`,sql`(${items.data} ->> 'through')>=${window.from}`,
        )).limit(proofLimit+1):[];
        if(proofRows.length>proofLimit)throw new Refusal(409,'Too many qualification proofs to confirm a complete review.');
        const proofs=new Map<string,string>();
        for(const proof of proofRows){
          if(!validDate(proof.from)||!validDate(proof.through)||proof.through<proof.from)continue;
          if(proof.through>(proofs.get(proof.pair)??''))proofs.set(proof.pair,proof.through);
        }
        const activeRows=volunteers.length?await tx.select({id:items.id,title:items.title}).from(items).where(and(
          ...churchScope(tenantId,'volunteer'),inArray(items.id,volunteers),eq(items.status,'active'),
        )):[];
        const roster=new Map(activeRows.map(row=>[row.id,row.title]));
        const attention=slots.flatMap(slot=>{
          const volunteerId=String(slot.data.volunteerId??''),code=String(slot.data.qualificationCode??'');
          const through=proofs.get(volunteerId+'|'+code)??null;
          const flags:Status[]=[];
          if(slot.status==='open')flags.push('open');
          else{
            if(slot.status==='assigned')flags.push('awaiting-confirmation');
            if(!roster.has(volunteerId))flags.push('roster-inactive');
            if(code){
              if(!through)flags.push('proof-missing');
              else if(through<window.through)flags.push('proof-expires-before-end');
              else if(through===window.through)flags.push('proof-ends-final-day');
            }
          }
          return flags.length?[{id:slot.id,title:slot.title,version:slot.version,volunteer:roster.get(volunteerId)??null,
            coverageStatus:slot.status,requiredCode:code||null,verifiedThrough:through,flags}]:[];
        });
        return {serviceId,serviceVersion,campus:campus.title,timeZone:campus.data.timeZone,from:window.from,through:window.through,checkedAt:checkedAt.toISOString(),attention};
      });
    }catch(e){
      if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
      request.log.error('Church coverage review could not verify staffing');
      return reply.code(503).send({error:'The coverage review could not be confirmed. No staffing record changed.'});
    }
  });
}
