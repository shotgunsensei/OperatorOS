import {and,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const scope=(tenantId:string,kind:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,'pet-service-manager'),
  eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt));

export async function checkPetClassPrerequisite(tx:Tx,tenantId:string,prerequisiteId:unknown,upcomingDate:string,
  badState:(message:string)=>Error,notFound:()=>Error){
  if(typeof prerequisiteId!=='string')return;
  const [prior]=await tx.select({status:items.status,data:items.data}).from(items)
    .where(and(scope(tenantId,'group_class'),eq(items.id,prerequisiteId))).limit(1);
  if(!prior)throw notFound();
  if(prior.status!=='completed'||String(prior.data.date)>=upcomingDate)
    throw badState('Choose a completed prerequisite class from an earlier local date.');
}

export async function petHasClassPrerequisite(tx:Tx,tenantId:string,prerequisiteId:unknown,petId:string){
  if(typeof prerequisiteId!=='string')return true;
  const [seat]=await tx.select({id:items.id}).from(items).where(and(scope(tenantId,'class_enrollment'),eq(items.status,'attended'),
    sql`${items.data}->>'petId'=${petId} and ${items.data}->>'classId'=${prerequisiteId}`)).limit(1);
  return Boolean(seat);
}
