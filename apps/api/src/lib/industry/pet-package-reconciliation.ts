import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {activityFeed as audit,moduleWorkflowItems as rows} from '../../schema.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof rows.$inferSelect;
type Audit=Pick<typeof audit.$inferSelect,'entityId'|'entityType'|'action'|'metadata'|'createdAt'>;
type Fact='issued'|'reserved'|'consumed'|'released'|'restored'|'reversed';
type Proof={fact:Fact;units:number;time:Date};
const slug='pet-service-manager', prefix='industry_v1:';
const types=['service_booking','package_adjustment'].map(kind=>prefix+kind);
const created=slug+'_industry_created', updated=slug+'_industry_updated';
const zero=()=>({issued:0,reserved:0,consumed:0,released:0,restored:0,reversed:0});
const day=86400000,maxRecords=250,maxAudit=2500;
const dateValue=(date:string)=>/^\d{4}-\d{2}-\d{2}$/.test(date)&&Number.isFinite(Date.parse(date+'T00:00:00Z'))&&
  new Date(date+'T00:00:00Z').toISOString().slice(0,10)===date?Date.parse(date+'T00:00:00Z'):NaN;
const scope=(tenantId:string)=>and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,slug),isNull(rows.deletedAt));
export function validPetPackagePeriod(from:string,through:string){
  const days=(dateValue(through)-dateValue(from))/day+1;
  return Number.isInteger(days)&&days>=1&&days<=366;
}
function validDate(value:unknown){return typeof value==='string'&&Number.isFinite(dateValue(value));}
function stamp(entry:Audit){return entry.createdAt instanceof Date&&Number.isFinite(entry.createdAt.getTime());}
function validCreation(row:Row,entry:Audit|undefined,status:string){
  return !!entry&&entry.entityType===row.itemType&&entry.action===created&&entry.metadata?.moduleSlug===slug&&
    entry.metadata.status===status&&stamp(entry)&&entry.createdAt.getTime()===row.createdAt.getTime();
}
function classify(status:string,policy:string){
  if(status==='booked'||status==='arrived')return 'reserved';
  if(status==='completed'||(status==='no_show'&&policy==='consume'))return 'consumed';
  if(status==='cancelled'||(status==='no_show'&&policy==='release'))return 'released';
  return null;
}
const permitted:Record<string,readonly string[]>={booked:['booked','arrived','cancelled','no_show'],
  arrived:['arrived','completed'],completed:[],cancelled:[],no_show:[]};
