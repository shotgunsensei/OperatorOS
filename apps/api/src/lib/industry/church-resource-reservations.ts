import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import type { db } from '../../db.js';
import { moduleWorkflowItems as items } from '../../schema.js';
import type { ChurchState } from './church-scheduling-policy.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Input={
  tx:Tx;tenantId:string;slug:string;kind:string;next:ChurchState;current?:(ChurchState & {id:string});
  canManage:boolean;badState:(message:string)=>Error;notFound:()=>Error;managerRequired:()=>Error;
};
const scope=(tenantId:string,kind:string)=>[
  eq(items.tenantId,tenantId),eq(items.moduleSlug,'church-ops'),
  eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt),
];

/** Call only inside the existing tenant/module write transaction, after the
 * advisory lock and strict Church contract. Canonical ISO date and HH:MM
 * comparisons describe one site's civil date, not UTC or all-day bookings.
 */
export async function enforceChurchResourceReservation(input:Input) {
  const {tx,tenantId,slug,kind,next,current,canManage,badState,notFound,managerRequired}=input;
  if(slug!=='church-ops')return;
  if(kind==='church_resource') {
    if(!current) {
      const duplicate=await tx.select({id:items.id}).from(items).where(and(
        ...scope(tenantId,'church_resource'),sql`(${items.data} ->> 'code') = ${String(next.data.code)}`,
      )).limit(1);
      if(duplicate.length)throw badState('This resource code is already recorded. Open the existing resource.');
    } else if(next.status==='retired') {
      const held=await tx.select({id:items.id}).from(items).where(and(
        ...scope(tenantId,'resource_reservation'),eq(items.status,'approved'),
        sql`(${items.data} ->> 'resourceId') = ${current.id}`,
      )).limit(1);
      if(held.length)throw badState('Complete or cancel all approved reservations before retiring this resource.');
    }
    return;
  }

  if(kind!=='resource_reservation')return;
  if(current&&!canManage)throw managerRequired();
  // A release or rejection is allowed even if the resource was retired.
  if(current&&next.status!=='approved')return;
  const resourceId=String(next.data.resourceId);
  const [resource]=await tx.select({status:items.status}).from(items).where(and(
    ...scope(tenantId,'church_resource'),eq(items.id,resourceId),
  )).limit(1);
  if(!resource)throw notFound();
  if(resource.status!=='active')throw badState('This room or equipment is not available for a new reservation.');

  if(next.status==='approved') {
    const conflict=await tx.select({id:items.id}).from(items).where(and(
      ...scope(tenantId,'resource_reservation'),eq(items.status,'approved'),current?ne(items.id,current.id):undefined,
      sql`(${items.data} ->> 'resourceId') = ${resourceId}`,
      sql`(${items.data} ->> 'date') = ${String(next.data.date)}`,
      // Half-open [setup, reset end): an exact handoff boundary can book.
      sql`(${items.data} ->> 'setupStart') < ${String(next.data.resetEnd)}`,
      sql`(${items.data} ->> 'resetEnd') > ${String(next.data.setupStart)}`,
    )).limit(1);
    if(conflict.length)throw badState('The room or equipment already has an approved reservation that overlaps setup, use or reset.');
  }
}
