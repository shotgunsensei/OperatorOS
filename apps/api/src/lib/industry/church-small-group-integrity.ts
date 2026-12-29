import { and, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { db } from '../../db.js';
import { moduleWorkflowItems as items, tenantUsers,users } from '../../schema.js';
import type { ChurchState } from './church-scheduling-policy.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Input={tx:Tx;tenantId:string;slug:string;kind:string;next:ChurchState;badState:(message:string)=>Error;notFound:()=>Error};
const scope=(tenantId:string,kind:string)=>[
  eq(items.tenantId,tenantId),eq(items.moduleSlug,'church-ops'),
  eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt),
];
/** Manager-only generic creation, inside the existing Church advisory lock. */
export async function enforceChurchSmallGroupCreate({tx,tenantId,slug,kind,next,badState,notFound}:Input) {
  if(slug!=='church-ops')return;
  if(kind==='church_small_group') {
    const [leader]=await tx.select({id:tenantUsers.userId}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(
      eq(tenantUsers.tenantId,tenantId),eq(tenantUsers.userId,String(next.data.leaderUserId)),
      inArray(tenantUsers.role,['owner','admin','member']),eq(users.status,'active'),isNull(users.deletedAt),
    )).limit(1).for('share');
    if(!leader)throw notFound();
    return;
  }
  if(kind!=='church_small_group_member'&&kind!=='church_group_meeting')return;
  const groupId=String(next.data.groupId);
  const [group]=await tx.select({id:items.id}).from(items).where(and(...scope(tenantId,'church_small_group'),
    eq(items.id,groupId),eq(items.status,'active'))).limit(1);
  if(!group)throw notFound();
  if(kind==='church_small_group_member') {
    const volunteerId=String(next.data.volunteerId);
    const [volunteer]=await tx.select({id:items.id}).from(items).where(and(...scope(tenantId,'volunteer'),
      eq(items.id,volunteerId),eq(items.status,'active'))).limit(1);
    if(!volunteer)throw notFound();
    const [prior]=await tx.select({id:items.id}).from(items).where(and(...scope(tenantId,kind),eq(items.status,'assigned'),
      sql`(${items.data} ->> 'groupId') = ${groupId}`,sql`(${items.data} ->> 'volunteerId') = ${volunteerId}`,
    )).limit(1);
    if(prior)throw badState('This person is already assigned to this small group.');
  } else {
    const [prior]=await tx.select({id:items.id}).from(items).where(and(...scope(tenantId,kind),ne(items.status,'cancelled'),
      sql`(${items.data} ->> 'groupId') = ${groupId}`,sql`(${items.data} ->> 'date') = ${String(next.data.date)}`,
      sql`(${items.data} ->> 'time') = ${String(next.data.time)}`,
    )).limit(1);
    if(prior)throw badState('A meeting already exists at that exact group date and start.');
  }
}
