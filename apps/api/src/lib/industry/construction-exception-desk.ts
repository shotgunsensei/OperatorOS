import {and,eq,isNull,sql} from 'drizzle-orm';
import {moduleWorkflowItems as items} from '../../schema.js';
import {db} from '../../db.js';

export type PermitExceptionKind='correction'|'warranty'|'crew'|'permit'|'inspection'|'project';
type Scope={tenantId:string;actorId:string;manager:boolean};
type Row={id:string;jobId:string;jobTitle:string;title:string;kind:PermitExceptionKind;rank:number;status:string;due:string;sourceReference:string|null;version:number;permitId?:string|null};
export type PermitExceptionCursor={due:string;rank:number;id:string};
export type PermitExceptionUrgency='overdue'|'due_today'|'due_soon';
type Input={asOf:string;kind?:PermitExceptionKind;urgency?:PermitExceptionUrgency;after?:PermitExceptionCursor;exactId?:string};
export function permitExceptionUrgency(due:string,asOf:string):PermitExceptionUrgency{
  return due<asOf?'overdue':due===asOf?'due_today':'due_soon';
}
const addDays=(day:string,days:number)=>new Date(Date.parse(day+'T00:00:00Z')+days*86_400_000).toISOString().slice(0,10);

const permitFollowupStatuses=sql`('pending','submitted','denied')`;
// Guard integer casts and reject normalized nonexistent dates rather than trusting text order alone.
const validDate=sql`CASE WHEN due ~ '^20[0-9]{2}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' THEN
  right(due,2)::int <= CASE substring(due,6,2)
    WHEN '02' THEN CASE WHEN left(due,4)::int%4=0 THEN 29 ELSE 28 END
    WHEN '04' THEN 30 WHEN '06' THEN 30 WHEN '09' THEN 30 WHEN '11' THEN 30 ELSE 31 END
  ELSE FALSE END`;
