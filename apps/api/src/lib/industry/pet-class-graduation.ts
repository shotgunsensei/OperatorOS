import {and,asc,eq,inArray,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {hitsTrainingTarget,petGoalAchievementKind} from './pet-training-progress.js';

type Data=Record<string,string|number|boolean|null>;
type Item=typeof items.$inferSelect;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Planned={date:string;startsAtUtc:string};
const slug='pet-service-manager';

export async function enforcePetClassGraduation({tx,tenantId,next,current,actorId,badState,notFound}:{
  tx:Tx;tenantId:string;next:{status:string;data:Data};current?:Item;actorId:string;
  badState(message:string):Error;notFound():Error;
}){
  const data=next.data;
  const systemFields=['seriesLabel','petLabel','attendance','attendedCount','requiredCount','goalLabel','goalStatus','goalVisitId',
    'observedAttempts','observedSuccesses','targetPercent','minimumTrials','metRequirements','approvedAt','approvedBy'];
  if(systemFields.some(field=>data[field]!==current?.data[field]))
    throw badState('Attendance, goal evidence and approval are recorded by the server.');
  if(current&&Object.keys(current.data).some(field=>data[field]!==current.data[field]))
    throw badState('Void the existing review rather than editing its evidence.');
  if(current&&next.status==='voided')return;
  const scope=(kind:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),
    eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt));
  const one=async(kind:string,id:unknown)=>{
    const [item]=await tx.select().from(items).where(and(scope(kind),eq(items.id,String(id)))).limit(1);
    if(!item)throw notFound();
    return item;
  };
  const series=await one('class_series',data.seriesId);
  if(series.status!=='published')throw badState('Review a published class series.');
  const pet=await one('pet_profile',data.petId);
  const goal=await one('training_goal',data.goalId);
  if(goal.data.petId!==pet.id)throw badState('Choose a measurable training goal for this pet.');
  const [existing]=await tx.select({id:items.id}).from(items).where(and(scope('class_graduation'),
    sql`${items.data}->>'seriesId'=${series.id} and ${items.data}->>'petId'=${pet.id}
      and ${items.status} in ('draft','approved') and ${items.id}::text<>${current?.id??''}`)).limit(1);
  if(existing)throw badState('This pet already has a graduation draft or approval for this series.');

  let plan:Planned[];
  try{
    const parsed:unknown=JSON.parse(String(series.data.preview));
    if(!Array.isArray(parsed)||parsed.length<2||parsed.length>12||parsed.length!==series.data.sessions||
      !parsed.every(row=>typeof row?.date==='string'&&typeof row?.startsAtUtc==='string')||
      new Set(parsed.map(row=>row.date)).size!==parsed.length)throw new Error();
    plan=parsed;
  }catch{throw badState('This series is missing its original published schedule evidence.');}
  const roster=await tx.select({id:items.id,data:items.data,status:items.status}).from(items).where(and(scope('group_class'),
    sql`${items.data}->>'seriesId'=${series.id}`,sql`exists(select 1 from ${activityFeed}
      where ${activityFeed.tenantId}=${tenantId} and ${activityFeed.entityId}=${items.id}
      and ${activityFeed.entityType}='industry_v1:group_class' and ${activityFeed.action}='pet-service-manager_industry_created'
      and ${activityFeed.metadata}->>'source'='series')`));
  const seats=roster.length?await tx.select({id:items.id,data:items.data,status:items.status}).from(items)
    .where(and(scope('class_enrollment'),sql`${items.data}->>'petId'=${pet.id}`,
      inArray(sql<string>`${items.data}->>'classId'`,roster.map(item=>item.id)))):[];
  const attendance=plan.map(slot=>{
    const issued=roster.filter(row=>row.data.date===slot.date&&row.data.startsAtUtc===slot.startsAtUtc);
    if(issued.length!==1)return {date:slot.date,state:'missing_roster'};
    const session=issued[0];
    if(session.status!=='completed')return {date:slot.date,classId:session.id,state:session.status==='cancelled'?'cancelled':'open'};
    const seen=seats.filter(seat=>seat.data.classId===session.id&&seat.status==='attended');
    if(seen.length!==1)return {date:slot.date,classId:session.id,state:'no_attendance'};
    return {date:slot.date,classId:session.id,seatId:seen[0].id,state:'attended'};
  });
  const attendedCount=attendance.filter(slot=>slot.state==='attended').length;
  const targetPercent=Number(goal.data.targetPercent),minimumTrials=Number(goal.data.minimumTrials);
  const witnesses=goal.status==='achieved'?await tx.select().from(items).where(and(eq(items.tenantId,tenantId),
    eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+petGoalAchievementKind),
    sql`${items.data}->>'goalId'=${goal.id}`)).limit(2):[];
  const witness=witnesses[0];
  const witnessValid=witnesses.length===1&&!!witness&&!witness.deletedAt&&witness.status==='recorded'&&witness.version===1&&
    witness.data.goalVersion===goal.version&&typeof witness.data.visitId==='string'&&
    witness.data.targetPercent===targetPercent&&witness.data.minimumTrials===minimumTrials;
  // Old achieved records have no approval witness. Preserve their historical behavior,
  // but never substitute another visit when a new approval witness is present.
  const measured=goal.status!=='achieved'||(witness&&!witnessValid)?[]:
    await tx.select({id:items.id,version:items.version,data:items.data}).from(items)
    .where(and(scope('service_booking'),eq(items.status,'completed'),
      sql`${items.data}->>'trainingGoalId'=${goal.id} and ${items.data}->>'petId'=${pet.id}`,
      current&&data.goalVisitId?eq(items.id,String(data.goalVisitId)):undefined,
      witness?eq(items.id,String(witness.data.visitId)):undefined)).orderBy(asc(items.id));
  const proof=measured.find(({data,version})=>(!witness||(version===witness.data.visitVersion&&
    data.observedSuccesses===witness.data.successes&&data.observedAttempts===witness.data.attempts))&&
    data.targetPercentSnapshot===targetPercent&&data.minimumTrialsSnapshot===minimumTrials&&
    hitsTrainingTarget(Number(data.observedSuccesses),Number(data.observedAttempts),targetPercent,minimumTrials));
  const snapshot={seriesLabel:series.data.classLabel,petLabel:pet.title,attendance:JSON.stringify(attendance),attendedCount,
    requiredCount:plan.length,goalLabel:goal.data.goalLabel,goalStatus:goal.status,goalVisitId:proof?.id??null,
    observedAttempts:proof?.data.observedAttempts??null,observedSuccesses:proof?.data.observedSuccesses??null,targetPercent,minimumTrials,
    metRequirements:attendedCount===plan.length&&roster.length===plan.length&&Boolean(proof)};
  if(!current){Object.assign(data,snapshot);return;}
  if(next.status!=='approved'||current.status!=='draft')return;
  if(!current.data.metRequirements||!snapshot.metRequirements||
    Object.entries(snapshot).some(([field,value])=>current.data[field]!==value))
    throw badState('Graduation needs all exact completed attendance and a separately approved measurable goal. Refresh with a new review after evidence changes.');
  data.approvedBy=actorId;
  data.approvedAt=new Date().toISOString();
}
