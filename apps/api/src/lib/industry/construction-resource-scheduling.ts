import {createHash} from 'node:crypto';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items,tenantUsers,users} from '../../schema.js';
import {resolveTenantModuleAccess} from '../tenant-entitlements.js';

const slug='permit-warranty',resourceType='construction_resource_v1',slotType='construction_resource_slot_v1';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
type Scope={tenantId:string;projectId:string;actorId:string;manager:boolean};
type Request={requestId:string};
type Allocation={resourceId:string;expectedResourceVersion:number;appointmentId:string;expectedAppointmentVersion:number;startsAt:string;endsAt:string};
export type ResourceCommand=Request&({action:'register';code:string;name:string;category:'equipment'|'vehicle'|'shared_space'}|({action:'reserve'}&Allocation)|({action:'replace';previousSlotId:string;expectedSlotVersion:number;reason:string}&Allocation)|{action:'unavailable';resourceId:string;expectedResourceVersion:number;startsAt:string;endsAt:string;reason:string}|{action:'release';slotId:string;expectedSlotVersion:number;reason:string}|{action:'retire';resourceId:string;expectedResourceVersion:number;reason:string}|{action:'maintenance_after_return';slotId:string;expectedSlotVersion:number;resourceId:string;expectedResourceVersion:number;startsAt:string;endsAt:string;reason:string});
export class ResourceScheduleError extends Error{constructor(readonly status:403|404|409,message:string){super(message);}}
const missing=()=>new ResourceScheduleError(404,'Exact resource, appointment or current manager scope unavailable.');
const conflict=(message:string)=>new ResourceScheduleError(409,message);
const scope=(s:Scope,kind:string)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,kind),isNull(items.deletedAt));
const lock=(tx:Tx,s:Scope)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
const digest=(c:ResourceCommand)=>createHash('sha256').update(JSON.stringify(c)).digest('hex');
const activeCrew=['scheduled','acknowledged'];
function exactInstant(value:unknown):value is string{if(typeof value!=='string'||!Number.isFinite(Date.parse(value)))return false;return new Date(value).toISOString()===value;}
function validWindow(start:unknown,end:unknown,maxHours=16):start is string{return exactInstant(start)&&exactInstant(end)&&Date.parse(end)>Date.parse(start)&&Date.parse(end)-Date.parse(start)<=maxHours*3600000;}
function heldWindow(row:Row){if(!validWindow(row.data.startsAt,row.data.endsAt,row.data.kind==='unavailable'?31*24:16))throw conflict('A retained resource window could not be verified. Review current resource records.');return {startsAt:String(row.data.startsAt),endsAt:String(row.data.endsAt)};}
function overlaps(a:{startsAt:string;endsAt:string},b:{startsAt:string;endsAt:string}){return a.startsAt<b.endsAt&&a.endsAt>b.startsAt;}
async function managerScope(tx:Tx,s:Scope){
 if(!s.manager)throw missing();
 const [m]=await tx.select({role:tenantUsers.role}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(eq(tenantUsers.tenantId,s.tenantId),eq(tenantUsers.userId,s.actorId),eq(users.status,'active'),isNull(users.deletedAt))).limit(1).for('share');
 const access=await resolveTenantModuleAccess(s.actorId,s.tenantId,slug,{requireTenantGrants:true});
 if(!m||m.role==='viewer'||!access.hasAccess||access.viaPlatformRole||!(access.accessLevel==='manager'||['owner','admin'].includes(m.role)&&access.accessLevel==='user'))throw missing();
 const [project]=await tx.select().from(items).where(and(scope(s,'industry_v1:project'),eq(items.id,s.projectId))).limit(1);
 if(!project)throw missing();return project;
}
async function exactRow(tx:Tx,s:Scope,kind:string,id:string){const [row]=await tx.select().from(items).where(and(scope(s,kind),eq(items.id,id))).limit(1);if(!row)throw missing();return row;}
function resourceView(r:Row){return {id:r.id,name:r.title,code:r.data.code,category:r.data.category,status:r.status,version:r.version};}
function custodyState(r:Row){return r.data.custodyReturnId?'returned':r.data.custodyIssueId?'issued':'not_recorded';}
function slotView(r:Row){return {custodyState:custodyState(r),custodyIssuedAt:r.data.custodyIssuedAt??null,custodyIssueReference:r.data.custodyIssueReference??null,custodyReturnedAt:r.data.custodyReturnedAt??null,custodyReturnReference:r.data.custodyReturnReference??null,custodyReturnCondition:r.data.custodyReturnCondition??null,id:r.id,version:r.version,status:r.status,resourceId:r.data.resourceId,resourceVersion:r.data.resourceVersion,resourceCode:r.data.resourceCode??null,resourceName:r.data.resourceName??null,kind:r.data.kind,projectId:r.data.projectId??null,appointmentId:r.data.appointmentId??null,appointmentVersion:r.data.appointmentVersion??null,startsAt:r.data.startsAt,endsAt:r.data.endsAt,reason:r.data.reason??null,replacesId:r.data.replacesId??null,replacementId:r.data.replacementId??null,releaseReason:r.data.releaseReason??null};}
function receipt(r:Row,c:ResourceCommand,replayed:boolean){return {requestId:c.requestId,action:c.action,replayed,...(r.itemType===resourceType?{resource:resourceView(r)}:{slot:slotView(r)})};}
const maintenanceType='construction_resource_return_maintenance_v1';
async function audit(tx:Tx,s:Scope,r:Row,action:string){await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:r.itemType,entityId:r.id,action:'permit_resource_'+action,metadata:{projectId:s.projectId,version:r.version}});}
async function resources(tx:Tx,s:Scope){
 const active=await tx.select().from(items).where(and(scope(s,resourceType),eq(items.status,'active'))).orderBy(items.title,items.id).limit(101);
 if(active.length>100)throw conflict('More than 100 active resources; retire unused resources before adding another.');
 const retired=await tx.select().from(items).where(and(scope(s,resourceType),eq(items.status,'retired'))).orderBy(sql`${items.updatedAt} DESC`,items.id).limit(50);
 return [...active,...retired];
}
async function heldSlots(tx:Tx,s:Scope){const rows=await tx.select().from(items).where(and(scope(s,slotType),eq(items.status,'held'))).limit(501);if(rows.length>500)throw conflict('More than 500 held resource windows. Release completed allocations before another assignment.');for(const r of rows)heldWindow(r);return rows;}
async function appointment(tx:Tx,s:Scope,id:string){const row=await exactRow(tx,s,'construction_crew_dispatch_v1',id);if(row.data.projectId!==s.projectId)throw missing();const work=await exactRow(tx,s,'industry_v1:crew_milestone',String(row.data.milestoneId));if(work.data.projectId!==s.projectId||!['scheduled','in_progress'].includes(work.status)||!activeCrew.includes(row.status)||!validWindow(row.data.startsAt,row.data.endsAt)||Date.parse(String(row.data.endsAt))<=Date.now())throw conflict('The exact crew appointment is no longer current for a new resource allocation.');
 const assignee=row.data.assigneeId;if(typeof assignee!=='string')throw missing();
 const [worker]=await tx.select({role:tenantUsers.role}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(eq(tenantUsers.tenantId,s.tenantId),eq(tenantUsers.userId,assignee),eq(users.status,'active'),isNull(users.deletedAt))).limit(1).for('share');
 const access=await resolveTenantModuleAccess(assignee,s.tenantId,slug,{requireTenantGrants:true});
 if(!worker||worker.role==='viewer'||!access.hasAccess||access.viaPlatformRole||!['user','manager'].includes(access.accessLevel))throw conflict('Current assigned worker access could not be verified.');return row;}
