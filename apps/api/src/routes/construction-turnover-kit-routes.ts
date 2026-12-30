import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import {constructionContract} from '../lib/industry/construction.js';
const slug='permit-warranty',kind='construction_turnover_kit_v1',path='/v1/modules/'+slug+'/projects/:projectId/turnover-items/:itemId/physical-kit';
const uuid=z.string().uuid(),text=(min:number,max:number)=>z.string().trim().min(min).max(max),day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v=>{const d=new Date(v+'T00:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===v;});
const params=z.object({projectId:uuid,itemId:uuid}).strict(),base=z.object({requestId:uuid,previousId:uuid.nullable(),expectedVersion:z.number().int().positive(),sourceSha256:z.string().regex(/^[a-f0-9]{64}$/)});
const planLine=z.object({label:text(2,100),category:z.enum(['key','manual','certificate','spare','accessory','other']),expected:z.number().int().min(1).max(1000)}).strict();
const countLine=z.object({index:z.number().int().min(0).max(11),ready:z.number().int().min(0).max(1000),reference:text(0,120),note:text(0,200)}).strict();
const command=z.discriminatedUnion('action',[
 base.extend({action:z.literal('plan'),location:text(2,140),lines:z.array(planLine).min(1).max(12)}).strict(),
 base.extend({action:z.literal('count'),countedOn:day,lines:z.array(countLine).min(1).max(12),confirmedActualCount:z.literal(true)}).strict(),
 base.extend({action:z.literal('review'),decision:z.enum(['accept','return']),note:text(4,300)}).strict(),
 base.extend({action:z.literal('withdraw'),note:text(4,300)}).strict()
]);
type Command=z.infer<typeof command>;type Row=typeof items.$inferSelect;type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Scope={tenantId:string;actorId:string;projectId:string;itemId:string};
const scope=(s:Scope,k:string)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,k),isNull(items.deletedAt));
const local=(s:Scope)=>and(scope(s,kind),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'itemId'=${s.itemId}`);
const itemScope=(s:Scope)=>and(scope(s,'industry_v1:closeout'),eq(items.id,s.itemId),sql`${items.data}->>'projectId'=${s.projectId}`);
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex'),norm=(v:string)=>v.trim().toLowerCase(),today=()=>new Date().toISOString().slice(0,10);
class Refused extends Error{}
async function verifyManager(tx:Tx,s:Scope){const q=await tx.execute<{role:string}>(sql`SELECT roster.role FROM tenant_users roster JOIN users u ON u.id=roster.user_id WHERE roster.tenant_id=${s.tenantId} AND roster.user_id=${s.actorId} AND roster.role IN ('owner','admin','member') AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user' FOR SHARE OF roster,u`);
 const m=await resolveTenantModuleAccess(s.actorId,s.tenantId,slug,{requireTenantGrants:true});if(q.rows.length!==1||!m.hasAccess||m.viaPlatformRole||!(m.accessLevel==='manager'||m.accessLevel==='user'&&['owner','admin'].includes(q.rows[0].role)))throw new Refused('Current manager scope unavailable.');}
