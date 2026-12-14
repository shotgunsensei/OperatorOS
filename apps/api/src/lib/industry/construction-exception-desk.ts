import {sql} from 'drizzle-orm';
import {db} from '../../db.js';

export type PermitExceptionKind='correction'|'warranty'|'crew'|'permit';
type Scope={tenantId:string;actorId:string;manager:boolean};
type Row={id:string;jobId:string;jobTitle:string;title:string;kind:PermitExceptionKind;rank:number;status:string;due:string;sourceReference:string|null;version:number|null};
export type PermitExceptionCursor={due:string;rank:number;id:string};
export type PermitExceptionUrgency='overdue'|'due_today'|'due_soon';
type Input={asOf:string;kind?:PermitExceptionKind;urgency?:PermitExceptionUrgency;after?:PermitExceptionCursor};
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
export async function listPermitExceptions(scope:Scope,q:Input) {
  const through=addDays(q.asOf,7);
  const result=await db.execute<Row>(sql`
    WITH jobs AS (
      SELECT id,title FROM module_workflow_items
      WHERE tenant_id=${scope.tenantId} AND module_slug='permit-warranty' AND item_type='industry_v1:project' AND deleted_at IS NULL
    ), exceptions AS (
      SELECT correction.id, job.id AS "jobId", job.title AS "jobTitle", COALESCE(attempt.title,correction.title) AS title,
        'correction' AS kind,1 AS rank,correction.status,correction.data->>'due' AS due,attempt.data->>'reference' AS "sourceReference",correction.version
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
      SELECT claim.id,job.id,job.title,claim.title,'warranty',2,claim.status,claim.data->>'due',NULL::text,NULL::int
      FROM module_workflow_items claim JOIN jobs job ON job.id::text=claim.data->>'projectId'
      WHERE claim.tenant_id=${scope.tenantId} AND claim.module_slug='permit-warranty' AND claim.item_type='industry_v1:warranty'
        AND claim.deleted_at IS NULL AND claim.status IN ('reported','scheduled')
      UNION ALL
      SELECT crew.id,job.id,job.title,crew.title,'crew',3,crew.status,crew.data->>'due',NULL::text,NULL::int
      FROM module_workflow_items crew JOIN jobs job ON job.id::text=crew.data->>'projectId'
      WHERE crew.tenant_id=${scope.tenantId} AND crew.module_slug='permit-warranty' AND crew.item_type='industry_v1:crew_milestone'
        AND crew.deleted_at IS NULL AND crew.status IN ('scheduled','in_progress','blocked')
      UNION ALL
      SELECT permit.id,job.id,job.title,permit.title,'permit',4,permit.status,permit.data->>'nextDate',NULL::text,permit.version
      FROM module_workflow_items permit JOIN jobs job ON job.id::text=permit.data->>'projectId'
      WHERE permit.tenant_id=${scope.tenantId} AND permit.module_slug='permit-warranty' AND permit.item_type='industry_v1:permit'
        AND permit.deleted_at IS NULL AND permit.status IN ${permitFollowupStatuses}
      `:sql``}
    )
    SELECT id,"jobId","jobTitle",title,kind,rank,status,due,"sourceReference",version FROM exceptions
    WHERE (${validDate}) AND due<=${through}
      ${q.kind?sql`AND kind=${q.kind}`:sql``}
      ${q.urgency==='overdue'?sql`AND due<${q.asOf}`:q.urgency==='due_today'?sql`AND due=${q.asOf}`:
        q.urgency==='due_soon'?sql`AND due>${q.asOf}`:sql``}
      ${q.after?sql`AND (due,rank,id)>(${q.after.due},${q.after.rank},${q.after.id})`:sql``}
    ORDER BY due,rank,id LIMIT 101`);
  const page=result.rows.slice(0,100);
  const rows=page.map(({rank:_,version,...row})=>({...row,...(row.kind==='permit'||row.kind==='correction'?{version}:{}),sourceReference:row.sourceReference||null,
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
