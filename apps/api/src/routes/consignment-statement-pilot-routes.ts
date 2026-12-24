import type {FastifyInstance,FastifyRequest} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {moduleWorkflowItems as items,modules,tenants,tenantModules,tenantUserModuleAccess,tenantUsers,users} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,type TenantContext} from '../lib/tenant-auth.js';
import {consignmentPeriod,validateClosedSaleAdjustment} from '../lib/industry/consignment.js';
import {consignorPreviewArchive} from '../lib/industry/consignment-document-preview.js';
import {proveConsignmentRollForward} from '../lib/industry/consignment-roll-forward.js';

const slug='consignment',base='/v1/modules/'+slug+'/statement-pilot',limit=10_000;
const uuid=z.string().uuid().refine(v=>v===v.toLowerCase());
const bound=z.object({userId:uuid,membershipId:uuid}).strict();
const partyBound=bound.extend({consignorId:uuid});
const settings=z.object({tenantId:uuid,bookkeeper:bound,consignors:z.array(partyBound).min(1).max(100)}).strict()
  .refine(v=>new Set([v.bookkeeper.userId,...v.consignors.map(p=>p.userId)]).size===1+v.consignors.length)
  .refine(v=>new Set(v.consignors.map(p=>p.membershipId).concat(v.bookkeeper.membershipId)).size===1+v.consignors.length)
  .refine(v=>new Set(v.consignors.map(p=>p.consignorId)).size===v.consignors.length);
const query=z.object({version:z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).refine(v=>v<=2147483647)}).strict();
type Pilot=z.input<typeof settings>;
type Request=FastifyRequest&{tenantContext?:TenantContext;tenantModuleAccessLevel?:string;
  authSession?:{sessionType:string;tenantId?:string;moduleId?:string};user?:{id:string;status:string;deletedAt?:Date|null}};
const missing={error:'Exact archived statement is unavailable.'};
const changed={error:'The archived statement source could not be verified. No amounts were returned.'};
const boundFailure={error:'Consignment statement access could not be verified.'};

/**
 * Deliberately unmounted read-only pilot. This explicit server-side scope is
 * supplied by an isolated fixture/operator, never by the caller. Do not mount
 * on the real app before durable consent/bindings, lifecycle revocation,
 * session issuance and a central portal-only fence cover every other route.
 * A consignor must NOT have general module access in this pilot.
 */
