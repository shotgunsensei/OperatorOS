import { and, eq, isNull, sql } from 'drizzle-orm';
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

/** Evaluate under the same tenant/module advisory write lock as the service mutation. */
export async function enforceChurchReadiness(input:Input) {
  const {tx,tenantId,slug,kind,next,current,canManage,badState,notFound,managerRequired}=input;
  if(slug!=='church-ops')return;
  if(kind==='service'&&current?.status==='planned'&&next.status==='completed') {
    const open=await tx.select({id:items.id}).from(items).where(and(
      ...scope(tenantId,'service_blocker'),eq(items.status,'open'),
      sql`(${items.data} ->> 'serviceId') = ${current.id}`,
    )).limit(1);
    if(open.length)throw badState('Resolve or sign manager exceptions for all open readiness blockers before recording this service as held.');
    return;
  }
  if(kind!=='service_blocker'&&kind!=='service_after_action')return;
  if(kind==='service_blocker'&&next.status==='exception'&&!canManage)throw managerRequired();
  const [parent]=await tx.select({status:items.status}).from(items).where(and(
    ...scope(tenantId,'service'),eq(items.id,String(next.data.serviceId)),
  )).limit(1);
  if(!parent)throw notFound();
  if(kind==='service_blocker'&&parent.status!=='planned')throw badState('Readiness evidence can only change while the service is planned.');
  if(kind==='service_after_action'&&parent.status!=='completed')throw badState('Only services recorded as held can receive an after-action record.');
}
