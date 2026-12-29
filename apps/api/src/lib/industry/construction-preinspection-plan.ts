import {createHash,randomUUID} from 'node:crypto';
import {and,desc,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {constructionContract} from './construction.js';
import {resolveTenantModuleAccess} from '../tenant-entitlements.js';
import {z} from 'zod';
const slug='permit-warranty',templateType='construction_preinspection_template_v1',planType='construction_preinspection_plan_v1',prepType='construction_preinspection_preparation_v1',decisionType='construction_preinspection_decision_v1';
type Scope={tenantId:string;projectId:string;inspectionId:string;actorId:string};type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;
export type Requirement={label:string;category:'photo_reference'|'report_reference'|'correction'|'field_note'};
export type ChecklistTemplate={requestId:string;templateId:string|null;expectedVersion:number;title:string;trade:string;requirements:Requirement[]};
export type PlanCommand={requestId:string;templateId:string;templateVersion:number;templateSha256:string;expectedInspectionVersion:number;expectedPermitVersion:number;previousPlanId:string|null};
export type PrepCommand={requestId:string;planId:string;planSha256:string;evidence:{requirementIndex:number;evidenceId:string;evidenceVersion:number}[];note:string};
export type DecisionCommand={requestId:string;planId:string;preparationId:string;preparationSha256:string;decision:'accept'|'return';note:string};
export class PreinspectionError extends Error{constructor(readonly status:404|409,message:string){super(message);}}
const missing=()=>new PreinspectionError(404,'Inspection, template or preparation not found.');const blocked=(s:string)=>new PreinspectionError(409,s);
const hash=(s:unknown)=>createHash('sha256').update(JSON.stringify(s),'utf8').digest('hex');const norm=(s:string)=>s.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');
const base=(s:Scope)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt));
const scope=(s:Scope,kind:string)=>and(base(s),eq(items.itemType,kind),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'inspectionId'=${s.inspectionId}`);
const library=(s:Scope)=>and(base(s),eq(items.itemType,templateType));const lock=(tx:Tx,s:Scope)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
const today=()=>new Date().toISOString().slice(0,10);
const day=(s:unknown):s is string=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
async function head(tx:Tx,s:Scope){const result=await tx.execute<{inspectionId:string;inspectionVersion:number;title:string;status:string;scheduledDate:string;permitId:string;permitVersion:number;authority:string;projectId:string}>(sql`
 SELECT inspection.id AS "inspectionId",inspection.version AS "inspectionVersion",inspection.title,inspection.status,inspection.data->>'date' AS "scheduledDate",permit.id AS "permitId",permit.version AS "permitVersion",permit.data->>'authority' AS authority,project.id AS "projectId"
 FROM module_workflow_items inspection JOIN module_workflow_items permit ON permit.id=inspection.data->>'permitId' AND permit.module_slug=inspection.module_slug AND permit.tenant_id=inspection.tenant_id AND permit.item_type='industry_v1:permit' AND permit.deleted_at IS NULL
 JOIN module_workflow_items project ON project.id=permit.data->>'projectId' AND project.tenant_id=permit.tenant_id AND project.module_slug=permit.module_slug AND project.item_type='industry_v1:project' AND project.deleted_at IS NULL
 WHERE inspection.id=${s.inspectionId} AND inspection.tenant_id=${s.tenantId} AND inspection.module_slug=${slug} AND inspection.item_type='industry_v1:inspection' AND inspection.deleted_at IS NULL AND project.id=${s.projectId}`);
 const h=result.rows[0];if(!h)throw missing();
 const [outcome]=await tx.select({id:items.id}).from(items).where(and(base(s),eq(items.itemType,'industry_v1:inspection_attempt'),sql`${items.data}->>'inspectionId'=${s.inspectionId} AND ${items.data}->>'occurred'>=${h.scheduledDate}`)).limit(1);
 const canPrepare=h.status==='scheduled'&&day(h.scheduledDate)&&h.scheduledDate>=today()&&!outcome;
 return {...h,canPrepare,reason:canPrepare?'Scheduled inspection with no recorded result for this date.':outcome?'An actual visit result is already recorded for this date.':'The native inspection is not a current scheduled future or today visit.'};}
type Head=Awaited<ReturnType<typeof head>>;
const headFacts=(h:Head)=>({inspectionId:h.inspectionId,inspectionVersion:h.inspectionVersion,title:h.title,status:h.status,scheduledDate:h.scheduledDate,permitId:h.permitId,permitVersion:h.permitVersion,authority:h.authority,projectId:h.projectId});
function template(row:Row){let requirements:Requirement[];try{requirements=JSON.parse(String(row.data.requirements));}catch{throw blocked('Stored preparation template could not be verified.');}
 const facts={id:String(row.data.templateId),version:Number(row.data.serial),title:row.title,trade:String(row.data.trade),requirements};if(!Array.isArray(requirements)||!requirements.length||requirements.length>12||hash(facts)!==row.data.digest)throw blocked('Stored preparation template could not be verified.');return {...facts,sha256:String(row.data.digest)};}
async function templates(tx:Tx,s:Scope){const rows=await tx.select().from(items).where(library(s)).orderBy(desc(items.createdAt),items.id).limit(201);if(rows.length>200)throw blocked('Preparation template library capacity exceeded.');return rows;}
async function history(tx:Tx,s:Scope,kind:string){const rows=await tx.select().from(items).where(scope(s,kind)).orderBy(desc(items.createdAt),items.id).limit(101);if(rows.length>100)throw blocked('This inspection exceeded its preparation history limit.');return rows;}
function record(row:Row){let facts;try{facts=JSON.parse(String(row.data.facts));}catch{throw blocked('Stored preparation record could not be verified.');}if(!facts||facts.projectId!==row.data.projectId||facts.inspectionId!==row.data.inspectionId||hash(facts)!==row.data.digest||facts.recordedBy!==row.createdByUserId)throw blocked('Stored preparation record could not be verified.');return {id:row.id,requestId:String(row.data.requestId),sha256:String(row.data.digest),recordedAt:row.createdAt.toISOString(),facts};}
async function write(tx:Tx,s:Scope,kind:string,title:string,c:{requestId:string},facts:Record<string,unknown>,binding?:string){const digest=hash(facts),commandHash=binding??hash(c);const [row]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:kind,title,status:'recorded',createdByUserId:s.actorId,data:{projectId:s.projectId,inspectionId:s.inspectionId,requestId:c.requestId,commandHash,digest,facts:JSON.stringify(facts)}}).returning();
 await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:kind,entityId:row.id,action:'permit_preinspection_'+kind,metadata:{projectId:s.projectId,inspectionId:s.inspectionId}});return record(row);}
function retry(rows:Row[],s:Scope,c:{requestId:string},binding?:string){const prior=rows.find(r=>r.data.requestId===c.requestId);if(!prior)return null;if(prior.createdByUserId!==s.actorId||prior.data.commandHash!==(binding??hash(c)))throw blocked('This request was already used for different readiness evidence.');return record(prior);}
async function evidence(tx:Tx,s:Scope){const rows=await tx.select().from(items).where(and(base(s),eq(items.itemType,'industry_v1:inspection_evidence'),eq(items.status,'recorded'),sql`${items.data}->>'inspectionId'=${s.inspectionId}`)).orderBy(desc(items.createdAt),items.id).limit(201);if(rows.length>200)throw blocked('This inspection exceeds the evidence review limit.');return rows.flatMap(r=>typeof r.data.reference==='string'&&r.data.reference.trim()&&day(r.data.observed)&&r.data.observed<=today()?[{id:r.id,version:r.version,title:r.title,category:String(r.data.category),reference:r.data.reference,observed:r.data.observed,creator:r.createdByUserId}]:[]);}
function planCurrent(plan:ReturnType<typeof record>,h:Head){return h.canPrepare&&hash(plan.facts.head)===hash(headFacts(h));}
async function resolvePrep(tx:Tx,s:Scope,plan:ReturnType<typeof record>,selected:PrepCommand['evidence']){const required=plan.facts.template.requirements as Requirement[],available=await evidence(tx,s);
 if(selected.length!==required.length||new Set(selected.map(x=>x.requirementIndex)).size!==required.length||new Set(selected.map(x=>x.evidenceId)).size!==required.length)throw blocked('Choose one distinct exact native evidence reference for every requirement.');
 return required.map((r,i)=>{const choice=selected.find(x=>x.requirementIndex===i),source=available.find(e=>e.id===choice?.evidenceId&&e.version===choice?.evidenceVersion&&e.category===r.category);if(!source||source.observed>plan.facts.head.scheduledDate)throw blocked('A required same-inspection evidence reference is missing, stale or has the wrong category.');return {requirementIndex:i,label:r.label,category:r.category,source};});}
async function verifyPrepared(tx:Tx,s:Scope,plan:ReturnType<typeof record>,prep:ReturnType<typeof record>){const selected=prep.facts.evidence.map((e:{requirementIndex:number;source:{id:string;version:number}})=>({requirementIndex:e.requirementIndex,evidenceId:e.source.id,evidenceVersion:e.source.version}));const current=await resolvePrep(tx,s,plan,selected);if(hash(current)!==hash(prep.facts.evidence))throw blocked('The exact preparation evidence changed.');return current;}
export async function listPreinspection(s:Scope){return db.transaction(async tx=>{await lock(tx,s);const h=await head(tx,s),plans=(await history(tx,s,planType)).map(record),preparations=(await history(tx,s,prepType)).map(record),decisions=(await history(tx,s,decisionType)).map(record);
 const plan=plans[0]??null,preparation=plan?preparations.find(r=>r.facts.planId===plan.id)??null:null,decision=preparation?decisions.find(r=>r.facts.preparationId===preparation.id)??null:null;
 let current=!!plan&&planCurrent(plan,h);if(current&&plan&&preparation){try{await verifyPrepared(tx,s,plan,preparation);}catch(e){if(!(e instanceof PreinspectionError))throw e;current=false;}}
 const independent=!!preparation&&preparation.facts.recordedBy!==s.actorId&&preparation.facts.evidence.every((e:{source:{creator:string}})=>e.source.creator!==s.actorId);
 return {head:h,templates:(await templates(tx,s)).map(template),evidence:await evidence(tx,s),plans,preparations,decisions,current:{plan,preparation,decision,current,canReview:current&&!!preparation&&!decision&&independent,canPrepare:current&&!preparation}};});}
export async function savePreinspectionTemplate(s:Scope,c:ChecklistTemplate){return db.transaction(async tx=>{await lock(tx,s);await head(tx,s);const rows=await templates(tx,s),key=hash(c),prior=rows.find(r=>r.data.requestId===c.requestId);
 if(prior){if(prior.createdByUserId!==s.actorId||prior.data.commandHash!==key)throw blocked('That template request was already used.');return {template:template(prior),replayed:true};}
 if(rows.length>=200||new Set(c.requirements.map(r=>norm(r.label))).size!==c.requirements.length)throw blocked('Use distinct requirement labels within the supported library capacity.');
 const versions=rows.filter(r=>r.data.templateId===c.templateId).map(template).sort((a,b)=>b.version-a.version);
 if(c.templateId){if(!versions[0]||versions[0].version!==c.expectedVersion||versions[0].title!==c.title||versions[0].trade!==c.trade)throw blocked('Choose the exact latest trade template edition.');}
 else if(c.expectedVersion!==0||rows.map(template).some(t=>norm(t.title)===norm(c.title)&&norm(t.trade)===norm(c.trade)))throw blocked('Choose the existing trade template to create a successor.');
 const facts={id:c.templateId??randomUUID(),version:c.expectedVersion+1,title:c.title,trade:c.trade,requirements:c.requirements};const [row]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:templateType,title:c.title,status:'recorded',createdByUserId:s.actorId,data:{templateId:facts.id,serial:facts.version,trade:c.trade,requirements:JSON.stringify(c.requirements),digest:hash(facts),requestId:c.requestId,commandHash:key}}).returning();return {template:template(row),replayed:false};});}
export async function createPreinspectionPlan(s:Scope,c:PlanCommand){return db.transaction(async tx=>{await lock(tx,s);return createPreinspectionPlanLocked(tx,s,c);});}
async function createPreinspectionPlanLocked(tx:Tx,s:Scope,c:PlanCommand,binding?:string){const h=await head(tx,s),rows=await history(tx,s,planType),prior=retry(rows,s,c,binding);if(prior)return {plan:prior,replayed:true};
 if(rows.length>=100||!h.canPrepare||h.inspectionVersion!==c.expectedInspectionVersion||h.permitVersion!==c.expectedPermitVersion)throw blocked('Review the exact current scheduled inspection first.');
 const previous=rows[0]?record(rows[0]):null;if((previous?.id??null)!==c.previousPlanId)throw blocked('The current plan changed. Reload before creating a successor.');
 const selected=(await templates(tx,s)).map(template).find(t=>t.id===c.templateId&&t.version===c.templateVersion);if(!selected||selected.sha256!==c.templateSha256)throw blocked('Choose an exact reviewed trade template edition.');
 if(previous&&planCurrent(previous,h)&&previous.facts.template.sha256===selected.sha256){const prep=(await history(tx,s,prepType)).map(record).find(r=>r.facts.planId===previous.id);const returned=prep&&(await history(tx,s,decisionType)).map(record).some(r=>r.facts.preparationId===prep.id&&r.facts.decision==='return');if(!returned)throw blocked('This exact current template plan already exists. Finish its preparation or select a changed template.');}
 const facts={projectId:s.projectId,inspectionId:s.inspectionId,head:headFacts(h),template:selected,previousPlanId:previous?.id??null,recordedBy:s.actorId};return {plan:await write(tx,s,planType,'Internal scheduled inspection readiness plan',c,facts,binding),replayed:false};}
export async function preparePreinspection(s:Scope,c:PrepCommand){return db.transaction(async tx=>{await lock(tx,s);return preparePreinspectionLocked(tx,s,c);});}
async function preparePreinspectionLocked(tx:Tx,s:Scope,c:PrepCommand,binding?:string){const h=await head(tx,s),rows=await history(tx,s,prepType),prior=retry(rows,s,c,binding);if(prior)return {preparation:prior,replayed:true};
 const plans=await history(tx,s,planType),plan=plans[0]?record(plans[0]):null;if(!plan||plan.id!==c.planId||plan.sha256!==c.planSha256||!planCurrent(plan,h)||rows.some(r=>record(r).facts.planId===plan.id)||rows.length>=100)throw blocked('The exact current preparation plan changed or already has a submission.');
 const selected=await resolvePrep(tx,s,plan,c.evidence);
 const previous=rows.map(record).find(r=>r.facts.planId===plan.facts.previousPlanId);if(previous){const returned=(await history(tx,s,decisionType)).map(record).some(r=>r.facts.preparationId===previous.id&&r.facts.decision==='return');if(returned&&hash(previous.facts.evidence)===hash(selected))throw blocked('The prior preparation was returned. Choose fresh or corrected evidence before resubmitting.');}
 const facts={projectId:s.projectId,inspectionId:s.inspectionId,planId:plan.id,planSha256:plan.sha256,evidence:selected,note:c.note,recordedBy:s.actorId};return {preparation:await write(tx,s,prepType,'Prepared exact inspection evidence references',c,facts,binding),replayed:false};}
type CapturedLine={requirementIndex:number;title:string;observed:string;reference:string;observation:string};
export type CapturePreparation={requestId:string;planId:string;planSha256:string;evidence:PrepCommand['evidence'];capture:CapturedLine;note:string};
export type CapturePreparationGroup={requestId:string;planId:string;planSha256:string;evidence:PrepCommand['evidence'];captures:CapturedLine[];note:string};
/** Record actually observed native references and submit the exact current plan, atomically. */
export async function captureAndPreparePreinspection(s:Scope,c:CapturePreparation){
 return db.transaction(async tx=>{await lock(tx,s);return capturePreparationLocked(tx,s,{requestId:c.requestId,planId:c.planId,planSha256:c.planSha256,evidence:c.evidence,captures:[c.capture],note:c.note},hash({capture:c}));});
}
export async function captureAndPreparePreinspectionGroup(s:Scope,c:CapturePreparationGroup){
 if(c.captures.length<2||c.captures.length>12)throw blocked('Choose two to twelve actual missing references.');
 return db.transaction(async tx=>{await lock(tx,s);return capturePreparationLocked(tx,s,c,hash({captureGroup:c}));});
}
async function capturePreparationLocked(tx:Tx,s:Scope,c:CapturePreparationGroup,binding:string){
 const h=await head(tx,s),rows=await history(tx,s,prepType);
 const prior=rows.find(row=>row.data.requestId===c.requestId);
 if(prior){if(prior.createdByUserId!==s.actorId||prior.data.commandHash!==binding)throw blocked('This request already belongs to different readiness evidence.');return {preparation:record(prior),replayed:true};}
 const plans=await history(tx,s,planType),plan=plans[0]?record(plans[0]):null;
 if(!plan||plan.id!==c.planId||plan.sha256!==c.planSha256||!planCurrent(plan,h)||rows.some(r=>record(r).facts.planId===plan.id))throw blocked('The current inspection preparation changed.');
 const requirements=plan.facts.template.requirements as Requirement[],allIndexes=[...c.evidence,...c.captures].map(r=>r.requirementIndex);
 if(allIndexes.length!==requirements.length||new Set(allIndexes).size!==requirements.length||allIndexes.some(i=>!requirements[i])||
    new Set(c.evidence.map(e=>e.evidenceId)).size!==c.evidence.length||
    c.captures.some(e=>!day(e.observed)||e.observed>today()||e.observed>h.scheduledDate))throw blocked('Supply each exact required line once with its actual observed date or existing native reference.');
 const available=await evidence(tx,s),existing=c.evidence.map(e=>available.find(a=>a.id===e.evidenceId&&a.version===e.evidenceVersion&&a.category===requirements[e.requirementIndex].category));
 if(existing.some(e=>!e))throw blocked('An existing selected evidence reference is no longer current.');
 // Distinct actual opaque references prevent a capture group from using one
 // reported reference as multiple newly observed checklist lines.
 const newReferences=c.captures.map(e=>norm(e.reference));
 if(c.captures.length>1&&(newReferences.some(r=>!r)||new Set(newReferences).size!==newReferences.length||
    c.captures.some(e=>existing.some(old=>old&&norm(old.reference)===norm(e.reference)))))throw blocked('Use a distinct actual reference for each newly captured requirement.');
 const contract=constructionContract.inspection_evidence;
 const selections=[...c.evidence];
 for(const captured of c.captures){
  const req=requirements[captured.requirementIndex];
  let data:ReturnType<typeof contract.parse>;
  try{data=contract.parse({inspectionId:s.inspectionId,observed:captured.observed,category:req.category,reference:captured.reference,observation:captured.observation});contract.validateState({status:contract.initial,data},undefined);}
  catch{throw blocked('The captured native evidence details are invalid.');}
  const [made]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:'industry_v1:inspection_evidence',status:contract.initial,title:captured.title,createdByUserId:s.actorId,data}).returning();
  await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:made.itemType,entityId:made.id,action:slug+'_industry_created',metadata:{moduleSlug:slug,status:made.status}});
  selections.push({requirementIndex:captured.requirementIndex,evidenceId:made.id,evidenceVersion:made.version});
 }
 // Same native independent review, reference and version checks; a refusal
 // rolls back every captured source and its audit entry.
 return preparePreinspectionLocked(tx,s,{requestId:c.requestId,planId:c.planId,planSha256:c.planSha256,note:c.note,evidence:selections},binding);
}
export async function decidePreinspection(s:Scope,c:DecisionCommand){return db.transaction(async tx=>{await lock(tx,s);return decidePreinspectionLocked(tx,s,c);});}
async function decidePreinspectionLocked(tx:Tx,s:Scope,c:DecisionCommand){const h=await head(tx,s),rows=await history(tx,s,decisionType),prior=retry(rows,s,c);if(prior)return {decision:prior,replayed:true};
 const plans=await history(tx,s,planType),plan=plans[0]?record(plans[0]):null;if(!plan||plan.id!==c.planId||!planCurrent(plan,h))throw blocked('The exact current scheduled inspection or plan changed.');
 const prep=(await history(tx,s,prepType)).map(record).find(r=>r.id===c.preparationId&&r.facts.planId===plan.id);if(!prep||prep.sha256!==c.preparationSha256||rows.some(r=>record(r).facts.preparationId===prep.id)||rows.length>=100)throw blocked('Choose the exact prepared evidence with no prior decision.');
 const selected=await verifyPrepared(tx,s,plan,prep);if(prep.facts.recordedBy===s.actorId||selected.some(e=>e.source.creator===s.actorId))throw blocked('A manager other than the preparer and evidence authors must independently review.');
 const facts={projectId:s.projectId,inspectionId:s.inspectionId,planId:plan.id,planSha256:plan.sha256,preparationId:prep.id,preparationSha256:prep.sha256,decision:c.decision,note:c.note,recordedBy:s.actorId,statement:'Internal inspection preparation only. Recorded evidence references, not original bytes. No authority result, booking or legal acceptance is implied.'};return {decision:await write(tx,s,decisionType,'Independent internal preinspection decision',c,facts),replayed:false};}

// Daily independent readiness review across projects. Native inspection results
// and appointment records are never changed by these internal decisions.
const dailyBatchType='construction_preinspection_daily_review_batch_v1';
type DailyScope=Omit<Scope,'projectId'|'inspectionId'>;
type DailySelection={projectId:string;inspectionId:string;planId:string;planSha256:string;preparationId:string;preparationSha256:string;decision:'accept'|'return';note:string};
function dailyScope(s:DailyScope):Scope{return {...s,projectId:'',inspectionId:''};}
const dailyRows=(s:DailyScope)=>and(base(dailyScope(s)),eq(items.itemType,dailyBatchType));
async function dailyCandidate(tx:Tx,s:Scope){
 const h=await head(tx,s);if(!h.canPrepare)return null;
 const plans=await history(tx,s,planType),plan=plans[0]?record(plans[0]):null;
 if(!plan||!planCurrent(plan,h))return null;
 const preparations=await history(tx,s,prepType),prep=preparations.map(record).find(r=>r.facts.planId===plan.id);
 if(!prep||prep.facts.recordedBy===s.actorId)return null;
 const decisions=await history(tx,s,decisionType);
 if(decisions.map(record).some(r=>r.facts.preparationId===prep.id))return null;
 let selected;try{selected=await verifyPrepared(tx,s,plan,prep);}catch(e){if(e instanceof PreinspectionError)return null;throw e;}
 if(selected.some(e=>e.source.creator===s.actorId))return null;
 return {projectId:s.projectId,inspectionId:s.inspectionId,head:headFacts(h),planId:plan.id,planSha256:plan.sha256,preparationId:prep.id,preparationSha256:prep.sha256,
  templateTitle:String(plan.facts.template.title),trade:String(plan.facts.template.trade),preparationNote:String(prep.facts.note),evidence:selected.map(e=>({label:e.label,category:e.category,sourceId:e.source.id,sourceVersion:e.source.version,title:e.source.title,reference:e.source.reference,observed:e.source.observed}))};
}
export async function listDailyPreinspectionReviews(s:DailyScope){return db.transaction(async tx=>{
 await lock(tx,dailyScope(s));
 const rows=await tx.execute<{projectId:string;projectTitle:string;inspectionId:string}>(sql`
 SELECT project.id AS "projectId",project.title AS "projectTitle",inspection.id AS "inspectionId"
 FROM module_workflow_items inspection JOIN module_workflow_items permit ON permit.id::text=inspection.data->>'permitId'
 JOIN module_workflow_items project ON project.id::text=permit.data->>'projectId'
 WHERE inspection.tenant_id=${s.tenantId} AND inspection.module_slug=${slug} AND inspection.item_type='industry_v1:inspection' AND inspection.status='scheduled' AND inspection.deleted_at IS NULL
 AND permit.tenant_id=inspection.tenant_id AND permit.module_slug=inspection.module_slug AND permit.item_type='industry_v1:permit' AND permit.deleted_at IS NULL
 AND project.tenant_id=inspection.tenant_id AND project.module_slug=inspection.module_slug AND project.item_type='industry_v1:project' AND project.deleted_at IS NULL
 AND inspection.data->>'date'>=${today()}
 AND EXISTS(SELECT 1 FROM module_workflow_items preparation WHERE preparation.tenant_id=inspection.tenant_id AND preparation.module_slug=inspection.module_slug AND preparation.item_type=${prepType} AND preparation.deleted_at IS NULL AND preparation.data->>'inspectionId'=inspection.id::text AND preparation.data->>'projectId'=project.id::text)
 ORDER BY inspection.data->>'date',project.title,inspection.id LIMIT 201`);
 const candidates=[];
 for(const target of rows.rows.slice(0,200)){const c=await dailyCandidate(tx,{...s,projectId:target.projectId,inspectionId:target.inspectionId});if(c)candidates.push({...c,projectTitle:target.projectTitle});}
 return {candidates,truncated:rows.rows.length>200};
});}
// Current scheduled inspections that actually need a plan, with retained native bindings.
export async function listPreinspectionPlanningWork(s:DailyScope){return db.transaction(async tx=>{
 const root=dailyScope(s);await lock(tx,root);
 const rows=await tx.execute<{projectId:string;projectTitle:string;inspectionId:string}>(sql`
 SELECT project.id AS "projectId",project.title AS "projectTitle",inspection.id AS "inspectionId"
 FROM module_workflow_items inspection JOIN module_workflow_items permit ON permit.id::text=inspection.data->>'permitId'
 JOIN module_workflow_items project ON project.id::text=permit.data->>'projectId'
 WHERE inspection.tenant_id=${s.tenantId} AND inspection.module_slug=${slug} AND inspection.item_type='industry_v1:inspection' AND inspection.status='scheduled' AND inspection.deleted_at IS NULL
 AND permit.tenant_id=inspection.tenant_id AND permit.module_slug=inspection.module_slug AND permit.item_type='industry_v1:permit' AND permit.deleted_at IS NULL
 AND project.tenant_id=inspection.tenant_id AND project.module_slug=inspection.module_slug AND project.item_type='industry_v1:project' AND project.deleted_at IS NULL
 AND inspection.data->>'date'>=${today()} ORDER BY inspection.data->>'date',project.title,inspection.id LIMIT 201`);
 const work=[];let withheld=0;
 for(const candidate of rows.rows.slice(0,200)){
  const scope={...s,projectId:candidate.projectId,inspectionId:candidate.inspectionId};
  try{
   const h=await head(tx,scope);if(!h.canPrepare)continue;
   const latest=(await history(tx,scope,planType))[0],plan=latest?record(latest):null;
   // A current plan remains in its existing exact native prep and independent review path.
   if(plan&&planCurrent(plan,h))continue;
   work.push({projectId:candidate.projectId,projectTitle:candidate.projectTitle,inspectionId:candidate.inspectionId,title:h.title,
    scheduledDate:h.scheduledDate,inspectionVersion:h.inspectionVersion,permitId:h.permitId,permitVersion:h.permitVersion,previousPlanId:plan?.id??null});
  }catch(e){if(!(e instanceof PreinspectionError))throw e;withheld++;}
 }
 const editions=(await templates(tx,root)).map(template);
 const current=editions.filter(t=>!editions.some(other=>other.id===t.id&&other.version>t.version));
 return {work,templates:current,truncated:rows.rows.length>200,withheld};
});}
type PlanningSelection={projectId:string;inspectionId:string;command:PlanCommand};
/** Create the exact individual native plans together or roll them all back. No additional batch receipt. */
export async function applyPreinspectionPlanningWork(s:DailyScope,selections:PlanningSelection[]){return db.transaction(async tx=>{
 if(selections.length<1||selections.length>12||new Set(selections.map(x=>x.inspectionId)).size!==selections.length||new Set(selections.map(x=>x.command.requestId)).size!==selections.length)throw blocked('Choose one to twelve distinct current scheduled inspections and request identities.');
 const root=dailyScope(s);await lock(tx,root);
 const replayFlags=[],binding=hash({planningGroup:selections}),editions=(await templates(tx,root)).map(template);
 for(const item of selections){
  const scope={...s,projectId:item.projectId,inspectionId:item.inspectionId},rows=await history(tx,scope,planType),prior=retry(rows,scope,item.command,binding);
  replayFlags.push(!!prior);
  if(!prior){
   const h=await head(tx,scope),latest=rows[0]?record(rows[0]):null;
   if(!h.canPrepare||latest&&planCurrent(latest,h))throw blocked('This inspection already has a current native plan or an actual result. Review the exact job.');
   if(!editions.some(t=>t.id===item.command.templateId&&t.version===item.command.templateVersion&&t.sha256===item.command.templateSha256)||editions.some(t=>t.id===item.command.templateId&&t.version>item.command.templateVersion))throw blocked('The selected checklist edition changed. Review the current trade template.');
  }
 }
 if(replayFlags.some(Boolean)&&!replayFlags.every(Boolean))throw blocked('Only the entire original saved group may be recovered. Refresh current planning work.');
 const plans=[];
 for(const item of selections){
  const result=await createPreinspectionPlanLocked(tx,{...s,projectId:item.projectId,inspectionId:item.inspectionId},item.command,binding);plans.push(result.plan);
 }
 return {plans,replayed:replayFlags.every(Boolean)};
});}
async function dailyReview(tx:Tx,s:DailyScope,raw:DailySelection[]){
 if(raw.length<2||raw.length>20||new Set(raw.map(r=>r.inspectionId)).size!==raw.length)throw blocked('Choose two to twenty distinct exact prepared inspections.');
 const selected=[];
 for(const item of [...raw].sort((a,b)=>a.inspectionId.localeCompare(b.inspectionId))){
  const current=await dailyCandidate(tx,{...s,projectId:item.projectId,inspectionId:item.inspectionId});
  if(!current||current.planId!==item.planId||current.planSha256!==item.planSha256||current.preparationId!==item.preparationId||current.preparationSha256!==item.preparationSha256)throw blocked('An inspection, preparation, independent review authority or source reference changed. Review the entire selection.');
  selected.push({...current,decision:item.decision,note:item.note});
 }
 const facts={tenantId:s.tenantId,selected};
 return {...facts,sha256:hash(facts)};
}
export async function previewDailyPreinspection(s:DailyScope,selections:DailySelection[]){return db.transaction(async tx=>{await lock(tx,dailyScope(s));return {review:await dailyReview(tx,s,selections)};});}
function dailyReceipt(row:Row,s:DailyScope){
 if(row.createdByUserId!==s.actorId)throw missing();
 let decisions;try{decisions=JSON.parse(String(row.data.decisions));}catch{throw blocked('The retained review batch could not be verified.');}
 if(!Array.isArray(decisions)||hash(decisions)!==row.data.receiptSha256)throw blocked('The retained review batch could not be verified.');
 return {id:row.id,requestId:String(row.data.requestId),decisions};
}
export async function applyDailyPreinspection(s:DailyScope,selections:DailySelection[],requestId:string,expectedSha256:string){return db.transaction(async tx=>{
 await lock(tx,dailyScope(s));const ordered=[...selections].sort((a,b)=>a.inspectionId.localeCompare(b.inspectionId)),commandHash=hash({ordered,expectedSha256});
 const [prior]=await tx.select().from(items).where(and(dailyRows(s),sql`${items.data}->>'requestId'=${requestId}`)).limit(1);
 if(prior){if(prior.data.commandHash!==commandHash)throw blocked('This readiness batch request was already used.');return {receipt:dailyReceipt(prior,s),replayed:true};}
 const review=await dailyReview(tx,s,ordered);if(review.sha256!==expectedSha256)throw blocked('The exact independently reviewed preparations changed.');
 const decisions=[];
 for(const item of ordered){
  const result=await decidePreinspectionLocked(tx,{...s,projectId:item.projectId,inspectionId:item.inspectionId},{requestId:randomUUID(),planId:item.planId,preparationId:item.preparationId,preparationSha256:item.preparationSha256,decision:item.decision,note:item.note});
  decisions.push({projectId:item.projectId,inspectionId:item.inspectionId,preparationId:item.preparationId,decision:item.decision,decisionId:result.decision.id,decisionSha256:result.decision.sha256});
 }
 const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:dailyBatchType,title:'Independent preinspection daily review batch',status:'recorded',createdByUserId:s.actorId,data:{requestId,commandHash,decisions:JSON.stringify(decisions),receiptSha256:hash(decisions)}}).returning();
 return {receipt:dailyReceipt(saved,s),replayed:false};
});}
export async function readDailyPreinspection(s:DailyScope,requestId:string){return db.transaction(async tx=>{const [row]=await tx.select().from(items).where(and(dailyRows(s),sql`${items.data}->>'requestId'=${requestId}`)).limit(1);if(!row)throw missing();return {receipt:dailyReceipt(row,s)};});}

// Correct a returned preparation explicitly: create successor plan and actual
// corrected evidence submission together under the same native lock.
const correctedType='construction_preinspection_corrected_submission_v1';
export type CorrectedInput={planId:string;planSha256:string;preparationId:string;preparationSha256:string;returnId:string;returnSha256:string;evidence:PrepCommand['evidence'];note:string};
async function correctedFacts(tx:Tx,s:Scope,c:CorrectedInput){
 const h=await head(tx,s),plans=await history(tx,s,planType),previous=plans[0]?record(plans[0]):null;
 if(!previous||previous.id!==c.planId||previous.sha256!==c.planSha256||!planCurrent(previous,h))throw blocked('The exact returned plan or scheduled visit changed.');
 const prep=(await history(tx,s,prepType)).map(record).find(p=>p.facts.planId===previous.id);
 if(!prep||prep.id!==c.preparationId||prep.sha256!==c.preparationSha256)throw blocked('The exact returned preparation changed.');
 const decisions=await history(tx,s,decisionType),returnedRow=decisions.find(r=>r.id===c.returnId),returned=returnedRow?record(returnedRow):null;
 if(!returned||returned.sha256!==c.returnSha256||returned.facts.preparationId!==prep.id||returned.facts.planId!==previous.id||returned.facts.decision!=='return'||returned.facts.preparationSha256!==prep.sha256)throw blocked('The exact independent return is unavailable.');
 const selected=await resolvePrep(tx,s,previous,c.evidence);
 if(hash(selected)===hash(prep.facts.evidence))throw blocked('Choose corrected evidence rather than resubmitting the previous exact references.');
 const previousSources=prep.facts.evidence.map((e:{source:{id:string}})=>e.source.id);
 const changed=selected.filter(e=>!previousSources.includes(e.source.id));
 let fresh=false;
 for(const e of changed){
  const result=await tx.execute<{ok:boolean}>(sql`SELECT EXISTS(SELECT 1 FROM module_workflow_items source JOIN module_workflow_items decision ON decision.id=${returned.id} AND decision.tenant_id=source.tenant_id AND decision.module_slug=source.module_slug
    WHERE source.id=${e.source.id} AND source.tenant_id=${s.tenantId} AND source.module_slug=${slug} AND source.item_type='industry_v1:inspection_evidence' AND source.deleted_at IS NULL
    AND source.data->>'inspectionId'=${s.inspectionId} AND source.created_at>decision.created_at) AS ok`);
  if(result.rows[0]?.ok)fresh=true;
 }
 if(!fresh)throw blocked('Record at least one new actual evidence reference after the manager returned this preparation.');
 const facts={projectId:s.projectId,inspectionId:s.inspectionId,head:headFacts(h),planId:previous.id,planSha256:previous.sha256,preparationId:prep.id,preparationSha256:prep.sha256,
  returnId:returned.id,returnSha256:returned.sha256,returnNote:String(returned.facts.note),template:previous.facts.template,evidence:selected,note:c.note};
 return {review:{...facts,sha256:hash(facts)},previous};
}
export async function previewCorrectedPreparation(s:Scope,c:CorrectedInput){return db.transaction(async tx=>{await lock(tx,s);return {review:(await correctedFacts(tx,s,c)).review};});}
function correctedReceipt(row:Row,s:Scope){
 if(row.createdByUserId!==s.actorId)throw missing();
 let result;try{result=JSON.parse(String(row.data.result));}catch{throw blocked('Stored corrected preparation receipt could not be verified.');}
 if(!result||hash(result)!==row.data.receiptSha256||result.projectId!==s.projectId||result.inspectionId!==s.inspectionId)throw blocked('Stored corrected preparation receipt could not be verified.');
 return {id:row.id,requestId:String(row.data.requestId),...result};
}
export async function submitCorrectedPreparation(s:Scope,c:CorrectedInput,requestId:string,expectedSha256:string){return db.transaction(async tx=>{
 await lock(tx,s);await head(tx,s);const commandHash=hash({c,expectedSha256});
 const [prior]=await tx.select().from(items).where(and(scope(s,correctedType),sql`${items.data}->>'requestId'=${requestId}`)).limit(1);
 if(prior){if(prior.data.commandHash!==commandHash)throw blocked('This corrected preparation request was already used.');return {receipt:correctedReceipt(prior,s),replayed:true};}
 const {review,previous}=await correctedFacts(tx,s,c);
 if(review.sha256!==expectedSha256)throw blocked('The exact returned plan or corrected evidence changed.');
 const original=previous.facts.template;
 const planned=await createPreinspectionPlanLocked(tx,s,{requestId:randomUUID(),templateId:original.id,templateVersion:original.version,templateSha256:original.sha256,
   expectedInspectionVersion:review.head.inspectionVersion,expectedPermitVersion:review.head.permitVersion,previousPlanId:previous.id});
 const prepared=await preparePreinspectionLocked(tx,s,{requestId:randomUUID(),planId:planned.plan.id,planSha256:planned.plan.sha256,evidence:c.evidence,note:c.note});
 const result={projectId:s.projectId,inspectionId:s.inspectionId,returnId:c.returnId,previousPlanId:c.planId,reviewSha256:review.sha256,
   planId:planned.plan.id,planSha256:planned.plan.sha256,preparationId:prepared.preparation.id,preparationSha256:prepared.preparation.sha256};
 const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:correctedType,title:'Corrected native preparation submitted for independent review',status:'recorded',createdByUserId:s.actorId,
  data:{projectId:s.projectId,inspectionId:s.inspectionId,requestId,commandHash,result:JSON.stringify(result),receiptSha256:hash(result)}}).returning();
 return {receipt:correctedReceipt(saved,s),replayed:false};
});}
export async function readCorrectedPreparation(s:Scope,requestId:string){return db.transaction(async tx=>{
 await head(tx,s);const [row]=await tx.select().from(items).where(and(scope(s,correctedType),sql`${items.data}->>'requestId'=${requestId}`)).limit(1);if(!row)throw missing();return {receipt:correctedReceipt(row,s)};
});}

// Existing observed same-inspection references can be prepared across multiple scheduled jobs.
const preparationGroupType='construction_preinspection_preparation_group_v1';
type PreparationSelection={projectId:string;inspectionId:string;command:PrepCommand};
type PreparationGroup={requestId:string;selections:PreparationSelection[]};
const preparationGroupRows=(s:DailyScope,requestId:string)=>and(base(dailyScope(s)),eq(items.itemType,preparationGroupType),sql`${items.data}->>'requestId'=${requestId}`);
async function preparationCandidate(tx:Tx,s:Scope){
 const h=await head(tx,s),latest=(await history(tx,s,planType))[0],plan=latest?record(latest):null;
 if(!plan||!planCurrent(plan,h)||(await history(tx,s,prepType)).map(record).some(r=>r.facts.planId===plan.id))return null;
 const requirements=plan.facts.template.requirements as Requirement[],available=await evidence(tx,s);
 return {projectId:s.projectId,inspectionId:s.inspectionId,title:h.title,scheduledDate:h.scheduledDate,permitId:h.permitId,planId:plan.id,planSha256:plan.sha256,templateTitle:String(plan.facts.template.title),requirements,evidence:available.filter(e=>requirements.some(r=>r.category===e.category)&&e.observed<=h.scheduledDate).map(({creator:_,...e})=>e)};
}
export async function listPreparationGroupWork(s:DailyScope){return db.transaction(async tx=>{
 await lock(tx,dailyScope(s));const candidates=await tx.execute<{projectId:string;projectTitle:string;inspectionId:string}>(sql`
 SELECT job.id AS "projectId",job.title AS "projectTitle",inspection.id AS "inspectionId"
 FROM module_workflow_items inspection JOIN module_workflow_items permit ON permit.id::text=inspection.data->>'permitId'
 JOIN module_workflow_items job ON job.id::text=permit.data->>'projectId'
 WHERE inspection.tenant_id=${s.tenantId} AND inspection.module_slug=${slug} AND inspection.item_type='industry_v1:inspection' AND inspection.status='scheduled' AND inspection.deleted_at IS NULL
 AND permit.tenant_id=inspection.tenant_id AND permit.module_slug=inspection.module_slug AND permit.item_type='industry_v1:permit' AND permit.deleted_at IS NULL
 AND job.tenant_id=inspection.tenant_id AND job.module_slug=inspection.module_slug AND job.item_type='industry_v1:project' AND job.deleted_at IS NULL AND inspection.data->>'date'>=${today()}
 AND EXISTS(SELECT 1 FROM module_workflow_items plan WHERE plan.tenant_id=inspection.tenant_id AND plan.module_slug=inspection.module_slug AND plan.item_type=${planType} AND plan.deleted_at IS NULL AND plan.data->>'inspectionId'=inspection.id::text AND plan.data->>'projectId'=job.id::text)
 ORDER BY inspection.data->>'date',job.title,inspection.id LIMIT 101`);
 const work=[];let withheld=0;for(const c of candidates.rows.slice(0,100)){try{const view=await preparationCandidate(tx,{...s,projectId:c.projectId,inspectionId:c.inspectionId});if(view)work.push({...view,projectTitle:c.projectTitle});}catch(e){if(!(e instanceof PreinspectionError))throw e;withheld++;}}
 return {work,withheld,truncated:candidates.rows.length>100};
});}
async function preparationGroupFacts(tx:Tx,s:DailyScope,input:PreparationGroup){
 if(input.selections.length<2||input.selections.length>10||new Set(input.selections.map(x=>x.inspectionId)).size!==input.selections.length||new Set(input.selections.map(x=>x.command.requestId)).size!==input.selections.length||input.selections.reduce((n,x)=>n+x.command.evidence.length,0)>60)throw blocked('Choose two to ten exact distinct scheduled inspections and up to 60 actual references.');
 const facts=[];
 for(const x of input.selections){const scope={...s,projectId:x.projectId,inspectionId:x.inspectionId},view=await preparationCandidate(tx,scope);if(!view||view.planId!==x.command.planId||view.planSha256!==x.command.planSha256)throw blocked('One current native inspection plan changed or already has prepared evidence.');
  const plan=record((await history(tx,scope,planType))[0]),selected=await resolvePrep(tx,scope,plan,x.command.evidence);
  facts.push({projectId:x.projectId,inspectionId:x.inspectionId,planId:plan.id,planSha256:plan.sha256,title:view.title,scheduledDate:view.scheduledDate,note:x.command.note,evidence:selected.map(({source,...line})=>({...line,source:{id:source.id,version:source.version,title:source.title,category:source.category,reference:source.reference,observed:source.observed}}))});
 }
 return {facts,sha256:hash({input,facts})};
}
export async function reviewPreparationGroup(s:DailyScope,input:PreparationGroup){return db.transaction(async tx=>{await lock(tx,dailyScope(s));return preparationGroupFacts(tx,s,input);});}
function preparationGroupReceipt(row:Row,s:DailyScope,requestId:string,binding?:string){const p=row.data.payload;
 if(row.createdByUserId!==s.actorId||row.data.requestId!==requestId||(binding&&row.data.binding!==binding)||typeof p!=='string'||createHash('sha256').update(p).digest('hex')!==row.data.sha256)throw missing();let r;try{r=JSON.parse(p);}catch{throw missing();}if(r.requestId!==requestId||r.binding!==row.data.binding||!Array.isArray(r.results))throw missing();return {...r,id:row.id};}
export async function readPreparationGroup(s:DailyScope,requestId:string){return db.transaction(async tx=>{await lock(tx,dailyScope(s));const rows=await tx.select().from(items).where(preparationGroupRows(s,requestId)).limit(2);if(rows.length!==1)throw missing();return {receipt:preparationGroupReceipt(rows[0],s,requestId)};});}
export async function submitPreparationGroup(s:DailyScope,input:PreparationGroup,expectedSha256:string){return db.transaction(async tx=>{
 await lock(tx,dailyScope(s));const binding=hash({input,expectedSha256}),prior=await tx.select().from(items).where(preparationGroupRows(s,input.requestId)).limit(2);
 if(prior.length){if(prior.length!==1)throw missing();return {receipt:preparationGroupReceipt(prior[0],s,input.requestId,binding),replayed:true};}
 const review=await preparationGroupFacts(tx,s,input);if(review.sha256!==expectedSha256)throw blocked('Exact current inspection plans or recorded references changed. No preparations submitted.');
 const results=[];for(const x of input.selections){const result=await preparePreinspectionLocked(tx,{...s,projectId:x.projectId,inspectionId:x.inspectionId},x.command,binding);if(result.replayed)throw blocked('An existing preparation cannot be reused by another group.');const p=result.preparation;results.push({projectId:x.projectId,inspectionId:x.inspectionId,requestId:x.command.requestId,planId:x.command.planId,planSha256:x.command.planSha256,preparationId:p.id,preparationSha256:p.sha256,evidence:x.command.evidence,note:x.command.note});}
 const receipt={requestId:input.requestId,binding,expectedSha256,results},payload=JSON.stringify(receipt);
 const [row]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:preparationGroupType,title:'Actual scheduled inspection preparations',status:'recorded',createdByUserId:s.actorId,data:{requestId:input.requestId,binding,payload,sha256:createHash('sha256').update(payload).digest('hex')}}).returning();return {receipt:{...receipt,id:row.id},replayed:false};
});}

// An existing named same-job crew worker may be assigned the exact current
// preparation checklist. Observations are not evidence-reference submissions,
// original-file verification or authority readiness/pass decisions.
const walkType='construction_preinspection_field_walk_v1';
const walkId=z.string().uuid(),walkVer=z.number().int().positive(),walkSha=z.string().regex(/^[a-f0-9]{64}$/);
const walkBase=z.object({requestId:walkId,planId:walkId,planSha256:walkSha,previousId:walkId.nullable()});
const walkCapture=z.object({observed:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),title:z.string().trim().min(2).max(160),reference:z.string().trim().min(3).max(240)}).strict();
const walkLine=z.object({index:z.number().int().min(0).max(11),state:z.enum(['observed_ready','blocked','not_checked']),note:z.string().trim().min(3).max(400),capture:walkCapture.optional()}).strict();
export const fieldWalkCommand=z.discriminatedUnion('action',[
 walkBase.extend({action:z.literal('assign'),dispatchId:walkId,dispatchVersion:walkVer,reason:z.string().trim().min(3).max(400)}).strict(),
 walkBase.extend({action:z.literal('submit'),lines:z.array(walkLine).min(1).max(12),confirmed:z.literal(true)}).strict(),
 walkBase.extend({action:z.literal('review'),decision:z.enum(['reviewed','return']),note:z.string().trim().min(3).max(400)}).strict(),
 walkBase.extend({action:z.literal('withdraw'),note:z.string().trim().min(3).max(400)}).strict(),
]);
type WalkCommand=z.infer<typeof fieldWalkCommand>;
type WalkActor=Scope&{manager:boolean};
async function walkMember(tx:Tx,s:Scope,userId:string,manager=false){
 const m=await tx.execute<{role:string}>(sql`SELECT roster.role FROM tenant_users roster JOIN users worker ON worker.id=roster.user_id WHERE roster.tenant_id=${s.tenantId} AND roster.user_id=${userId} AND roster.role IN ('owner','admin','member') AND worker.status='active' AND worker.deleted_at IS NULL AND worker.platform_role='user' FOR SHARE OF roster,worker`);
 if(m.rows.length!==1)return false;
 await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a JOIN modules m ON m.id=a.module_id WHERE a.tenant_id=${s.tenantId} AND a.user_id=${userId} AND m.slug=${slug} FOR SHARE OF a`);
 const access=await resolveTenantModuleAccess(userId,s.tenantId,slug,{requireTenantGrants:true});
 return access.hasAccess&&!access.viaPlatformRole&&['user','manager'].includes(access.accessLevel)&&(!manager||access.accessLevel==='manager'||['owner','admin'].includes(m.rows[0].role));
}
async function walkDispatch(tx:Tx,s:Scope,dispatchId?:string){
 const rows=await tx.execute<{id:string;version:number;workerId:string;workerName:string;title:string;startsAt:string;endsAt:string}>(sql`
 SELECT d.id,d.version,u.id AS "workerId",u.name AS "workerName",d.title,d.data->>'startsAt' AS "startsAt",d.data->>'endsAt' AS "endsAt" FROM module_workflow_items d
 JOIN module_workflow_items m ON m.id::text=d.data->>'milestoneId' AND m.tenant_id=d.tenant_id AND m.module_slug=d.module_slug AND m.item_type='industry_v1:crew_milestone' AND m.deleted_at IS NULL AND m.status IN ('scheduled','in_progress') AND m.data->>'projectId'=${s.projectId}
 JOIN users u ON u.id::text=d.data->>'assigneeId' AND u.status='active' AND u.deleted_at IS NULL
 WHERE d.tenant_id=${s.tenantId} AND d.module_slug=${slug} AND d.item_type='construction_crew_dispatch_v1' AND d.status='acknowledged' AND d.deleted_at IS NULL AND d.data->>'projectId'=${s.projectId} AND d.data->>'endsAt'>=${new Date().toISOString()} ${dispatchId?sql`AND d.id=${dispatchId}`:sql``} ORDER BY u.name,d.id LIMIT 51`);
 if(rows.rows.length>50)throw blocked('This job exceeds its current crew assignment review limit.');
 return rows.rows.filter(r=>Number.isFinite(Date.parse(r.endsAt))&&(!!dispatchId||r.workerId!==s.actorId));
}
async function walkContext(tx:Tx,s:WalkActor){
 if(!await walkMember(tx,s,s.actorId,s.manager))throw missing();
 const h=await head(tx,s),plans=await history(tx,s,planType),plan=plans[0]?record(plans[0]):null;
 if(!plan||!planCurrent(plan,h))throw blocked('The exact scheduled preparation plan is not current.');
 const all=await history(tx,s,walkType),events=all.map(record).filter(r=>r.facts.planId===plan.id);
 const ordered:typeof events=[];let last:string|null=null;
 while(true){const next=events.filter(r=>r.facts.previousId===last);if(!next.length)break;if(next.length!==1||ordered.includes(next[0]))throw blocked('The field walk history could not be verified.');ordered.push(next[0]);last=next[0].id;}
 if(ordered.length!==events.length||new Set(ordered.map(r=>r.requestId)).size!==ordered.length)throw blocked('The field walk history could not be verified.');
 let assigned:typeof events[number]|undefined;
 for(const [index,r] of ordered.entries()){
  const f=r.facts,p=ordered[index-1]?.facts;
  if(f.planSha256!==plan.sha256||!['assign','submit','review','withdraw'].includes(f.action))throw blocked('The field walk history could not be verified.');
  if(f.action==='assign'){if(f.recordedBy===f.workerId||p&&p.action!=='withdraw')throw blocked('The field walk history could not be verified.');assigned=r;continue;}
  if(!assigned||f.workerId!==assigned.facts.workerId||f.dispatchId!==assigned.facts.dispatchId||f.dispatchVersion!==assigned.facts.dispatchVersion||f.workerName!==assigned.facts.workerName)throw blocked('The field walk history could not be verified.');
  const allowed=f.action==='submit'?f.recordedBy===f.workerId&&(p?.action==='assign'||p?.action==='review'&&p.decision==='return')&&Array.isArray(f.lines)&&f.lines.length===plan.facts.template.requirements.length&&f.lines.every((x:unknown,i:number)=>{const l=walkLine.safeParse(x);return l.success&&l.data.index===i;}):f.action==='review'?f.recordedBy!==f.workerId&&p?.action==='submit'&&['reviewed','return'].includes(f.decision):f.recordedBy!==f.workerId&&p?.action!=='withdraw'&&!(p?.action==='review'&&p.decision==='reviewed');
  if(!allowed)throw blocked('The field walk history could not be verified.');
  if(f.action==='submit'){
   const requested=(f.lines as z.infer<typeof walkLine>[]).filter(l=>l.capture);
   const captured=f.captured??[];if(!Array.isArray(captured)||captured.length!==requested.length||new Set(captured.map(x=>x.evidenceId)).size!==captured.length)throw blocked('The retained field reference linkage could not be verified.');
   if(requested.length){const available=await evidence(tx,s);for(const line of requested){const ref=line.capture!,link=captured.find(x=>x.index===line.index),source=available.find(x=>x.id===link?.evidenceId&&x.version===link?.evidenceVersion);
    if(line.state!=='observed_ready'||!source||source.creator!==f.workerId||source.category!==plan.facts.template.requirements[line.index].category||source.reference!==ref.reference||source.observed!==ref.observed||source.title!==ref.title||link.reference!==ref.reference||link.observed!==ref.observed||link.category!==source.category)throw blocked('The retained field reference linkage could not be verified.');
   }}
  }
 }
 const tail=ordered.at(-1)??null,assignment=[...ordered].reverse().find(r=>r.facts.action==='assign')??null;
 const dispatch=assignment?(await walkDispatch(tx,s,String(assignment.facts.dispatchId))).find(r=>r.id===assignment.facts.dispatchId&&r.version===assignment.facts.dispatchVersion&&r.workerId===assignment.facts.workerId):undefined;
 const currentWorker=!!dispatch&&await walkMember(tx,s,dispatch.workerId);
 const own=currentWorker&&assignment?.facts.workerId===s.actorId;
 if(!s.manager&&!own)throw missing();
 const reviewed=tail?.facts.action==='review'&&tail.facts.decision==='reviewed',closed=reviewed||tail?.facts.action==='withdraw';
 const prepared=(await history(tx,s,prepType)).map(record).some(r=>r.facts.planId===plan.id);
 const canAssign=s.manager&&!prepared&&!reviewed&&(!tail||tail.facts.action==='withdraw');
 const canSubmit=own&&!prepared&&!!tail&&(tail.facts.action==='assign'||tail.facts.action==='review'&&tail.facts.decision==='return');
 const canReview=s.manager&&currentWorker&&!prepared&&tail?.facts.action==='submit'&&assignment?.facts.workerId!==s.actorId;
 const canWithdraw=s.manager&&!!assignment&&!closed&&tail?.facts.action!=='withdraw'&&assignment.facts.workerId!==s.actorId;
 const requirements=plan.facts.template.requirements as Requirement[];
 const candidates=s.manager&&canAssign?await walkDispatch(tx,s):[];
 const eligible=[];for(const c of candidates)if(await walkMember(tx,s,c.workerId))eligible.push(c);
 return {h,plan,ordered,tail,assignment,currentWorker,canAssign,canSubmit,canReview,canWithdraw,requirements,eligible};
}
function walkView(s:WalkActor,b:Awaited<ReturnType<typeof walkContext>>){
 return {projectId:s.projectId,inspectionId:s.inspectionId,title:b.h.title,scheduledDate:b.h.scheduledDate,planId:b.plan.id,planSha256:b.plan.sha256,requirements:b.requirements.map(r=>({label:r.label,category:r.category})),current:b.currentWorker,canAssign:b.canAssign,canSubmit:b.canSubmit,canReview:b.canReview,canWithdraw:b.canWithdraw,eligible:b.eligible,
 events:b.ordered.filter(r=>s.manager||r.facts.workerId===s.actorId).map(r=>({id:r.id,requestId:r.facts.recordedBy===s.actorId?r.requestId:null,action:r.facts.action,workerName:r.facts.workerName,dispatchId:r.facts.dispatchId,dispatchVersion:r.facts.dispatchVersion,previousId:r.facts.previousId,reason:r.facts.reason,lines:r.facts.lines,captured:r.facts.captured,decision:r.facts.decision,note:r.facts.note,recordedAt:r.recordedAt}))};
}
export async function readAssignedFieldWalk(s:WalkActor){return db.transaction(async tx=>{await lock(tx,s);return walkView(s,await walkContext(tx,s));});}
export async function saveAssignedFieldWalk(s:WalkActor,c:WalkCommand){return db.transaction(async tx=>{
 await lock(tx,s);const b=await walkContext(tx,s),prior=retry(await history(tx,s,walkType),s,c);if(prior)return walkView(s,b);
 if(c.planId!==b.plan.id||c.planSha256!==b.plan.sha256||c.previousId!==(b.tail?.id??null)||b.ordered.length>=24)throw blocked('The exact preparation or field walk changed. Reload before continuing.');
 if(c.action==='assign'&&!b.canAssign||c.action==='submit'&&!b.canSubmit||c.action==='review'&&!b.canReview||c.action==='withdraw'&&!b.canWithdraw)throw blocked('That field walk action is no longer available.');
 const selected=c.action==='assign'?b.eligible.find(r=>r.id===c.dispatchId&&r.version===c.dispatchVersion):null;
 if(c.action==='assign'&&!selected)throw blocked('Choose an exact current acknowledged same-job crew visit.');
 if(c.action==='submit'&&(c.lines.length!==b.requirements.length||c.lines.some((r,i)=>r.index!==i)))throw blocked('Record one actual observation or not-checked note for every exact requirement.');
 const worker=selected?{workerId:selected.workerId,workerName:selected.workerName,dispatchId:selected.id,dispatchVersion:selected.version}:{workerId:b.assignment!.facts.workerId,workerName:b.assignment!.facts.workerName,dispatchId:b.assignment!.facts.dispatchId,dispatchVersion:b.assignment!.facts.dispatchVersion};
 const captured:{index:number;evidenceId:string;evidenceVersion:number;reference:string;observed:string;category:string}[]=[];
 if(c.action==='submit'){
  const offered=c.lines.filter(l=>l.capture);if(offered.length){
   const current=(await walkDispatch(tx,s,String(worker.dispatchId))).find(d=>d.id===worker.dispatchId&&d.version===worker.dispatchVersion&&d.workerId===s.actorId);
   if(!current||!Number.isFinite(Date.parse(current.startsAt))||Date.now()<Date.parse(current.startsAt))throw blocked('Actual references can only be captured during the current acknowledged assigned visit.');
   const available=await evidence(tx,s),normalized=offered.map(l=>norm(l.capture!.reference));
   if(new Set(normalized).size!==normalized.length||offered.some(l=>l.state!=='observed_ready'||!day(l.capture!.observed)||l.capture!.observed<current.startsAt.slice(0,10)||l.capture!.observed>today()||l.capture!.observed>b.h.scheduledDate||available.some(e=>norm(e.reference)===norm(l.capture!.reference))))throw blocked('Use a distinct actual reference and date within this assigned visit for each observed-ready requirement. Existing native references are not duplicated.');
   const contract=constructionContract.inspection_evidence;
   for(const l of offered){const r=l.capture!,category=b.requirements[l.index].category;let data:ReturnType<typeof contract.parse>;
    try{data=contract.parse({inspectionId:s.inspectionId,observed:r.observed,category,reference:r.reference,observation:l.note});contract.validateState({status:contract.initial,data},undefined);}catch{throw blocked('The actual native evidence details are invalid.');}
    const [made]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:'industry_v1:inspection_evidence',status:contract.initial,title:r.title,createdByUserId:s.actorId,data}).returning();
    await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:made.itemType,entityId:made.id,action:slug+'_industry_created',metadata:{moduleSlug:slug,status:made.status}});
    captured.push({index:l.index,evidenceId:made.id,evidenceVersion:made.version,reference:r.reference,observed:r.observed,category});
   }
  }
 }
 await write(tx,s,walkType,'Assigned internal field readiness walk',c,{projectId:s.projectId,inspectionId:s.inspectionId,planId:b.plan.id,planSha256:b.plan.sha256,recordedBy:s.actorId,...worker,previousId:c.previousId,action:c.action,...(c.action==='assign'?{reason:c.reason}:c.action==='submit'?{lines:c.lines,...(captured.length?{captured}:{})}:c.action==='review'?{decision:c.decision,note:c.note}:{note:c.note})});
 return walkView(s,await walkContext(tx,s));
});}
export async function listMyAssignedFieldWalks(s:{tenantId:string;actorId:string}){const root={...s,projectId:'',inspectionId:'',manager:false};return db.transaction(async tx=>{
 await lock(tx,root);if(!await walkMember(tx,root,s.actorId))throw missing();
 const rows=await tx.execute<{projectId:string;inspectionId:string}>(sql`SELECT DISTINCT data->>'projectId' AS "projectId",data->>'inspectionId' AS "inspectionId" FROM module_workflow_items WHERE tenant_id=${s.tenantId} AND module_slug=${slug} AND item_type=${walkType} AND deleted_at IS NULL AND data->>'facts' IS NOT NULL AND (data->>'facts')::jsonb->>'workerId'=${s.actorId} ORDER BY "projectId","inspectionId" LIMIT 51`);
 const work=[];for(const row of rows.rows.slice(0,50))try{work.push(walkView({...root,...row},await walkContext(tx,{...root,...row})));}catch(e){if(!(e instanceof PreinspectionError))throw e;}
 return {work,truncated:rows.rows.length>50};
});}
