import {createHash} from 'node:crypto';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../db.js';
import {moduleWorkflowItems as items,activityFeed} from '../schema.js';
import {consumeMspRateLimit} from './callcommand-msp-service.js';
import {maskPhone} from './callcommand.js';
import {withCallCommandRoutingLock} from './callcommand-routing-controls.js';
import {advanceSecurityConfirmation,initialSecurityConfirmation,securityCodeDigest,type SecurityConfirmationState} from './callcommand-security-confirmation.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Ex=Pick<typeof db,'execute'|'select'>;
type Item=typeof items.$inferSelect;
const lane='callcommand-security-confirmation-private';
const configKind='security_confirmation_config_v1',assocKind='security_confirmation_association_v1',sessionKind='security_confirmation_session_v1';
export const securityUuid=(v:unknown): v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
const sha=(v:string)=>createHash('sha256').update(v).digest('hex');
const scope=(tenant:string,kind:string)=>[eq(items.tenantId,tenant),eq(items.moduleSlug,lane),eq(items.itemType,kind),isNull(items.deletedAt)];
const lock=(tx:Tx,tenant:string)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'callcommand-security-confirmation:'+tenant},0))`);
const exact=(v:unknown,keys:string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const text=(v:unknown,max:number):v is string=>typeof v==='string'&&v===v.trim()&&v.length>=1&&v.length<=max&&!/[\x00-\x1f\x7f]/.test(v);
const email=(v:unknown):v is string=>text(v,254)&&/^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(v);

export function parseSecurityAssociation(raw:unknown){
  if(!exact(raw,['name','email','company','code','expectedRevision'])||!text(raw.name,120)||!email(raw.email)||!text(raw.company,160)||typeof raw.code!=='string'||!/^\d{6}$/.test(raw.code)||!Number.isSafeInteger(raw.expectedRevision)||Number(raw.expectedRevision)<0)return null;
  return {name:raw.name,email:raw.email.toLowerCase(),company:raw.company,code:raw.code,expectedRevision:Number(raw.expectedRevision)};
}
function publicAssociation(a:Item){return {id:a.id,revision:a.version,status:a.status,name:a.data.name,email:a.data.email,company:a.data.company};}
async function one(ex:Ex,tenant:string,kind:string,key:string,value:string){
  const rows=await ex.select().from(items).where(and(...scope(tenant,kind),sql`${items.data}->>${key}=${value}`)).limit(2);
  if(rows.length>1)throw new Error('Ambiguous security confirmation record.');
  return rows[0];
}
export async function listSecurityAssociations(tenant:string){
  const rows=await db.select().from(items).where(and(...scope(tenant,assocKind))).orderBy(items.title,items.id).limit(501);
  if(rows.length>500)throw new Error('Association limit exceeded.');return rows.map(publicAssociation);
}
export async function saveSecurityAssociation(tenant:string,actor:string,id:string|null,input:NonNullable<ReturnType<typeof parseSecurityAssociation>>){
  const digest=securityCodeDigest(tenant,input.code);
  return db.transaction(async tx=>{await lock(tx,tenant);
    const prior=id?(await tx.select().from(items).where(and(...scope(tenant,assocKind),eq(items.id,id))).limit(1))[0]:undefined;
    if(id&&(!prior||prior.version!==input.expectedRevision)||!id&&input.expectedRevision!==0)return null;
    // A rotation must invalidate the current support code even when identity details change.
    if(prior?.status==='active'&&prior.data.codeDigest===digest)return null;
    const duplicate=await tx.select().from(items).where(and(...scope(tenant,assocKind),eq(items.status,'active'),sql`${items.data}->>'codeDigest'=${digest}`)).limit(2);
    if(duplicate.some(row=>row.id!==id))return null;
    const arr=await tx.select({id:items.id}).from(items).where(and(...scope(tenant,assocKind))).limit(500);
    if(!id&&arr.length>=500)return null;
    const data={name:input.name,email:input.email,company:input.company,codeDigest:digest};
    const [saved]=prior?await tx.update(items).set({data,status:'active',title:'Caller association',version:prior.version+1,updatedAt:new Date()}).where(and(...scope(tenant,assocKind),eq(items.id,prior.id),eq(items.version,prior.version))).returning():await tx.insert(items).values({tenantId:tenant,createdByUserId:actor,moduleSlug:lane,itemType:assocKind,status:'active',title:'Caller association',data}).returning();
    if(!saved)return null;
    await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'callcommand.security_confirmation.association_saved',entityType:assocKind,entityId:saved.id,metadata:{revision:saved.version}});
    return publicAssociation(saved);
  });
}
const enrollmentKind='security_confirmation_enrollment_batch_v1';
export function parseSecurityEnrollment(raw:unknown){
  if(!exact(raw,['requestId','associations'])||!securityUuid(raw.requestId)||!Array.isArray(raw.associations)||raw.associations.length<2||raw.associations.length>12)return null;
  const associations=[];
  for(const value of raw.associations){const parsed=parseSecurityAssociation(value);if(!parsed||parsed.expectedRevision!==0)return null;associations.push(parsed);}
  if(new Set(associations.map(a=>a.code)).size!==associations.length||new Set(associations.map(a=>a.email)).size!==associations.length)return null;
  return {requestId:raw.requestId,associations};
}
export async function enrollSecurityAssociations(tenant:string,actor:string,input:NonNullable<ReturnType<typeof parseSecurityEnrollment>>){
  const candidates=input.associations.map(({code,expectedRevision:_,...identity})=>({...identity,codeDigest:securityCodeDigest(tenant,code)}));
  return db.transaction(async tx=>{
    await lock(tx,tenant);
    // A lost response is recovered only by reading the original actor-bound
    // receipt. Never resend/recover a raw PIN or persist a request payload.
    if(await one(tx,tenant,enrollmentKind,'requestId',input.requestId))return null;
    const rows=await tx.select().from(items).where(and(...scope(tenant,assocKind))).limit(500);
    if(rows.length+candidates.length>500||candidates.some(candidate=>rows.some(row=>row.status==='active'&&
      (row.data.codeDigest===candidate.codeDigest||String(row.data.email).toLowerCase()===candidate.email))))return null;
    const saved=await tx.insert(items).values(candidates.map(data=>({tenantId:tenant,createdByUserId:actor,moduleSlug:lane,itemType:assocKind,status:'active',title:'Caller association',data}))).returning();
    if(saved.length!==candidates.length)throw new Error('Security enrollment incomplete.');
    await tx.insert(activityFeed).values(saved.map(a=>({tenantId:tenant,userId:actor,action:'callcommand.security_confirmation.association_saved',entityType:assocKind,entityId:a.id,metadata:{revision:a.version}})));
    const refs=saved.map(a=>({id:a.id,revision:a.version}));
    await tx.insert(items).values({tenantId:tenant,createdByUserId:actor,moduleSlug:lane,itemType:enrollmentKind,status:'recorded',title:'Caller enrollment receipt',data:{requestId:input.requestId,refsJson:JSON.stringify(refs)}});
    return {requestId:input.requestId,associations:saved.map(publicAssociation)};
  });
}
export async function securityEnrollmentReceipt(tenant:string,actor:string,requestId:string){
  return db.transaction(async tx=>{
    await lock(tx,tenant);
    const row=await one(tx,tenant,enrollmentKind,'requestId',requestId);
    if(!row||row.createdByUserId!==actor||typeof row.data.refsJson!=='string')return null;
    const refs:unknown=JSON.parse(row.data.refsJson);
    if(!Array.isArray(refs)||refs.length<2||refs.length>12)return null;
    const associations=[];
    for(const ref of refs){
      if(!ref||typeof ref!=='object'||!securityUuid(ref.id)||!Number.isSafeInteger(ref.revision))return null;
      const [found]=await tx.select().from(items).where(and(...scope(tenant,assocKind),eq(items.id,ref.id),eq(items.version,Number(ref.revision)),eq(items.status,'active'))).limit(1);
      if(!found)return null;
      associations.push(publicAssociation(found));
    }
    return {requestId,associations};
  });
}
const rotationKind='security_confirmation_rotation_batch_v1';
export function parseSecurityRotation(raw:unknown){
  if(!exact(raw,['requestId','confirmed','associations'])||!securityUuid(raw.requestId)||raw.confirmed!==true||!Array.isArray(raw.associations)||raw.associations.length<2||raw.associations.length>12)return null;
  const associations:{id:string;expectedRevision:number;code:string}[]=[];
  for(const value of raw.associations){
    if(!exact(value,['id','expectedRevision','code'])||!securityUuid(value.id)||typeof value.expectedRevision!=='number'||!Number.isSafeInteger(value.expectedRevision)||value.expectedRevision<1||value.expectedRevision>=2147483647||typeof value.code!=='string'||!/^\d{6}$/.test(value.code))return null;
    const id=value.id.toLowerCase(),expectedRevision=value.expectedRevision,code=value.code;
    if(associations.some(a=>a.id===id||a.code===code))return null;
    associations.push({id,expectedRevision,code});
  }
  return {requestId:raw.requestId,associations};
}
export async function rotateSecurityAssociations(tenant:string,actor:string,input:NonNullable<ReturnType<typeof parseSecurityRotation>>){
  const candidates=input.associations.map(({code,...identity})=>({...identity,codeDigest:securityCodeDigest(tenant,code)}));
  return db.transaction(async tx=>{
    await lock(tx,tenant);
    if(await one(tx,tenant,rotationKind,'requestId',input.requestId))return null;
    const bound=500;
    const rows=await tx.select().from(items).where(and(...scope(tenant,assocKind))).limit(bound+1);
    if(rows.length>bound||candidates.some(candidate=>rows.some(row=>row.status==='active'&&row.data.codeDigest===candidate.codeDigest)))return null;
    const reviewed=candidates.map(candidate=>({candidate,prior:rows.find(row=>row.id===candidate.id&&row.version===candidate.expectedRevision&&row.status==='active')}));
    if(reviewed.some(({prior})=>!prior||!text(prior.data.name,120)||!email(prior.data.email)||!text(prior.data.company,160)||typeof prior.data.codeDigest!=='string'))return null;
    const saved:Item[]=[];
    for(const {candidate,prior} of reviewed){
      if(!prior)throw Error('Exact active association unavailable.');
      const [row]=await tx.update(items).set({data:{...prior.data,codeDigest:candidate.codeDigest},version:prior.version+1,updatedAt:new Date()})
        .where(and(...scope(tenant,assocKind),eq(items.id,prior.id),eq(items.version,prior.version),eq(items.status,'active'))).returning();
      if(!row)throw Error('Exact caller code rotation incomplete.');saved.push(row);
    }
    await tx.insert(activityFeed).values(saved.map(a=>({tenantId:tenant,userId:actor,action:'callcommand.security_confirmation.association_saved',entityType:assocKind,entityId:a.id,metadata:{revision:a.version,rotation:true}})));
    await tx.insert(items).values({tenantId:tenant,createdByUserId:actor,moduleSlug:lane,itemType:rotationKind,status:'recorded',title:'Reviewed caller code rotation receipt',data:{requestId:input.requestId,refsJson:JSON.stringify(saved.map(a=>({id:a.id,revision:a.version})))}});
    return {requestId:input.requestId,associations:saved.map(publicAssociation)};
  });
}
export async function securityRotationReceipt(tenant:string,actor:string,requestId:string){
  return db.transaction(async tx=>{
    await lock(tx,tenant);
    const row=await one(tx,tenant,rotationKind,'requestId',requestId);
    if(!row||row.createdByUserId!==actor||typeof row.data.refsJson!=='string')return null;
    let refs:unknown;try{refs=JSON.parse(row.data.refsJson);}catch{return null;}
    if(!Array.isArray(refs)||refs.length<2||refs.length>12)return null;
    const associations:ReturnType<typeof publicAssociation>[]=[];
    for(const ref of refs){
      if(!ref||typeof ref!=='object'||!securityUuid(ref.id)||!Number.isSafeInteger(ref.revision)||associations.some(a=>a.id===ref.id))return null;
      const [found]=await tx.select().from(items).where(and(...scope(tenant,assocKind),eq(items.id,ref.id),eq(items.version,Number(ref.revision)),eq(items.status,'active'))).limit(1);
      if(!found)return null;associations.push(publicAssociation(found));
    }
    return {requestId,associations};
  });
}
export async function revokeSecurityAssociation(tenant:string,actor:string,id:string,revision:number){return db.transaction(async tx=>{await lock(tx,tenant);
  const [row]=await tx.update(items).set({status:'revoked',data:sql`${items.data}-'codeDigest'`,version:revision+1,updatedAt:new Date()}).where(and(...scope(tenant,assocKind),eq(items.id,id),eq(items.version,revision),eq(items.status,'active'))).returning();
  if(!row)return null;await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'callcommand.security_confirmation.association_revoked',entityType:assocKind,entityId:row.id,metadata:{revision:row.version}});return publicAssociation(row);
});}

const retirementKind='security_confirmation_retirement_batch_v1';
export function parseSecurityRetirement(raw:unknown){
  if(!exact(raw,['requestId','expectedActiveCount','selections','confirmed'])||!securityUuid(raw.requestId)||raw.confirmed!==true||
    !Number.isSafeInteger(raw.expectedActiveCount)||Number(raw.expectedActiveCount)<2||Number(raw.expectedActiveCount)>500||
    !Array.isArray(raw.selections)||raw.selections.length<2||raw.selections.length>12||raw.selections.length>Number(raw.expectedActiveCount))return null;
  const selections=[];
  for(const v of raw.selections){
    if(!exact(v,['id','expectedRevision'])||!securityUuid(v.id)||!Number.isSafeInteger(v.expectedRevision)||Number(v.expectedRevision)<1)return null;
    selections.push({id:v.id,expectedRevision:Number(v.expectedRevision)});
  }
  if(new Set(selections.map(v=>v.id)).size!==selections.length)return null;
  return {requestId:raw.requestId,expectedActiveCount:Number(raw.expectedActiveCount),selections:selections.sort((a,b)=>a.id.localeCompare(b.id))};
}
export async function retireSecurityAssociations(tenant:string,actor:string,input:NonNullable<ReturnType<typeof parseSecurityRetirement>>){
  const commandHash=sha(JSON.stringify(input));
  return db.transaction(async tx=>{
    await lock(tx,tenant);
    const known=await one(tx,tenant,retirementKind,'requestId',input.requestId);
    if(known){
      if(known.createdByUserId!==actor||known.data.commandHash!==commandHash||typeof known.data.refsJson!=='string')return null;
      const refs:unknown=JSON.parse(known.data.refsJson);
      if(!Array.isArray(refs)||refs.length!==input.selections.length)return null;
      const associations=[];
      for(const selection of input.selections){
        if(!refs.some(v=>v?.id===selection.id&&v.revision===selection.expectedRevision+1))return null;
        const [current]=await tx.select().from(items).where(and(...scope(tenant,assocKind),eq(items.id,selection.id),eq(items.version,selection.expectedRevision+1),eq(items.status,'revoked'))).limit(1);
        if(!current)return null;
        associations.push(publicAssociation(current));
      }
      return {requestId:input.requestId,associations,remainingAtCommit:Number(known.data.remainingAtCommit)};
    }
    const activeAssociationLimit=500;
    const active=await tx.select().from(items).where(and(...scope(tenant,assocKind),eq(items.status,'active'))).limit(activeAssociationLimit+1);
    if(active.length!==input.expectedActiveCount||!input.selections.every(v=>active.some(a=>a.id===v.id&&a.version===v.expectedRevision)))return null;
    const associations=[];
    for(const v of input.selections){
      const [saved]=await tx.update(items).set({status:'revoked',data:sql`${items.data}-'codeDigest'`,version:v.expectedRevision+1,updatedAt:new Date()})
        .where(and(...scope(tenant,assocKind),eq(items.id,v.id),eq(items.version,v.expectedRevision),eq(items.status,'active'))).returning();
      if(!saved)throw new Error('Exact caller revocation incomplete.');
      await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'callcommand.security_confirmation.association_revoked',entityType:assocKind,entityId:saved.id,metadata:{revision:saved.version}});
      associations.push(publicAssociation(saved));
    }
    const remainingAtCommit=active.length-associations.length;
    await tx.insert(items).values({tenantId:tenant,createdByUserId:actor,moduleSlug:lane,itemType:retirementKind,status:'recorded',title:'Reviewed caller revocation batch',data:{
      requestId:input.requestId,commandHash,remainingAtCommit,refsJson:JSON.stringify(associations.map(a=>({id:a.id,revision:a.revision})))
    }});
    return {requestId:input.requestId,associations,remainingAtCommit};
  });
}

// A new inbound call is persisted using the same capacity lock. A policy
// cannot change between that admission and the exact caller confirmation.
const callerPolicyOpenCall=sql`c.provider='twilio' AND c.direction='inbound' AND
 (c.status IN ('queued','ringing','in_progress','answered','connected') OR EXISTS(
  SELECT 1 FROM callcommand_lane_leases l WHERE l.tenant_id=c.tenant_id AND l.call_id=c.id AND l.status='active'))`;
async function lockCallerPolicyAdmission(tx:Tx,tenant:string){
 await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'callcommand-capacity:'+tenant},0))`);
}
async function callerPolicyBusy(ex:Ex,tenant:string,lineId:string){
 return (await ex.execute(sql`SELECT 1 FROM callcommand_calls c WHERE c.tenant_id=${tenant} AND c.channel_id=${lineId} AND ${callerPolicyOpenCall} LIMIT 1`)).rows.length>0;
}
export async function listSecurityLines(tenant:string){const result=await db.execute(sql`SELECT c.id,c.name,c.phone_e164,c.active_flow_id,f.name AS flow_name,f.active_version FROM callcommand_channels c JOIN callcommand_flows f ON f.tenant_id=c.tenant_id AND f.id=c.active_flow_id AND f.status='active' AND f.deleted_at IS NULL WHERE c.tenant_id=${tenant} AND c.deleted_at IS NULL AND c.product_mode='general' AND c.routing_mode<>'msp' AND c.status<>'archived' AND c.lifecycle_state NOT IN ('RELEASED','RELEASE_PENDING') AND f.product_mode='general' ORDER BY c.name,c.id LIMIT 100`);return Promise.all(result.rows.map(async row=>{const id=String(row.id),config=await one(db,tenant,configKind,'channelId',id);return {id,name:String(row.name),phoneMasked:maskPhone(String(row.phone_e164)),flowId:String(row.active_flow_id),flowName:String(row.flow_name),flowVersion:Number(row.active_version),revision:config?.version??0,policyChangeBlocked:await callerPolicyBusy(db,tenant,id),enabled:config?.data.enabled===true&&config.data.flowId===row.active_flow_id&&config.data.flowVersion===Number(row.active_version),configurationState:!config?'not-configured':config.data.enabled!==true?'disabled':config.data.flowId===row.active_flow_id&&config.data.flowVersion===Number(row.active_version)?'enabled':'workflow-changed'};}));}
// Redacted current policy evidence: no caller association, digest, PIN, or historical identity is returned.
export async function securityLineReadiness(tenant:string,id:string,flowId:string|null,flowVersion:number|null){
  const rows=await db.select({revision:items.version,data:items.data}).from(items).where(and(...scope(tenant,configKind),sql`${items.data}->>'channelId'=${id}`)).limit(2);
  if(rows.length>1)return {state:'ambiguous',revision:null};
  const config=rows[0];
  if(!config)return {state:'not-configured',revision:null};
  if(config.data.enabled!==true)return {state:'disabled',revision:config.revision};
  if(!flowId||!flowVersion||config.data.flowId!==flowId||config.data.flowVersion!==flowVersion)return {state:'workflow-changed',revision:config.revision};
  const active=await db.select({id:items.id}).from(items).where(and(...scope(tenant,assocKind),eq(items.status,'active'))).limit(1);
  return {state:active.length?'enabled':'enabled-no-active-codes',revision:config.revision};
}
export async function setSecurityLine(tenant:string,actor:string,id:string,raw:unknown){
  if(!exact(raw,['enabled','expectedRevision','flowId','flowVersion'])||typeof raw.enabled!=='boolean'||!Number.isSafeInteger(raw.expectedRevision)||!securityUuid(raw.flowId)||!Number.isSafeInteger(raw.flowVersion))return null;
  return withCallCommandRoutingLock(tenant,async tx=>{await lock(tx,tenant);await lockCallerPolicyAdmission(tx,tenant);
    const channel=await tx.execute(sql`SELECT c.id FROM callcommand_channels c JOIN callcommand_flows f ON f.tenant_id=c.tenant_id AND f.id=c.active_flow_id WHERE c.tenant_id=${tenant} AND c.id=${id} AND c.deleted_at IS NULL AND c.product_mode='general' AND c.routing_mode<>'msp' AND c.status<>'archived' AND c.lifecycle_state NOT IN ('RELEASED','RELEASE_PENDING') AND f.product_mode='general' AND f.status='active' AND f.deleted_at IS NULL AND f.id=${raw.flowId} AND f.active_version=${raw.flowVersion} FOR SHARE OF c,f`);
    if(!channel.rows[0]||await callerPolicyBusy(tx,tenant,id))return null;
    if(raw.enabled===true){securityCodeDigest(tenant,'000000');const active=await tx.select({id:items.id}).from(items).where(and(...scope(tenant,assocKind),eq(items.status,'active'))).limit(1);if(!active.length)return null;}
    const prior=await one(tx,tenant,configKind,'channelId',id);if((prior?.version??0)!==raw.expectedRevision)return null;
    const data={channelId:id,enabled:raw.enabled as boolean,flowId:String(raw.flowId),flowVersion:Number(raw.flowVersion)};
    const [saved]=prior?await tx.update(items).set({data,version:prior.version+1,updatedAt:new Date()}).where(and(...scope(tenant,configKind),eq(items.id,prior.id),eq(items.version,prior.version))).returning():await tx.insert(items).values({tenantId:tenant,createdByUserId:actor,moduleSlug:lane,itemType:configKind,status:'recorded',title:'Security Confirmation',data}).returning();
    if(!saved)return null;await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'callcommand.security_confirmation.configured',entityType:configKind,entityId:saved.id,metadata:{channelId:id,enabled:data.enabled,flowId:data.flowId,flowVersion:data.flowVersion}});return {id,revision:saved.version,enabled:data.enabled};
  });
}

