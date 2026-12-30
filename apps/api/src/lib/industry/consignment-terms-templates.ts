import type {FastifyInstance} from 'fastify';
import {createHash} from 'node:crypto';
import {and,eq,isNull} from 'drizzle-orm';
import {db} from '../../db.js';
import {moduleWorkflowItems as items,activityFeed} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
const slug='consignment',lane='consignment-terms-template-private',kind='shop_terms_template_v1',path='/v1/modules/consignment/industry-operations/terms-templates';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const ref=(v:unknown):v is string=>typeof v==='string'&&/^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(v);
const templateCode=(v:unknown):v is string=>typeof v==='string'&&/^[A-Z0-9][A-Z0-9_-]{2,31}$/.test(v);
const day=(v:unknown):v is string=>typeof v==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const int=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
const exact=(v:unknown,keys:string[])=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k))?v as Record<string,unknown>:null;
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const enabled=()=>process.env.OPERATOROS_CONSIGNMENT_TERMS_TEMPLATES==='1';
const scope=(t:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,lane),eq(items.itemType,kind),isNull(items.deletedAt));
type Command={commandId:string;code:string;priorId:string|null;effectiveOn:string;shareBps:number;saleWindowDays:number;minimumNoticeDays:number;donationAllowed:boolean;sourceReference:string;reviewed:true};
function parse(v:unknown):Command|null{
 const r=exact(v,['commandId','code','priorId','effectiveOn','shareBps','saleWindowDays','minimumNoticeDays','donationAllowed','sourceReference','reviewed']);
 if(!r||!uuid(r.commandId)||!templateCode(r.code)||(r.priorId!==null&&!uuid(r.priorId))||!day(r.effectiveOn)||!int(r.shareBps,0,10000)||!int(r.saleWindowDays,1,365)||!int(r.minimumNoticeDays,1,180)||typeof r.donationAllowed!=='boolean'||!ref(r.sourceReference)||r.reviewed!==true)return null;
 return {commandId:r.commandId,code:r.code,priorId:r.priorId as string|null,effectiveOn:r.effectiveOn,shareBps:r.shareBps,saleWindowDays:r.saleWindowDays,minimumNoticeDays:r.minimumNoticeDays,donationAllowed:r.donationAllowed,sourceReference:r.sourceReference,reviewed:true};
}
async function verified(tx:Tx,t:string,row:Row){
 try{
  const d=row.data,c=parse(JSON.parse(String(d.command)));
  if(!c||row.status!=='recorded'||row.version!==1||!uuid(row.id)||!uuid(row.createdByUserId)||d.commandId!==c.commandId||d.code!==c.code||d.digest!==hash([t,row.createdByUserId,c])||!int(d.generation,1,50))return null;
  const events=await tx.select({metadata:activityFeed.metadata}).from(activityFeed).where(and(eq(activityFeed.tenantId,t),eq(activityFeed.userId,row.createdByUserId),eq(activityFeed.action,'consignment_terms_template_recorded'),eq(activityFeed.entityType,kind),eq(activityFeed.entityId,row.id))).limit(2);
  if(events.length!==1||events[0].metadata?.digest!==d.digest)return null;
  return {id:row.id,generation:d.generation,...c};
 }catch{return null;}
}
async function history(tx:Tx,t:string){
 const rows=await tx.select().from(items).where(scope(t)).limit(501);
 if(rows.length>500)return null;
 const records=[];
 for(const row of rows){const v=await verified(tx,t,row);if(!v)return null;records.push(v);}
 if(new Set(records.map(r=>r.commandId)).size!==records.length||new Set(records.map(r=>r.sourceReference)).size!==records.length)return null;
 for(const code of new Set(records.map(r=>r.code))){
  const all=records.filter(r=>r.code===code).sort((a,b)=>a.generation-b.generation);
  if(all.some((r,i)=>r.generation!==i+1||r.priorId!==(all[i-1]?.id??null)||i>0&&r.effectiveOn<=all[i-1].effectiveOn))return null;
 }
 return records;
}
/** Reusable explicit shop defaults for preparation only. The native written individual
 * agreement always wins; no existing stock, signed terms or payout are changed. */
export function registerConsignmentTermsTemplates(app:FastifyInstance,manager:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>){
 const read=[requireTenantMember,requireTenantModuleAccess(slug)],write=[...read,requireTenantModuleWriteAccess],actor=(r:unknown)=>{const a=r as {tenantContext:{tenantId:string};user:{id:string}};return {t:a.tenantContext.tenantId,u:a.user.id};};
 app.get(path,{preHandler:read},async(r,reply)=>{
  reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Existing manager access required.'});
  const q=(r.query??{}) as Record<string,unknown>;if(Object.keys(q).length)return reply.code(400).send({error:'Open the current shop templates.'});
  const {t}=actor(r),data=await db.transaction(tx=>history(tx,t),{isolationLevel:'repeatable read',accessMode:'read only'});
  if(!data)return reply.code(409).send({error:'The original template history cannot be verified. No template may be applied.'});
  const today=new Date().toISOString().slice(0,10),codes=[...new Set(data.map(x=>x.code))].sort();
  return {today,writeEnabled:enabled(),templates:codes.map(code=>{const all=data.filter(x=>x.code===code).sort((a,b)=>a.generation-b.generation);return {code,latest:all.at(-1)!,active:all.filter(x=>x.effectiveOn<=today).at(-1)??null};})};
 });
 app.post(path,{preHandler:write,bodyLimit:1800},async(r,reply)=>{
  reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Existing manager access required.'});
  const c=parse(r.body),{t,u}=actor(r);if(!c)return reply.code(400).send({error:'Choose an exact reusable template, future edition and internal approval reference.'});
  try{
   const result=await db.transaction(async tx=>{
    await lock(tx,t);const all=await history(tx,t);if(!all)return null;
    const digest=hash([t,u,c]),same=all.find(x=>x.commandId===c.commandId);
    if(same){const [row]=await tx.select().from(items).where(and(scope(t),eq(items.id,same.id))).limit(1);return row?.createdByUserId===u&&row.data.digest===digest?{status:200 as const,saved:same}:null;}
    const current=all.filter(x=>x.code===c.code).sort((a,b)=>a.generation-b.generation).at(-1);
    if(!enabled()||all.length>=500||all.some(x=>x.sourceReference===c.sourceReference)||c.priorId!==(current?.id??null)||c.effectiveOn<new Date().toISOString().slice(0,10)||(current&&(current.generation>=50||c.effectiveOn<=current.effectiveOn)))return null;
    const generation=(current?.generation??0)+1;
    const [row]=await tx.insert(items).values({tenantId:t,moduleSlug:lane,itemType:kind,title:'Reusable shop terms preparation template',status:'recorded',createdByUserId:u,data:{commandId:c.commandId,code:c.code,generation,command:JSON.stringify(c),digest}}).returning();
    await tx.insert(activityFeed).values({tenantId:t,userId:u,action:'consignment_terms_template_recorded',entityType:kind,entityId:row.id,metadata:{moduleSlug:slug,digest}});
    const saved=await verified(tx,t,row);if(!saved)throw Error('TEMPLATE_NOT_VERIFIED');return {status:201 as const,saved};
   });
   return result?reply.code(result.status).send(result.saved):reply.code(409).send({error:'Template revision, date, reference or enabled status changed. No template was recorded.'});
  }catch{return reply.code(503).send({error:'Original template command not confirmed. Reopen the template directory before creating another edition.'});}
 });
}