export function registerConsignmentStatementPilotRoutes(app:FastifyInstance,raw?:Pilot) {
  if(!raw)return;
  const scope=settings.parse(raw);
  const parties=new Map(scope.consignors.map(v=>[v.userId,v]));
  app.get(base+'/:statementId',{onRequest:async(_,reply)=>{reply.header('Cache-Control','private, no-store');},
    preHandler:[requireTenantMember]},async(request,reply)=>{
    const {tenantContext:ctx,user,authSession}=request as Request;
    if(!ctx||ctx.tenantId!==scope.tenantId||ctx.status!=='active'||ctx.viaPlatformRole||!ctx.membershipRole||
      !user||user.status!=='active'||user.deletedAt||authSession?.sessionType!=='module'||
      authSession.moduleId!==slug||authSession.tenantId!==scope.tenantId)return reply.code(404).send(missing);
    const bookkeeper=user.id===scope.bookkeeper.userId,party=parties.get(user.id);
    if(!bookkeeper&&!party)return reply.code(404).send(missing);
    if(bookkeeper){
      if(ctx.membershipRole!=='member')return reply.code(404).send(missing);
      await requireTenantModuleAccess(slug)(request,reply);
      if(reply.sent)return;
      if((request as Request).tenantModuleAccessLevel!=='manager')return reply.code(404).send(missing);
    }else if(ctx.membershipRole!=='viewer')return reply.code(404).send(missing);
    const p=z.object({statementId:uuid}).strict().safeParse(request.params);
    const q=query.safeParse(request.query);
    if(!p.success||!q.success)return reply.code(400).send({error:'Choose one archived statement version.'});
    const tenantId=scope.tenantId,statementId=p.data.statementId;
    try{
      const result=await db.transaction(async tx=>{
        const bad=()=>({status:409 as const,body:changed}),none=()=>({status:404 as const,body:missing});
        // Recheck the current persisted binding even when the central
        // resolver cached a membership. Rejoining does not reactivate an old
        // pilot grant, and a broad module grant is incompatible with a portal.
        const membership=bookkeeper?scope.bookkeeper.membershipId:party!.membershipId;
        const member=await tx.select({id:tenantUsers.id,role:tenantUsers.role})
          .from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId))
          .innerJoin(tenants,eq(tenants.id,tenantUsers.tenantId))
          .where(and(eq(tenantUsers.tenantId,tenantId),eq(tenantUsers.userId,user.id),
            eq(users.status,'active'),eq(users.platformRole,'user'),isNull(users.deletedAt),eq(tenants.status,'active'))).limit(2);
        if(member.length!==1||member[0].id!==membership||member[0].role!==(bookkeeper?'member':'viewer'))return none();
        const module=await tx.select({id:modules.id,status:tenantModules.status,all:tenantModules.allowAllMembers})
          .from(tenantModules).innerJoin(modules,eq(modules.id,tenantModules.moduleId))
          .where(and(eq(tenantModules.tenantId,tenantId),eq(modules.slug,slug),
            eq(modules.status,'live'),isNull(modules.archivedAt))).limit(2);
        if(module.length!==1||module[0].status!=='enabled'||module[0].all!==false)return none();
        const grant=await tx.select({level:tenantUserModuleAccess.accessLevel}).from(tenantUserModuleAccess)
          .where(and(eq(tenantUserModuleAccess.tenantId,tenantId),eq(tenantUserModuleAccess.moduleId,module[0].id),
            eq(tenantUserModuleAccess.userId,user.id))).limit(2);
        if(grant.length!==1||grant[0].level!==(bookkeeper?'manager':'none'))return none();
        const lane=[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
        const closed=[...lane,eq(items.itemType,'industry_v1:period_statement'),eq(items.status,'closed')];
        const [archive]=await tx.select().from(items).where(and(...closed,eq(items.id,statementId))).limit(1);
        if(!archive||archive.version!==q.data.version)return none();
        const consignorId=archive.data.consignorId;
        if(typeof consignorId!=='string'||!scope.consignors.some(v=>v.consignorId===consignorId)||
          (!bookkeeper&&party!.consignorId!==consignorId)||(bookkeeper&&archive.createdByUserId===user.id))return none();
        const [activeParty]=await tx.select({id:items.id}).from(items).where(and(...lane,
          eq(items.itemType,'industry_v1:consignor'),eq(items.status,'active'),eq(items.id,consignorId))).limit(1);
        if(!activeParty)return none();
        const doc=consignorPreviewArchive(archive.data);
        if(!doc||doc.periodThrough>=new Date().toISOString().slice(0,10))return bad();
        const sameParty=sql`${items.data}->>'consignorId' = ${consignorId}`;
        const sameMonth=await tx.select({id:items.id}).from(items).where(and(...closed,sameParty,
          sql`${items.data}->>'month' = ${doc.month}`)).limit(2);
        if(sameMonth.length!==1||sameMonth[0].id!==statementId)return bad();
        const previousMonth=new Date(Date.parse(doc.periodStart)-86_400_000).toISOString().slice(0,7);
        const previous=await tx.select({id:items.id,closingCents:sql<unknown>`${items.data}->'closingCents'`}).from(items)
          .where(and(...closed,sameParty,sql`${items.data}->>'month' = ${previousMonth}`)).limit(2);
        if(previous.length>1)return bad();
        const ledger=await tx.select({id:items.id,status:items.status,data:items.data}).from(items)
          .where(and(...lane,sameParty,eq(items.itemType,'industry_v1:stock_item'),inArray(items.status,['sold','settled','sale_returned']),
            sql`${items.data}->>'saleDate' <= ${doc.periodThrough}`)).limit(limit+1);
        const adjustments=await tx.select({id:items.id,status:items.status,version:items.version,data:items.data}).from(items)
          .where(and(...lane,sameParty,eq(items.itemType,'industry_v1:period_adjustment'),
            sql`${items.data}->>'effectiveOn' <= ${doc.periodThrough}`)).limit(limit+1);
        if(ledger.length+adjustments.length>limit)return bad();
        // Validate the original closed sale link and immutable correction,
        // not merely an aggregate that happens to balance to the right cents.
        const correctionsOrigins=[...new Set(adjustments.map(a=>a.data.statementId))];
        if(correctionsOrigins.some(id=>!uuid.safeParse(id).success))return bad();
        const origins=correctionsOrigins.length?await tx.select({id:items.id,data:items.data}).from(items)
          .where(and(...closed,sameParty,inArray(items.id,correctionsOrigins.map(String)))):[];
        const saleById=new Map(ledger.map(s=>[s.id,s])),originById=new Map(origins.map(s=>[s.id,s]));
        const correctionsSales=new Set<string>(),correctionRefs=new Set<string>();
        for(const correction of adjustments) {
          const row=correction.data,sale=saleById.get(String(row.saleId)),origin=originById.get(String(row.statementId));
          const ref=typeof row.reference==='string'?row.reference.trim().toLowerCase():'';
          if(correction.status!=='recorded'||correction.version!==1||!sale||!origin||!consignorPreviewArchive(origin.data)||
            !ref||correctionRefs.has(ref)||correctionsSales.has(sale.id)||typeof row.effectiveOn!=='string'||
            !/^(?:19|20|21)\d{2}-(?:0[1-9]|1[0-2])-01$/.test(row.effectiveOn)||
            row.effectiveOn<consignmentPeriod(String(origin.data.month)).nextStart)return bad();
          try {
            if(validateClosedSaleAdjustment(row,origin.data,sale.data,new Date().toISOString().slice(0,10))!==row.originalShareCents)return bad();
          }catch{return bad();}
          correctionRefs.add(ref);
          correctionsSales.add(sale.id);
        }
        const proof=proveConsignmentRollForward({tenantId,consignorId},archive.data,ledger,adjustments,previous[0],0);
        if(!proof.verified)return bad();
        return {status:200 as const,body:{statementId,version:archive.version,month:doc.month,
          openingCents:doc.openingCents,salePayableCents:doc.salePayableCents,recordedPaidCents:doc.recordedPaidCents,
          recordedReturnCents:doc.recordedReturnCents,adjustmentCents:doc.adjustmentCents,closingCents:doc.closingCents,
          verified:true,role:bookkeeper?'bookkeeper':'consignor',disposition:'archived-records-only'}};
      },{isolationLevel:'repeatable read',accessMode:'read only'});
      return reply.code(result.status).send(result.body);
    }catch{
      request.log.error('Consignment statement pilot unavailable');
      return reply.code(503).send(boundFailure);
    }
  });
}
