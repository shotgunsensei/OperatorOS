// Internal actual equipment maintenance work, not automatic warranty coverage.
import {createHash} from 'node:crypto';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../../db.js';
import {moduleWorkflowItems as items,activityFeed} from '../../schema.js';
import {resolveTenantModuleAccess} from '../tenant-entitlements.js';
import {constructionEquipmentWarrantyEditionType,verifiesConstructionEquipmentEdition} from './construction-equipment-register-integrity.js';
import {isCurrentCloseoutInTransaction,ConstructionCloseoutError} from './construction-closeout-store.js';
import {constructionContract} from './construction.js';
const slug='permit-warranty',kind='construction_equipment_maintenance_work_v1';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Scope={tenantId:string;projectId:string;editionId:string;actorId:string};
const id=z.string().uuid(),sha=z.string().regex(/^[a-f0-9]{64}$/);
const day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v=>Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v);
const common=z.object({requestId:id,editionSha256:sha,sourceSha256:sha,previousId:id.nullable()});
export const equipmentMaintenanceCommand=z.discriminatedUnion('action',[
 common.extend({action:z.literal('plan'),ownerId:id,dueOn:day,requirementReference:z.string().trim().min(3).max(160),instructions:z.string().trim().min(4).max(400),confirmedWrittenWork:z.literal(true)}).strict(),
 common.extend({action:z.literal('report'),performedOn:day,reference:z.string().trim().min(3).max(160),finding:z.enum(['service_recorded','issue_observed']),note:z.string().trim().min(4).max(400),confirmedActual:z.literal(true)}).strict(),
 common.extend({action:z.literal('review'),decision:z.enum(['reviewed','return']),note:z.string().trim().min(4).max(400)}).strict(),
 common.extend({action:z.literal('refer'),dueOn:day,contact:z.string().trim().min(2).max(120),title:z.string().trim().min(2).max(160),note:z.string().trim().min(4).max(200),confirmedActualIssue:z.literal(true)}).strict(),
 common.extend({action:z.literal('withdraw'),note:z.string().trim().min(4).max(400)}).strict(),
]);
type Command=z.infer<typeof equipmentMaintenanceCommand>;
type Fact={projectId:string;editionId:string;actorId:string;ownerId:string;ownerName:string;command:Command;callbackId:string|null};
export class MaintenanceError extends Error{constructor(readonly status:404|409,message:string){super(message);}}
const missing=()=>new MaintenanceError(404,'Current equipment maintenance work not found.'),blocked=(m:string)=>new MaintenanceError(409,m);
const base=(s:Scope)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt));
const rows=(s:Scope)=>and(base(s),eq(items.itemType,kind),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'editionId'=${s.editionId}`);
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const norm=(v:string)=>v.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');
async function manager(tx:Tx,s:Scope,userId:string){
 const r=await tx.execute<{role:string;name:string}>(sql`SELECT roster.role,u.name FROM tenant_users roster JOIN users u ON u.id=roster.user_id WHERE roster.tenant_id=${s.tenantId} AND roster.user_id=${userId} AND roster.role IN ('owner','admin','member') AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user' FOR SHARE OF roster,u`);if(r.rows.length!==1)return null;
 await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a JOIN modules m ON m.id=a.module_id WHERE a.tenant_id=${s.tenantId} AND a.user_id=${userId} AND m.slug=${slug} FOR SHARE OF a`);
 const a=await resolveTenantModuleAccess(userId,s.tenantId,slug,{requireTenantGrants:true});return a.hasAccess&&!a.viaPlatformRole&&(a.accessLevel==='manager'||a.accessLevel==='user'&&['owner','admin'].includes(r.rows[0].role))?{id:userId,name:r.rows[0].name}:null;
}
async function context(tx:Tx,s:Scope){
 if(!await manager(tx,s,s.actorId))throw missing();
 const [asset]=await tx.select().from(items).where(and(base(s),eq(items.id,s.editionId),eq(items.itemType,constructionEquipmentWarrantyEditionType),sql`${items.data}->>'projectId'=${s.projectId}`)).limit(1);
 if(!asset||!verifiesConstructionEquipmentEdition(asset.data,asset.createdByUserId))throw missing();
 const current=[...(await tx.select().from(items).where(and(base(s),eq(items.itemType,constructionEquipmentWarrantyEditionType),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'assetTag'=${String(asset.data.assetTag)}`)).limit(21))].sort((a,b)=>Number(b.data.edition)-Number(a.data.edition));
 if(current.length>20||current.some(r=>!verifiesConstructionEquipmentEdition(r.data,r.createdByUserId)))throw blocked('Current asset edition invalid.');
 let sourceCurrent=false;try{sourceCurrent=current[0]?.id===asset.id&&await isCurrentCloseoutInTransaction(tx,s,String(asset.data.sourceId),String(asset.data.sourceSha256));}catch(e){if(!(e instanceof ConstructionCloseoutError))throw e;}
 const events=await tx.select().from(items).where(rows(s)).limit(81);if(events.length>80)throw blocked('Maintenance history limit reached.');
 const all=events.map(r=>{const p=r.data.payload;if(typeof p!=='string'||createHash('sha256').update(p).digest('hex')!==r.data.sha256||r.version!==1)throw blocked('Stored maintenance history invalid.');let f:Fact;try{f=JSON.parse(p);}catch{throw blocked('Stored maintenance history invalid.');}
  const c=equipmentMaintenanceCommand.safeParse(f?.command);if(!c.success||f.projectId!==s.projectId||f.editionId!==s.editionId||f.actorId!==r.createdByUserId||c.data.requestId!==r.data.requestId||c.data.action!==r.status||c.data.editionSha256!==asset.data.editionSha256||c.data.sourceSha256!==asset.data.sourceSha256)throw blocked('Stored maintenance history invalid.');return {id:r.id,at:r.createdAt.toISOString(),f:{...f,command:c.data}};});
 const chain:typeof all=[];while(chain.length<all.length){const next=all.filter(e=>e.f.command.previousId===(chain.at(-1)?.id??null));if(next.length!==1||chain.includes(next[0]))throw blocked('Stored maintenance sequence invalid.');chain.push(next[0]);}
 if(new Set(chain.map(e=>e.f.command.requestId)).size!==chain.length)throw blocked('Stored maintenance request repeated.');
 let plan:typeof all[number]|undefined;for(const [i,e] of chain.entries()){const f=e.f,c=f.command,p=chain[i-1]?.f.command;
  if(c.action==='plan'){if(f.ownerId!==c.ownerId||p&&!(p.action==='withdraw'||p.action==='refer'||p.action==='review'&&p.decision==='reviewed')||f.callbackId!==null)throw blocked('Stored maintenance history invalid.');plan=e;}
  else{if(!plan||f.ownerId!==plan.f.ownerId||f.ownerName!==plan.f.ownerName)throw blocked('Stored maintenance history invalid.');
   const allowed=c.action==='report'?f.actorId===f.ownerId&&(p?.action==='plan'||p?.action==='review'&&p.decision==='return'):c.action==='review'?f.actorId!==f.ownerId&&p?.action==='report':c.action==='refer'?f.actorId!==f.ownerId&&p?.action==='report'&&p.finding==='issue_observed':p?.action==='plan'||p?.action==='review'&&p.decision==='return'||p?.action==='report';
   if(!allowed||(c.action==='refer'?typeof f.callbackId!=='string':f.callbackId!==null))throw blocked('Stored maintenance history invalid.');
  }
 }
 const tail=chain.at(-1),c=tail?.f.command,active=!!plan&&c?.action!=='withdraw'&&c?.action!=='refer'&&!(c?.action==='review'&&c.decision==='reviewed'),ownerCurrent=!!plan&&!!await manager(tx,s,plan.f.ownerId);
 const canPlan=sourceCurrent&&!active&&chain.length<80,canReport=sourceCurrent&&ownerCurrent&&plan?.f.ownerId===s.actorId&&active&&(c?.action==='plan'||c?.action==='review'&&c.decision==='return'),canReview=sourceCurrent&&ownerCurrent&&plan?.f.ownerId!==s.actorId&&c?.action==='report',canRefer=canReview&&c?.action==='report'&&c.finding==='issue_observed',canWithdraw=active&&(c?.action==='plan'||c?.action==='review'&&c.decision==='return'||c?.action==='report');
 const candidates=[];if(canPlan){const m=await tx.execute<{id:string}>(sql`SELECT u.id FROM tenant_users r JOIN users u ON u.id=r.user_id WHERE r.tenant_id=${s.tenantId} AND r.role IN ('owner','admin','member') AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user' ORDER BY u.name,u.id LIMIT 101`);if(m.rows.length>100)throw blocked('Manager assignment list exceeds supported review limit.');for(const r of m.rows){const eligible=await manager(tx,s,r.id);if(eligible)candidates.push(eligible);}}
 return {asset,chain,tail,plan,sourceCurrent,canPlan,canReport,canReview,canRefer,canWithdraw,candidates};
}
function view(s:Scope,b:Awaited<ReturnType<typeof context>>){return {projectId:s.projectId,editionId:s.editionId,assetTag:b.asset.data.assetTag,equipment:b.asset.data.equipment,editionSha256:b.asset.data.editionSha256,sourceSha256:b.asset.data.sourceSha256,sourceCurrent:b.sourceCurrent,canPlan:b.canPlan,canReport:b.canReport,canReview:b.canReview,canRefer:b.canRefer,canWithdraw:b.canWithdraw,candidates:b.candidates,history:b.chain.map(e=>({id:e.id,at:e.at,own:e.f.actorId===s.actorId,ownerName:e.f.ownerName,callbackId:e.f.callbackId,command:{...e.f.command,requestId:e.f.actorId===s.actorId?e.f.command.requestId:null}}))};}
async function lock(tx:Tx,s:Scope){await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);}
export function readEquipmentMaintenance(s:Scope){return db.transaction(async tx=>{await lock(tx,s);return view(s,await context(tx,s));});}
export function writeEquipmentMaintenance(s:Scope,c:Command){return db.transaction(async tx=>{await lock(tx,s);return writeLocked(tx,s,c);});}
async function writeLocked(tx:Tx,s:Scope,c:Command,requireNew=false){const b=await context(tx,s),prior=b.chain.find(e=>e.f.command.requestId===c.requestId);
 if(prior){if(requireNew||prior.f.actorId!==s.actorId||hash(prior.f.command)!==hash(c))throw blocked('Original maintenance request differs.');return view(s,b);}
 if(c.previousId!==(b.tail?.id??null)||c.editionSha256!==b.asset.data.editionSha256||c.sourceSha256!==b.asset.data.sourceSha256||b.chain.length>=80||!(c.action==='plan'?b.canPlan:c.action==='report'?b.canReport:c.action==='review'?b.canReview:c.action==='refer'?b.canRefer:b.canWithdraw))throw blocked('The exact current maintenance work changed. Reload first.');
 const owner=c.action==='plan'?b.candidates.find(x=>x.id===c.ownerId):b.plan&&{id:b.plan.f.ownerId,name:b.plan.f.ownerName};if(!owner)throw blocked('Choose a current authorized responsible manager.');
 const now=new Date().toISOString().slice(0,10);let callbackId:string|null=null,reportKey:string|null=null;
 if(c.action==='plan'&&c.dueOn<now)throw blocked('Choose an actual internal follow-up date today or later.');
 if(c.action==='report'){
  if(c.performedOn>now||c.performedOn<String(b.asset.data.startsOn)||c.performedOn<(b.plan?.at.slice(0,10)??now)||b.chain.some(e=>e.f.command.action==='report'&&norm(e.f.command.reference)===norm(c.reference)))throw blocked('Use a distinct actual service reference and date, not a future, pre-plan or pre-installation report.');
 }
 if(c.action==='refer'){
  const report=b.tail?.f.command;if(report?.action!=='report'||report.finding!=='issue_observed'||c.dueOn<report.performedOn)throw blocked('Current actual observed issue and follow-up date required.');
  reportKey=norm(report.reference);
  const [duplicate]=await tx.select({id:items.id}).from(items).where(and(base(s),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.itemType} IN (${kind},'construction_warranty_clock_callback_v1')`,sql`${items.data}->>'reportKey'=${reportKey}`)).limit(1);if(duplicate)throw blocked('This actual report reference already has a linked native callback. Open that callback instead.');
  let data:ReturnType<typeof constructionContract.warranty.parse>;
  try{data=constructionContract.warranty.parse({projectId:s.projectId,reported:report.performedOn,due:c.dueOn,contact:c.contact,note:['Observed maintenance issue; actual service ref: '+report.reference,c.note].join('\n'),resolution:''});constructionContract.warranty.validateState({status:'reported',data});}catch{throw blocked('Actual reported callback details are invalid.');}
  const [callback]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:'industry_v1:warranty',status:'reported',title:c.title,createdByUserId:s.actorId,data}).returning({id:items.id});callbackId=callback.id;
  await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:'industry_v1:warranty',entityId:callback.id,action:slug+'_industry_created',metadata:{moduleSlug:slug,status:'reported'}});
 }
 const f:Fact={projectId:s.projectId,editionId:s.editionId,actorId:s.actorId,ownerId:owner.id,ownerName:owner.name,command:c,callbackId},payload=JSON.stringify(f);
 const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:kind,title:'Actual internal equipment maintenance work',status:c.action,createdByUserId:s.actorId,data:{projectId:s.projectId,editionId:s.editionId,requestId:c.requestId,...(reportKey?{reportKey}:{}),payload,sha256:createHash('sha256').update(payload).digest('hex')}}).returning({id:items.id});
 await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:kind,entityId:saved.id,action:'permit_equipment_maintenance_'+c.action,metadata:{projectId:s.projectId,editionId:s.editionId}});
 return view(s,await context(tx,s));
}

const workdayKind='construction_equipment_maintenance_report_group_v1';
const reportCommand=common.extend({action:z.literal('report'),performedOn:day,reference:z.string().trim().min(3).max(160),finding:z.enum(['service_recorded','issue_observed']),note:z.string().trim().min(4).max(400),confirmedActual:z.literal(true)}).strict();
export const maintenanceWorkdayCommand=z.object({requestId:id,confirmedActualReports:z.literal(true),reports:z.array(z.object({projectId:id,editionId:id,command:reportCommand}).strict()).min(2).max(8)}).strict();
type Workday=z.infer<typeof maintenanceWorkdayCommand>;
const workdayFact=z.object({actorId:id,command:maintenanceWorkdayCommand,reports:z.array(z.object({projectId:id,editionId:id,assetTag:z.string(),reportId:id,command:reportCommand}).strict()).min(2).max(8)}).strict();
type TenantScope=Pick<Scope,'tenantId'|'actorId'>;
const scoped=(s:TenantScope,projectId='',editionId=''):Scope=>({...s,projectId,editionId});
export async function readMaintenanceWorkday(s:TenantScope){return db.transaction(async tx=>{
 const scope=scoped(s);await lock(tx,scope);if(!await manager(tx,scope,s.actorId))throw missing();
 const cap=200,planned=await tx.select({data:items.data}).from(items).where(and(base(scope),eq(items.itemType,kind),eq(items.status,'plan'),sql`${items.data}->>'payload' IS NOT NULL`,sql`strpos(${items.data}->>'payload',${JSON.stringify('ownerId')+':'+JSON.stringify(s.actorId)}) > 0`)).limit(cap+1);
 if(planned.length>cap)throw blocked('Assigned maintenance candidate capacity exceeded.');const candidates=new Map<string,{projectId:string;editionId:string}>();let withheld=0;
 for(const r of planned){const p=id.safeParse(r.data.projectId),e=id.safeParse(r.data.editionId);if(!p.success||!e.success){withheld++;continue;}candidates.set(e.data,{projectId:p.data,editionId:e.data});}
 const work=[];for(const {projectId,editionId} of Array.from(candidates.values()).slice(0,60)){try{const b=await context(tx,scoped(s,projectId,editionId)),plan=b.plan?.f.command;if(b.canReport&&plan?.action==='plan'&&b.tail){const [project]=await tx.select({title:items.title}).from(items).where(and(base(scope),eq(items.itemType,'industry_v1:project'),eq(items.id,projectId))).limit(1);if(!project){withheld++;continue;}work.push({projectId,projectTitle:project.title,editionId,assetTag:String(b.asset.data.assetTag),equipment:String(b.asset.data.equipment),editionSha256:String(b.asset.data.editionSha256),sourceSha256:String(b.asset.data.sourceSha256),previousId:b.tail.id,dueOn:plan.dueOn,earliestOn:[String(b.asset.data.startsOn),b.plan!.at.slice(0,10)].sort().at(-1),requirementReference:plan.requirementReference,instructions:plan.instructions,returnedNote:b.tail.f.command.action==='review'?b.tail.f.command.note:null});}}catch(e){if(!(e instanceof MaintenanceError))throw e;withheld++;}}
 return {work:work.sort((a,b)=>a.dueOn.localeCompare(b.dueOn)),withheld,truncated:candidates.size>60};
});}
export async function applyMaintenanceWorkday(s:TenantScope,c:Workday){return db.transaction(async tx=>{
 const scope=scoped(s);await lock(tx,scope);if(!await manager(tx,scope,s.actorId))throw missing();
 if(new Set(c.reports.map(x=>x.editionId)).size!==c.reports.length||new Set(c.reports.map(x=>x.command.requestId)).size!==c.reports.length||new Set(c.reports.map(x=>norm(x.command.reference))).size!==c.reports.length||c.reports.some(x=>x.command.requestId===c.requestId||!x.command.previousId))throw blocked('Choose distinct exact equipment tasks, actual service references and requests.');
 const prior=await tx.select().from(items).where(and(base(scope),eq(items.itemType,workdayKind),sql`${items.data}->>'requestId'=${c.requestId}`)).limit(2);
 if(prior.length){if(prior.length!==1)throw blocked('Original maintenance group invalid.');const row=prior[0];let f;try{f=workdayFact.parse(JSON.parse(String(row.data.payload)));}catch{throw blocked('Original maintenance group invalid.');}if(row.createdByUserId!==s.actorId||row.version!==1||row.status!=='reported'||hash(f)!==row.data.sha256||f.actorId!==s.actorId||hash(f.command)!==hash(c)||f.reports.length!==c.reports.length||new Set(f.reports.map(x=>x.reportId)).size!==c.reports.length)throw blocked('Original maintenance group invalid.');
  for(const [i,a] of c.reports.entries()){const b=await context(tx,scoped(s,a.projectId,a.editionId)),r=f.reports[i],e=b.chain.find(x=>x.id===r.reportId);if(r.projectId!==a.projectId||r.editionId!==a.editionId||r.assetTag!==b.asset.data.assetTag||hash(r.command)!==hash(a.command)||!e||e.f.actorId!==s.actorId||e.f.ownerId!==s.actorId||hash(e.f.command)!==hash(a.command))throw blocked('Original assigned maintenance group could not be verified.');}
  return {receipt:{id:row.id,requestId:c.requestId,reports:f.reports},replayed:true};
 }
 const recorded=[];for(const a of c.reports){const v=await writeLocked(tx,scoped(s,a.projectId,a.editionId),a.command,true),r=v.history.at(-1);if(!r||!r.own||!v.sourceCurrent||r.command.action!=='report'||r.command.requestId!==a.command.requestId||r.command.reference!==a.command.reference||r.command.previousId!==a.command.previousId||r.command.finding!==a.command.finding||r.command.note!==a.command.note)throw blocked('Exact assigned maintenance report could not be verified.');recorded.push({projectId:a.projectId,editionId:a.editionId,assetTag:String(v.assetTag),reportId:r.id,command:a.command});}
 const fact={actorId:s.actorId,command:c,reports:recorded},[row]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:workdayKind,title:'Actual assigned equipment maintenance reports',status:'reported',createdByUserId:s.actorId,data:{requestId:c.requestId,payload:JSON.stringify(fact),sha256:hash(fact)}}).returning();
 return {receipt:{id:row.id,requestId:c.requestId,reports:recorded},replayed:false};
});}

const reviewWorkdayKind='construction_equipment_maintenance_review_group_v1';
const reviewWorkdayEntry=common.extend({action:z.literal('review'),decision:z.enum(['reviewed','return']),note:z.string().trim().min(4).max(400)}).strict();
export const maintenanceReviewWorkdayCommand=z.object({requestId:id,confirmedIndependentReview:z.literal(true),reviews:z.array(z.object({projectId:id,editionId:id,command:reviewWorkdayEntry}).strict()).min(2).max(8)}).strict();
type ReviewWorkday=z.infer<typeof maintenanceReviewWorkdayCommand>;
const reviewWorkdayFact=z.object({actorId:id,command:maintenanceReviewWorkdayCommand,reviews:z.array(z.object({projectId:id,editionId:id,assetTag:z.string(),reviewId:id,command:reviewWorkdayEntry}).strict()).min(2).max(8)}).strict();
export async function readMaintenanceReviewWorkday(s:TenantScope){return db.transaction(async tx=>{
 const scope=scoped(s);await lock(tx,scope);if(!await manager(tx,scope,s.actorId))throw missing();
 const cap=300,reported=await tx.select({data:items.data}).from(items).where(and(base(scope),eq(items.itemType,kind),eq(items.status,'report'))).orderBy(sql`${items.createdAt} DESC`).limit(cap+1);if(reported.length>cap)throw blocked('Independent maintenance candidate capacity exceeded; use individual equipment history.');
 const candidates=new Map<string,{projectId:string;editionId:string}>();let withheld=0;
 for(const r of reported){const p=id.safeParse(r.data.projectId),e=id.safeParse(r.data.editionId);if(!p.success||!e.success){withheld++;continue;}candidates.set(e.data,{projectId:p.data,editionId:e.data});}
 const work=[];for(const {projectId,editionId} of Array.from(candidates.values()).slice(0,60)){try{const b=await context(tx,scoped(s,projectId,editionId)),plan=b.plan?.f.command,report=b.tail?.f.command;if(b.canReview&&plan?.action==='plan'&&report?.action==='report'&&b.tail){const [project]=await tx.select({title:items.title}).from(items).where(and(base(scope),eq(items.itemType,'industry_v1:project'),eq(items.id,projectId))).limit(1);if(!project){withheld++;continue;}work.push({projectId,projectTitle:project.title,editionId,assetTag:String(b.asset.data.assetTag),equipment:String(b.asset.data.equipment),editionSha256:String(b.asset.data.editionSha256),sourceSha256:String(b.asset.data.sourceSha256),previousId:b.tail.id,ownerName:b.tail.f.ownerName,performedOn:report.performedOn,reference:report.reference,finding:report.finding,reportNote:report.note,requirementReference:plan.requirementReference,instructions:plan.instructions,canRefer:b.canRefer});}}catch(e){if(!(e instanceof MaintenanceError))throw e;withheld++;}}
 return {work,withheld,truncated:candidates.size>60};
});}
export async function applyMaintenanceReviewWorkday(s:TenantScope,c:ReviewWorkday){return db.transaction(async tx=>{
 const scope=scoped(s);await lock(tx,scope);if(!await manager(tx,scope,s.actorId))throw missing();
 if(new Set(c.reviews.map(x=>x.editionId)).size!==c.reviews.length||new Set(c.reviews.map(x=>x.command.requestId)).size!==c.reviews.length||c.reviews.some(x=>x.command.requestId===c.requestId||!x.command.previousId))throw blocked('Choose distinct exact equipment tasks, independent review requests.');
 const prior=await tx.select().from(items).where(and(base(scope),eq(items.itemType,reviewWorkdayKind),sql`${items.data}->>'requestId'=${c.requestId}`)).limit(2);
 if(prior.length){if(prior.length!==1)throw blocked('Original maintenance group invalid.');const row=prior[0];let f;try{f=reviewWorkdayFact.parse(JSON.parse(String(row.data.payload)));}catch{throw blocked('Original maintenance group invalid.');}if(row.createdByUserId!==s.actorId||row.version!==1||row.status!=='reviewed'||hash(f)!==row.data.sha256||f.actorId!==s.actorId||hash(f.command)!==hash(c)||f.reviews.length!==c.reviews.length||new Set(f.reviews.map(x=>x.reviewId)).size!==c.reviews.length)throw blocked('Original maintenance group invalid.');
  for(const [i,a] of c.reviews.entries()){const b=await context(tx,scoped(s,a.projectId,a.editionId)),r=f.reviews[i],e=b.chain.find(x=>x.id===r.reviewId);if(r.projectId!==a.projectId||r.editionId!==a.editionId||r.assetTag!==b.asset.data.assetTag||hash(r.command)!==hash(a.command)||!e||e.f.actorId!==s.actorId||e.f.ownerId===s.actorId||hash(e.f.command)!==hash(a.command))throw blocked('Original independent maintenance group could not be verified.');}
  return {receipt:{id:row.id,requestId:c.requestId,reviews:f.reviews},replayed:true};
 }
 const recorded=[];for(const a of c.reviews){const b=await context(tx,scoped(s,a.projectId,a.editionId));if(b.canRefer&&a.command.decision==='reviewed')throw blocked('An observed issue needs individual review or referral; return for correction or open the exact equipment maintenance record.');const v=await writeLocked(tx,scoped(s,a.projectId,a.editionId),a.command,true),r=v.history.at(-1);if(!r||!r.own||!v.sourceCurrent||r.command.action!=='review'||r.command.requestId!==a.command.requestId||r.command.previousId!==a.command.previousId||r.command.decision!==a.command.decision||r.command.note!==a.command.note)throw blocked('Exact independent maintenance review could not be verified.');recorded.push({projectId:a.projectId,editionId:a.editionId,assetTag:String(v.assetTag),reviewId:r.id,command:a.command});}
 const fact={actorId:s.actorId,command:c,reviews:recorded},[row]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:reviewWorkdayKind,title:'Independent actual equipment maintenance reviews',status:'reviewed',createdByUserId:s.actorId,data:{requestId:c.requestId,payload:JSON.stringify(fact),sha256:hash(fact)}}).returning();
 return {receipt:{id:row.id,requestId:c.requestId,reviews:recorded},replayed:false};
});}