// Explicit same-line reassignment for an already enabled, current policy.
 // The old and new published revisions, exact existing directory versions and
 // idle inbound admission are bound into one local transaction. No codes,
 // identity data or provider settings are copied or returned.
 async function callerPolicyAssignmentView(tx:Tx,tenant:string,lineId:string,profileId:string,flowId:string,write=false){
   const line=(await tx.execute(sql`SELECT c.id,c.name,c.version,c.profile_id,c.active_flow_id,oldf.name AS old_name,oldf.active_version AS old_revision,
     newf.name AS new_name,newf.active_version AS new_revision,p.name AS profile_name,p.version AS profile_version
     FROM callcommand_channels c JOIN callcommand_flows oldf ON oldf.tenant_id=c.tenant_id AND oldf.id=c.active_flow_id
     JOIN callcommand_flows newf ON newf.tenant_id=c.tenant_id AND newf.id=${flowId}
     JOIN callcommand_profiles p ON p.tenant_id=c.tenant_id AND p.id=${profileId}
     WHERE c.tenant_id=${tenant} AND c.id=${lineId} AND c.deleted_at IS NULL AND c.status<>'archived' AND c.lifecycle_state NOT IN ('RELEASED','RELEASE_PENDING')
     AND c.product_mode='general' AND c.routing_mode<>'msp' AND oldf.product_mode='general' AND newf.product_mode='general' AND p.product_mode='general'
     AND oldf.status='active' AND newf.status='active' AND p.status='active' AND oldf.deleted_at IS NULL AND newf.deleted_at IS NULL AND p.deleted_at IS NULL
     AND oldf.id<>newf.id LIMIT 1 ${write?sql`FOR UPDATE OF c FOR SHARE OF oldf,newf,p`:sql`FOR SHARE OF c,oldf,newf,p`}`)).rows[0];
   if(!line||!securityUuid(line.active_flow_id)||!Number.isSafeInteger(line.version)||!Number.isSafeInteger(line.old_revision)||Number(line.old_revision)<1||
      !Number.isSafeInteger(line.new_revision)||Number(line.new_revision)<1||!Number.isSafeInteger(line.profile_version))return null;
   const config=await one(tx,tenant,configKind,'channelId',lineId);
   if(!config||config.status!=='recorded'||config.data.enabled!==true||config.data.flowId!==line.active_flow_id||config.data.flowVersion!==line.old_revision)return null;
   const activeLimit=500,active=await tx.select({id:items.id,version:items.version}).from(items).where(and(...scope(tenant,assocKind),eq(items.status,'active'))).orderBy(items.id).limit(activeLimit+1);
   const assignmentOpen=await tx.execute(sql`SELECT 1 FROM callcommand_calls c WHERE c.tenant_id=${tenant} AND c.channel_id=${lineId} AND c.provider='twilio' AND c.direction IN ('inbound','outbound')
     AND (c.status IN ('queued','ringing','in_progress','answered','connected') OR EXISTS(SELECT 1 FROM callcommand_lane_leases l WHERE l.tenant_id=c.tenant_id AND l.call_id=c.id AND l.status='active')) LIMIT 1`);
   const idle=assignmentOpen.rows.length===0;
   const facts={lineId,lineName:String(line.name),lineVersion:Number(line.version),oldFlowId:String(line.active_flow_id),oldFlowName:String(line.old_name),oldFlowVersion:Number(line.old_revision),
     flowId,flowName:String(line.new_name),flowVersion:Number(line.new_revision),profileId,profileName:String(line.profile_name),profileVersion:Number(line.profile_version),
     policyRevision:config.version,activeAssociations:active.length,eligible:idle&&active.length>0&&active.length<=activeLimit,
     reason:!idle?'This number has an unfinished live call or admission.':!active.length?'No active caller codes remain.':active.length>activeLimit?'The active caller directory exceeds this reviewed setup limit.':null};
   return {facts,config,digest:sha(JSON.stringify([tenant,facts,config.id,active]))};
 }
 export async function reviewSecurityPreservingAssignment(tenant:string,lineId:string,profileId:string,flowId:string){
   return withCallCommandRoutingLock(tenant,async tx=>{
    await lock(tx,tenant);await lockCallerPolicyAdmission(tx,tenant);
    const current=await callerPolicyAssignmentView(tx,tenant,lineId,profileId,flowId);
    return current?{...current.facts,digest:current.digest}:null;
   });
 }
 export async function saveSecurityPreservingAssignment(tenant:string,actor:string,lineId:string,raw:unknown){
   if(!exact(raw,['profileId','flowId','digest','confirmed','keepCallerConfirmation'])||!securityUuid(raw.profileId)||!securityUuid(raw.flowId)||
      typeof raw.digest!=='string'||!/^[a-f0-9]{64}$/.test(raw.digest)||raw.confirmed!==true||raw.keepCallerConfirmation!==true)return null;
   const profileId=raw.profileId,flowId=raw.flowId;
   return withCallCommandRoutingLock(tenant,async tx=>{
    await lock(tx,tenant);await lockCallerPolicyAdmission(tx,tenant);
    const current=await callerPolicyAssignmentView(tx,tenant,lineId,profileId,flowId,true);
    if(!current?.facts.eligible||current.digest!==raw.digest)return null;
    securityCodeDigest(tenant,'000000'); // refuse to promise matching absent current secure indexing
    const {facts,config}=current;
    const updated=(await tx.execute(sql`UPDATE callcommand_channels SET profile_id=${profileId},active_flow_id=${flowId},version=version+1,updated_at=NOW()
      WHERE tenant_id=${tenant} AND id=${lineId} AND version=${facts.lineVersion} RETURNING id,version,profile_id,active_flow_id`)).rows[0];
    if(!updated||updated.version!==facts.lineVersion+1||updated.profile_id!==profileId||updated.active_flow_id!==flowId)throw Error('Exact assignment unconfirmed.');
    const data={channelId:lineId,enabled:true,flowId,flowVersion:facts.flowVersion};
    const [saved]=await tx.update(items).set({data,version:config.version+1,updatedAt:new Date()}).where(and(...scope(tenant,configKind),eq(items.id,config.id),eq(items.version,config.version))).returning();
    if(!saved||saved.version!==config.version+1)throw Error('Exact caller policy carry-forward unconfirmed.');
    await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'callcommand.security_confirmation.assignment_preserved',entityType:'channel',entityId:lineId,
      metadata:{oldFlowId:facts.oldFlowId,oldFlowVersion:facts.oldFlowVersion,flowId,flowVersion:facts.flowVersion,profileId,policyRevision:saved.version,callerMatchingEnabled:true}});
    return {lineId,lineVersion:Number(updated.version),profileId,flowId,flowVersion:facts.flowVersion,policyRevision:saved.version,enabled:true};
   });
 }

