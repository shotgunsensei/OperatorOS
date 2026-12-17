import type { FastifyInstance, FastifyReply } from 'fastify';
import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db.js';
import { moduleWorkflowItems as items } from '../schema.js';
import { requireTenantMember, requireTenantModuleAccess, requireTenantModuleWriteAccess } from '../lib/tenant-auth.js';
import { enforceChurchResourceReservation } from '../lib/industry/church-resource-reservations.js';
import { churchEffectiveResourceOutage, churchResourceOutageOverlaps, churchResourceWindow } from '@operatoros/sdk/church-resource-window';

const slug='church-ops', listLimit=24;
const base='/v1/modules/'+slug+'/industry-operations/resource-alternatives';
const query=z.object({
  reservationId:z.string().uuid(), outageId:z.string().uuid(),
  reservationVersion:z.coerce.number().int().positive().max(2_147_483_647),
  outageVersion:z.coerce.number().int().positive().max(2_147_483_647),
}).strict();
const scope=(tenantId:string,kind:string)=>[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),
  eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt)];
class Refusal extends Error {constructor(readonly status:number,message:string){super(message);}}
class Unavailable extends Error {}

export async function registerChurchResourceAlternativeRoutes(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean) {
  app.get(base,{
    onRequest:async (_:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],
  },async(request,reply)=>{
    const missing=()=>new Refusal(404,'No affected reservation and outage are available to this account.');
    const stale=()=>new Refusal(409,'The booking or outage changed. Refresh and select the exact pair again.');
    try{
      if(!hasManagerAccess(request)||(request as unknown as {tenantContext?:{viaPlatformRole?:boolean}}).tenantContext?.viaPlatformRole)throw missing();
      const checked=query.safeParse(request.query);
      if(!checked.success)throw new Refusal(400,'Select an exact reservation and outage.');
      const {reservationId,outageId,reservationVersion,outageVersion}=checked.data;
      const {tenantId}=(request as unknown as {tenantContext:{tenantId:string}}).tenantContext;
      return await db.transaction(async tx=>{
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenantId+':'+slug}, 0))`);
        const [reservation]=await tx.select().from(items).where(and(...scope(tenantId,'resource_reservation'),eq(items.id,reservationId))).limit(1);
        const [outage]=await tx.select().from(items).where(and(...scope(tenantId,'church_resource_outage'),eq(items.id,outageId))).limit(1);
        if(!reservation||!outage||typeof reservation.data.resourceId!=='string'||outage.data.resourceId!==reservation.data.resourceId)throw missing();
        if(reservation.version!==reservationVersion||outage.version!==outageVersion||reservation.status!=='approved'||outage.status!=='active')throw stale();
        const [source]=await tx.select().from(items).where(and(...scope(tenantId,'church_resource'),eq(items.id,reservation.data.resourceId))).limit(1);
        const campusId=source?.data.campusId,zone=source?.data.campusTimeZone,category=source?.data.category;
        if(!source||typeof campusId!=='string'||typeof zone!=='string'||(category!=='room'&&category!=='equipment'))throw stale();
        const [campus]=await tx.select().from(items).where(and(...scope(tenantId,'church_campus'),eq(items.id,campusId),eq(items.status,'active'))).limit(1);
        if(!campus||campus.data.timeZone!==zone)throw stale();
        let originalWindow, outageWindow;
        try{originalWindow=churchResourceWindow(reservation.data,zone);outageWindow=churchEffectiveResourceOutage(outage.data);}
        catch{throw stale();}
        const snapshotMs=Date.now();
        if(originalWindow.setup<=snapshotMs||outageWindow.end<=snapshotMs||!churchResourceOutageOverlaps(outageWindow,originalWindow))throw stale();
        const candidates=await tx.select().from(items).where(and(...scope(tenantId,'church_resource'),eq(items.status,'active'),ne(items.id,source.id),
          sql`(${items.data} ->> 'campusId')=${campusId}`,sql`(${items.data} ->> 'campusTimeZone')=${zone}`,
          sql`(${items.data} ->> 'category')=${category}`,
        )).orderBy(asc(items.title),asc(items.id)).limit(listLimit+1);
        if(candidates.length>listLimit)throw new Refusal(409,'Too many same-campus resources to return a complete alternatives review.');
        const alternatives=[];
        // The approval guard reads only on this path; do not perform any write or copy reservation history.
        for(const candidate of candidates){
          try{
            await enforceChurchResourceReservation({tx,tenantId,slug,kind:'resource_reservation',
              next:{status:'approved',data:{...reservation.data,resourceId:candidate.id}},canManage:true,
              badState:message=>new Unavailable(message),notFound:()=>new Unavailable('Current resource records could not be verified.'),
              managerRequired:()=>new Unavailable('The resource approval check could not be verified.'),
            });
            alternatives.push({id:candidate.id,title:candidate.title,code:String(candidate.data.code??''),status:'clear' as const});
          }catch(e){
            if(!(e instanceof Unavailable))throw e;
            alternatives.push({id:candidate.id,title:candidate.title,code:String(candidate.data.code??''),status:'unavailable' as const,reason:e.message});
          }
        }
        return {reservationId,reservationVersion,outageId,outageVersion,checkedAt:new Date(snapshotMs).toISOString(),alternatives};
      });
    }catch(e){
      if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
      request.log.error('Church resource alternative review could not verify availability');
      return reply.code(503).send({error:'The availability review could not be confirmed. No booking changed.'});
    }
  });
}
