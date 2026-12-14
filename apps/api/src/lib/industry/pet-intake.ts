import {and,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {moduleWorkflowItems as rows} from '../../schema.js';

type Data=Record<string,string|number|boolean|null>;
type Item=typeof rows.$inferSelect;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const scope=(tenantId:string,type:string)=>and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,'pet-service-manager'),
  eq(rows.itemType,'industry_v1:'+type),isNull(rows.deletedAt));
async function latestWaiver(tx:Tx,tenantId:string){
  const [item]=await tx.select({id:rows.id,data:rows.data}).from(rows).where(and(scope(tenantId,'waiver_edition'),eq(rows.status,'published')))
    .orderBy(sql`(${rows.data}->>'revision')::int desc`).limit(1);
  return item;
}

export async function enforcePetIntake({tx,tenantId,kind,next,current,actorId,badState,notFound}:{
  tx:Tx;tenantId:string;kind:string;next:{status:string;data:Data};current?:Item;actorId:string;badState(message:string):Error;notFound():Error;
}){
  if(kind!=='waiver_edition'&&kind!=='household_intake')return;
  const latest=await latestWaiver(tx,tenantId);
  if(kind==='waiver_edition'){
    if(next.data.revision!==Number(latest?.data.revision??0)+1)throw badState('A different waiver edition is current. Refresh before publishing.');
    if(next.data.terms===latest?.data.terms)throw badState('Change the terms before publishing a new edition.');
    return;
  }
  if(next.data.ackAt!==undefined||next.data.ackActorId!==undefined)throw badState('Acknowledgement receipt fields are assigned by the server.');
  if(next.status==='voided')return;
  if(latest?.id!==next.data.waiverId)throw badState('Use the current waiver edition. The previous edition is kept for history.');
  const [household]=await tx.select({id:rows.id}).from(rows).where(and(scope(tenantId,'household'),
    eq(rows.id,String(next.data.householdId)),eq(rows.status,'active'))).limit(1);
  if(!household)throw notFound();
  const petIds=JSON.parse(String(next.data.petIds)) as string[];
  for (const petId of petIds){
    const [profile]=await tx.select({id:rows.id}).from(rows).where(and(scope(tenantId,'pet_profile'),eq(rows.id,petId),
      eq(rows.status,'active'),sql`${rows.data}->>'householdId'=${household.id}`)).limit(1);
    if(!profile)throw notFound();
  }
  if(!current){
    if(typeof next.data.supersedesIntakeId==='string'){
      const [source]=await tx.select().from(rows).where(and(scope(tenantId,'household_intake'),
        eq(rows.id,next.data.supersedesIntakeId))).limit(1);
      if(!source)throw notFound();
      const [edition]=await tx.select({data:rows.data}).from(rows).where(and(scope(tenantId,'waiver_edition'),
        eq(rows.id,String(source.data.waiverId)),eq(rows.status,'published'))).limit(1);
      if(!['pending','acknowledged'].includes(source.status)||source.version!==next.data.supersedesIntakeVersion||
        !edition||!latest||typeof edition.data.revision!=='number'||typeof latest.data.revision!=='number'||
        edition.data.revision>=latest.data.revision||
        ['householdId','petIds','service'].some(key=>source.data[key]!==next.data[key]))
        throw badState('The exact older intake or edition changed. Reopen the original review; no replacement was recorded.');
    }
    const [duplicate]=await tx.select({id:rows.id}).from(rows).where(and(scope(tenantId,kind),sql`${rows.status}<>'voided'`,
      sql`${rows.data}->>'householdId'=${next.data.householdId} and ${rows.data}->>'waiverId'=${next.data.waiverId}
        and ${rows.data}->>'service'=${next.data.service} and ${rows.data}->>'petIds'=${next.data.petIds}`)).limit(1);
    if(duplicate)throw badState('This group already has an intake record for this service and edition. Review the existing record.');
    return;
  }
  next.data.ackActorId=actorId;
  next.data.ackAt=new Date().toISOString();
}

// Only the pets explicitly included in intake opt into this clearance gate. This
// decision never returns signed names, private contact details, or terms to staff.
export async function petIntakeClearanceEvidence(tx:Tx,tenantId:string,petId:string){
  const [flags]=await tx.select({required:sql<boolean>`count(*)>0`,
    revisionSet:sql<string|null>`md5(string_agg(${rows.id}::text||':'||${rows.version}::text, '|' order by ${rows.id}))`,cleared:sql<boolean>`coalesce(bool_or(
    ${rows.status}='acknowledged' and ${rows.data}->>'waiverId'=(select edition.id::text from module_workflow_items edition
      where edition.tenant_id=${tenantId} and edition.module_slug='pet-service-manager' and edition.item_type='industry_v1:waiver_edition'
      and edition.deleted_at is null and edition.status='published'
      order by (edition.data->>'revision')::int desc limit 1)),false)`}).from(rows)
    .where(and(scope(tenantId,'household_intake'),sql`${rows.status}<>'voided'`,sql`(${rows.data}->>'petIds')::jsonb ? ${petId}`));
  return {cleared:!flags?.required||flags.cleared,revisionSet:flags?.revisionSet??null};
}

export async function petIntakeCleared(tx:Tx,tenantId:string,petId:string){
  return (await petIntakeClearanceEvidence(tx,tenantId,petId)).cleared;
}