/** Only ordinary assigned correction rows, or manager summaries; no generic customer or job data is returned. */
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const receiptType='construction_exception_triage_v1';
export async function listPermitExceptions(scope:Scope,q:Input,executor:Tx|typeof db=db) {
  const through=addDays(q.asOf,7);
  const result=await executor.execute<Row>(sql`
    WITH jobs AS (
      SELECT id,title FROM module_workflow_items
      WHERE tenant_id=${scope.tenantId} AND module_slug='permit-warranty' AND item_type='industry_v1:project' AND deleted_at IS NULL
    ), exceptions AS (
      SELECT correction.id, job.id AS "jobId", job.title AS "jobTitle", COALESCE(attempt.title,correction.title) AS title,
        'correction' AS kind,1 AS rank,correction.status,correction.data->>'due' AS due,attempt.data->>'reference' AS "sourceReference",correction.version,NULL::text AS "permitId"
      FROM module_workflow_items correction
      JOIN jobs job ON job.id::text=correction.data->>'projectId'
      LEFT JOIN module_workflow_items attempt ON attempt.id::text=correction.data->>'failureId'
        AND attempt.tenant_id=correction.tenant_id AND attempt.module_slug=correction.module_slug
        AND attempt.item_type='industry_v1:inspection_attempt' AND attempt.deleted_at IS NULL
      WHERE correction.tenant_id=${scope.tenantId} AND correction.module_slug='permit-warranty'
        AND correction.item_type='construction_inspection_correction_v1' AND correction.deleted_at IS NULL
        AND correction.status IN ('assigned','submitted')
        AND (${scope.manager} OR correction.data->>'assigneeId'=${scope.actorId})
      ${scope.manager?sql`
      UNION ALL
      SELECT claim.id,job.id,job.title,claim.title,'warranty',2,claim.status,claim.data->>'due',NULL::text,claim.version,NULL::text
      FROM module_workflow_items claim JOIN jobs job ON job.id::text=claim.data->>'projectId'
      WHERE claim.tenant_id=${scope.tenantId} AND claim.module_slug='permit-warranty' AND claim.item_type='industry_v1:warranty'
        AND claim.deleted_at IS NULL AND claim.status IN ('reported','scheduled')
      UNION ALL
      SELECT crew.id,job.id,job.title,crew.title,'crew',3,crew.status,crew.data->>'due',NULL::text,crew.version,NULL::text
      FROM module_workflow_items crew JOIN jobs job ON job.id::text=crew.data->>'projectId'
      WHERE crew.tenant_id=${scope.tenantId} AND crew.module_slug='permit-warranty' AND crew.item_type='industry_v1:crew_milestone'
        AND crew.deleted_at IS NULL AND crew.status IN ('scheduled','in_progress','blocked')
      UNION ALL
      SELECT permit.id,job.id,job.title,permit.title,'permit',4,permit.status,permit.data->>'nextDate',NULL::text,permit.version,NULL::text
      FROM module_workflow_items permit JOIN jobs job ON job.id::text=permit.data->>'projectId'
      WHERE permit.tenant_id=${scope.tenantId} AND permit.module_slug='permit-warranty' AND permit.item_type='industry_v1:permit'
        AND permit.deleted_at IS NULL AND permit.status IN ${permitFollowupStatuses}
      UNION ALL
      SELECT inspection.id,job.id,job.title,inspection.title,'inspection',5,inspection.status,inspection.data->>'date',NULL::text,inspection.version,permit.id
      FROM module_workflow_items inspection JOIN module_workflow_items permit ON permit.id=inspection.data->>'permitId'
        AND permit.tenant_id=inspection.tenant_id AND permit.module_slug=inspection.module_slug AND permit.item_type='industry_v1:permit' AND permit.deleted_at IS NULL
      JOIN jobs job ON job.id=permit.data->>'projectId'
      WHERE inspection.tenant_id=${scope.tenantId} AND inspection.module_slug='permit-warranty' AND inspection.item_type='industry_v1:inspection'
        AND inspection.deleted_at IS NULL AND inspection.status='scheduled'
        AND NOT EXISTS (SELECT 1 FROM module_workflow_items attempt WHERE attempt.tenant_id=inspection.tenant_id AND attempt.module_slug=inspection.module_slug
          AND attempt.item_type='industry_v1:inspection_attempt' AND attempt.deleted_at IS NULL AND attempt.data->>'inspectionId'=inspection.id
          AND attempt.data->>'occurred'>=inspection.data->>'date')
      UNION ALL
      SELECT project.id,project.id,project.title,project.title,'project',6,project.status,project.data->>'targetDate',NULL::text,project.version,NULL::text
      FROM module_workflow_items project JOIN jobs job ON job.id=project.id
      WHERE project.tenant_id=${scope.tenantId} AND project.module_slug='permit-warranty' AND project.item_type='industry_v1:project'
        AND project.deleted_at IS NULL AND project.status='on_hold'
      `:sql``}
    )
    SELECT id,"jobId","jobTitle",title,kind,rank,status,due,"sourceReference",version,"permitId" FROM exceptions
    WHERE (${validDate}) AND due<=${through}
      ${q.kind?sql`AND kind=${q.kind}`:sql``}
      ${q.exactId?sql`AND id=${q.exactId}`:sql``}
      ${q.urgency==='overdue'?sql`AND due<${q.asOf}`:q.urgency==='due_today'?sql`AND due=${q.asOf}`:
        q.urgency==='due_soon'?sql`AND due>${q.asOf}`:sql``}
      ${q.after?sql`AND (due,rank,id)>(${q.after.due},${q.after.rank},${q.after.id})`:sql``}
    ORDER BY due,rank,id LIMIT 101`);
  const page=result.rows.slice(0,100);
  const rows=page.map(({rank:_,permitId,...row})=>({...row,...(permitId?{permitId}:{}),sourceReference:row.sourceReference||null,
    urgency:permitExceptionUrgency(row.due,q.asOf)}));
  const last=page.at(-1);
  const next=last&&result.rows.length>100?{due:last.due,rank:last.rank,id:last.id}:null;
  return {asOf:q.asOf,through,rows,next,manager:scope.manager};
}


