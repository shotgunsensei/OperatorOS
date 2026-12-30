import {and,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';

type Data=Record<string,string|number|boolean|null>;
type Item=typeof items.$inferSelect;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const slug='pet-service-manager';
const stamp=(tenantId:string,kind:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),
  eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt));

export async function enforcePetPackageRenewal({tx,tenantId,next,current,actorId,badState,notFound}:{
  tx:Tx;tenantId:string;next:{status:string;data:Data};current?:Item;actorId:string;
  badState(message:string):Error;notFound():Error;
}){
  const data=next.data;
  if(['petId','serviceType','noShowPolicy','previousValidThrough','successorPackageId'].some(field=>data[field]!==current?.data[field]))
    throw badState('Inherited package terms and the issued successor are assigned by the server.');
  if(current&&['paused','voided'].includes(next.status))return;
  const [prior]=await tx.select().from(items).where(and(stamp(tenantId,'visit_package'),eq(items.id,String(data.packageId)))).limit(1);
  if(!prior)throw notFound();
  if(!prior.data.serviceType||typeof prior.data.validThrough!=='string')throw badState('Only a dated service-specific package can be renewed.');
  if(String(data.validFrom)<=prior.data.validThrough)throw badState('Start the next cycle after the original package ends.');
  const petId=String(prior.data.petId);
  const [pet]=await tx.select({id:items.id}).from(items).where(and(stamp(tenantId,'pet_profile'),eq(items.id,petId))).limit(1);
  if(!pet)throw notFound();
  const serviceType=String(prior.data.serviceType);
  const noShowPolicy=String(prior.data.noShowPolicy);
  // A durable pet/service policy applies to every dated successor, not only
  // the original reviewed draft. A paused/cancelled policy never changes
  // historical, already issued package credits or bookings.
  const policies=await tx.select({status:items.status}).from(items).where(and(stamp(tenantId,'private_recurring_renewal_policy'),
    sql`${items.data}->>'petId'=${petId} and ${items.data}->>'serviceType'=${serviceType}`)).limit(2).for('share');
  if(policies.length>1||policies.some(p=>p.status!=='active'))throw badState('This pet and service has a paused or cancelled recurring renewal policy. An authorized manager must review it before issuing any successor.');

  const [existing]=await tx.select({id:items.id}).from(items)
    .where(and(stamp(tenantId,'package_renewal'),sql`${items.data}->>'packageId'=${prior.id}
      and ${items.status} in ('draft','paused','approved') and ${items.id}::text<> ${current?.id??''}`)).limit(1);
  if(existing)throw badState('This package already has a renewal under review or paused, or an issued successor.');
  const [overlap]=await tx.select({id:items.id}).from(items)
    .where(and(stamp(tenantId,'visit_package'),eq(items.status,'issued'),sql`${items.data}->>'petId'=${petId}
      and ${items.data}->>'serviceType'=${serviceType} and ${items.data}->>'validFrom'<=${data.validThrough}
      and ${items.data}->>'validThrough'>=${data.validFrom}`)).limit(1);
  if(overlap)throw badState('Another dated package for this pet and service overlaps those renewal dates.');
  if(!current){
    Object.assign(data,{petId,serviceType,noShowPolicy,previousValidThrough:prior.data.validThrough});
    return;
  }
  if(next.status!=='approved'||current.status!=='draft')return;
  // The generic route holds the tenant/module lock and transaction. Validate
  // all draft evidence before issuing the successor inside that same unit.
  if(Object.entries(current.data).some(([key,value])=>data[key]!==value)||
    data.petId!==petId||data.serviceType!==serviceType||data.noShowPolicy!==noShowPolicy||data.previousValidThrough!==prior.data.validThrough)
    throw badState('The reviewed renewal terms no longer match. Void the draft and start again.');
  const [created]=await tx.insert(items).values({tenantId,moduleSlug:slug,itemType:'industry_v1:visit_package',
    status:'issued',title:String(data.successorLabel),createdByUserId:actorId,data:{
      petId,serviceType,noShowPolicy,credits:data.credits,validFrom:data.validFrom,validThrough:data.validThrough,
    }}).returning({id:items.id});
  data.successorPackageId=created.id;
  await tx.insert(activityFeed).values({tenantId,userId:actorId,action:slug+'_industry_created',
    entityType:'industry_v1:visit_package',entityId:created.id,metadata:{moduleSlug:slug,status:'issued',source:'package_renewal',renewalId:current.id}});
}
