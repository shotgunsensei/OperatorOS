import {createHmac} from 'node:crypto';
import {and,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {moduleWorkflowItems as rows,tenantUsers,users} from '../../schema.js';
import {activePetWorker} from './pet-workers.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const slug='pet-service-manager';
const scope=(tenant:string,type:string)=>and(eq(rows.tenantId,tenant),eq(rows.moduleSlug,slug),
  eq(rows.itemType,'industry_v1:'+type),isNull(rows.deletedAt));
function observedTimestamp(value:unknown):value is string{
  if(typeof value!=='string')return false;
  const time=Date.parse(value);return Number.isFinite(time)&&new Date(time).toISOString()===value;
}

export async function petCareRecoveryScope(tx:Tx,args:{tenantId:string;userId:string;fingerprint:string;visitId:string;version:number}){
  const {tenantId,userId,fingerprint,visitId,version}=args;
  if(!/^[0-9a-f]{64}$/i.test(fingerprint))return null;
  const [visit]=await tx.select().from(rows).where(and(scope(tenantId,'service_booking'),eq(rows.id,visitId),
    eq(rows.version,version),eq(rows.status,'arrived'),sql`${rows.data}->>'actualArrivalWorkerId'=${userId}`)).limit(1);
  if(!visit||typeof visit.data.workerQualificationId!=='string'||!observedTimestamp(visit.data.actualArrivedAt))return null;
  const [assignment]=await tx.select().from(rows).where(and(scope(tenantId,'worker_qualification'),
    eq(rows.id,visit.data.workerQualificationId),eq(rows.status,'qualified'),sql`${rows.data}->>'workerId'=${userId}`)).limit(1);
  if(!assignment||typeof visit.data.date!=='string'||typeof assignment.data.effectiveFrom!=='string'||
    typeof assignment.data.validThrough!=='string'||assignment.data.effectiveFrom>visit.data.date||
    assignment.data.validThrough<visit.data.date||!await activePetWorker(tx,tenantId,{id:userId}))return null;
  const [actor]=await tx.select({accountRevision:users.updatedAt,memberId:tenantUsers.id,memberRole:tenantUsers.role})
    .from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(eq(tenantUsers.tenantId,tenantId),
      eq(tenantUsers.userId,userId),eq(users.status,'active'))).limit(1);
  if(!actor||!(actor.accountRevision instanceof Date)||!Number.isFinite(actor.accountRevision.getTime()))return null;
  // Binding material only, not a bearer capability. Only the exact currently
  // signed, authorized assigned worker can obtain it. Token renewal or logout
  // changes the key, and account/workspace changes revise the bound evidence.
  const scopeSeal=createHmac('sha256',Buffer.from(fingerprint,'hex')).update(JSON.stringify([
    'pet-care-restart-aad-v1',userId,tenantId,actor.accountRevision.toISOString(),actor.memberId,actor.memberRole,
    visitId,version,visit.data.actualArrivedAt,assignment.id,assignment.version,
  ])).digest('hex');
  return {scopeSeal};
}
