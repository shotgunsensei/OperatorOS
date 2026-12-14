import {sql} from 'drizzle-orm';
import {db} from '../../db.js';

export type PermitExceptionKind='correction'|'warranty'|'crew';
type Scope={tenantId:string;actorId:string;manager:boolean};
type Row={id:string;jobId:string;jobTitle:string;title:string;kind:PermitExceptionKind;rank:number;status:string;due:string;sourceReference:string|null};
export type PermitExceptionCursor={due:string;rank:number;id:string};
export type PermitExceptionUrgency='overdue'|'due_today'|'due_soon';
type Input={asOf:string;kind?:PermitExceptionKind;urgency?:PermitExceptionUrgency;after?:PermitExceptionCursor};
export function permitExceptionUrgency(due:string,asOf:string):PermitExceptionUrgency{
  return due<asOf?'overdue':due===asOf?'due_today':'due_soon';
}
const addDays=(day:string,days:number)=>new Date(Date.parse(day+'T00:00:00Z')+days*86_400_000).toISOString().slice(0,10);

/** Only ordinary assigned correction rows, or manager summaries; no generic customer or job data is returned. */
export async function listPermitExceptions(scope:Scope,q:Input) {
  const through=addDays(q.asOf,7);
  const result=await db.execute<Row>(sql`
    WITH jobs AS (
      SELECT id,title FROM module_workflow_items
      WHERE tenant_id=${scope.tenantId} AND module_slug='permit-warranty' AND item_type='industry_v1:project' AND deleted_at IS NULL
    ), exceptions AS (
      SELECT correction.id, job.id AS "jobId", job.title AS "jobTitle", COALESCE(attempt.title,correction.title) AS title,
        'correction' AS kind,1 AS rank,correction.status,correction.data->>'due' AS due,attempt.data->>'reference' AS "sourceReference"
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
      SELECT claim.id,job.id,job.title,claim.title,'warranty',2,claim.status,claim.data->>'due',NULL::text
      FROM module_workflow_items claim JOIN jobs job ON job.id::text=claim.data->>'projectId'
      WHERE claim.tenant_id=${scope.tenantId} AND claim.module_slug='permit-warranty' AND claim.item_type='industry_v1:warranty'
        AND claim.deleted_at IS NULL AND claim.status IN ('reported','scheduled')
      UNION ALL
      SELECT crew.id,job.id,job.title,crew.title,'crew',3,crew.status,crew.data->>'due',NULL::text
      FROM module_workflow_items crew JOIN jobs job ON job.id::text=crew.data->>'projectId'
      WHERE crew.tenant_id=${scope.tenantId} AND crew.module_slug='permit-warranty' AND crew.item_type='industry_v1:crew_milestone'
        AND crew.deleted_at IS NULL AND crew.status IN ('scheduled','in_progress','blocked')
      `:sql``}
    )
    SELECT id,"jobId","jobTitle",title,kind,rank,status,due,"sourceReference" FROM exceptions
    WHERE due ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND due<=${through}
      ${q.kind?sql`AND kind=${q.kind}`:sql``}
      ${q.urgency==='overdue'?sql`AND due<${q.asOf}`:q.urgency==='due_today'?sql`AND due=${q.asOf}`:
        q.urgency==='due_soon'?sql`AND due>${q.asOf}`:sql``}
      ${q.after?sql`AND (due,rank,id)>(${q.after.due},${q.after.rank},${q.after.id})`:sql``}
    ORDER BY due,rank,id LIMIT 101`);
  const page=result.rows.slice(0,100);
  const rows=page.map(({rank:_,...row})=>({...row,sourceReference:row.sourceReference||null,
    urgency:permitExceptionUrgency(row.due,q.asOf)}));
  const last=page.at(-1);
  const next=last&&result.rows.length>100?{due:last.due,rank:last.rank,id:last.id}:null;
  return {asOf:q.asOf,through,rows,next,manager:scope.manager};
}
