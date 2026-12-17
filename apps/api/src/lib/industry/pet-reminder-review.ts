import {and,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';

type Data=Record<string,string|number|boolean|null>;
type Item=typeof items.$inferSelect;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const scope=(tenantId:string,kind:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,'pet-service-manager'),
  isNull(items.deletedAt),eq(items.itemType,'industry_v1:'+kind));

export async function enforcePetReminderReview({tx,tenantId,kind,next,current,badState,notFound}:{
  tx:Tx;tenantId:string;kind:string;next:{status:string;data:Data};current?:Item;
  badState(message:string):Error;notFound():Error;
}){
  if(!['reminder_template','reminder_preference','reminder_review'].includes(kind)||current)return;
  const data=next.data;
  const byId=async(kind:string,id:unknown)=>{
    const [row]=await tx.select().from(items).where(and(scope(tenantId,kind),eq(items.id,String(id)))).limit(1);
    if(!row)throw notFound();
    return row;
  };
  const latestTemplate=async(channel:unknown)=>{
    const [template]=await tx.select().from(items).where(and(scope(tenantId,'reminder_template'),
      sql`${items.data}->>'channel'=${channel}`))
      .orderBy(sql`(${items.data}->>'revision')::int desc`).limit(1);
    return template;
  };
  const latestPreference=async(householdId:unknown,channel:unknown)=>{
    const [row]=await tx.select().from(items).where(and(scope(tenantId,'reminder_preference'),
      sql`${items.data}->>'householdId'=${householdId} and ${items.data}->>'channel'=${channel}`))
      .orderBy(sql`(${items.data}->>'preferenceRevision')::int desc`).limit(1);
    return row;
  };
  if(kind==='reminder_template'){
    const latest=await latestTemplate(data.channel);
    if(data.revision!==Number(latest?.data.revision??0)+1)throw badState('Refresh and publish the next template edition.');
    if(latest?.data.body===data.body)throw badState('The wording matches the current template.');
    return;
  }
  if(kind==='reminder_preference'){
    if(data.preferenceRevision!==undefined)throw badState('Contact preference revisions are assigned by the server.');
    const prior=await latestPreference(data.householdId,data.channel);
    if(prior?.data.preference===data.preference&&prior?.data.source===data.source)
      throw badState('This contact preference is already recorded.');
    data.preferenceRevision=Number(prior?.data.preferenceRevision??0)+1;
    return;
  }
  if(['channel','templateRevision','visitVersion','preferenceId','decision','preview','visitDate','visitTime'].some(key=>data[key]!==undefined))
    throw badState('Reminder disposition, wording and evidence are created by the server.');
  const [visit,template]=await Promise.all([byId('service_booking',data.visitId),byId('reminder_template',data.templateId)]);
  const channel=template.data.channel;
  const currentTemplate=await latestTemplate(channel);
  if(currentTemplate?.id!==template.id)throw badState('Use the current wording edition to review this appointment.');
  const pet=await byId('pet_profile',visit.data.petId);
  const preference=await latestPreference(pet.data.householdId,channel);
  const prefId=preference?.id??null;
  const decision=visit.status!=='booked'?'excluded_not_booked':preference?.data.preference==='declined'?'excluded_opt_out':
    preference?.data.preference==='allowed'?'reviewed_no_send':'excluded_no_preference';
  const [prior]=await tx.select({id:items.id}).from(items).where(and(scope(tenantId,'reminder_review'),
    sql`${items.data}->>'visitId'=${visit.id} and ${items.data}->>'templateId'=${template.id} and
      ${items.data}->>'visitVersion'=${String(visit.version)} and ${items.data}->>'preferenceId' is not distinct from ${prefId}::text`)).limit(1);
  if(prior)throw badState('This exact visit version, wording and preference were already reviewed.');
  const vars:Record<string,string>={pet:pet.title.replace(/[\x00-\x1f\x7f]+/g,' ').trim()||'your pet',
    date:String(visit.data.date),time:String(visit.data.startTime)};
  const preview=decision==='reviewed_no_send'?String(template.data.body).replace(/\{\{(pet|date|time)\}\}/g,(_,key:string)=>vars[key]):'';
  if(preview.length>(channel==='sms'?320:1500))throw badState('The rendered wording is too long. Approve a shorter template edition.');
  Object.assign(data,{channel,templateRevision:template.data.revision,visitVersion:visit.version,preferenceId:prefId,
    decision,preview,visitDate:vars.date,visitTime:vars.time});
}
