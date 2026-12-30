import {createHash} from 'node:crypto';
import {and,desc,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../../db.js';
import {moduleWorkflowItems as items,activityFeed} from '../../schema.js';
import {resolveTenantModuleAccess} from '../tenant-entitlements.js';
import {constructionContract} from './construction.js';
import {ConstructionCloseoutError} from './construction-closeout-store.js';
const slug='permit-warranty',kind='construction_turnover_field_work_v1';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Scope={tenantId:string;actorId:string;projectId:string;itemId:string;manager:boolean};
const id=z.string().uuid(),version=z.number().int().positive(),sha=z.string().regex(/^[a-f0-9]{64}$/);
const common=z.object({requestId:id,previousId:id.nullable(),sourceSha256:sha});
export const turnoverFieldCommand=z.discriminatedUnion('action',[
 common.extend({action:z.literal('assign'),dispatchId:id,dispatchVersion:version,instructions:z.string().trim().min(3).max(300)}).strict(),
 common.extend({action:z.literal('submit'),reference:z.string().trim().min(3).max(120),observation:z.string().trim().min(3).max(220),confirmedActualPreparation:z.literal(true)}).strict(),
 common.extend({action:z.literal('review'),decision:z.enum(['accept','return']),note:z.string().trim().min(3).max(200)}).strict(),
 common.extend({action:z.literal('withdraw'),note:z.string().trim().min(3).max(200)}).strict(),
]);
type Command=z.infer<typeof turnoverFieldCommand>;
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const missing=()=>new ConstructionCloseoutError('PROJECT_NOT_FOUND','Current assigned turnover work not found.');
const conflict=(m:string)=>new ConstructionCloseoutError('VERSION_CONFLICT',m);
const base=(s:Scope,type:string)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,type),isNull(items.deletedAt));
const history=(s:Scope)=>and(base(s,kind),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'itemId'=${s.itemId}`);
const itemScope=(s:Scope)=>and(base(s,'industry_v1:closeout'),eq(items.id,s.itemId),sql`${items.data}->>'projectId'=${s.projectId}`);
async function member(tx:Tx,s:Scope,userId:string,manager=false){
 const q=await tx.execute<{role:string}>(sql`SELECT roster.role FROM tenant_users roster JOIN users u ON u.id=roster.user_id WHERE roster.tenant_id=${s.tenantId} AND roster.user_id=${userId} AND roster.role IN ('owner','admin','member') AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user' FOR SHARE OF roster,u`);
 if(q.rows.length!==1)return false;
 await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a JOIN modules m ON m.id=a.module_id WHERE a.tenant_id=${s.tenantId} AND a.user_id=${userId} AND m.slug=${slug} FOR SHARE OF a`);
 const a=await resolveTenantModuleAccess(userId,s.tenantId,slug,{requireTenantGrants:true});return a.hasAccess&&!a.viaPlatformRole&&['user','manager'].includes(a.accessLevel)&&(!manager||a.accessLevel==='manager'||['owner','admin'].includes(q.rows[0].role));
}
async function dispatches(tx:Tx,s:Scope){
 const q=await tx.execute<{id:string;version:number;workerId:string;workerName:string;title:string;endsAt:string}>(sql`
 SELECT d.id,d.version,u.id AS "workerId",u.name AS "workerName",d.title,d.data->>'endsAt' AS "endsAt"
 FROM module_workflow_items d JOIN module_workflow_items m ON m.id::text=d.data->>'milestoneId' AND m.tenant_id=d.tenant_id AND m.module_slug=d.module_slug AND m.item_type='industry_v1:crew_milestone' AND m.deleted_at IS NULL AND m.status IN ('scheduled','in_progress') AND m.data->>'projectId'=${s.projectId}
 JOIN users u ON u.id::text=d.data->>'assigneeId' AND u.status='active' AND u.deleted_at IS NULL
 WHERE d.tenant_id=${s.tenantId} AND d.module_slug=${slug} AND d.item_type='construction_crew_dispatch_v1' AND d.status='acknowledged' AND d.deleted_at IS NULL AND d.data->>'projectId'=${s.projectId} ORDER BY u.name,d.id LIMIT 51`);
 if(q.rows.length>50)throw conflict('Too many current crew assignments to verify.');
 const eligible=[];for(const r of q.rows)if(Date.parse(r.endsAt)>=Date.now()&&await member(tx,s,r.workerId))eligible.push(r);return eligible;
}
const factsSchema=z.object({projectId:id,itemId:id,actorId:id,workerId:id,workerName:z.string(),dispatchId:id,dispatchVersion:version,command:turnoverFieldCommand,nativeVersion:version.nullable()}).strict();
type Facts=z.infer<typeof factsSchema>;
async function context(tx:Tx,s:Scope){
 if(!await member(tx,s,s.actorId,s.manager))throw missing();
 const [job]=await tx.select().from(items).where(and(base(s,'industry_v1:project'),eq(items.id,s.projectId))).limit(1);
 const [item]=await tx.select().from(items).where(itemScope(s)).limit(1);if(!job||!item)throw missing();
 const rows=await tx.select().from(items).where(history(s)).limit(41);if(rows.length>40)throw conflict('Turnover work history limit reached.');
 const all=rows.map(r=>{let p;try{p=typeof r.data.payload==='string'?JSON.parse(r.data.payload):null;}catch{throw conflict('Stored turnover work is invalid.');}
  const parse=factsSchema.safeParse(p);if(!parse.success||hash(p)!==r.data.sha256||r.version!==1||p.projectId!==s.projectId||p.itemId!==s.itemId||p.actorId!==r.createdByUserId||p.command.requestId!==r.data.requestId||r.status!==p.command.action)throw conflict('Stored turnover work is invalid.');return {id:r.id,f:parse.data,at:r.createdAt.toISOString()};});
 const chain:typeof all=[];let last:string|null=null;
 while(true){const next=all.filter(e=>e.f.command.previousId===last);if(!next.length)break;if(next.length!==1||chain.includes(next[0]))throw conflict('Turnover work history is invalid.');chain.push(next[0]);last=next[0].id;}
 if(chain.length!==all.length||new Set(chain.map(e=>e.f.command.requestId)).size!==chain.length)throw conflict('Turnover work history is invalid.');
 let assignment:typeof all[number]|undefined,accepted=false;
 for(const [i,e] of chain.entries()){const c=e.f.command,prior=chain[i-1]?.f.command;
  if(accepted)throw conflict('Turnover work history is invalid.');
  if(c.action==='assign'){if(e.f.actorId===e.f.workerId||prior&&prior.action!=='withdraw'||c.dispatchId!==e.f.dispatchId||c.dispatchVersion!==e.f.dispatchVersion||e.f.nativeVersion!==null)throw conflict('Turnover work history is invalid.');assignment=e;}
  else{if(!assignment||e.f.workerId!==assignment.f.workerId||e.f.workerName!==assignment.f.workerName||e.f.dispatchId!==assignment.f.dispatchId||e.f.dispatchVersion!==assignment.f.dispatchVersion)throw conflict('Turnover work history is invalid.');
   const valid=c.action==='submit'?e.f.actorId===e.f.workerId&&(prior?.action==='assign'||prior?.action==='review'&&prior.decision==='return'):c.action==='review'?e.f.actorId!==e.f.workerId&&prior?.action==='submit':e.f.actorId!==e.f.workerId&&prior?.action!=='withdraw';
   if(!valid||c.action!=='withdraw'&&c.sourceSha256!==assignment.f.command.sourceSha256)throw conflict('Turnover work history is invalid.');
   accepted=c.action==='review'&&c.decision==='accept';if(accepted?!e.f.nativeVersion:e.f.nativeVersion!==null)throw conflict('Turnover work history is invalid.');
  }
 }
 const tail=chain.at(-1),c=tail?.f.command,active=!!assignment&&c?.action!=='withdraw'&&!accepted;
 const sourceSha256=hash({projectId:job.id,projectVersion:job.version,itemId:item.id,itemVersion:item.version,title:item.title,status:item.status,due:item.data.due,note:item.data.note});
 const open=item.status==='open'&&job.status==='active',current=active&&assignment?.f.command.sourceSha256===sourceSha256;
 if(!s.manager&&(!active||assignment?.f.workerId!==s.actorId))throw missing();
 const roster=await dispatches(tx,s),workerCurrent=!!assignment&&roster.some(r=>r.id===assignment!.f.dispatchId&&r.version===assignment!.f.dispatchVersion&&r.workerId===assignment!.f.workerId);
 return {job,item,chain,tail,assignment,sourceSha256,roster:s.manager&&open&&!active&&!accepted?roster.filter(r=>r.workerId!==s.actorId):[],canAssign:s.manager&&open&&!active&&!accepted,canSubmit:assignment?.f.workerId===s.actorId&&open&&current&&workerCurrent&&(c?.action==='assign'||c?.action==='review'&&c.decision==='return'),canReview:s.manager&&open&&current&&assignment?.f.workerId!==s.actorId&&c?.action==='submit',canWithdraw:s.manager&&active&&assignment?.f.workerId!==s.actorId,accepted};
}
function view(s:Scope,b:Awaited<ReturnType<typeof context>>){
 // Workers see only their current assignment chain, not prior assignees.
 const entries=s.manager?b.chain:b.chain.slice(b.chain.findIndex(e=>e.id===b.assignment?.id));
 return {projectId:s.projectId,itemId:s.itemId,title:b.item.title,due:b.item.data.due,status:b.item.status,sourceSha256:b.sourceSha256,canAssign:b.canAssign,canSubmit:b.canSubmit,canReview:b.canReview,canWithdraw:b.canWithdraw,accepted:b.accepted,candidates:b.roster,entries:entries.map(e=>({id:e.id,at:e.at,workerName:e.f.workerName,own:e.f.actorId===s.actorId,nativeVersion:s.manager?e.f.nativeVersion:null,command:e.f.actorId===s.actorId?e.f.command:{...e.f.command,requestId:null}}))};
}
async function lock(tx:Tx,s:Scope){await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);}
export async function readTurnoverFieldWork(s:Scope){return db.transaction(async tx=>{await lock(tx,s);return view(s,await context(tx,s));});}
// A personal desk discovers only the authenticated worker's prior assignment
// candidates. The existing exact native context must still prove current ownership.
export async function listMyTurnoverFieldWork(s:Omit<Scope,'projectId'|'itemId'|'manager'>){return db.transaction(async tx=>{
 const root:Scope={...s,projectId:'',itemId:'',manager:false};await lock(tx,root);if(!await member(tx,root,s.actorId))throw missing();
 const limit=60,marker='"workerId":'+JSON.stringify(s.actorId);
 const rows=await tx.select().from(items).where(and(base(root,kind),eq(items.status,'assign'),sql`strpos(${items.data}->>'payload', ${marker})>0`)).orderBy(desc(items.createdAt),items.id).limit(limit+1);
 const seen=new Set<string>(),work=[];let withheld=0;
 for(const row of rows.slice(0,limit)){
  let fact:Facts;try{fact=factsSchema.parse(JSON.parse(String(row.data.payload)));}catch{continue;}
  if(fact.workerId!==s.actorId||fact.command.action!=='assign'||fact.actorId!==row.createdByUserId||hash(JSON.parse(String(row.data.payload)))!==row.data.sha256||row.version!==1||fact.projectId!==row.data.projectId||fact.itemId!==row.data.itemId)continue;
  const key=fact.projectId+':'+fact.itemId;if(seen.has(key))continue;seen.add(key);
  try{
   const b=await context(tx,{...root,projectId:fact.projectId,itemId:fact.itemId}),a=b.assignment,c=b.tail?.f.command;
   if(!a||a.f.workerId!==s.actorId||a.f.command.action!=='assign'||!c||c.action==='withdraw'||b.accepted)continue;
   const stage=b.canSubmit?(c.action==='review'?'returned':'ready'):c.action==='submit'&&a.f.command.sourceSha256===b.sourceSha256&&b.job.status==='active'&&b.item.status==='open'?'awaiting_review':'needs_manager';
   work.push({projectId:b.job.id,projectTitle:b.job.title,itemId:b.item.id,title:b.item.title,due:String(b.item.data.due??''),sourceSha256:b.sourceSha256,tailId:b.tail!.id,instructions:a.f.command.instructions,stage,canSubmit:b.canSubmit});
  }catch(e){if(!(e instanceof ConstructionCloseoutError))throw e;withheld++;}
 }
 work.sort((a,b)=>a.due.localeCompare(b.due)||a.title.localeCompare(b.title)||a.itemId.localeCompare(b.itemId));
 return {work,withheld,truncated:rows.length>limit};
});}
// The manager desk reuses exactly the same independent review predicate as
// the per-item native action. Recorded historical and changed sources are withheld.
export async function listTurnoverPreparationReview(s:Omit<Scope,'projectId'|'itemId'|'manager'>){return db.transaction(async tx=>{
 const root:Scope={...s,projectId:'',itemId:'',manager:true};await lock(tx,root);if(!await member(tx,root,s.actorId,true))throw missing();
 const limit=60,rows=await tx.select().from(items).where(and(base(root,kind),eq(items.status,'submit'))).orderBy(desc(items.createdAt),items.id).limit(limit+1);
 const seen=new Set<string>(),work=[];let withheld=0;
 for(const row of rows.slice(0,limit)){
  let fact:Facts;try{fact=factsSchema.parse(JSON.parse(String(row.data.payload)));}catch{withheld++;continue;}
  if(fact.command.action!=='submit'||fact.actorId!==row.createdByUserId||fact.actorId!==fact.workerId||hash(JSON.parse(String(row.data.payload)))!==row.data.sha256||row.version!==1||fact.projectId!==row.data.projectId||fact.itemId!==row.data.itemId){withheld++;continue;}
  const key=fact.projectId+':'+fact.itemId;if(seen.has(key))continue;seen.add(key);
  try{const b=await context(tx,{...root,projectId:fact.projectId,itemId:fact.itemId}),tail=b.tail,c=tail?.f.command;
   if(!b.canReview||!tail||c?.action!=='submit'||tail.f.workerId===s.actorId)continue;
   work.push({projectId:b.job.id,projectTitle:b.job.title,itemId:b.item.id,title:b.item.title,due:String(b.item.data.due??''),sourceSha256:b.sourceSha256,tailId:tail.id,workerName:tail.f.workerName,submittedAt:tail.at,reference:c.reference,observation:c.observation});
  }catch(e){if(!(e instanceof ConstructionCloseoutError))throw e;withheld++;}
 }
 work.sort((a,b)=>a.due.localeCompare(b.due)||a.submittedAt.localeCompare(b.submittedAt)||a.itemId.localeCompare(b.itemId));
 return {work,withheld,truncated:rows.length>limit};
});}
export async function saveTurnoverFieldWork(s:Scope,c:Command){return db.transaction(async tx=>{await lock(tx,s);return saveTurnoverFieldWorkLocked(tx,s,c);});}
async function saveTurnoverFieldWorkLocked(tx:Tx,s:Scope,c:Command,requireNew=false){
 const b=await context(tx,s),prior=b.chain.find(e=>e.f.command.requestId===c.requestId);
 if(prior){if(requireNew||prior.f.actorId!==s.actorId||hash(prior.f.command)!==hash(c))throw conflict('Original work request changed.');return view(s,b);}
 if(c.previousId!==(b.tail?.id??null)||c.sourceSha256!==b.sourceSha256||b.chain.length>=40||!(c.action==='assign'?b.canAssign:c.action==='submit'?b.canSubmit:c.action==='review'?b.canReview:b.canWithdraw))throw conflict('Current work or native requirement changed. Reload before continuing.');
 const worker=c.action==='assign'?b.roster.find(r=>r.id===c.dispatchId&&r.version===c.dispatchVersion):b.assignment&&{id:b.assignment.f.dispatchId,version:b.assignment.f.dispatchVersion,workerId:b.assignment.f.workerId,workerName:b.assignment.f.workerName};
 if(!worker)throw conflict('Current crew assignment unavailable.');
 let nativeVersion:number|null=null;
 if(c.action==='review'&&c.decision==='accept'){
  const proof=b.tail?.f.command;if(proof?.action!=='submit')throw conflict('Actual prepared reference needed.');
  const note=[String(b.item.data.note??''),'Reviewed preparation ref: '+proof.reference+' · '+proof.observation].filter(Boolean).join('\n');
  if(note.length>550)throw conflict('The existing instruction and actual proof exceed the native note limit. Return for a shorter reference; original instructions will not be overwritten.');
  const data=constructionContract.closeout.parse({...b.item.data,note});constructionContract.closeout.validateState({status:'open',data},{status:b.item.status,data:b.item.data});
  const [saved]=await tx.update(items).set({data,version:b.item.version+1,updatedAt:new Date()}).where(and(itemScope(s),eq(items.version,b.item.version),eq(items.status,'open'))).returning();if(!saved)throw conflict('Native requirement changed.');nativeVersion=saved.version;
  await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:saved.itemType,entityId:saved.id,action:'permit-warranty_industry_updated',metadata:{moduleSlug:slug,status:'open'}});
 }
 const facts:Facts={projectId:s.projectId,itemId:s.itemId,actorId:s.actorId,workerId:worker.workerId,workerName:worker.workerName,dispatchId:worker.id,dispatchVersion:worker.version,command:c,nativeVersion};
 const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:kind,title:'Assigned turnover preparation',status:c.action,createdByUserId:s.actorId,data:{projectId:s.projectId,itemId:s.itemId,requestId:c.requestId,payload:JSON.stringify(facts),sha256:hash(facts)}}).returning({id:items.id});
 await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:kind,entityId:saved.id,action:'permit_turnover_preparation_'+c.action,metadata:{projectId:s.projectId,itemId:s.itemId}});
 return view(s,await context(tx,s));
}

const groupKind='construction_turnover_field_assignment_group_v1';
export const turnoverAssignmentGroupCommand=z.object({requestId:id,dispatchId:id,dispatchVersion:version,confirmedActualAssignments:z.literal(true),assignments:z.array(common.extend({itemId:id,instructions:z.string().trim().min(3).max(300)}).strict()).min(2).max(10)}).strict();
type Group=z.infer<typeof turnoverAssignmentGroupCommand>;
const groupScope=(s:Scope)=>and(base(s,groupKind),sql`${items.data}->>'projectId'=${s.projectId}`);
const groupFact=z.object({projectId:id,actorId:id,command:turnoverAssignmentGroupCommand,assignments:z.array(z.object({itemId:id,title:z.string(),assignmentId:id,workerName:z.string(),sourceSha256:sha,requestId:id,instructions:z.string()}).strict()).min(2).max(10)}).strict();
async function groupProject(tx:Tx,s:Scope){if(!s.manager||!await member(tx,s,s.actorId,true))throw missing();const [job]=await tx.select().from(items).where(and(base(s,'industry_v1:project'),eq(items.id,s.projectId))).limit(1);if(!job)throw missing();return job;}
export async function readTurnoverAssignmentGroup(s:Scope){return db.transaction(async tx=>{
 await lock(tx,s);const job=await groupProject(tx,s);if(job.status!=='active')return {projectId:job.id,requirements:[],crew:[],truncated:false,withheld:0};
 const limit=60,open=await tx.select().from(items).where(and(base(s,'industry_v1:closeout'),eq(items.status,'open'),sql`${items.data}->>'projectId'=${s.projectId}`)).orderBy(items.title,items.id).limit(limit+1);
 const requirements=[];let withheld=0;for(const item of open.slice(0,limit)){try{const b=await context(tx,{...s,itemId:item.id});if(b.canAssign&&b.roster.length)requirements.push({itemId:item.id,title:item.title,due:String(item.data.due??''),sourceSha256:b.sourceSha256,previousId:b.tail?.id??null});}catch(e){if(!(e instanceof ConstructionCloseoutError))throw e;withheld++;}}
 const crew=(await dispatches(tx,s)).filter(r=>r.workerId!==s.actorId).map(({id,version,workerName,title,endsAt})=>({id,version,workerName,title,endsAt}));
 return {projectId:job.id,requirements,crew,truncated:open.length>limit,withheld};
});}
function groupReceipt(s:Scope,row:typeof items.$inferSelect,c:Group){
 let raw;try{raw=JSON.parse(String(row.data.payload));}catch{throw conflict('Original assignment group receipt invalid.');}
 const fact=groupFact.safeParse(raw);if(!fact.success||row.createdByUserId!==s.actorId||row.version!==1||row.status!=='recorded'||hash(raw)!==row.data.sha256||fact.data.projectId!==s.projectId||fact.data.actorId!==s.actorId||row.data.commandSha256!==hash(c)||hash(fact.data.command)!==hash(c)||fact.data.assignments.length!==c.assignments.length||new Set(fact.data.assignments.map(a=>a.assignmentId)).size!==c.assignments.length||c.assignments.some((a,i)=>{const r=fact.data.assignments[i];return r.itemId!==a.itemId||r.requestId!==a.requestId||r.sourceSha256!==a.sourceSha256||r.instructions!==a.instructions;}))throw conflict('Original assignment group receipt invalid.');
 return {id:row.id,projectId:s.projectId,requestId:c.requestId,dispatchId:c.dispatchId,dispatchVersion:c.dispatchVersion,assignments:fact.data.assignments};
}
export async function applyTurnoverAssignmentGroup(s:Scope,c:Group){return db.transaction(async tx=>{
 await lock(tx,s);await groupProject(tx,s);
 if(new Set(c.assignments.map(a=>a.itemId)).size!==c.assignments.length||new Set(c.assignments.map(a=>a.requestId)).size!==c.assignments.length||c.assignments.some(a=>a.requestId===c.requestId))throw conflict('Choose distinct open requirements and original requests.');
 const prior=await tx.select().from(items).where(and(groupScope(s),sql`${items.data}->>'requestId'=${c.requestId}`)).limit(2);
 if(prior.length){if(prior.length!==1)throw conflict('Original assignment group receipt invalid.');return {receipt:groupReceipt(s,prior[0],c),replayed:true};}
 const assigned=[];for(const a of c.assignments){const cmd=turnoverFieldCommand.parse({action:'assign',requestId:a.requestId,previousId:a.previousId,sourceSha256:a.sourceSha256,dispatchId:c.dispatchId,dispatchVersion:c.dispatchVersion,instructions:a.instructions});
  const v=await saveTurnoverFieldWorkLocked(tx,{...s,itemId:a.itemId},cmd,true),r=v.entries.find(e=>e.own&&e.command.requestId===a.requestId&&e.command.action==='assign');
  if(!r||v.itemId!==a.itemId||v.sourceSha256!==a.sourceSha256)throw conflict('Exact assigned requirement could not be verified.');assigned.push({itemId:a.itemId,title:v.title,assignmentId:r.id,workerName:r.workerName,sourceSha256:a.sourceSha256,requestId:a.requestId,instructions:a.instructions});
 }
 const fact={projectId:s.projectId,actorId:s.actorId,command:c,assignments:assigned},[row]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:groupKind,title:'Actual turnover preparation assignment group',status:'recorded',createdByUserId:s.actorId,data:{projectId:s.projectId,requestId:c.requestId,commandSha256:hash(c),payload:JSON.stringify(fact),sha256:hash(fact)}}).returning();
 return {receipt:groupReceipt(s,row,c),replayed:false};
});}

const submitGroupKind='construction_turnover_field_submit_group_v1';
export const turnoverSubmitGroupCommand=z.object({requestId:id,confirmedActualPreparations:z.literal(true),submissions:z.array(common.extend({itemId:id,reference:z.string().trim().min(3).max(120),observation:z.string().trim().min(3).max(220)}).strict()).min(2).max(10)}).strict();
type SubmitGroup=z.infer<typeof turnoverSubmitGroupCommand>;
const submitGroupFact=z.object({projectId:id,actorId:id,command:turnoverSubmitGroupCommand,submissions:z.array(z.object({itemId:id,title:z.string(),submissionId:id,sourceSha256:sha,requestId:id,reference:z.string(),observation:z.string()}).strict()).min(2).max(10)}).strict();
function submitGroupReceipt(s:Scope,row:typeof items.$inferSelect,c:SubmitGroup){
 let raw;try{raw=JSON.parse(String(row.data.payload));}catch{throw conflict('Original preparation group receipt invalid.');}
 const fact=submitGroupFact.safeParse(raw);if(!fact.success||row.createdByUserId!==s.actorId||row.version!==1||row.status!=='recorded'||hash(raw)!==row.data.sha256||fact.data.projectId!==s.projectId||fact.data.actorId!==s.actorId||row.data.commandSha256!==hash(c)||hash(fact.data.command)!==hash(c)||fact.data.submissions.length!==c.submissions.length||new Set(fact.data.submissions.map(a=>a.submissionId)).size!==c.submissions.length||c.submissions.some((a,i)=>{const r=fact.data.submissions[i];return r.itemId!==a.itemId||r.requestId!==a.requestId||r.sourceSha256!==a.sourceSha256||r.reference!==a.reference||r.observation!==a.observation;}))throw conflict('Original preparation group receipt invalid.');
 return {id:row.id,projectId:s.projectId,requestId:c.requestId,submissions:fact.data.submissions};
}
export async function applyTurnoverSubmitGroup(s:Scope,c:SubmitGroup){return db.transaction(async tx=>{
 // A group is always the actor's own worker action, even if that actor can manage other work.
 const root={...s,manager:false};await lock(tx,root);if(!await member(tx,root,s.actorId))throw missing();
 if(new Set(c.submissions.map(a=>a.itemId)).size!==c.submissions.length||new Set(c.submissions.map(a=>a.requestId)).size!==c.submissions.length||c.submissions.some(a=>a.requestId===c.requestId))throw conflict('Choose distinct assigned open requirements and original requests.');
 const prior=await tx.select().from(items).where(and(base(root,submitGroupKind),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'requestId'=${c.requestId}`)).limit(2);
 if(prior.length){
  if(prior.length!==1)throw conflict('Original preparation group receipt invalid.');
  const receipt=submitGroupReceipt(root,prior[0],c);
  // Keep the existing worker history boundary: an old assignment or reassignment
  // does not become newly readable merely because it was part of a group.
  for(const a of receipt.submissions){const b=await context(tx,{...root,itemId:a.itemId});if(b.assignment?.f.workerId!==s.actorId||!b.chain.slice(b.chain.findIndex(e=>e.id===b.assignment?.id)).some(e=>e.id===a.submissionId&&e.f.actorId===s.actorId))throw missing();}
  return {receipt,replayed:true};
 }
 const submitted=[];for(const a of c.submissions){const cmd=turnoverFieldCommand.parse({action:'submit',requestId:a.requestId,previousId:a.previousId,sourceSha256:a.sourceSha256,reference:a.reference,observation:a.observation,confirmedActualPreparation:true});
  const v=await saveTurnoverFieldWorkLocked(tx,{...root,itemId:a.itemId},cmd,true),r=v.entries.find(e=>e.own&&e.command.requestId===a.requestId&&e.command.action==='submit');
  if(!r||v.itemId!==a.itemId||v.sourceSha256!==a.sourceSha256||v.accepted)throw conflict('Exact actual preparation could not be verified.');submitted.push({itemId:a.itemId,title:v.title,submissionId:r.id,sourceSha256:a.sourceSha256,requestId:a.requestId,reference:a.reference,observation:a.observation});
 }
 const fact={projectId:s.projectId,actorId:s.actorId,command:c,submissions:submitted},[row]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:submitGroupKind,title:'Actual assigned turnover preparation submission group',status:'recorded',createdByUserId:s.actorId,data:{projectId:s.projectId,requestId:c.requestId,commandSha256:hash(c),payload:JSON.stringify(fact),sha256:hash(fact)}}).returning();
 return {receipt:submitGroupReceipt(root,row,c),replayed:false};
});}