function visitProof(row:Row,entries:Audit[],policy:string):Proof[]|null{
  const initial=entries.filter(entry=>entry.action===created);
  const changes=entries.filter(entry=>entry.action===updated)
    .sort((a,b)=>Number(a.metadata?.version)-Number(b.metadata?.version));
  // Missing evidence is not a current-state inference. In particular, older
  // backup dispatch writes that didn't pin version/from cannot close this chain.
  if(initial.length!==1||!validCreation(row,initial[0],'booked')||!Number.isSafeInteger(row.version)||
     row.version!==changes.length+1)return null;
  let status='booked',time=initial[0].createdAt;
  const result:Proof[]=[{fact:'reserved',units:1,time}];
  for(const [i,event] of changes.entries()){
    const to=event.metadata?.status;
    if(event.entityType!==row.itemType||event.metadata?.moduleSlug!==slug||event.metadata?.version!==i+2||
      event.metadata.from!==status||!stamp(event)||event.createdAt<time||typeof to!=='string'||!permitted[status]?.includes(to))return null;
    const state=classify(to,policy);
    if(!state)return null;
    if(state!==classify(status,policy)){
      if(state==='reserved')return null;
      result.push({fact:state,units:1,time:event.createdAt});
    }
    status=to;time=event.createdAt;
  }
  return status===row.status?result:null;
}
function add(counts:ReturnType<typeof zero>,event:Proof){counts[event.fact]+=event.units;}
function remaining(counts:ReturnType<typeof zero>){
  return counts.issued+counts.restored-counts.reversed-counts.reserved+counts.released;
}
export async function readPetPackageReconciliation(tx:Tx,tenantId:string,packageId:string,expectedVersion:number,from:string,through:string){
  const [pack]=await tx.select().from(rows).where(and(scope(tenantId),eq(rows.id,packageId),eq(rows.itemType,prefix+'visit_package'))).limit(1);
  if(!pack)return {state:'not_found' as const};
  if(pack.version!==expectedVersion)return {state:'stale' as const};
  const launch=dateValue(from),close=dateValue(through)+day;
  const [clock]=await tx.select({instant:sql<string>`to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD')`}).from(rows)
    .where(and(scope(tenantId),eq(rows.id,pack.id))).limit(1);
  const checkedOn=clock.instant;
  if(through>checkedOn)return {state:'prospective' as const,version:pack.version,from,through,checkedOn};
  const linked=await tx.select().from(rows).where(and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,slug),inArray(rows.itemType,types),
    sql`${rows.data}->>'packageId'=${packageId}`)).limit(maxRecords+1);
  if(linked.length>maxRecords)return {state:'unverified' as const,version:pack.version,from,through,checkedOn,reason:'record_limit' as const};
  const evidence=await tx.select({entityId:audit.entityId,entityType:audit.entityType,action:audit.action,
    metadata:audit.metadata,createdAt:audit.createdAt}).from(audit).where(and(eq(audit.tenantId,tenantId),
      inArray(audit.entityId,[pack.id,...linked.map(row=>row.id)]),inArray(audit.action,[created,updated]))).limit(maxAudit+1);
  if(evidence.length>maxAudit)return {state:'unverified' as const,version:pack.version,from,through,checkedOn,reason:'history_limit' as const};
  const indexes=new Map<string,Audit[]>();
  for(const event of evidence)if(event.entityId)indexes.set(event.entityId,[...(indexes.get(event.entityId)??[]),event]);
  const used=new Map<string,Date>(), proofs:Proof[]=[];
  const exclusions={issue:0,visit:0,adjustment:0};
  const current={reserved:0,consumed:0,released:0};
  const policy=String(pack.data.noShowPolicy),credits=pack.data.credits, issue=indexes.get(pack.id)??[];
  const fixedPolicy=policy==='release'||policy==='consume';
  const dated=pack.data.serviceType!==undefined||pack.data.validFrom!==undefined||pack.data.validThrough!==undefined;
  const datesConsistent=!dated||(['training','walking','in_home'].includes(String(pack.data.serviceType))&&
    validDate(pack.data.validFrom)&&validDate(pack.data.validThrough)&&String(pack.data.validFrom)<=String(pack.data.validThrough));
  if(pack.status!=='issued'||pack.version!==1||!fixedPolicy||!datesConsistent||typeof credits!=='number'||!Number.isSafeInteger(credits)||
    credits<1||credits>1000||issue.length!==1||!validCreation(pack,issue[0],'issued'))exclusions.issue++;
  else proofs.push({fact:'issued',time:issue[0].createdAt,units:credits});
  for(const visit of linked.filter(row=>row.itemType===prefix+'service_booking')){
    const log=visitProof(visit,indexes.get(visit.id)??[],policy), state=classify(visit.status,policy);
    if(visit.deletedAt||!fixedPolicy||!datesConsistent||!state||!log||visit.createdAt<pack.createdAt||visit.data.petId!==pack.data.petId||!validDate(visit.data.date)||
      (dated&&(visit.data.serviceType!==pack.data.serviceType||String(visit.data.date)<String(pack.data.validFrom)||String(visit.data.date)>String(pack.data.validThrough)))){
      exclusions.visit++;continue;
    }
    current[state]++;
    proofs.push(...log);
    const consumed=log.find(item=>item.fact==='consumed');
    if(consumed)used.set(visit.id,consumed.time);
  }
  const byVisit=new Map<string,Row[]>();
  for(const adjustment of linked.filter(row=>row.itemType===prefix+'package_adjustment')){
    const id=String(adjustment.data.visitId);byVisit.set(id,[...(byVisit.get(id)??[]),adjustment]);
  }
  for(const [visitId,entries] of byVisit){
    const restore=entries.find(row=>row.data.action==='restore'),reverse=entries.find(row=>row.data.action==='reverse');
    const consumed=used.get(visitId);
    const valid=(row:Row)=>{const log=indexes.get(row.id)??[];return !row.deletedAt&&row.version===1&&row.status==='recorded'&&
      log.length===1&&validCreation(row,log[0],'recorded')&&!!consumed&&consumed<=row.createdAt;};
    if(!restore||entries.length!==(reverse?2:1)||!valid(restore)||
      (reverse&&(!valid(reverse)||reverse.createdAt<restore.createdAt))){
      exclusions.adjustment+=entries.length;continue;
    }
    proofs.push({fact:'restored',units:1,time:restore.createdAt});
    if(reverse)proofs.push({fact:'reversed',units:1,time:reverse.createdAt});
  }
  const opening=zero(),period=zero(),lifetime=zero();
  for(const fact of proofs){
    add(lifetime,fact);
    if(fact.time.getTime()<launch)add(opening,fact);
    else if(fact.time.getTime()<close)add(period,fact);
  }
  const openingCount=remaining(opening),closingCount=openingCount+remaining(period);
  const currentCount=remaining(lifetime);
  const incomplete=Object.values(exclusions).some(n=>n>0);
  const invalidTotals=openingCount<0||closingCount<0||currentCount<0||current.reserved+current.consumed+lifetime.released!==lifetime.reserved;
  return {state:'checked' as const,version:pack.version,from,through,checkedOn,complete:!incomplete&&!invalidTotals,
    excludes:exclusions,invalidTotals,period, current,
    issuedCredits:exclusions.issue?null:lifetime.issued,openingCredits:incomplete||invalidTotals?null:openingCount,
    closingCredits:incomplete||invalidTotals?null:closingCount,currentUnallocated:incomplete||invalidTotals?null:currentCount};
}
