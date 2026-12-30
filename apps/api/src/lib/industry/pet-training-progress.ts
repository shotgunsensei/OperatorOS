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
  if(kind==='service_booking'&&next.status==='completed'&&current?.status==='arrived'){
    // A worker's explicitly stopped activity cannot later be described as fully completed.
    // Preserve the private reason; owner reports are optional and independently composed.
    const stopped=await tx.select().from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,'pet-service-manager'),eq(items.itemType,'industry_v1:private_active_visit_milestone'),sql`${items.data}->>'visitId'=${current.id} and ${items.data}->>'milestone'='activity_ended_early'`)).limit(2).for('share');
    if(stopped.length){const r=stopped[0],d=r.data;
      if(stopped.length!==1||r.deletedAt||r.status!=='recorded'||r.version!==1||r.createdByUserId!==current.data.actualArrivalWorkerId||d.workerId!==current.data.actualArrivalWorkerId||d.qualificationId!==current.data.workerQualificationId||d.visitVersion!==current.version||d.arrivedAt!==current.data.actualArrivedAt||!['pet_needed_rest','environment_unsuitable','operational_limit','worker_safety'].includes(String(d.stopReason)))throw badState('Exact stopped activity evidence needs manager review.');
      if(next.data.careActivity==='completed'||next.data.careOutcome!==undefined&&next.data.careOutcome!=='ended_early'||next.data.trainingTrialSourceId!==undefined)throw badState('Activity ended early. Review the actual care checklist and choose ended early if providing an owner report; do not import a finished activity counter.');
    }
    const serviceTasks=await tx.select().from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,'pet-service-manager'),eq(items.itemType,'industry_v1:private_active_visit_milestone'),sql`${items.data}->>'visitId'=${current.id} and ${items.data}->>'milestone'='service_task_observed'`)).limit(5).for('share');
    const allowed=current.data.serviceType==='walking'?['water_supply','toilet_break']:current.data.serviceType==='in_home'?['meal','water_supply','care_area','toilet_break']:[];
    if(serviceTasks.length>allowed.length||new Set(serviceTasks.map(r=>r.data.serviceTaskName)).size!==serviceTasks.length||serviceTasks.some(r=>{const d=r.data;return r.deletedAt||r.status!=='recorded'||r.version!==1||r.createdByUserId!==current.data.actualArrivalWorkerId||d.workerId!==current.data.actualArrivalWorkerId||d.qualificationId!==current.data.workerQualificationId||d.visitVersion!==current.version||d.arrivedAt!==current.data.actualArrivedAt||!allowed.includes(String(d.serviceTaskName))||!['performed_as_instructed','not_required_by_instructions','unable_to_complete'].includes(String(d.serviceTaskOutcome));}))throw badState('Exact service task observations need review.');
    if(serviceTasks.some(r=>r.data.serviceTaskOutcome==='unable_to_complete')&&(typeof next.data.followUp!=='string'||!next.data.followUp.trim()||next.data.followUp===current.data.followUp))throw badState('A service task could not be completed. Add a fresh private staff follow-up note before completing the visit.');
  }
  if(kind!=='service_booking'||typeof next.data.trainingGoalId!=='string')return;
  if(next.status!=='completed')throw badState('Training progress belongs to a completed visit.');
  if(['goalLabelSnapshot','targetPercentSnapshot','minimumTrialsSnapshot'].some(key=>next.data[key]!==current?.data[key]))
    throw badState('Training goal snapshots are assigned by the server.');
  const [goal]=await tx.select({data:items.data,status:items.status,version:items.version}).from(items)
    .where(and(scope('training_goal'),eq(items.id,next.data.trainingGoalId))).limit(1);
  if(!goal||goal.data.petId!==next.data.petId)throw notFound();
  if(goal.status!=='working')throw badState('Choose an active training goal.');
  if(next.data.trainingTrialSourceId!==undefined||next.data.trainingTrialGoalVersion!==undefined){
    const refuse=()=>badState('The exact observed training counter or current goal changed. Review and confirm again.');
    if(!current||current.status!=='arrived'||current.data.serviceType!=='training'||current.data.actualArrivalWorkerId!==actorId||
      goal.version!==next.data.trainingTrialGoalVersion||typeof next.data.trainingTrialSourceId!=='string'||typeof current.data.workerQualificationId!=='string')throw refuse();
    const membership=await tx.execute<{id:string}>(sql`select m.id from tenant_users m join users u on u.id=m.user_id where m.tenant_id=${tenantId} and m.user_id=${actorId} and m.role in ('owner','admin','member') and u.status='active' and u.deleted_at is null and u.platform_role='user' for share of m,u`);
    const history=await tx.select().from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,'pet-service-manager'),eq(items.itemType,'industry_v1:private_active_visit_milestone'),sql`${items.data}->>'visitId'=${current.id}`)).limit(33).for('share');
    const clock=await tx.execute<{ms:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as ms`),now=clock.rows[0]?.ms;
    if(!Number.isFinite(now)||membership.rows.length!==1||!history.length||history.length>32)throw refuse();
    history.sort((a,b)=>Number(a.data.ordinal)-Number(b.data.ordinal));
    if(history.at(-1)?.id!==next.data.trainingTrialSourceId)throw refuse();
    let previous:string|null=null,lastTime=String(current.data.actualArrivedAt),state='not_started',attempts=0,successes=0;
    const commands=new Set<string>();
    for(const [index,row] of history.entries()){
      const d=row.data,m=d.milestone,when=d.recordedAt;
      if(row.deletedAt||row.version!==1||row.status!=='recorded'||row.createdByUserId!==actorId||d.visitVersion!==current.version||
        d.workerId!==actorId||d.qualificationId!==current.data.workerQualificationId||d.membershipId!==membership.rows[0].id||d.arrivedAt!==current.data.actualArrivedAt||
        d.ordinal!==index+1||d.previousId!==previous||typeof d.commandId!=='string'||commands.has(d.commandId)||typeof when!=='string'||!Number.isFinite(Date.parse(when))||when<lastTime||Date.parse(when)>now)throw refuse();
      const observed=m==='training_trial_met'||m==='training_trial_not_met';
      if(observed){if(Object.hasOwn(d,'goal')||state!=='in_progress'||d.goalId!==next.data.trainingGoalId||d.goalVersion!==goal.version||d.goalLabel!==goal.data.goalLabel)throw refuse();attempts++;if(m==='training_trial_met')successes++;}
      else{
        if(['goalId','goalVersion','goalLabel','goal'].some(key=>Object.hasOwn(d,key)))throw refuse();
        if(m==='activity_started'&&state==='not_started'||m==='activity_resumed'&&state==='paused')state='in_progress';
        else if(m==='activity_paused'&&state==='in_progress')state='paused';
        else if(m==='activity_finished'&&['in_progress','paused'].includes(state))state='finished';
        else if(m!=='water_offered'&&m!=='rest_break_provided')throw refuse();
      }
      previous=row.id;lastTime=when;commands.add(d.commandId);
    }
    if(state!=='finished'||!attempts||attempts!==next.data.observedAttempts||successes!==next.data.observedSuccesses)throw refuse();
  }
  next.data.goalLabelSnapshot=String(goal.data.goalLabel);
  next.data.targetPercentSnapshot=Number(goal.data.targetPercent);
  next.data.minimumTrialsSnapshot=Number(goal.data.minimumTrials);
}
