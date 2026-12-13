import { and,eq,inArray,isNull,sql } from 'drizzle-orm';
import type { db } from '../../db.js';
import { moduleWorkflowItems as items,tenantUsers } from '../../schema.js';
import type { ChurchState } from './church-scheduling-policy.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
export const churchNewcomerKind='church_newcomer_intake';
export const newcomerScope=(tenantId:string)=>[eq(items.tenantId,tenantId),eq(items.moduleSlug,'church-ops'),
  eq(items.itemType,'industry_v1:'+churchNewcomerKind),isNull(items.deletedAt)];
export const intakeTitle='Newcomer internal intake';
export async function enforceChurchNewcomerIntake({tx,tenantId,slug,kind,title,next,current,badState,notFound}:{
  tx:Tx;tenantId:string;slug:string;kind:string;title:string;next:ChurchState;current?:ChurchState;
  badState:(message:string)=>Error;notFound:()=>Error;
}){
  if(slug!=='church-ops'||kind!==churchNewcomerKind)return;
  if(title!==intakeTitle)throw badState('Use the fixed internal intake record title. Do not put names or contact details in it.');
  if(current)return;
  const [owner]=await tx.select({id:tenantUsers.userId}).from(tenantUsers).where(and(
    eq(tenantUsers.tenantId,tenantId),eq(tenantUsers.userId,String(next.data.ownerUserId)),inArray(tenantUsers.role,['owner','admin','member']),
  )).limit(1);
  if(!owner)throw notFound();
  const [existing]=await tx.select({id:items.id}).from(items).where(and(...newcomerScope(tenantId),
    sql`(${items.data} ->> 'reference') = ${String(next.data.reference)}`,
  )).limit(1);
  if(existing)throw badState('This exact intake reference already exists. Open its existing record without creating a duplicate.');
}
