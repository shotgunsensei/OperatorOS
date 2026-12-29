import {createHash} from 'node:crypto';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../../db.js';
import {moduleWorkflowItems as items,activityFeed} from '../../schema.js';
import {resolveTenantModuleAccess} from '../tenant-entitlements.js';
import {constructionEquipmentWarrantyEditionType,verifiesConstructionEquipmentEdition} from './construction-equipment-register-integrity.js';
import {isCurrentCloseoutInTransaction,ConstructionCloseoutError} from './construction-closeout-store.js';
const slug='permit-warranty',kind='construction_installed_asset_detail_v1';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Scope={tenantId:string;projectId:string;editionId:string;actorId:string};type Row=typeof items.$inferSelect;
const id=z.string().uuid(),sha=z.string().regex(/^[a-f0-9]{64}$/),text=(min:number,max:number)=>z.string().trim().min(min).max(max),day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v=>{const d=new Date(v+'T00:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===v;});
const common=z.object({requestId:id,previousId:id.nullable(),editionSha256:sha,sourceSha256:sha});
const installedAssetRecord=common.extend({action:z.literal('record'),manufacturer:text(0,100),model:text(0,100),serialNumber:text(0,120),location:text(2,180),observedOn:day,identityReference:text(3,160),manualReference:text(0,160),condition:z.enum(['observed_installed','issue_observed','not_accessible']),note:text(4,400),confirmedActualIdentity:z.literal(true)}).strict();
const installedAssetReview=common.extend({action:z.literal('review'),decision:z.enum(['accept','return']),note:text(4,350)}).strict();
export const installedAssetCommand=z.discriminatedUnion('action',[installedAssetRecord,installedAssetReview]);
type Command=z.infer<typeof installedAssetCommand>;
const facts=z.object({projectId:id,editionId:id,assetTag:z.string(),actorId:id,command:installedAssetCommand}).strict();
export class InstalledAssetError extends Error{constructor(readonly status:404|409,message:string){super(message);}}
const blocked=(m:string)=>new InstalledAssetError(409,m),missing=()=>new InstalledAssetError(404,'Current installed asset detail not found.');
const tenant=(s:Scope,k:string)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,k),isNull(items.deletedAt));
const local=(s:Scope)=>and(tenant(s,kind),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'editionId'=${s.editionId}`);
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex'),norm=(v:string)=>v.normalize('NFKC').trim().toLowerCase();
async function manager(tx:Tx,s:Scope,userId:string){const r=await tx.execute<{role:string}>(sql`SELECT roster.role FROM tenant_users roster JOIN users u ON u.id=roster.user_id WHERE roster.tenant_id=${s.tenantId} AND roster.user_id=${userId} AND roster.role IN ('owner','admin','member') AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user' FOR SHARE OF roster,u`);if(r.rows.length!==1)return false;
 const a=await resolveTenantModuleAccess(userId,s.tenantId,slug,{requireTenantGrants:true});return a.hasAccess&&!a.viaPlatformRole&&(a.accessLevel==='manager'||a.accessLevel==='user'&&['owner','admin'].includes(r.rows[0].role));}