const reviewGroupKind='construction_turnover_field_review_group_v1';
export const turnoverReviewGroupCommand=z.object({requestId:id,confirmedIndependentReviews:z.literal(true),reviews:z.array(common.extend({itemId:id,decision:z.enum(['accept','return']),note:z.string().trim().min(3).max(200)}).strict()).min(2).max(10)}).strict();
type ReviewGroup=z.infer<typeof turnoverReviewGroupCommand>;
const reviewGroupFact=z.object({projectId:id,actorId:id,command:turnoverReviewGroupCommand,reviews:z.array(z.object({itemId:id,title:z.string(),reviewId:id,sourceSha256:sha,requestId:id,previousId:id,decision:z.enum(['accept','return']),note:z.string(),nativeVersion:version.nullable()}).strict()).min(2).max(10)}).strict();
function reviewGroupReceipt(s:Scope,row:typeof items.$inferSelect,c:ReviewGroup){
 let raw;try{raw=JSON.parse(String(row.data.payload));}catch{throw conflict('Original independent review group receipt invalid.');}
 const fact=reviewGroupFact.safeParse(raw);if(!fact.success||row.createdByUserId!==s.actorId||row.version!==1||row.status!=='recorded'||hash(raw)!==row.data.sha256||fact.data.projectId!==s.projectId||fact.data.actorId!==s.actorId||row.data.commandSha256!==hash(c)||hash(fact.data.command)!==hash(c)||fact.data.reviews.length!==c.reviews.length||new Set(fact.data.reviews.map(a=>a.reviewId)).size!==c.reviews.length||c.reviews.some((a,i)=>{const r=fact.data.reviews[i];return r.itemId!==a.itemId||r.requestId!==a.requestId||r.sourceSha256!==a.sourceSha256||r.previousId!==a.previousId||r.decision!==a.decision||r.note!==a.note||(r.decision==='accept'?r.nativeVersion===null:r.nativeVersion!==null);}))throw conflict('Original independent review group receipt invalid.');
 return {id:row.id,projectId:s.projectId,requestId:c.requestId,reviews:fact.data.reviews};
}
export async function applyTurnoverReviewGroup(s:Scope,c:ReviewGroup){return db.transaction(async tx=>{
 await lock(tx,s);await groupProject(tx,s);
 if(new Set(c.reviews.map(a=>a.itemId)).size!==c.reviews.length||new Set(c.reviews.map(a=>a.requestId)).size!==c.reviews.length||c.reviews.some(a=>a.requestId===c.requestId||!a.previousId))throw conflict('Choose distinct exact current submissions and original requests.');
 const prior=await tx.select().from(items).where(and(base(s,reviewGroupKind),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'requestId'=${c.requestId}`)).limit(2);
 if(prior.length){if(prior.length!==1)throw conflict('Original independent review group receipt invalid.');return {receipt:reviewGroupReceipt(s,prior[0],c),replayed:true};}
 const reviewed=[];for(const a of c.reviews){const cmd=turnoverFieldCommand.parse({action:'review',requestId:a.requestId,previousId:a.previousId,sourceSha256:a.sourceSha256,decision:a.decision,note:a.note});
  const v=await saveTurnoverFieldWorkLocked(tx,{...s,itemId:a.itemId},cmd,true),r=v.entries.find(e=>e.own&&e.command.requestId===a.requestId&&e.command.action==='review');
  if(!r||v.itemId!==a.itemId||v.status!=='open'||v.accepted!==(a.decision==='accept')||(a.decision==='accept'?r.nativeVersion===null||v.sourceSha256===a.sourceSha256:r.nativeVersion!==null||v.sourceSha256!==a.sourceSha256))throw conflict('Exact independent review could not be verified.');
  reviewed.push({itemId:a.itemId,title:v.title,reviewId:r.id,sourceSha256:a.sourceSha256,requestId:a.requestId,previousId:a.previousId,decision:a.decision,note:a.note,nativeVersion:r.nativeVersion});
 }
 const fact={projectId:s.projectId,actorId:s.actorId,command:c,reviews:reviewed},[row]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:reviewGroupKind,title:'Independent actual turnover preparation review group',status:'recorded',createdByUserId:s.actorId,data:{projectId:s.projectId,requestId:c.requestId,commandSha256:hash(c),payload:JSON.stringify(fact),sha256:hash(fact)}}).returning();
 return {receipt:reviewGroupReceipt(s,row,c),replayed:false};
});}