// Apply caller matching to individually reviewed current business lines in
// one local configuration transaction. Existing enabled lines are not
// modified unless their old policy is pinned to a different revision.
const lineBatchKind='security_confirmation_line_enable_batch_v1';
export function parseSecurityLineBatch(raw:unknown){
  if(!exact(raw,['requestId','expectedActiveCount','lines','confirmed'])||!securityUuid(raw.requestId)||raw.confirmed!==true||
    !Number.isSafeInteger(raw.expectedActiveCount)||Number(raw.expectedActiveCount)<1||Number(raw.expectedActiveCount)>500||
    !Array.isArray(raw.lines)||raw.lines.length<2||raw.lines.length>12)return null;
  const lines=[];
  for(const entry of raw.lines){
    if(!exact(entry,['id','flowId','flowVersion','expectedRevision'])||!securityUuid(entry.id)||!securityUuid(entry.flowId)||
      !Number.isSafeInteger(entry.flowVersion)||Number(entry.flowVersion)<1||!Number.isSafeInteger(entry.expectedRevision)||Number(entry.expectedRevision)<0)return null;
    lines.push({id:entry.id,flowId:entry.flowId,flowVersion:Number(entry.flowVersion),expectedRevision:Number(entry.expectedRevision)});
  }
  if(new Set(lines.map(l=>l.id)).size!==lines.length)return null;
  return {requestId:raw.requestId,expectedActiveCount:Number(raw.expectedActiveCount),lines:lines.sort((a,b)=>a.id.localeCompare(b.id))};
}
export async function enableSecurityLineBatch(tenant:string,actor:string,input:NonNullable<ReturnType<typeof parseSecurityLineBatch>>){
  const hash=sha(JSON.stringify(input));
  return withCallCommandRoutingLock(tenant,async tx=>{
    await lock(tx,tenant);
    const receipt=await one(tx,tenant,lineBatchKind,'requestId',input.requestId);
    if(receipt&&(receipt.createdByUserId!==actor||receipt.data.hash!==hash))return null;
    const activeLimit=500;
    if(!receipt){
      await lockCallerPolicyAdmission(tx,tenant);
      securityCodeDigest(tenant,'000000');
      const codes=await tx.select({id:items.id}).from(items).where(and(...scope(tenant,assocKind),eq(items.status,'active'))).limit(activeLimit+1);
      if(codes.length!==input.expectedActiveCount)return null;
    }
    const plans=[];
    for(const line of input.lines){
      const channel=await tx.execute(sql`SELECT c.id FROM callcommand_channels c JOIN callcommand_flows f ON f.tenant_id=c.tenant_id AND f.id=c.active_flow_id
        WHERE c.tenant_id=${tenant} AND c.id=${line.id} AND c.deleted_at IS NULL AND c.product_mode='general' AND c.routing_mode<>'msp'
        AND c.status<>'archived' AND c.lifecycle_state NOT IN ('RELEASED','RELEASE_PENDING') AND f.status='active' AND f.product_mode='general'
        AND f.deleted_at IS NULL AND f.id=${line.flowId} AND f.active_version=${line.flowVersion} FOR SHARE OF c,f`);
      if(!channel.rows[0]||!receipt&&await callerPolicyBusy(tx,tenant,line.id))return null;
      const prior=await one(tx,tenant,configKind,'channelId',line.id);
      const current=prior?.data.enabled===true&&prior.data.flowId===line.flowId&&prior.data.flowVersion===line.flowVersion;
      if(receipt?(!current||prior?.version!==line.expectedRevision+1):(current||(prior?.version??0)!==line.expectedRevision))return null;
      plans.push({line,prior});
    }
    const result={requestId:input.requestId,lines:input.lines.map(l=>({id:l.id,flowId:l.flowId,flowVersion:l.flowVersion,revision:l.expectedRevision+1,enabled:true}))};
    if(receipt)return result;
    for(const {line,prior} of plans){
      const data={channelId:line.id,enabled:true,flowId:line.flowId,flowVersion:line.flowVersion};
      const [saved]=prior?await tx.update(items).set({data,version:prior.version+1,updatedAt:new Date()}).where(and(...scope(tenant,configKind),eq(items.id,prior.id),eq(items.version,prior.version))).returning():await tx.insert(items).values({tenantId:tenant,createdByUserId:actor,moduleSlug:lane,itemType:configKind,status:'recorded',title:'Security Confirmation',data}).returning();
      if(!saved||saved.version!==line.expectedRevision+1)throw Error('Exact caller policy batch unconfirmed.');
      await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:'callcommand.security_confirmation.configured',entityType:configKind,entityId:saved.id,metadata:{channelId:line.id,enabled:true,flowId:line.flowId,flowVersion:line.flowVersion}});
    }
    await tx.insert(items).values({tenantId:tenant,createdByUserId:actor,moduleSlug:lane,itemType:lineBatchKind,status:'recorded',title:'Reviewed caller policy enablement batch',data:{requestId:input.requestId,hash}});
    return result;
  });
}

