import {and,eq,isNull,sql} from 'drizzle-orm';
import type { db } from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';

type Data=Record<string,string|number|boolean|null>;
type Item=typeof items.$inferSelect;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Seat={data:Record<string,unknown>;status:string};
const slug='pet-service-manager';
const type='industry_v1:class_waitlist';
const room=(tenantId:string,classId:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,type),
  isNull(items.deletedAt),sql`${items.data}->>'classId'=${classId}`);
export const isLivePetClassOffer=(status:string,expires:unknown,now:number)=>
  status==='offered'&&typeof expires==='string'&&Date.parse(expires)>now;

async function readClassQueue(tx:Tx,tenantId:string,classId:string){
  const rows=await tx.select({id:items.id,data:items.data,status:items.status}).from(items).where(room(tenantId,classId));
  // Use database time after acquiring the shared advisory lock.
  const clock=await tx.execute<{now:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as now`);
  const now=clock.rows[0]?.now;
  if(!Number.isFinite(now))throw new Error('Class waitlist time unavailable');
  const active=rows.filter(row=>row.status==='queued'||isLivePetClassOffer(row.status,row.data.offerExpiresAt,now));
  return {rows,active,now};
}

export async function closeClassQueue(tx:Tx,tenantId:string,classId:string){
  await tx.update(items).set({status:'withdrawn',updatedAt:new Date(),version:sql`${items.version}+1`})
    .where(and(room(tenantId,classId),sql`${items.status} in ('queued','offered')`));
}

export async function forbidDirectReservationWhenQueued(tx:Tx,tenantId:string,classId:string,badState:(message:string)=>Error){
  if((await readClassQueue(tx,tenantId,classId)).active.length)
    throw badState('Use the class waitlist before reserving another seat.');
}

// Runs under the same tenant/module lock and transaction as direct enrollment.
// The acceptance write, capacity claim and audit commit together.
export async function enforcePetClassWaitlist({tx,tenantId,classId,actorId,next,current,capacity,seats,verifyMember,eligible,badState}:{
  tx:Tx;tenantId:string;classId:string;actorId:string;next:{status:string;data:Data};current?:Item;
  capacity:number;seats:Seat[];verifyMember():Promise<void>;eligible():Promise<boolean>;badState(message:string):Error;
}){
  const {rows,active,now}=await readClassQueue(tx,tenantId,classId);
  const {petId}=next.data;
  if(['queuePosition','offerExpiresAt','enrollmentId'].some(key=>next.data[key]!==current?.data[key]))
    throw badState('Waitlist position, expiry and reservation are assigned by the server.');
  if(current&&current.data.petId!==petId)throw badState('A waitlist entry cannot be transferred.');
  if(!current){
    await verifyMember();
    if(active.some(row=>row.data.petId===petId)||seats.some(row=>row.data.petId===petId&&row.status!=='cancelled'))
      throw badState('This pet already has a reservation or active waitlist entry.');
    if(active.length>=50||rows.length>=200)throw badState('This class waitlist has reached its limit.');
    next.data.queuePosition=Math.max(0,...rows.map(row=>Number(row.data.queuePosition)||0))+1;
    return;
  }
  if(next.status==='withdrawn')return;
  if(next.status==='deferred'){
    const first=active.filter(row=>row.status==='queued').sort((a,b)=>Number(a.data.queuePosition)-Number(b.data.queuePosition))[0];
    if(current.status==='queued'&&first?.id!==current.id)
      throw badState('Only the first queued pet can be deferred.');
    if(current.status==='offered'&&!isLivePetClassOffer(current.status,current.data.offerExpiresAt,now))
      throw badState('This offer already expired.');
    if(await eligible())throw badState('This pet is cleared for this class date and cannot be deferred for clearance.');
    // Preserve the original position/offer without carrying review details into the shared roster.
    return;
  }
  const live=isLivePetClassOffer(current.status,current.data.offerExpiresAt,now);
  if(next.status==='expired'){
    if(live)throw badState('The offer has not expired.');
    return;
  }
  const used=seats.filter(seat=>seat.status!=='cancelled').length;
  if(used>=capacity)throw badState('This class is full.');
  if(next.status==='offered'){
    const first=active.filter(row=>row.status==='queued').sort((a,b)=>Number(a.data.queuePosition)-Number(b.data.queuePosition))[0];
    if(first?.id!==current.id)throw badState('Offer the seat to the first pet on the waitlist.');
    if(active.some(row=>row.status==='offered'))throw badState('One seat offer is already open for this class.');
    await verifyMember();
    next.data.offerExpiresAt=new Date(Math.floor(now)+15*60*1000).toISOString();
    return;
  }
  if(next.status==='accepted'){
    if(!live)throw badState('This seat offer expired. Add a new waitlist entry if needed.');
    await verifyMember();
    if(seats.some(row=>row.data.petId===petId&&row.status!=='cancelled'))throw badState('This pet already has a reservation.');
    const [enrollment]=await tx.insert(items).values({tenantId,moduleSlug:slug,itemType:'industry_v1:class_enrollment',
      status:'reserved',createdByUserId:actorId,title:'Class reservation',data:{classId,petId}}).returning({id:items.id});
    next.data.enrollmentId=enrollment.id;
    await tx.insert(activityFeed).values({tenantId,userId:actorId,action:slug+'_industry_created',
      entityType:'industry_v1:class_enrollment',entityId:enrollment.id,metadata:{moduleSlug:slug,status:'reserved',source:'waitlist'}});
  }
}
