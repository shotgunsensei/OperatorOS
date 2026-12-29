import {sql} from 'drizzle-orm';
import type {db} from '../../db.js';

type Data=Record<string,string|number|boolean|null>;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const immutable=['actualArrivedAt','actualCompletedAt','actualArrivalWorkerId','actualCompletionWorkerId'] as const;

export async function guardPetVisitTime({tx,next,current,actorId,assignedWorkerId,badState}:{
  tx:Tx;next:{status:string;data:Data};current?:{status:string;data:Record<string,unknown>};
  actorId:string;assignedWorkerId?:unknown;badState(message:string):Error;
}){
  if(immutable.some(key=>next.data[key]!==current?.data[key]))
    throw badState('Actual visit times and their recording accounts come from the server.');
  if(!assignedWorkerId||actorId!==assignedWorkerId)return;
  const arrive=current?.status==='booked'&&next.status==='arrived';
  const finish=current?.status==='arrived'&&next.status==='completed';
  if(!arrive&&!finish)return;
  const clock=await tx.execute<{ms:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as ms`);
  const ms=clock.rows[0]?.ms;
  if(!Number.isFinite(ms))throw badState('The visit clock could not be verified. Retry without changing the schedule.');
  const now=new Date(ms).toISOString();
  if(arrive){
    next.data.actualArrivedAt=now;
    next.data.actualArrivalWorkerId=actorId;
  }else{
    next.data.actualCompletedAt=now;
    if(next.data.returnRecordedBy===actorId&&next.data.returnPet)next.data.returnRecordedAt=now;
    next.data.actualCompletionWorkerId=actorId;
  }
}
