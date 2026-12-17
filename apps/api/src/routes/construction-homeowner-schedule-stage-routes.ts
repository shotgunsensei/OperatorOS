import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {and,desc,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {getHomeownerStageDocumentCandidates} from '../lib/industry/construction-closeout-store.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';

const slug='permit-warranty',type='construction_homeowner_schedule_draft_v1';
const url='/v1/modules/'+slug+'/projects/:projectId/homeowner-schedule-stage';
const uuid=z.string().uuid().transform(v=>v.toLowerCase()),version=z.number().int().positive().max(2_147_483_647);
const path=z.object({projectId:uuid}).strict(),empty=z.object({}).strict();
const label=z.string().trim().min(3).max(80).regex(/^[\p{L}\p{N} .,'’()&/+-]+$/u);
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const docSelection=z.object({id:uuid,sourceVersion:version,sha256:digest,label}).strict();
const docRequest=z.object({packetId:uuid,packetSha256:digest,selections:z.array(docSelection).min(1).max(8)}).strict();
const command=z.object({requestId:uuid,expectedProjectVersion:version,previousDraftId:uuid.nullable(),confirmed:z.literal(true),
  entries:z.array(z.object({milestoneId:uuid,expectedVersion:version,label,selectionPrompt:label.nullable()}).strict()).min(1).max(12),documents:docRequest.optional()}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;
type Scope={tenantId:string;projectId:string;actorId:string};
const sha=(value:string)=>createHash('sha256').update(value).digest('hex');
const hash=(value:unknown)=>sha(JSON.stringify(value));
const base=(s:Scope)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt));
const lock=(tx:Tx,s:Scope)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
const day=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&
  new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
class StageError extends Error{constructor(readonly status:404|409,message:string){super(message);}}
const missing=()=>new StageError(404,'Project or selected schedule source not found.');
const changed=()=>new StageError(409,'The project, milestone, or previous draft changed. Reload and review before staging.');
const noStore=async (_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
async function job(tx:Tx,s:Scope){
  const [row]=await tx.select().from(items).where(and(base(s),eq(items.id,s.projectId),eq(items.itemType,'industry_v1:project'))).limit(1);
  if(!row)throw missing();return row;
}
async function milestone(tx:Tx,s:Scope,id:string){
  const [row]=await tx.select().from(items).where(and(base(s),eq(items.id,id),eq(items.itemType,'industry_v1:crew_milestone'),
    sql`${items.data}->>'projectId'=${s.projectId}`)).limit(1);
  return row;
}
type Source={id:string;version:number;state:string;start:string;due:string};
type Display={label:string;selectionPrompt:string|null;plannedStart:string;plannedThrough:string};
type Facts={projectId:string;projectVersion:number;actorId:string;previousDraftId:string|null;previousSha256:string|null;
  sources:Source[];display:Display[];documents?:z.output<typeof docRequest>;released:false};
function view(r:Row){
  const {payload,sha256}=r.data;
  if(typeof payload!=='string'||typeof sha256!=='string'||sha(payload)!==sha256)throw new StageError(409,'The stored schedule preview could not be verified.');
  const saved=JSON.parse(payload) as Facts;
  if(saved.projectId!==r.data.projectId||saved.actorId!==r.createdByUserId||saved.released!==false)
    throw new StageError(409,'The stored schedule preview could not be verified.');
  return {id:r.id,sha256,stagedAt:r.createdAt.toISOString(),...saved};
}
const displayDocs=(docs:Facts['documents'])=>docs?.selections.map(s=>({label:s.label,availability:'reference_only' as const}))??[];
function docsExact(docs:NonNullable<Facts['documents']>,packet:Awaited<ReturnType<typeof getHomeownerStageDocumentCandidates>>){
  return packet?.id===docs.packetId&&packet.digest===docs.packetSha256&&new Set(docs.selections.map(d=>d.id)).size===docs.selections.length&&
    docs.selections.every(d=>packet.entries.some(p=>p.id===d.id&&p.sourceVersion===d.sourceVersion&&p.sha256===d.sha256));
}
function snapshot(r:Row):Source|null{
  const {start,due}=r.data;
  return ['scheduled','in_progress','complete'].includes(r.status)&&day(start)&&day(due)&&start<=due?
    {id:r.id,version:r.version,state:r.status,start,due}:null;
}
async function drafts(tx:Tx,s:Scope){
  const rows=await tx.select().from(items).where(and(base(s),eq(items.itemType,type),sql`${items.data}->>'projectId'=${s.projectId}`))
    .orderBy(desc(items.createdAt),desc(items.id)).limit(21);
  if(rows.length>20)throw new StageError(409,'This job reached the supported schedule preview history limit.');
  return rows;
}
export function registerConstructionHomeownerScheduleStage(app:FastifyInstance,manager:(r:unknown)=>boolean){
  const read=[requireTenantMember,requireTenantModuleAccess(slug)],write=[...read,requireTenantModuleWriteAccess];
  const reject=(reply:FastifyReply,status:number,error:string)=>reply.code(status).send({code:'PERMIT_HOMEOWNER_STAGE_REJECTED',error});
  for(const method of ['GET','POST'] as const)app.route({method,url,onRequest:noStore,preHandler:method==='GET'?read:write,
    ...(method==='POST'?{bodyLimit:8192}:{}),handler:async(r,reply)=>{
      if(!manager(r))return reject(reply,404,'Project or schedule preview not found.');
      const p=path.safeParse(r.params),b=method==='POST'?command.safeParse(r.body):null;
      if(!p.success||b?.success===false||!empty.safeParse(r.query).success)return reject(reply,400,'Check the exact reviewed schedule preview.');
      const a=r as unknown as {tenantContext:{tenantId:string};user:{id:string}};
      const s={projectId:p.data.projectId,tenantId:a.tenantContext.tenantId,actorId:a.user.id};
      try{
        const result=await db.transaction(async tx=>{
          await lock(tx,s);
          const project=await job(tx,s),rows=await drafts(tx,s),head=rows[0]?view(rows[0]):null;
          if(!b){
            const packet=await getHomeownerStageDocumentCandidates(tx,s);
            let current=!!head&&head.projectVersion===project.version;
            if(head&&current)for(const was of head.sources){
              const source=await milestone(tx,s,was.id);
              if(!source||hash(snapshot(source))!==hash(was)){current=false;break;}
            }
            if(head?.documents&&current&&!docsExact(head.documents,packet))current=false;
            const metadata=rows.map(view).map(v=>({id:v.id,sha256:v.sha256,stagedAt:v.stagedAt}));
            return {current:current&&head?{id:head.id,sha256:head.sha256,stagedAt:head.stagedAt,display:head.display,documents:displayDocs(head.documents),released:false}:null,
              history:metadata,documentCandidates:packet,status:!head?'not_staged':current?'staged_internal':'historical'};
          }
          const c=b.data,inputSha256=hash(c);
          const prior=rows.find(row=>row.data.requestId===c.requestId);
          if(prior){
            if(prior.createdByUserId!==s.actorId||prior.data.inputSha256!==inputSha256)throw changed();
            const v=view(prior);return {draft:{id:v.id,sha256:v.sha256,display:v.display,documents:displayDocs(v.documents),released:false},replayed:true};
          }
          if(project.version!==c.expectedProjectVersion||(head?.id??null)!==c.previousDraftId||rows.length>=20)throw changed();
          const unique=new Set<string>(),sources:Source[]=[],display:Display[]=[];
          for(const e of c.entries){
            if(unique.has(e.milestoneId))throw changed();
            unique.add(e.milestoneId);
            const source=await milestone(tx,s,e.milestoneId);if(!source)throw missing();
            const dates=snapshot(source);if(!dates||dates.version!==e.expectedVersion)throw changed();
            sources.push(dates);display.push({label:e.label,selectionPrompt:e.selectionPrompt,plannedStart:dates.start,plannedThrough:dates.due});
          }
          if(c.documents&&!docsExact(c.documents,await getHomeownerStageDocumentCandidates(tx,s)))throw changed();
          if(head&&hash(head.documents??null)===hash(c.documents??null)&&hash(head.sources)===hash(sources)&&hash(head.display)===hash(display)&&head.projectVersion===project.version)
            throw new StageError(409,'That exact internal preview is already staged.');
          const facts:Facts={projectId:s.projectId,projectVersion:project.version,actorId:s.actorId,previousDraftId:head?.id??null,
            previousSha256:head?.sha256??null,sources,display,...(c.documents?{documents:c.documents}:{}),released:false};
          const payload=JSON.stringify(facts);
          const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:type,
            title:'Internal homeowner schedule preview',status:'staged',createdByUserId:s.actorId,
            data:{projectId:s.projectId,requestId:c.requestId,inputSha256,payload,sha256:sha(payload)}}).returning();
          await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:type,entityId:saved.id,
            action:'permit_homeowner_schedule_staged_internally',metadata:{projectId:s.projectId,projectVersion:project.version}});
          return {draft:{id:saved.id,sha256:sha(payload),display,documents:displayDocs(c.documents),released:false},replayed:false};
        });
        return reply.code('replayed'in result&&!result.replayed?201:200).send(result);
      }catch(e){return e instanceof StageError?reject(reply,e.status,e.message):reject(reply,500,'The exact schedule preview could not be verified.');}
    }});
}