export async function readConstructionResources(s:Scope){return db.transaction(async tx=>{await lock(tx,s);const project=await managerScope(tx,s);
 const catalog=await resources(tx,s),held=await heldSlots(tx,s);
 const native=await tx.select().from(items).where(and(scope(s,'construction_crew_dispatch_v1'),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.status} in ('scheduled','acknowledged')`,sql`(${items.data}->>'endsAt' IS NULL OR ${items.data}->>'endsAt'>${new Date().toISOString()})`)).orderBy(sql`${items.data}->>'startsAt'`,items.id).limit(101);
 if(native.length>100)throw conflict('Too many current appointments to verify resource availability.');
 const appointments=[];let withheld=0;
 for(const candidate of native){try{const a=await appointment(tx,s,candidate.id);const window={startsAt:String(a.data.startsAt),endsAt:String(a.data.endsAt)};
  appointments.push({id:a.id,version:a.version,title:a.title,status:a.status,...window,availability:catalog.filter(r=>r.status==='active').map(r=>{const clashes=held.filter(x=>x.data.resourceId===r.id&&overlaps(window,heldWindow(x)));return {resourceId:r.id,resourceVersion:r.version,status:clashes.length===0?'available':clashes.length===1&&clashes[0].data.appointmentId===a.id?'held_here':'conflict'};})});
 }catch(e){if(!(e instanceof ResourceScheduleError))throw e;withheld++;}}
 const history=await tx.select().from(items).where(and(scope(s,slotType),sql`${items.status} in ('released','replaced')`,sql`(${items.data}->>'projectId'=${s.projectId} OR ${items.data}->>'kind'='unavailable')`)).orderBy(sql`${items.updatedAt} DESC`,items.id).limit(51);
 const visibleHeld=held.filter(r=>r.data.projectId===s.projectId||r.data.kind==='unavailable');
 return {projectId:s.projectId,projectActive:project.status==='active',resources:catalog.map(resourceView),appointments,slots:[...visibleHeld,...history.slice(0,50)].map(slotView),historyTruncated:history.length>50,withheld};
});}
export async function writeConstructionResource(s:Scope,c:ResourceCommand){return db.transaction(async tx=>{await lock(tx,s);const project=await managerScope(tx,s);const hash=digest(c);
 if(c.action==='maintenance_after_return'){
  const prior=await tx.select().from(items).where(and(scope(s,maintenanceType),sql`${items.data}->>'requestId'=${c.requestId}`)).limit(2);
  if(prior.length){const r=prior[0],payload=r.data.payload;if(prior.length!==1||r.createdByUserId!==s.actorId||r.data.projectId!==s.projectId||r.data.inputDigest!==hash||typeof payload!=='string'||createHash('sha256').update(payload).digest('hex')!==r.data.sha256)throw conflict('Original return maintenance command changed.');return {...JSON.parse(payload),replayed:true};}
  const old=await exactRow(tx,s,slotType,c.slotId),resource=await exactRow(tx,s,resourceType,c.resourceId);
  if(old.data.projectId!==s.projectId||old.data.kind!=='reservation'||old.data.resourceId!==resource.id||old.status!=='held'||old.version!==c.expectedSlotVersion||resource.status!=='active'||resource.version!==c.expectedResourceVersion||old.data.resourceVersion!==resource.version||!['equipment','vehicle'].includes(String(resource.data.category))||custodyState(old)!=='returned'||!exactInstant(old.data.custodyReturnedAt)||typeof old.data.custodyReturnId!=='string')throw conflict('Record the exact actual equipment return before scheduling its maintenance hold.');
  const returned=await exactRow(tx,s,custodyType,old.data.custodyReturnId);
  if(returned.data.slotId!==old.id||returned.data.projectId!==s.projectId||returned.data.resourceId!==resource.id||returned.data.custodyState!=='returned'||returned.data.observedAt!==old.data.custodyReturnedAt||returned.data.reference!==old.data.custodyReturnReference||returned.data.condition!==old.data.custodyReturnCondition)throw conflict('The recorded original return could not be verified.');
  if(!validWindow(c.startsAt,c.endsAt,31*24)||Date.parse(c.startsAt)>Date.now()||Date.parse(c.startsAt)<Date.now()-5*60000||Date.parse(c.endsAt)<=Date.now()||c.startsAt<old.data.custodyReturnedAt)throw conflict('Start a current maintenance hold now, after the actual return, and end within 31 days.');
  const held=await heldSlots(tx,s);
  if(held.some(x=>x.id!==old.id&&x.data.resourceId===resource.id&&overlaps(c,heldWindow(x))))throw conflict('Another existing resource allocation overlaps this maintenance period. Coordinate its replacement or release explicitly before retrying. No reservation has been changed.');
  const [unavailable]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:slotType,title:resource.title,status:'held',createdByUserId:s.actorId,data:{kind:'unavailable',resourceId:resource.id,resourceVersion:resource.version,resourceCode:String(resource.data.code),resourceName:resource.title,projectId:null,appointmentId:null,appointmentVersion:null,startsAt:c.startsAt,endsAt:c.endsAt,reason:c.reason,replacesId:null,maintenanceReturnId:returned.id,maintenanceOriginalAllocationId:old.id,requestId:c.requestId,inputDigest:hash}}).returning();
  const [released]=await tx.update(items).set({status:'released',version:old.version+1,updatedAt:new Date(),data:{...old.data,releaseReason:'Returned for internal maintenance: '+c.reason,maintenanceHoldId:unavailable.id,lastRequestId:c.requestId,lastInputDigest:hash,lastActorId:s.actorId}}).where(and(scope(s,slotType),eq(items.id,old.id),eq(items.version,old.version),eq(items.status,'held'))).returning();
  if(!released)throw conflict('The returned allocation changed.');await audit(tx,s,released,'released_after_return');await audit(tx,s,unavailable,'return_maintenance_unavailable');
  const value={requestId:c.requestId,action:c.action,projectId:s.projectId,returnId:returned.id,slot:slotView(unavailable),releasedSlot:slotView(released)},payload=JSON.stringify(value);
  await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:maintenanceType,title:'Internal returned-resource maintenance hold',status:'recorded',createdByUserId:s.actorId,data:{projectId:s.projectId,requestId:c.requestId,inputDigest:hash,payload,sha256:createHash('sha256').update(payload).digest('hex')}});
  return {...value,replayed:false};
 }
 const kind=c.action==='register'||c.action==='retire'?resourceType:slotType;
 const prior=await tx.select().from(items).where(and(scope(s,kind),sql`(${items.data}->>'requestId'=${c.requestId} OR ${items.data}->>'lastRequestId'=${c.requestId})`)).limit(2);
 if(prior.length){const r=prior[0],terminal=c.action==='release'||c.action==='retire';if(prior.length!==1||(kind===slotType&&r.data.projectId!=null&&r.data.projectId!==s.projectId)||(terminal?r.data.lastRequestId!==c.requestId||r.data.lastInputDigest!==hash||r.data.lastActorId!==s.actorId:r.data.requestId!==c.requestId||r.data.inputDigest!==hash||r.createdByUserId!==s.actorId)||
   (c.action==='register'&&r.status!=='active')||(c.action==='reserve'||c.action==='replace'||c.action==='unavailable')&&r.status!=='held'||c.action==='release'&&r.status!=='released'||c.action==='retire'&&r.status!=='retired')throw conflict('This resource command was already used or changed.');return receipt(r,c,true);}
 if(c.action==='register'){
  const catalog=await resources(tx,s);const [duplicate]=await tx.select({id:items.id}).from(items).where(and(scope(s,resourceType),sql`${items.data}->>'code'=${c.code}`)).limit(1);
  if(catalog.filter(r=>r.status==='active').length>=100||duplicate)throw conflict('Choose a unique resource code and keep at most 100 active resources.');
  const [r]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:resourceType,title:c.name,status:'active',createdByUserId:s.actorId,data:{code:c.code,category:c.category,requestId:c.requestId,inputDigest:hash}}).returning();await audit(tx,s,r,'registered');return receipt(r,c,false);
 }
 if(c.action==='release'){
  const old=await exactRow(tx,s,slotType,c.slotId);if(old.data.projectId!==s.projectId&&old.data.kind!=='unavailable')throw missing();if(old.status!=='held'||old.version!==c.expectedSlotVersion)throw conflict('This exact resource window changed.');if(custodyState(old)==='issued')throw conflict('Record the actual resource return before releasing this allocation.');
  const [r]=await tx.update(items).set({status:'released',version:old.version+1,updatedAt:new Date(),data:{...old.data,releaseReason:c.reason,lastRequestId:c.requestId,lastInputDigest:hash,lastActorId:s.actorId}}).where(and(scope(s,slotType),eq(items.id,old.id),eq(items.version,old.version))).returning();if(!r)throw conflict('This resource window changed.');await audit(tx,s,r,'released');return receipt(r,c,false);
 }
 const resource=await exactRow(tx,s,resourceType,c.resourceId);if(resource.version!==c.expectedResourceVersion||resource.status!=='active')throw conflict('This exact resource edition changed or is retired.');
 const held=await heldSlots(tx,s);
 if(c.action==='retire'){
  if(held.some(r=>r.data.resourceId===resource.id))throw conflict('Release all held resource windows before retiring it.');
  const [r]=await tx.update(items).set({status:'retired',version:resource.version+1,updatedAt:new Date(),data:{...resource.data,retireReason:c.reason,lastRequestId:c.requestId,lastInputDigest:hash,lastActorId:s.actorId}}).where(and(scope(s,resourceType),eq(items.id,resource.id),eq(items.version,resource.version))).returning();if(!r)throw conflict('This resource changed.');await audit(tx,s,r,'retired');return receipt(r,c,false);
 }
 const isBlock=c.action==='unavailable';if(!validWindow(c.startsAt,c.endsAt,isBlock?31*24:16)||Date.parse(c.endsAt)<=Date.now())throw conflict('Choose a current positive UTC window.');
 let a:Row|undefined,old:Row|undefined;
 if(c.action==='reserve'||c.action==='replace'){
  if(project.status!=='active')throw conflict('Resume the native job before allocating another resource.');a=await appointment(tx,s,c.appointmentId);
  if(a.version!==c.expectedAppointmentVersion||a.data.startsAt!==c.startsAt||a.data.endsAt!==c.endsAt)throw conflict('The exact appointment revision or UTC window changed.');
  if(c.action==='replace'){old=await exactRow(tx,s,slotType,c.previousSlotId);if(old.status!=='held'||old.version!==c.expectedSlotVersion||old.data.projectId!==s.projectId||old.data.appointmentId!==a.id||old.data.startsAt!==c.startsAt||old.data.endsAt!==c.endsAt||old.data.resourceId===resource.id||old.data.kind!=='reservation')throw conflict('Choose a different resource for this exact current allocation.');if(custodyState(old)==='issued')throw conflict('Record the actual resource return before replacing this allocation.');}
 }
 if(held.some(x=>x.id!==old?.id&&x.data.resourceId===resource.id&&overlaps(c,heldWindow(x))))throw conflict('This exclusive resource already has a reservation or unavailable window during the selected time.');
 if(held.length>=500&&!old)throw conflict('Release completed resource windows before adding another.');
 const [r]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:slotType,title:resource.title,status:'held',createdByUserId:s.actorId,data:{kind:isBlock?'unavailable':'reservation',resourceId:resource.id,resourceVersion:resource.version,resourceCode:String(resource.data.code),resourceName:resource.title,projectId:a?s.projectId:null,appointmentId:a?.id??null,appointmentVersion:a?.version??null,startsAt:c.startsAt,endsAt:c.endsAt,reason:c.action==='unavailable'||c.action==='replace'?c.reason:null,replacesId:old?.id??null,requestId:c.requestId,inputDigest:hash}}).returning();
 if(old){const [priorRow]=await tx.update(items).set({status:'replaced',version:old.version+1,updatedAt:new Date(),data:{...old.data,replacementId:r.id}}).where(and(scope(s,slotType),eq(items.id,old.id),eq(items.version,old.version))).returning();if(!priorRow)throw conflict('The original resource allocation changed.');await audit(tx,s,priorRow,'replaced');}
 await audit(tx,s,r,isBlock?'unavailable':'allocated');return receipt(r,c,false);
});}

// Actual resource issue and return are manager-recorded internal observations,
// not physical verification, external booking, or automated release.
const custodyType='construction_resource_custody_v1';
export type ResourceCustodyCommand={requestId:string;action:'issue'|'return';expectedSlotVersion:number;expectedResourceVersion:number;expectedAppointmentId:string;observedAt:string;reference:string;condition:string;confirmedActualObservation:true};
function custodyReceipt(r:Row){return {id:r.id,...r.data,recordedAt:r.createdAt.toISOString()};}
export async function readConstructionResourceCustody(s:Scope,slotId:string,requestId:string){return db.transaction(async tx=>{
 await lock(tx,s);await managerScope(tx,s);
 const [r]=await tx.select().from(items).where(and(scope(s,custodyType),eq(items.createdByUserId,s.actorId),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'slotId'=${slotId}`,sql`${items.data}->>'requestId'=${requestId}`)).limit(1);
 if(!r)throw missing();return {receipt:custodyReceipt(r),replayed:true};
});}
export async function recordConstructionResourceCustody(s:Scope,slotId:string,c:ResourceCustodyCommand){return db.transaction(async tx=>{
 await lock(tx,s);await managerScope(tx,s);
 const [prior]=await tx.select().from(items).where(and(scope(s,custodyType),sql`${items.data}->>'requestId'=${c.requestId}`)).limit(1);
 if(prior){if(prior.createdByUserId!==s.actorId||prior.data.projectId!==s.projectId||prior.data.slotId!==slotId||Object.entries(c).some(([k,v])=>prior.data[k]!==v))throw conflict('This original custody command changed.');return {receipt:custodyReceipt(prior),replayed:true};}
 const slot=await exactRow(tx,s,slotType,slotId);
 if(slot.data.projectId!==s.projectId||slot.data.kind!=='reservation'||slot.data.appointmentId!==c.expectedAppointmentId)throw missing();
 const resource=await exactRow(tx,s,resourceType,String(slot.data.resourceId));
 if(!['equipment','vehicle'].includes(String(resource.data.category))||slot.status!=='held'||slot.version!==c.expectedSlotVersion||resource.status!=='active'||resource.version!==c.expectedResourceVersion||resource.version!==slot.data.resourceVersion||
   !exactInstant(c.observedAt)||Date.parse(c.observedAt)<slot.createdAt.getTime()||Date.parse(c.observedAt)>Date.now())throw conflict('Choose the exact held equipment or vehicle allocation and an actual observation since it was created.');
 const a=await exactRow(tx,s,'construction_crew_dispatch_v1',c.expectedAppointmentId);
 if(a.data.projectId!==s.projectId||a.data.startsAt!==slot.data.startsAt||a.data.endsAt!==slot.data.endsAt)throw conflict('The exact underlying appointment changed.');
 if(c.action==='issue'){
  await appointment(tx,s,a.id);
  if(custodyState(slot)!=='not_recorded')throw conflict('This allocation already has recorded custody.');
  const [out]=await tx.select({id:items.id}).from(items).where(and(scope(s,slotType),sql`${items.data}->>'resourceId'=${resource.id}`,sql`${items.data}->>'custodyIssueId' IS NOT NULL`,sql`${items.data}->>'custodyReturnId' IS NULL`)).limit(1);
  if(out)throw conflict('This resource has another recorded issue without a recorded return. Check the original allocation.');
 }else{
  if(custodyState(slot)!=='issued'||!exactInstant(slot.data.custodyIssuedAt)||c.observedAt<slot.data.custodyIssuedAt||c.reference===slot.data.custodyIssueReference)throw conflict('Record the actual return after the original issue, with a distinct return reference.');
 }
 const [r]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:custodyType,title:'Internal resource custody observation',status:'recorded',createdByUserId:s.actorId,data:{...c,slotId,projectId:s.projectId,resourceId:resource.id,appointmentId:a.id,appointmentVersion:a.version,previousVersion:slot.version,version:slot.version+1,previousIssueId:slot.data.custodyIssueId??null,custodyState:c.action==='issue'?'issued':'returned'}}).returning();
 const data=c.action==='issue'?{...slot.data,custodyIssueId:r.id,custodyIssuedAt:c.observedAt,custodyIssueReference:c.reference,custodyIssueCondition:c.condition}:{...slot.data,custodyReturnId:r.id,custodyReturnedAt:c.observedAt,custodyReturnReference:c.reference,custodyReturnCondition:c.condition};
 const [updated]=await tx.update(items).set({version:slot.version+1,updatedAt:new Date(),data}).where(and(scope(s,slotType),eq(items.id,slot.id),eq(items.status,'held'),eq(items.version,slot.version))).returning();
 if(!updated)throw conflict('The exact allocation changed before recording custody.');
 await audit(tx,s,r,c.action==='issue'?'custody_issued':'custody_returned');
 return {receipt:custodyReceipt(r),replayed:false};
});}

