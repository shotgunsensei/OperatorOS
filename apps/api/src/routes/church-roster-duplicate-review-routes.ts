import type { FastifyInstance, FastifyReply } from 'fastify';
import { and,eq,inArray,or,sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db.js';
import { moduleWorkflowItems as items } from '../schema.js';
import { requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess } from '../lib/tenant-auth.js';
import { churchScope } from '../lib/industry/church-service-handoff.js';
import { planChurchRoster } from '../../../../packages/sdk/src/church-roster-import.js';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/roster-duplicate-review';
const version=z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).refine(n=>n<=2_147_483_647);
const selection=z.object({leftId:z.string().uuid(),leftVersion:version,rightId:z.string().uuid(),rightVersion:version}).strict();
const categories=[
  {label:'Account link history',kinds:['volunteer_identity_link'],fields:['volunteerId']},
  {label:'Coverage or staffing history',kinds:['coverage','coverage_receipt','volunteer_self_receipt','coverage_substitution','church_no_show_case'],
    fields:['volunteerId','previousVolunteerId','replacementVolunteerId','absentVolunteerId','backupVolunteerId']},
  {label:'Availability or skill history',kinds:['volunteer_blackout','volunteer_qualification'],fields:['volunteerId']},
  {label:'Adult staffed attendance history',kinds:['volunteer_attendance','church_adult_service_presence','church_adult_service_door_receipt'],
    fields:['volunteerId','rosterId','resultRosterId']},
] as const;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
async function referenceCategories(tx:Tx,tenantId:string,id:string){
  const found=await tx.selectDistinct({kind:items.itemType}).from(items).where(and(
    eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),
    or(...categories.map(category=>and(
      inArray(items.itemType,category.kinds.map(kind=>'industry_v1:'+kind)),
      or(...category.fields.map(field=>sql`(${items.data} ->> ${field})=${id}`)),
    ))),
  ));
  // Return only category presence. No source record, linked account ID, event, note, or other personal fields.
  return categories.filter(category=>category.kinds.some(kind=>found.some(row=>row.kind==='industry_v1:'+kind))).map(c=>c.label);
}
export async function registerChurchRosterDuplicateReviewRoutes(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
  app.get(base,{
    onRequest:async (_:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],
  },async(request,reply)=>{
    const missing=()=>reply.code(404).send({error:'No roster comparison is available to this account.'});
    const {tenantContext}=request as unknown as {tenantContext:{tenantId:string;membershipRole:string|null;viaPlatformRole:boolean}};
    if(!hasManagerAccess(request)||tenantContext.viaPlatformRole||!['owner','admin','member'].includes(tenantContext.membershipRole??''))return missing();
    const selected=selection.safeParse(request.query);
    if(!selected.success||selected.data.leftId===selected.data.rightId)return reply.code(400).send({error:'Select two distinct exact roster entries.'});
    const {leftId,rightId,leftVersion,rightVersion}=selected.data;
    const {tenantId}=tenantContext;
    try{
      return await db.transaction(async tx=>{
        const rows=await tx.select({id:items.id,version:items.version,name:items.title,status:items.status,
          team:sql<string|null>`case when jsonb_typeof(${items.data} -> 'team') = 'string' then ${items.data} ->> 'team' else null end`,createdAt:items.createdAt,
        }).from(items).where(and(...churchScope(tenantId,'volunteer'),inArray(items.id,[leftId,rightId])));
        const left=rows.find(row=>row.id===leftId),right=rows.find(row=>row.id===rightId);
        if(!left||!right)return missing();
        if(left.version!==leftVersion||right.version!==rightVersion)
          return reply.code(409).send({error:'A roster entry changed. Refresh and reselect both exact entries.'});
        let labelMatch:'same-import-label'|'different-import-label'|'unverified-label'='unverified-label';
        if(left.team!==null&&right.team!==null){
          try{
            labelMatch=planChurchRoster([{name:left.name,team:left.team}],[{name:right.name,team:right.team}])[0].action==='existing'
              ?'same-import-label':'different-import-label';
          }catch{/* Older unverifiable labels do not establish identity. */}
        }
        const first=await referenceCategories(tx,tenantId,leftId),second=await referenceCategories(tx,tenantId,rightId);
        return {left:{...left,referenceCategories:first},right:{...right,referenceCategories:second},labelMatch,
          consolidation:'blocked-no-stable-source',referenceCoverage:'selected-operational-history-only'};
      },{isolationLevel:'repeatable read',accessMode:'read only'});
    }catch{
      request.log.error('Church roster comparison unavailable');
      return reply.code(503).send({error:'The roster evidence could not be verified. No records were changed.'});
    }
  });
}