function events(rows:Row[],s:Scope,asset:Row){
 if(rows.length>40)throw blocked('Installed asset detail history limit reached.');
 const all=rows.map(r=>{let f;try{f=facts.parse(JSON.parse(String(r.data.payload)));}catch{throw blocked('Stored installed asset detail invalid.');}
  if(hash(f)!==r.data.sha256||r.version!==1||f.actorId!==r.createdByUserId||f.projectId!==s.projectId||f.editionId!==s.editionId||f.assetTag!==asset.data.assetTag||f.command.editionSha256!==asset.data.editionSha256||f.command.sourceSha256!==asset.data.sourceSha256||f.command.requestId!==r.data.requestId||r.status!==f.command.action)throw blocked('Stored installed asset detail invalid.');return {id:r.id,at:r.createdAt.toISOString(),f};});
 const chain:typeof all=[];while(chain.length<all.length){const next=all.filter(e=>e.f.command.previousId===(chain.at(-1)?.id??null));if(next.length!==1||chain.includes(next[0]))throw blocked('Stored installed asset sequence invalid.');chain.push(next[0]);}
 if(new Set(chain.map(e=>e.f.command.requestId)).size!==chain.length)throw blocked('Stored installed asset sequence invalid.');
 const refs=new Set<string>();for(const [i,e] of chain.entries()){const c=e.f.command,p=chain[i-1]?.f.command;if(c.action==='record'){if(c.condition!=='not_accessible'&&(!c.manufacturer||!c.model||!c.serialNumber)||p&&p.action!=='review'||refs.has(norm(c.identityReference))||c.observedOn>e.at.slice(0,10))throw blocked('Stored installed asset observation invalid.');refs.add(norm(c.identityReference));}else if(p?.action!=='record'||chain[i-1].f.actorId===e.f.actorId||c.decision==='accept'&&p.condition==='not_accessible')throw blocked('Stored independent installed asset review invalid.');}
 return {chain,refs};
}
async function context(tx:Tx,s:Scope){
 if(!await manager(tx,s,s.actorId))throw missing();const [asset]=await tx.select().from(items).where(and(tenant(s,constructionEquipmentWarrantyEditionType),eq(items.id,s.editionId),sql`${items.data}->>'projectId'=${s.projectId}`)).limit(1);if(!asset||!verifiesConstructionEquipmentEdition(asset.data,asset.createdByUserId))throw missing();
 const versions=await tx.select().from(items).where(and(tenant(s,constructionEquipmentWarrantyEditionType),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'assetTag'=${String(asset.data.assetTag)}`)).limit(21);if(versions.length>20||versions.some(r=>!verifiesConstructionEquipmentEdition(r.data,r.createdByUserId)))throw blocked('Current equipment warranty editions invalid.');
 const latest=versions.sort((a,b)=>Number(b.data.edition)-Number(a.data.edition))[0];let sourceCurrent=false;try{sourceCurrent=latest?.id===asset.id&&await isCurrentCloseoutInTransaction(tx,s,String(asset.data.sourceId),String(asset.data.sourceSha256));}catch(e){if(!(e instanceof ConstructionCloseoutError))throw e;}
 const h=events(await tx.select().from(items).where(local(s)).limit(41),s,asset),tail=h.chain.at(-1),c=tail?.f.command;
 return {asset,sourceCurrent,...h,tail,canRecord:sourceCurrent&&(!c||c.action==='review'),canReview:sourceCurrent&&c?.action==='record'&&tail?.f.actorId!==s.actorId};
}
function view(s:Scope,b:Awaited<ReturnType<typeof context>>){return {projectId:s.projectId,editionId:s.editionId,assetTag:b.asset.data.assetTag,equipment:b.asset.data.equipment,editionSha256:b.asset.data.editionSha256,sourceSha256:b.asset.data.sourceSha256,sourceCurrent:b.sourceCurrent,canRecord:b.canRecord,canReview:b.canReview,history:b.chain.map(e=>({id:e.id,at:e.at,own:e.f.actorId===s.actorId,command:{...e.f.command,requestId:e.f.actorId===s.actorId?e.f.command.requestId:null}}))};}
const lock=(tx:Tx,s:Scope)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
export function readInstalledAsset(s:Scope){return db.transaction(async tx=>{await lock(tx,s);return view(s,await context(tx,s));});}
export function writeInstalledAsset(s:Scope,c:Command){return db.transaction(async tx=>{await lock(tx,s);return writeInstalledAssetLocked(tx,s,c);});}
async function writeInstalledAssetLocked(tx:Tx,s:Scope,c:Command,requireNew=false){const b=await context(tx,s),prior=b.chain.find(e=>e.f.command.requestId===c.requestId);if(prior){if(requireNew||prior.f.actorId!==s.actorId||hash(prior.f.command)!==hash(c))throw blocked('Original installed asset detail action changed.');return view(s,b);}
 if(c.previousId!==(b.tail?.id??null)||c.editionSha256!==b.asset.data.editionSha256||c.sourceSha256!==b.asset.data.sourceSha256||b.chain.length>=40||!(c.action==='record'?b.canRecord:b.canReview))throw blocked('The exact current asset detail or warranty edition changed.');
 if(c.action==='record'){
  if(c.observedOn>new Date().toISOString().slice(0,10)||b.refs.has(norm(c.identityReference)))throw blocked('Use a distinct actual identity observation reference and nonfuture date.');
  if(c.condition!=='not_accessible'){
   if(!c.manufacturer||!c.model||!c.serialNumber)throw blocked('Verify actual manufacturer, model and serial or record that identity was not accessible.');
   const identityKey=hash([norm(c.manufacturer),norm(c.model),norm(c.serialNumber)]);
   const other=await tx.select({id:items.id}).from(items).where(and(tenant(s,kind),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'assetTag'<>${String(b.asset.data.assetTag)}`,sql`${items.data}->>'identityKey'=${identityKey}`)).limit(1);if(other.length)throw blocked('That actual manufacturer/model/serial was already recorded for a different same-job asset. Review the existing register; do not duplicate identity.');
  }
 }else{const p=b.tail?.f.command;if(p?.action!=='record'||!await manager(tx,s,b.tail!.f.actorId)||c.decision==='accept'&&p.condition==='not_accessible')throw blocked('Independent verified asset observation is required; return unavailable equipment for correction.');}
 const f={projectId:s.projectId,editionId:s.editionId,assetTag:String(b.asset.data.assetTag),actorId:s.actorId,command:c},identityKey=c.action==='record'&&c.condition!=='not_accessible'?hash([norm(c.manufacturer),norm(c.model),norm(c.serialNumber)]):null;
 const [r]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:kind,status:c.action,title:'Actual installed asset detail',createdByUserId:s.actorId,data:{projectId:s.projectId,editionId:s.editionId,assetTag:String(b.asset.data.assetTag),requestId:c.requestId,identityKey,payload:JSON.stringify(f),sha256:hash(f)}}).returning({id:items.id});
 await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:kind,entityId:r.id,action:'permit_installed_asset_'+c.action,metadata:{projectId:s.projectId,editionId:s.editionId}});return view(s,await context(tx,s));}