/** Only labels for already-authorized native appointments; no other job or resource catalog is exposed to the worker. */
export async function crewResourceLabels(tx:Tx,s:Scope,appointments:Row[]){
 const visible=new Set(appointments.map(r=>r.id));const result=new Map<string,{resourceAllocations:{code:string;name:string;startsAt:string;endsAt:string}[];resourceAllocationUnverified:boolean}>();
 if(!visible.size)return result;
 const slots=await tx.select().from(items).where(and(scope(s,slotType),eq(items.status,'held'),sql`${items.data}->>'projectId'=${s.projectId}`)).limit(501);
 if(slots.length>500){for(const a of appointments)result.set(a.id,{resourceAllocations:[],resourceAllocationUnverified:true});return result;}
 const exact=slots.filter(r=>visible.has(String(r.data.appointmentId)));
 if(!exact.length)return result;
 const catalog=await resources(tx,s);
 for(const slot of exact){const id=String(slot.data.appointmentId),a=appointments.find(r=>r.id===id)!,r=catalog.find(x=>x.id===slot.data.resourceId);const info:{resourceAllocations:{code:string;name:string;startsAt:string;endsAt:string}[];resourceAllocationUnverified:boolean}=result.get(id)??{resourceAllocations:[],resourceAllocationUnverified:false};
  if(slot.data.kind!=='reservation'||!a||!r||r.status!=='active'||r.version!==slot.data.resourceVersion||typeof r.data.code!=='string'||!validWindow(slot.data.startsAt,slot.data.endsAt)||slot.data.startsAt!==a.data.startsAt||slot.data.endsAt!==a.data.endsAt||!activeCrew.includes(a.status)&&a.status!=='field_blocked')info.resourceAllocationUnverified=true;
  else info.resourceAllocations.push({code:r.data.code,name:r.title,startsAt:String(slot.data.startsAt),endsAt:String(slot.data.endsAt)});
  result.set(id,info);
 }
 return result;
}