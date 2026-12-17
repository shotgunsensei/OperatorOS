import {and,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';

type Data=Record<string,string|number|boolean|null>;
type Item=typeof items.$inferSelect;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
export function hitsTrainingTarget(successes:number,trials:number,targetPercent:number,minimumTrials:number){
  return [successes,trials,targetPercent,minimumTrials].every(Number.isInteger) &&
    trials>=minimumTrials&&trials<=100&&minimumTrials>=1&&successes>=0&&successes<=trials&&
    targetPercent>=1&&targetPercent<=100&&successes*100>=targetPercent*trials;
}

export const petGoalAchievementKind='private_training_goal_achievement';

export async function enforcePetTrainingProgress({tx,tenantId,kind,next,current,actorId,badState,notFound}:{
  tx:Tx;tenantId:string;kind:string;next:{status:string;data:Data};current?:Item;actorId:string;
  badState(message:string):Error;notFound():Error;
}) {
  const scope=(record:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,'pet-service-manager'),
    isNull(items.deletedAt),eq(items.itemType,'industry_v1:'+record));
  if(kind==='homework_edition'&&!current){
    const [latest]=await tx.select({data:items.data}).from(items)
      .where(and(scope('homework_edition'),sql`${items.data}->>'topic'=${next.data.topic}`))
      .orderBy(sql`(${items.data}->>'revision')::int desc`).limit(1);
    if(next.data.revision!==Number(latest?.data.revision??0)+1)
      throw badState('A newer practice edition exists. Refresh before publishing.');
    return;
  }
  if(kind==='service_booking'&&typeof next.data.homeworkEditionId==='string'){
    if(next.status!=='completed'||!next.data.ownerSummary)throw badState('Approved practice can only be included in a completed owner report.');
    if(['homeworkLabelSnapshot','homeworkRevisionSnapshot','homeworkInstructionsSnapshot','homeworkVideoSnapshot'].some(key=>next.data[key]!==current?.data[key]))
      throw badState('Practice snapshots are assigned by the server.');
    const [material]=await tx.select({id:items.id,data:items.data}).from(items)
      .where(and(scope('homework_edition'),eq(items.id,next.data.homeworkEditionId))).limit(1);
    if(!material)throw notFound();
    const [latest]=await tx.select({id:items.id,status:items.status}).from(items)
      .where(and(scope('homework_edition'),sql`${items.data}->>'topic'=${material.data.topic}`))
      .orderBy(sql`(${items.data}->>'revision')::int desc`).limit(1);
    if(latest?.id!==material.id||latest.status!=='approved')throw badState('Choose the current approved practice edition.');
    Object.assign(next.data,{homeworkLabelSnapshot:material.data.label,homeworkRevisionSnapshot:material.data.revision,
      homeworkInstructionsSnapshot:material.data.instructions,homeworkVideoSnapshot:material.data.video});
  }
  if(kind==='training_goal'){
    const {achievementVisitId,achievementVisitVersion}=next.data;
    if(!current||next.status!=='achieved'){
      if(achievementVisitId!==undefined||achievementVisitVersion!==undefined)
        throw badState('Select achievement evidence only when marking an existing goal achieved.');
      return;
    }
    if(typeof achievementVisitId!=='string'||typeof achievementVisitVersion!=='number')
      throw badState('Select the exact completed visit measurement you reviewed.');
    const [measure]=await tx.select().from(items).where(and(scope('service_booking'),eq(items.id,achievementVisitId),
      eq(items.version,achievementVisitVersion),eq(items.status,'completed'),sql`${items.data}->>'trainingGoalId'=${current.id}`,
      sql`${items.data}->>'petId'=${current.data.petId}`)).limit(1);
    const observed=measure?.data,target=Number(current.data.targetPercent),minimum=Number(current.data.minimumTrials);
    if(!measure||!observed||observed.targetPercentSnapshot!==target||observed.minimumTrialsSnapshot!==minimum||
      typeof observed.observedSuccesses!=='number'||typeof observed.observedAttempts!=='number'||
      !hitsTrainingTarget(observed.observedSuccesses,observed.observedAttempts,target,minimum))
      throw badState('The selected completed visit changed or does not meet the goal’s exact rate and minimum attempts.');
    await tx.insert(items).values({tenantId,moduleSlug:'pet-service-manager',itemType:'industry_v1:'+petGoalAchievementKind,
      status:'recorded',title:'Private training goal achievement evidence',createdByUserId:actorId,data:{goalId:current.id,
        goalVersion:current.version+1,visitId:measure.id,visitVersion:measure.version,targetPercent:target,minimumTrials:minimum,
        successes:observed.observedSuccesses,attempts:observed.observedAttempts}});
    delete next.data.achievementVisitId;
    delete next.data.achievementVisitVersion;
    return;
  }
  if(kind!=='service_booking'||typeof next.data.trainingGoalId!=='string')return;
  if(next.status!=='completed')throw badState('Training progress belongs to a completed visit.');
  if(['goalLabelSnapshot','targetPercentSnapshot','minimumTrialsSnapshot'].some(key=>next.data[key]!==current?.data[key]))
    throw badState('Training goal snapshots are assigned by the server.');
  const [goal]=await tx.select({data:items.data,status:items.status}).from(items)
    .where(and(scope('training_goal'),eq(items.id,next.data.trainingGoalId))).limit(1);
  if(!goal||goal.data.petId!==next.data.petId)throw notFound();
  if(goal.status!=='working')throw badState('Choose an active training goal.');
  next.data.goalLabelSnapshot=String(goal.data.goalLabel);
  next.data.targetPercentSnapshot=Number(goal.data.targetPercent);
  next.data.minimumTrialsSnapshot=Number(goal.data.minimumTrials);
}