const facts=z.object({projectId:uuid,itemId:uuid,actorId:uuid,command,nativeVersion:z.number().int().positive().nullable()}).strict();
async function context(tx:Tx,s:Scope){
 const [job]=await tx.select().from(items).where(and(scope(s,'industry_v1:project'),eq(items.id,s.projectId))).limit(1),[item]=await tx.select().from(items).where(itemScope(s)).limit(1);if(!job||!item)throw new Refused('Current turnover requirement unavailable.');
 const rows=await tx.select().from(items).where(local(s)).limit(41);if(rows.length>40)throw new Refused('Turnover kit history limit reached.');
 const all=rows.map(r=>{let f;try{f=facts.parse(JSON.parse(String(r.data.payload)));}catch{throw new Refused('Stored turnover kit history invalid.');}if(hash(f)!==r.data.sha256||r.version!==1||r.createdByUserId!==f.actorId||f.projectId!==s.projectId||f.itemId!==s.itemId||r.data.requestId!==f.command.requestId||r.status!==f.command.action)throw new Refused('Stored turnover kit history invalid.');return {id:r.id,at:r.createdAt.toISOString(),f};});
 const chain:typeof all=[];while(chain.length<all.length){const next=all.filter(e=>e.f.command.previousId===(chain.at(-1)?.id??null));if(next.length!==1||chain.includes(next[0]))throw new Refused('Stored turnover kit sequence invalid.');chain.push(next[0]);}
 if(new Set(chain.map(e=>e.f.command.requestId)).size!==chain.length)throw new Refused('Stored turnover kit request duplicated.');
 let plan:Extract<Command,{action:'plan'}>|undefined,count:Extract<Command,{action:'count'}>|undefined,accepted=false,withdrawn=false;
 for(const [i,e] of chain.entries()){const c=e.f.command,p=chain[i-1]?.f.command;
  if(accepted||withdrawn)throw new Refused('Stored turnover kit sequence invalid.');
  if(c.action==='plan'){if(plan||new Set(c.lines.map(l=>norm(l.label)+'|'+l.category)).size!==c.lines.length||e.f.nativeVersion!==null)throw new Refused('Stored turnover kit plan invalid.');plan=c;}
  else if(c.action==='count'){if(!plan||!(p?.action==='plan'||p?.action==='review'&&p.decision==='return')||c.lines.length!==plan.lines.length||new Set(c.lines.map(l=>l.index)).size!==c.lines.length||c.countedOn>e.at.slice(0,10)||e.f.nativeVersion!==null||c.lines.some(l=>!plan!.lines[l.index]||l.ready>plan!.lines[l.index].expected||l.ready>0&&!l.reference||l.ready<plan!.lines[l.index].expected&&l.note.trim().length<4))throw new Refused('Stored physical kit count invalid.');count=c;}
  else if(c.action==='review'){if(!count||p?.action!=='count'||e.f.actorId===chain[i-1].f.actorId)throw new Refused('Stored independent kit review invalid.');accepted=c.decision==='accept';if(accepted?e.f.nativeVersion===null||count.lines.some(l=>l.ready!==plan!.lines[l.index].expected):e.f.nativeVersion!==null)throw new Refused('Stored independent kit review invalid.');}
  else {if(!plan||e.f.nativeVersion!==null)throw new Refused('Stored kit withdrawal invalid.');withdrawn=true;}
 }
 const tail=chain.at(-1),c=tail?.f.command,sourceSha256=hash({projectId:s.projectId,projectVersion:job.version,itemId:item.id,version:item.version,title:item.title,status:item.status,due:item.data.due,note:item.data.note}),current=item.status==='open'&&job.status==='active'&&(!plan||plan.sourceSha256===sourceSha256)&&!accepted&&!withdrawn;
 return {item,chain,tail,plan,count,accepted,withdrawn,sourceSha256,canPlan:current&&!plan,canCount:current&&!!plan&&(c?.action==='plan'||c?.action==='review'&&c.decision==='return'),canReview:current&&c?.action==='count'&&tail?.f.actorId!==s.actorId,canWithdraw:!!plan&&!accepted&&!withdrawn&&item.status==='open'};
}
function view(s:Scope,b:Awaited<ReturnType<typeof context>>){return {projectId:s.projectId,itemId:s.itemId,version:b.item.version,status:b.item.status,sourceSha256:b.sourceSha256,canPlan:b.canPlan,canCount:b.canCount,canReview:b.canReview,canWithdraw:b.canWithdraw,accepted:b.accepted,withdrawn:b.withdrawn,location:b.plan?.location??null,lines:b.plan?.lines??[],count:b.count?.lines??[],history:b.chain.map(e=>({id:e.id,at:e.at,own:e.f.actorId===s.actorId,nativeVersion:e.f.nativeVersion,command:{...e.f.command,requestId:e.f.actorId===s.actorId?e.f.command.requestId:null}}))};}
async function save(tx:Tx,s:Scope,c:Command){
 const b=await context(tx,s),prior=b.chain.find(e=>e.f.command.requestId===c.requestId);if(prior){if(prior.f.actorId!==s.actorId||hash(prior.f.command)!==hash(c))throw new Refused('Original kit command changed.');return view(s,b);}
 if(c.expectedVersion!==b.item.version||c.sourceSha256!==b.sourceSha256||c.previousId!==(b.tail?.id??null)||b.chain.length>=40||!(c.action==='plan'?b.canPlan:c.action==='count'?b.canCount:c.action==='review'?b.canReview:b.canWithdraw))throw new Refused('Current turnover kit or requirement changed.');
 if(c.action==='plan'&&new Set(c.lines.map(l=>norm(l.label)+'|'+l.category)).size!==c.lines.length)throw new Refused('Record each actual required kit item once.');
 if(c.action==='count'&&(!b.plan||c.countedOn>today()||c.lines.length!==b.plan.lines.length||new Set(c.lines.map(l=>l.index)).size!==c.lines.length||c.lines.some(l=>!b.plan!.lines[l.index]||l.ready>b.plan!.lines[l.index].expected||l.ready>0&&!l.reference||l.ready<b.plan!.lines[l.index].expected&&l.note.trim().length<4)))throw new Refused('Count each exact planned item, record reference for every ready line and actual shortage reason for missing items.');
 let nativeVersion:number|null=null;
 if(c.action==='review'&&c.decision==='accept'){
  if(!b.plan||!b.count||b.count.lines.some(l=>l.ready!==b.plan!.lines[l.index].expected))throw new Refused('Record actual readiness for every planned item before acceptance; return missing items for correction.');
  const note=[String(b.item.data.note??''),'Independently reviewed internal turnover kit: '+b.plan.lines.length+' item types, '+b.count.lines.reduce((sum,l)=>sum+l.ready,0)+' counted units. Reference '+b.tail!.id+'.'].filter(Boolean).join('\\n');
  if(note.length>550)throw new Refused('Native requirement note is too long to append the internal kit reference; original evidence remains unchanged.');
  const data=constructionContract.closeout.parse({...b.item.data,note});constructionContract.closeout.validateState({status:'open',data},{status:b.item.status,data:b.item.data});
  const [saved]=await tx.update(items).set({data,version:b.item.version+1,updatedAt:new Date()}).where(and(itemScope(s),eq(items.version,b.item.version),eq(items.status,'open'))).returning();if(!saved)throw new Refused('Native turnover requirement changed.');nativeVersion=saved.version;
  await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:saved.itemType,entityId:saved.id,action:'permit-warranty_industry_updated',metadata:{moduleSlug:slug,status:'open'}});
 }
 const f={projectId:s.projectId,itemId:s.itemId,actorId:s.actorId,command:c,nativeVersion},[r]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:kind,title:'Internal physical turnover kit',status:c.action,createdByUserId:s.actorId,data:{projectId:s.projectId,itemId:s.itemId,requestId:c.requestId,payload:JSON.stringify(f),sha256:hash(f)}}).returning({id:items.id});
 await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:kind,entityId:r.id,action:'permit_turnover_kit_'+c.action,metadata:{projectId:s.projectId,itemId:s.itemId}});return view(s,await context(tx,s));
}
export function registerConstructionTurnoverKit(app:FastifyInstance,manager:(r:unknown)=>boolean){
 const read=[requireTenantMember,requireTenantModuleAccess(slug)],write=[...read,requireTenantModuleWriteAccess],noStore=async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
 for(const method of ['GET','POST'] as const)app.route({method,url:path,onRequest:noStore,preHandler:method==='GET'?read:write,...(method==='POST'?{bodyLimit:8192}:{}),handler:async(r,reply)=>{
  const a=r as unknown as {tenantContext:{tenantId:string;viaPlatformRole:boolean};user:{id:string}},p=params.safeParse(r.params),c=method==='POST'?command.safeParse(r.body):undefined;if(!manager(r)||a.tenantContext.viaPlatformRole)return reply.code(404).send({error:'Physical turnover kit unavailable.'});if(!p.success||c?.success===false||!z.object({}).strict().safeParse(r.query).success)return reply.code(400).send({error:'Check exact internal turnover kit action.'});
  const s={...p.data,tenantId:a.tenantContext.tenantId,actorId:a.user.id};try{return await db.transaction(async tx=>{await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);await verifyManager(tx,s);return c?.success?await save(tx,s,c.data):view(s,await context(tx,s));});}catch(e){if(e instanceof Refused)return reply.code(409).send({error:e.message});throw e;}
 }});
}