export async function recheckPermitFollowup(tenantId:string,jobId:string,permitId:string,q:{version:number;due:string;asOf:string}){
  const [row]=(await db.execute<{id:string;version:number;status:string;due:string}>(sql`
    SELECT permit.id,permit.version,permit.status,permit.data->>'nextDate' AS due
    FROM module_workflow_items permit JOIN module_workflow_items job
      ON job.id=${jobId} AND job.tenant_id=permit.tenant_id AND job.module_slug=permit.module_slug
      AND job.item_type='industry_v1:project' AND job.deleted_at IS NULL AND job.id::text=permit.data->>'projectId'
    WHERE permit.id=${permitId} AND permit.tenant_id=${tenantId} AND permit.module_slug='permit-warranty'
      AND permit.item_type='industry_v1:permit' AND permit.deleted_at IS NULL`)).rows;
  if(!row)return {state:'missing'} as const;
  if(row.version!==q.version||row.due!==q.due||row.due>addDays(q.asOf,7)||!['pending','submitted','denied'].includes(row.status))
    return {state:'changed'} as const;
  return {state:'current',focus:{id:row.id,jobId,kind:'permit',version:row.version,due:row.due}} as const;
}

export type ExceptionTriage={requestId:string;sourceId:string;jobId:string;kind:PermitExceptionKind;version:number;due:string;asOf:string;action:'contact_authority'|'coordinate_crew'|'follow_up_claim'|'review_correction'|'review_project';note:string};
const triageScope=(tenantId:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,'permit-warranty'),eq(items.itemType,receiptType),isNull(items.deletedAt));
const actions:Record<PermitExceptionKind,ExceptionTriage['action']>={permit:'contact_authority',inspection:'contact_authority',crew:'coordinate_crew',warranty:'follow_up_claim',correction:'review_correction',project:'review_project'};
const present=(r:typeof items.$inferSelect)=>({id:r.id,...r.data,recordedAt:r.createdAt.toISOString()});
export async function readExceptionTriage(scope:Scope,sourceId?:string){
  const rows=await db.select().from(items).where(and(triageScope(scope.tenantId),sourceId?sql`${items.data}->>'sourceId'=${sourceId}`:undefined)).orderBy(sql`${items.createdAt} DESC`,sql`${items.id} DESC`).limit(50);
  return rows.map(present);
}
export async function recordExceptionTriage(scope:Scope,input:ExceptionTriage){
  return db.transaction(async tx=>{
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+scope.tenantId+':permit-warranty'},0))`);
    const [prior]=await tx.select().from(items).where(and(triageScope(scope.tenantId),sql`${items.data}->>'requestId'=${input.requestId}`));
    if(prior){if(prior.createdByUserId!==scope.actorId||Object.entries(input).some(([key,value])=>prior.data[key]!==value))return {state:'changed'} as const;
      return {state:'saved',receipt:present(prior)} as const;}
    const exact=(await listPermitExceptions(scope,{asOf:input.asOf,kind:input.kind,exactId:input.sourceId},tx)).rows[0];
    if(!exact||exact.jobId!==input.jobId||exact.version!==input.version||exact.due!==input.due||actions[exact.kind]!==input.action)return {state:'changed'} as const;
    const [saved]=await tx.insert(items).values({tenantId:scope.tenantId,createdByUserId:scope.actorId,moduleSlug:'permit-warranty',itemType:receiptType,
      title:'Internal exception triage',status:'recorded',data:{...input,sourceStatus:exact.status,sourceTitle:exact.title,jobTitle:exact.jobTitle}}).returning();
    return {state:'saved',receipt:present(saved)} as const;
  });
}

// An owned internal work item does not change the underlying exception or external decision.
const followType='construction_exception_followthrough_v1';
const followScope=(s:Scope)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,'permit-warranty'),eq(items.itemType,followType),isNull(items.deletedAt));
const followLock=(tx:Tx,s:Scope)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':permit-warranty'},0))`);
type FollowTake={requestId:string;sourceId:string;jobId:string;kind:PermitExceptionKind;version:number;due:string;asOf:string;followDue:string;note:string};
type FollowFinish={expectedVersion:number;action:'complete'|'release';outcome:string};
const followCurrent=(r:typeof items.$inferSelect)=>({followDue:r.data.currentFollowDue??r.data.followDue,note:r.data.currentNote??r.data.note});
function followHistory(r:typeof items.$inferSelect):Array<Record<string,string|number>>|null{
 const raw:unknown=r.data.planRevisions;if(raw===undefined)return [];
 try{
  const h:unknown=typeof raw==='string'?JSON.parse(raw):raw;
  if(!Array.isArray(h)||h.length>20||h.some(v=>!v||typeof v!=='object'||!['id','previousFollowDue','previousNote','followDue','note','reason','recordedAt'].every(k=>typeof v[k]==='string')||!Number.isSafeInteger(v.previousVersion)||v.version!==v.previousVersion+1))return null;
  return h;
 }catch{return null;}
}
const followView=(r:typeof items.$inferSelect,s:Scope)=>({...r.data,...followCurrent(r),planRevisions:followHistory(r),id:r.id,sourceVersion:r.data.version,version:r.version,status:r.status,ownedByMe:r.createdByUserId===s.actorId,recordedAt:r.createdAt.toISOString()});
export async function listExceptionFollowthrough(s:Scope){
 const rows=await db.select().from(items).where(and(followScope(s),eq(items.status,'open'))).orderBy(sql`coalesce(${items.data}->>'currentFollowDue',${items.data}->>'followDue')`,items.id).limit(101);
 const history=await db.select().from(items).where(and(followScope(s),sql`${items.status} in ('completed','released')`)).orderBy(sql`${items.updatedAt} DESC`,items.id).limit(50);
 return {work:rows.slice(0,100).map(r=>followView(r,s)),truncated:rows.length>100,history:history.map(r=>followView(r,s))};
}
export async function takeExceptionFollowthrough(s:Scope,c:FollowTake){return db.transaction(async tx=>{
 await followLock(tx,s);
 const [prior]=await tx.select().from(items).where(and(followScope(s),sql`${items.data}->>'requestId'=${c.requestId}`)).limit(1);
 if(prior){if(prior.createdByUserId!==s.actorId||Object.entries(c).some(([key,value])=>prior.data[key]!==value))return {state:'changed'} as const;return {state:'saved',task:followView(prior,s),replayed:true} as const;}
 const exact=(await listPermitExceptions(s,{asOf:c.asOf,kind:c.kind,exactId:c.sourceId},tx)).rows[0];
 const today=new Date().toISOString().slice(0,10);
 if(!exact||exact.jobId!==c.jobId||exact.version!==c.version||exact.due!==c.due||c.followDue<today)return {state:'changed'} as const;
 const [active]=await tx.select({id:items.id}).from(items).where(and(followScope(s),eq(items.status,'open'),sql`${items.data}->>'sourceId'=${c.sourceId}`)).limit(1);
 if(active)return {state:'changed'} as const;
 const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:'permit-warranty',itemType:followType,status:'open',title:'Internal exception follow-through',createdByUserId:s.actorId,data:{...c,sourceTitle:exact.title,jobTitle:exact.jobTitle,sourceStatus:exact.status}}).returning();
 return {state:'saved',task:followView(saved,s),replayed:false} as const;
});}
// A manager revises only their own current internal work plan. The source
// deadline/status never changes, and the original take command stays immutable.
const revisionType='construction_exception_followthrough_revision_v1';
const revisionScope=(s:Scope)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,'permit-warranty'),eq(items.itemType,revisionType),isNull(items.deletedAt));
type FollowRevision={requestId:string;expectedVersion:number;expectedFollowDue:string;expectedNote:string;followDue:string;note:string;reason:string};
const revisionView=(r:typeof items.$inferSelect)=>({id:r.id,...r.data,recordedAt:r.createdAt.toISOString()});
export async function readExceptionFollowthroughRevision(s:Scope,id:string,requestId:string){
 const [record]=await db.select().from(items).where(and(revisionScope(s),eq(items.createdByUserId,s.actorId),sql`${items.data}->>'taskId'=${id}`,sql`${items.data}->>'requestId'=${requestId}`)).limit(1);
 return record?revisionView(record):null;
}
export async function reviseExceptionFollowthrough(s:Scope,id:string,c:FollowRevision){return db.transaction(async tx=>{
 await followLock(tx,s);
 const [row]=await tx.select().from(items).where(and(followScope(s),eq(items.id,id))).limit(1);
 if(!row||row.createdByUserId!==s.actorId)return {state:'missing'} as const;
 const [prior]=await tx.select().from(items).where(and(revisionScope(s),sql`${items.data}->>'requestId'=${c.requestId}`)).limit(1);
 if(prior){
  if(prior.createdByUserId!==s.actorId||prior.data.taskId!==id||Object.entries(c).some(([k,v])=>prior.data[k]!==v))return {state:'changed'} as const;
  return {state:'saved',receipt:revisionView(prior),replayed:true} as const;
 }
 const current=followCurrent(row),history=followHistory(row);
 if(row.status!=='open'||row.version!==c.expectedVersion||current.followDue!==c.expectedFollowDue||current.note!==c.expectedNote||!history||history.length>=20||
   c.followDue<new Date().toISOString().slice(0,10)||c.followDue===current.followDue&&c.note===current.note)return {state:'changed'} as const;
 const sourceId=String(row.data.sourceId),kind=row.data.kind as PermitExceptionKind,asOf=String(row.data.asOf);
 const source=(await listPermitExceptions(s,{asOf,kind,exactId:sourceId},tx)).rows[0];
 if(!source||source.jobId!==row.data.jobId||source.version!==row.data.version||source.due!==row.data.due)return {state:'changed'} as const;
 const [receipt]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:'permit-warranty',itemType:revisionType,status:'recorded',title:'Internal exception plan revision',createdByUserId:s.actorId,data:{...c,taskId:id,sourceId,jobId:source.jobId,sourceVersion:source.version,sourceDue:source.due,previousVersion:row.version,version:row.version+1,status:'open'}}).returning();
 const [saved]=await tx.update(items).set({version:row.version+1,updatedAt:new Date(),data:{...row.data,currentFollowDue:c.followDue,currentNote:c.note,planRevisions:JSON.stringify([...history,{id:receipt.id,previousVersion:row.version,version:row.version+1,previousFollowDue:c.expectedFollowDue,previousNote:c.expectedNote,followDue:c.followDue,note:c.note,reason:c.reason,recordedAt:receipt.createdAt.toISOString()}])}})
  .where(and(followScope(s),eq(items.id,id),eq(items.status,'open'),eq(items.version,row.version))).returning();
 // Transaction must roll back the separate receipt if the exact head did not update.
 if(!saved)throw Error('Current follow-through changed during revision.');
 return {state:'saved',receipt:revisionView(receipt),replayed:false} as const;
});}

export async function finishExceptionFollowthrough(s:Scope,id:string,c:FollowFinish){return db.transaction(async tx=>{
 await followLock(tx,s);
 const [row]=await tx.select().from(items).where(and(followScope(s),eq(items.id,id))).limit(1);
 if(!row||row.createdByUserId!==s.actorId)return {state:'missing'} as const;
 const status=c.action==='complete'?'completed':'released';
 if(row.status===status&&row.data.finishedFromVersion===c.expectedVersion&&row.data.outcome===c.outcome&&row.data.finishedBy===s.actorId)return {state:'saved',task:followView(row,s)} as const;
 if(row.status!=='open'||row.version!==c.expectedVersion)return {state:'changed'} as const;
 const now=new Date(),[saved]=await tx.update(items).set({status,version:row.version+1,updatedAt:now,data:{...row.data,finishedBy:s.actorId,finishedAt:now.toISOString(),finishedFromVersion:row.version,outcome:c.outcome}}).where(and(followScope(s),eq(items.id,id),eq(items.version,row.version),eq(items.status,'open'))).returning();
 return saved?{state:'saved',task:followView(saved,s)} as const:{state:'changed'} as const;
});}
