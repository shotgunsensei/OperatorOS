import { and,eq,inArray,isNull,sql } from 'drizzle-orm';
import type { db } from '../../db.js';
import { moduleWorkflowItems as items } from '../../schema.js';
import type { ChurchState } from './church-scheduling-policy.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const scope=(tenantId:string,kind:string)=>[
  eq(items.tenantId,tenantId),eq(items.moduleSlug,'church-ops'),eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt),
];
export async function enforceChurchQualificationWrite({tx,tenantId,slug,kind,next,current,canManage,badState,notFound,managerRequired}:{
  tx:Tx;tenantId:string;slug:string;kind:string;next:ChurchState;current?:ChurchState;canManage:boolean;
  badState:(message:string)=>Error;notFound:()=>Error;managerRequired:()=>Error;
}) {
  if(slug!=='church-ops')return;
  if(kind==='coverage') {
    if((next.data.qualificationCode||'')!==(current?.data.qualificationCode||'')&&!canManage)throw managerRequired();
    return;
  }
  if(kind!=='volunteer_qualification'||current)return;
  const volunteerId=String(next.data.volunteerId),code=String(next.data.code),proofRef=String(next.data.proofRef);
  const [volunteer]=await tx.select({id:items.id}).from(items).where(and(...scope(tenantId,'volunteer'),eq(items.id,volunteerId),
    eq(items.status,'active'))).limit(1);
  if(!volunteer)throw notFound();
  const [prior]=await tx.select({id:items.id}).from(items).where(and(...scope(tenantId,'volunteer_qualification'),
    sql`(${items.data} ->> 'volunteerId')=${volunteerId}`,sql`(${items.data} ->> 'code')=${code}`,
    sql`(${items.data} ->> 'proofRef')=${proofRef}`,
  )).limit(1);
  if(prior)throw badState('That exact role proof reference was already recorded.');
}
export type ChurchQualificationNeed={volunteerId:string;code:string};
export async function enforceChurchQualificationWindows({tx,tenantId,requirements,from,through,badState}:{
  tx:Tx;tenantId:string;requirements:readonly ChurchQualificationNeed[];from:string;through:string;badState:(message:string)=>Error;
}) {
  if(!requirements.length)return;
  const exact=[...new Set(requirements.map(need=>need.volunteerId+'|'+need.code))];
  if(exact.length>1000)throw badState('Too many qualified roles to verify this staffed service safely.');
  const proofKey=sql<string>`(${items.data} ->> 'volunteerId') || '|' || (${items.data} ->> 'code')`;
  const valid=await tx.selectDistinct({key:proofKey}).from(items).where(and(...scope(tenantId,'volunteer_qualification'),eq(items.status,'verified'),
    inArray(proofKey,exact),sql`(${items.data} ->> 'from')<=${from}`,sql`(${items.data} ->> 'through')>=${through}`,
  ));
  if(valid.length!==exact.length)throw badState('This volunteer does not have verified qualification for the required role throughout the service. Review eligibility before staffing it.');
}