type Call={id:string;tenant_id:string;channel_id:string;provider_call_sid:string;phone_fingerprint:string;status:string;direction:string};
function state(row:Item):SecurityConfirmationState{return {attempt:row.data.attempt===2?2:1,outcome:row.data.outcome==='code_matched'?'code_matched':row.data.outcome==='guest'?'guest':'pending',associationId:typeof row.data.associationId==='string'?row.data.associationId:null,associationVersion:typeof row.data.associationVersion==='number'?row.data.associationVersion:null};}
export async function beginSecurityConfirmation(call:Call){return db.transaction(async tx=>{await lock(tx,call.tenant_id);
  const row=(await tx.execute(sql`SELECT status,error_code FROM callcommand_calls WHERE tenant_id=${call.tenant_id} AND id=${call.id} AND channel_id=${call.channel_id} AND provider='twilio' AND direction='inbound' AND provider_call_sid=${call.provider_call_sid}`)).rows[0];
  if(row?.status==='blocked'&&row.error_code==='CALLCOMMAND_SECURITY_CONFIRMATION_REVIEW_REQUIRED')return {requiresConfigurationReview:true as const};
  const prior=await one(tx,call.tenant_id,sessionKind,'callId',call.id);if(prior)return state(prior);
  const config=await one(tx,call.tenant_id,configKind,'channelId',call.channel_id);if(!config||config.data.enabled!==true)return null;
  const current=await tx.execute(sql`SELECT c.id FROM callcommand_channels c JOIN callcommand_flows f ON f.tenant_id=c.tenant_id AND f.id=c.active_flow_id WHERE c.tenant_id=${call.tenant_id} AND c.id=${call.channel_id} AND c.product_mode='general' AND c.routing_mode<>'msp' AND c.deleted_at IS NULL AND f.status='active' AND f.deleted_at IS NULL AND f.id=${config.data.flowId} AND f.active_version=${config.data.flowVersion}`);
  // An enabled policy pinned to another revision is not the same as a
  // disabled policy. The caller must not bypass configured confirmation.
  if(!current.rows[0]){
    // Keep the security-policy lock while recording the local refusal and
    // releasing only this unconnected admission. Do not invent carrier usage.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'callcommand-capacity:'+call.tenant_id},0))`);
    await tx.execute(sql`UPDATE callcommand_calls SET status='blocked',error_code='CALLCOMMAND_SECURITY_CONFIRMATION_REVIEW_REQUIRED',updated_at=NOW()
      WHERE tenant_id=${call.tenant_id} AND id=${call.id} AND status='in_progress' AND realtime_connected_at IS NULL`);
    await tx.execute(sql`UPDATE callcommand_live_sessions SET state='failed',ended_at=NOW(),updated_at=NOW()
      WHERE tenant_id=${call.tenant_id} AND call_id=${call.id} AND ended_at IS NULL
      AND EXISTS(SELECT 1 FROM callcommand_calls WHERE tenant_id=${call.tenant_id} AND id=${call.id} AND status='blocked' AND error_code='CALLCOMMAND_SECURITY_CONFIRMATION_REVIEW_REQUIRED')`);
    await tx.execute(sql`UPDATE callcommand_lane_leases SET status='released',released_at=NOW(),release_reason='security_confirmation_review_required',updated_at=NOW()
      WHERE tenant_id=${call.tenant_id} AND call_id=${call.id} AND status='active'
      AND EXISTS(SELECT 1 FROM callcommand_calls WHERE tenant_id=${call.tenant_id} AND id=${call.id} AND status='blocked' AND error_code='CALLCOMMAND_SECURITY_CONFIRMATION_REVIEW_REQUIRED')`);
    return {requiresConfigurationReview:true as const};
  }
  const initial=initialSecurityConfirmation();
  const [saved]=await tx.insert(items).values({tenantId:call.tenant_id,createdByUserId:config.createdByUserId,moduleSlug:lane,itemType:sessionKind,status:'recorded',title:'Security Confirmation result',data:{callId:call.id,channelId:call.channel_id,providerSid:call.provider_call_sid,flowId:String(config.data.flowId),flowVersion:Number(config.data.flowVersion),...initial}}).returning();return state(saved);
});}

