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

export async function enforcePetTrainingProgress({tx,tenantId,kind,next,current,badState,notFound}:{
  tx:Tx;tenantId:string;kind:string;next:{status:string;data:Data};current?:Item;
  badState(message:string):Error;notFound():Error;
}) {
  const scope=(record:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,'pet-service-manager'),
    isNull(items.deletedAt),eq(items.itemType,'industry_v1:'+record));
  if(kind==='training_goal'&&current&&next.status==='achieved'){
    const measures=await tx.select({data:items.data}).from(items).where(and(scope('service_booking'),
      eq(items.status,'completed'),sql`${items.data}->>'trainingGoalId'=${current.id}`,
      sql`${items.data}->>'petId'=${current.data.petId}`));
    if(!measures.some(({data})=>hitsTrainingTarget(Number(data.observedSuccesses),Number(data.observedAttempts),
      Number(current.data.targetPercent),Number(current.data.minimumTrials))))
      throw badState('A completed visit must meet both the goal’s rate and minimum attempts.');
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