const groupKind='construction_installed_asset_observation_group_v1';
export const installedAssetGroupCommand=z.object({requestId:id,confirmedActualObservations:z.literal(true),observations:z.array(z.object({editionId:id,command:installedAssetRecord}).strict()).min(2).max(8)}).strict();
type Group=z.infer<typeof installedAssetGroupCommand>;
const groupFact=z.object({projectId:id,actorId:id,command:installedAssetGroupCommand,observations:z.array(z.object({editionId:id,assetTag:z.string(),observationId:id,command:installedAssetRecord}).strict()).min(2).max(8)}).strict();
async function groupProject(tx:Tx,s:Scope){if(!await manager(tx,s,s.actorId))throw missing();const [job]=await tx.select({id:items.id}).from(items).where(and(tenant(s,'industry_v1:project'),eq(items.id,s.projectId))).limit(1);if(!job)throw missing();}
export async function readInstalledAssetGroup(s:Scope){return db.transaction(async tx=>{
 await lock(tx,s);await groupProject(tx,s);
 const limit=200,rows=await tx.select().from(items).where(and(tenant(s,constructionEquipmentWarrantyEditionType),sql`${items.data}->>'projectId'=${s.projectId}`)).limit(limit+1);if(rows.length>limit)throw blocked('Equipment register capacity exceeded.');
 const latest=new Map<string,Row>();let withheld=0;
 for(const r of rows){if(!verifiesConstructionEquipmentEdition(r.data,r.createdByUserId)){withheld++;continue;}const tag=String(r.data.assetTag),prior=latest.get(tag);if(!prior||Number(r.data.edition)>Number(prior.data.edition))latest.set(tag,r);}
 const candidates=Array.from(latest.values()).sort((a,b)=>String(a.data.assetTag).localeCompare(String(b.data.assetTag))),work=[];
 for(const r of candidates.slice(0,60)){try{const b=await context(tx,{...s,editionId:r.id});if(b.canRecord)work.push({editionId:r.id,assetTag:String(r.data.assetTag),equipment:String(r.data.equipment),editionSha256:String(r.data.editionSha256),sourceSha256:String(r.data.sourceSha256),previousId:b.tail?.id??null});}catch(e){if(!(e instanceof InstalledAssetError))throw e;withheld++;}}
 return {projectId:s.projectId,work,withheld,truncated:candidates.length>60};
});}
function groupReceipt(s:Scope,row:Row,c:Group){
 let raw;try{raw=JSON.parse(String(row.data.payload));}catch{throw blocked('Original installed observation group receipt invalid.');}
 const f=groupFact.safeParse(raw);if(!f.success||row.createdByUserId!==s.actorId||row.version!==1||row.status!=='recorded'||hash(raw)!==row.data.sha256||f.data.projectId!==s.projectId||f.data.actorId!==s.actorId||row.data.commandSha256!==hash(c)||hash(f.data.command)!==hash(c)||f.data.observations.length!==c.observations.length||new Set(f.data.observations.map(a=>a.observationId)).size!==c.observations.length||c.observations.some((a,i)=>{const r=f.data.observations[i];return r.editionId!==a.editionId||hash(r.command)!==hash(a.command);}))throw blocked('Original installed observation group receipt invalid.');
 return {id:row.id,projectId:s.projectId,requestId:c.requestId,observations:f.data.observations};
}
export async function applyInstalledAssetGroup(s:Scope,c:Group){return db.transaction(async tx=>{
 await lock(tx,s);await groupProject(tx,s);
 if(new Set(c.observations.map(x=>x.editionId)).size!==c.observations.length||new Set(c.observations.map(x=>x.command.requestId)).size!==c.observations.length||c.observations.some(x=>x.command.requestId===c.requestId)||new Set(c.observations.map(x=>norm(x.command.identityReference))).size!==c.observations.length)throw blocked('Choose distinct actual asset editions, observation references and original requests.');
 const prior=await tx.select().from(items).where(and(tenant(s,groupKind),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'requestId'=${c.requestId}`)).limit(2);
 if(prior.length){if(prior.length!==1)throw blocked('Original installed observation group receipt invalid.');return {receipt:groupReceipt(s,prior[0],c),replayed:true};}
 const recorded=[];for(const a of c.observations){const v=await writeInstalledAssetLocked(tx,{...s,editionId:a.editionId},a.command,true),r=v.history.find(e=>e.own&&e.command.requestId===a.command.requestId&&e.command.action==='record');
  if(!r||v.editionId!==a.editionId||v.editionSha256!==a.command.editionSha256||v.sourceSha256!==a.command.sourceSha256||!v.sourceCurrent||v.canReview)throw blocked('Exact installed observation could not be verified.');recorded.push({editionId:a.editionId,assetTag:String(v.assetTag),observationId:r.id,command:a.command});
 }
 if(new Set(recorded.map(r=>r.assetTag)).size!==recorded.length)throw blocked('Select distinct current physical assets.');
 const fact={projectId:s.projectId,actorId:s.actorId,command:c,observations:recorded},[row]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:groupKind,title:'Actual installed equipment observation group',status:'recorded',createdByUserId:s.actorId,data:{projectId:s.projectId,requestId:c.requestId,commandSha256:hash(c),payload:JSON.stringify(fact),sha256:hash(fact)}}).returning();
 return {receipt:groupReceipt(s,row,c),replayed:false};
});}

const reviewGroupKind='construction_installed_asset_review_group_v1';
export const installedAssetReviewGroupCommand=z.object({requestId:id,confirmedIndependentReview:z.literal(true),reviews:z.array(z.object({editionId:id,command:installedAssetReview}).strict()).min(2).max(8)}).strict();
type ReviewGroup=z.infer<typeof installedAssetReviewGroupCommand>;
const reviewGroupFact=z.object({projectId:id,actorId:id,command:installedAssetReviewGroupCommand,reviews:z.array(z.object({editionId:id,assetTag:z.string(),reviewId:id,command:installedAssetReview}).strict()).min(2).max(8)}).strict();
export async function readInstalledAssetReviewGroup(s:Scope){return db.transaction(async tx=>{
 await lock(tx,s);await groupProject(tx,s);
 const cap=200,rows=await tx.select().from(items).where(and(tenant(s,constructionEquipmentWarrantyEditionType),sql`${items.data}->>'projectId'=${s.projectId}`)).limit(cap+1);if(rows.length>cap)throw blocked('Equipment register capacity exceeded.');
 const latest=new Map<string,Row>();let withheld=0;for(const r of rows){if(!verifiesConstructionEquipmentEdition(r.data,r.createdByUserId)){withheld++;continue;}const tag=String(r.data.assetTag),prior=latest.get(tag);if(!prior||Number(r.data.edition)>Number(prior.data.edition))latest.set(tag,r);}
 const candidates=Array.from(latest.values()).sort((a,b)=>String(a.data.assetTag).localeCompare(String(b.data.assetTag))),work=[];
 for(const r of candidates.slice(0,60)){try{const b=await context(tx,{...s,editionId:r.id}),tail=b.tail,c=tail?.f.command;if(b.canReview&&tail&&c?.action==='record'&&await manager(tx,s,tail.f.actorId))work.push({editionId:r.id,assetTag:String(r.data.assetTag),equipment:String(r.data.equipment),editionSha256:String(r.data.editionSha256),sourceSha256:String(r.data.sourceSha256),observationId:tail.id,observationAt:tail.at,observation:{manufacturer:c.manufacturer,model:c.model,serialNumber:c.serialNumber,location:c.location,observedOn:c.observedOn,identityReference:c.identityReference,manualReference:c.manualReference,condition:c.condition,note:c.note}});}catch(e){if(!(e instanceof InstalledAssetError))throw e;withheld++;}}
 return {projectId:s.projectId,work,withheld,truncated:candidates.length>60};
});}
export async function applyInstalledAssetReviewGroup(s:Scope,c:ReviewGroup){return db.transaction(async tx=>{
 await lock(tx,s);await groupProject(tx,s);
 if(new Set(c.reviews.map(x=>x.editionId)).size!==c.reviews.length||new Set(c.reviews.map(x=>x.command.requestId)).size!==c.reviews.length||c.reviews.some(x=>x.command.requestId===c.requestId||!x.command.previousId))throw blocked('Choose distinct exact pending observations and requests.');
 const prior=await tx.select().from(items).where(and(tenant(s,reviewGroupKind),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'requestId'=${c.requestId}`)).limit(2);
 if(prior.length){
  if(prior.length!==1)throw blocked('Original installed review group invalid.');const row=prior[0];let f;try{f=reviewGroupFact.parse(JSON.parse(String(row.data.payload)));}catch{throw blocked('Original installed review group invalid.');}
  if(row.createdByUserId!==s.actorId||row.version!==1||row.status!=='reviewed'||hash(f)!==row.data.sha256||f.projectId!==s.projectId||f.actorId!==s.actorId||hash(f.command)!==hash(c)||f.reviews.length!==c.reviews.length||new Set(f.reviews.map(x=>x.reviewId)).size!==c.reviews.length)throw blocked('Original installed review group invalid.');
  for(const [i,a] of c.reviews.entries()){const b=await context(tx,{...s,editionId:a.editionId}),r=f.reviews[i],actual=b.chain.find(x=>x.id===r.reviewId);if(r.editionId!==a.editionId||r.assetTag!==b.asset.data.assetTag||hash(r.command)!==hash(a.command)||!actual||actual.f.actorId!==s.actorId||hash(actual.f.command)!==hash(a.command))throw blocked('Original exact installed review no longer verifiable.');}
  return {receipt:{id:row.id,projectId:s.projectId,requestId:c.requestId,reviews:f.reviews},replayed:true};
 }
 const recorded=[];for(const a of c.reviews){const v=await writeInstalledAssetLocked(tx,{...s,editionId:a.editionId},a.command,true),r=v.history.at(-1);if(!r||!r.own||r.command.action!=='review'||r.command.requestId!==a.command.requestId||r.command.previousId!==a.command.previousId||r.command.decision!==a.command.decision||r.command.note!==a.command.note||!v.sourceCurrent)throw blocked('Exact independent review could not be verified.');recorded.push({editionId:a.editionId,assetTag:String(v.assetTag),reviewId:r.id,command:a.command});}
 if(new Set(recorded.map(x=>x.assetTag)).size!==recorded.length)throw blocked('Select distinct current physical assets.');
 const fact={projectId:s.projectId,actorId:s.actorId,command:c,reviews:recorded},[row]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:reviewGroupKind,title:'Independent actual installed equipment reviews',status:'reviewed',createdByUserId:s.actorId,data:{projectId:s.projectId,requestId:c.requestId,payload:JSON.stringify(fact),sha256:hash(fact)}}).returning();
 return {receipt:{id:row.id,projectId:s.projectId,requestId:c.requestId,reviews:recorded},replayed:false};
});}