export async function answerSecurityConfirmation(call:Call,attempt:number,digits:unknown){return db.transaction(async tx=>{await lock(tx,call.tenant_id);const row=await one(tx,call.tenant_id,sessionKind,'callId',call.id);
  if(!row||row.data.providerSid!==call.provider_call_sid||row.data.channelId!==call.channel_id||call.direction!=='inbound'||call.status!=='in_progress')return null;
  const active=await tx.execute(sql`SELECT c.id FROM callcommand_calls c JOIN callcommand_lane_leases l ON l.tenant_id=c.tenant_id AND l.call_id=c.id WHERE c.tenant_id=${call.tenant_id} AND c.id=${call.id} AND c.channel_id=${call.channel_id} AND c.provider='twilio' AND c.provider_call_sid=${call.provider_call_sid} AND c.phone_fingerprint=${call.phone_fingerprint} AND c.direction='inbound' AND c.status='in_progress' AND l.status='active' AND l.expires_at>NOW() FOR UPDATE OF c`);
  if(!active.rows[0])return null;
  const prior=state(row);const next=await advanceSecurityConfirmation(prior,attempt,digits,async code=>{
    const line=await consumeMspRateLimit({tenantId:call.tenant_id,scope:'SECURITY_CONFIRMATION_LINE',subjectHmac:sha(call.tenant_id+':'+call.phone_fingerprint),limit:5,windowSeconds:900,blockSeconds:900},tx);
    const tenant=await consumeMspRateLimit({tenantId:call.tenant_id,scope:'SECURITY_CONFIRMATION_TENANT',subjectHmac:sha(call.tenant_id),limit:100,windowSeconds:900,blockSeconds:900},tx);
    if(!line.allowed||!tenant.allowed)return null;
    let digest:string;try{digest=securityCodeDigest(call.tenant_id,code);}catch{return null;}
    const matches=await tx.select().from(items).where(and(...scope(call.tenant_id,assocKind),eq(items.status,'active'),sql`${items.data}->>'codeDigest'=${digest}`)).limit(2);
    return matches.length===1?{id:matches[0].id,version:matches[0].version}:null;
  });
  if(next!==prior)await tx.update(items).set({data:{...row.data,...next},version:row.version+1,updatedAt:new Date()}).where(and(...scope(call.tenant_id,sessionKind),eq(items.id,row.id),eq(items.version,row.version)));
  return {state:next,firstTerminal:prior.outcome==='pending'&&next.outcome!=='pending'};
});}

