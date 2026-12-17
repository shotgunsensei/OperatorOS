import { and,eq,inArray,isNull,sql } from 'drizzle-orm';
import type { db } from '../../db.js';
import { moduleWorkflowItems as items,tenantUsers,users } from '../../schema.js';
import type { ChurchState } from './church-scheduling-policy.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
export const churchNewcomerKind='church_newcomer_intake';
export const newcomerScope=(tenantId:string)=>[eq(items.tenantId,tenantId),eq(items.moduleSlug,'church-ops'),
  eq(items.itemType,'industry_v1:'+churchNewcomerKind),isNull(items.deletedAt)];
export const intakeTitle='Newcomer internal intake';
export async function activeChurchNewcomerOwner(tx:Tx,tenantId:string,identity:{id:string}|{email:string}){
  const rows=await tx.select({id:users.id,name:users.name}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId))
    .where(and(eq(tenantUsers.tenantId,tenantId),inArray(tenantUsers.role,['owner','admin','member']),
      eq(users.status,'active'),isNull(users.deletedAt),'id' in identity?eq(users.id,identity.id):sql`lower(${users.email}) = ${identity.email}`))
    .limit(2).for('share');
  return rows.length===1?rows[0]:null;
}

export async function enforceChurchNewcomerIntake({tx,tenantId,slug,kind,title,next,current,badState,notFound}:{
  tx:Tx;tenantId:string;slug:string;kind:string;title:string;next:ChurchState;current?:ChurchState;
  badState:(message:string)=>Error;notFound:()=>Error;
}){
  if(slug!=='church-ops'||kind!==churchNewcomerKind)return;
  if(title!==intakeTitle)throw badState('Use the fixed internal intake record title. Do not put names or contact details in it.');
  if(current)return;
  if(!await activeChurchNewcomerOwner(tx,tenantId,{id:String(next.data.ownerUserId)}))throw notFound();
  const [existing]=await tx.select({id:items.id}).from(items).where(and(...newcomerScope(tenantId),
    sql`(${items.data} ->> 'reference') = ${String(next.data.reference)}`,
  )).limit(1);
  if(existing)throw badState('This exact intake reference already exists. Open its existing record without creating a duplicate.');
}