export async function securityIdentityForCall(ex:Pick<typeof db,'execute'>,tenant:string,callId:string){
  const result=await ex.execute(sql`SELECT s.data->>'outcome' AS outcome,a.data->>'name' AS name,a.data->>'email' AS email,a.data->>'company' AS company FROM module_workflow_items s JOIN callcommand_calls c ON c.tenant_id=s.tenant_id AND c.id=${callId} AND c.direction='inbound' AND c.provider='twilio' AND c.provider_call_sid=s.data->>'providerSid' AND c.channel_id=s.data->>'channelId' LEFT JOIN module_workflow_items a ON a.tenant_id=s.tenant_id AND a.module_slug=${lane} AND a.item_type=${assocKind} AND a.id=s.data->>'associationId' AND a.version::text=s.data->>'associationVersion' AND a.status='active' AND a.deleted_at IS NULL WHERE s.tenant_id=${tenant} AND s.module_slug=${lane} AND s.item_type=${sessionKind} AND s.deleted_at IS NULL AND s.data->>'callId'=${callId} LIMIT 2`);
  if(result.rows.length!==1)return null;const row=result.rows[0];
  if(row.outcome!=='code_matched')return {outcome:row.outcome==='guest'?'guest':'pending',name:null,email:null,company:null};
  if(!text(row.name,120)||!email(row.email)||!text(row.company,160))return {outcome:'association_changed',name:null,email:null,company:null};
  return {outcome:'code_matched',name:row.name,email:row.email,company:row.company};
}
export function securityIdentityText(identity:Awaited<ReturnType<typeof securityIdentityForCall>>):string {
  if(!identity)return '';
  if(identity.outcome!=='code_matched')return `Security Confirmation: ${identity.outcome==='guest'?'guest/unverified':'unverified; association unavailable'}.`;
  return `Security Confirmation: code matched for support routing (not account authentication).\nCaller: ${identity.name}\nCompany: ${identity.company}\nContact email: ${identity.email}`;
}
