import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import type {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {isDefinitelyUpcomingPetClass} from './pet-class-calendar.js';

type Data=Record<string,string|number|boolean|null>;
type Item=typeof items.$inferSelect;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const slug='pet-service-manager';

// A cancelled seat is never treated as a no-show. Only an exact, immutable
// interrupted-class closeout can support a manager's distinct recovery review.
export async function verifyMakeupSource(tx:Tx,tenantId:string,seat:Item,session:Item,reason:unknown,badState:(text:string)=>Error){
  if(seat.data.classId!==session.id||session.status!=='completed')throw badState('Choose a completed original class.');
  if(reason!=='interrupted_service_recovery'){
    if(seat.status!=='no_show')throw badState('A makeup needs a recorded no-show from a completed class.');
    return;
  }
  if(seat.status!=='cancelled')throw badState('Interrupted-service recovery requires a cancelled seat from an interrupted closeout.');
  const receipts=await tx.select().from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),
    eq(items.itemType,'industry_v1:private_class_closeout_receipt'),isNull(items.deletedAt),
    sql`${items.data}->>'classId'=${session.id}`)).limit(2);
  const row=receipts[0];
  if(receipts.length!==1||row.status!=='recorded'||row.version!==1||row.data.interrupted!==true||
    typeof row.data.classVersion!=='number'||row.data.classVersion+1!==session.version||
    typeof row.data.choices!=='string')throw badState('The exact interrupted closeout is not verified.');
  const choices=z.array(z.object({seatId:z.string().uuid(),version:z.number().int().positive(),outcome:z.enum(['attended','no_show','cancelled'])}).strict()).min(1).max(20);
  let decoded:unknown;try{decoded=JSON.parse(row.data.choices);}catch{throw badState('The interrupted closeout evidence is invalid.');}
  const parsed=choices.safeParse(decoded);
  if(!parsed.success||new Set(parsed.data.map(x=>x.seatId)).size!==parsed.data.length||
    !parsed.data.some(x=>x.seatId===seat.id&&x.version+1===seat.version&&x.outcome==='cancelled'))
    throw badState('This exact cancellation was not recorded by the interrupted closeout.');
}

export async function enforcePetClassMakeup({tx,tenantId,next,current,actorId,badState,notFound,checkAdmission}:{
  tx:Tx;tenantId:string;next:{status:string;data:Data};current?:Item;actorId:string;
  badState(message:string):Error;notFound():Error;checkAdmission(next:{status:string;data:Data}):Promise<void>;
}){
  const data=next.data;
  if(['petId','sourceClassId','sourceDate','targetDate','classLabel','enrollmentId'].some(key=>data[key]!==current?.data[key]))
    throw badState('Makeup evidence and the replacement seat are assigned by the server.');
  if(current&&next.status==='voided')return;
  if(current&&Object.keys(current.data).some(key=>data[key]!==current.data[key]))
    throw badState('Void the existing review rather than editing its terms.');
  const scope=(kind:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt));
  const record=async(kind:string,id:unknown)=>{
    const [row]=await tx.select().from(items).where(and(scope(kind),eq(items.id,String(id)))).limit(1);
    if(!row)throw notFound();
    return row;
  };
  const sourceSeat=await record('class_enrollment',data.sourceEnrollmentId);
  const source=await record('group_class',sourceSeat.data.classId);
  const target=await record('group_class',data.targetClassId);
  await verifyMakeupSource(tx,tenantId,sourceSeat,source,data.reason,badState);
  if(target.status!=='open'||String(target.data.date)<=String(source.data.date))
    throw badState('Choose an open replacement class on a later date.');
  const sameCourse=source.data.seriesId||target.data.seriesId?
    Boolean(source.data.seriesId&&source.data.seriesId===target.data.seriesId):
    String(source.data.classLabel).trim().toLowerCase()===String(target.data.classLabel).trim().toLowerCase();
  if(!sameCourse)throw badState('Choose a later session of the same series or matching standalone class.');
  const [previous]=await tx.select({id:items.id}).from(items).where(and(scope('class_makeup'),
    sql`((${items.data}->>'sourceEnrollmentId'=${sourceSeat.id} and ${items.status} in ('draft','approved')
      and ${items.id}::text<> ${current?.id??''})
      or (${items.status}='approved' and ${items.data}->>'enrollmentId'=${sourceSeat.id}))`)).limit(1);
  if(previous)throw badState('This missed seat already has a makeup review or was a makeup itself.');
  const petId=String(sourceSeat.data.petId);
  const evidence={petId,sourceClassId:source.id,sourceDate:String(source.data.date),
    targetDate:String(target.data.date),classLabel:String(target.data.classLabel)};
  if(!current){Object.assign(data,evidence);return;}
  if(next.status!=='approved'||current.status!=='draft')return;
  if(Object.entries(evidence).some(([field,value])=>data[field]!==value))
    throw badState('The current class evidence no longer matches the reviewed makeup.');
  const clock=await tx.execute<{now:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as now`);
  const now=clock.rows[0]?.now;
  if(typeof now!=='number'||!isDefinitelyUpcomingPetClass(target.data,now))
    throw badState('Issue a makeup only for a verified upcoming class. No seat was reserved.');
  const seat={status:'reserved',data:{classId:target.id,petId}};
  // Use normal admission with current clearance, prerequisites, class and
  // private-visit conflicts, FIFO standby priority, and full capacity checks.
  await checkAdmission(seat);
  const [replacement]=await tx.insert(items).values({tenantId,moduleSlug:slug,itemType:'industry_v1:class_enrollment',
    status:'reserved',title:'Makeup class reservation',createdByUserId:actorId,data:seat.data}).returning({id:items.id});
  data.enrollmentId=replacement.id;
  await tx.insert(activityFeed).values({tenantId,userId:actorId,action:slug+'_industry_created',
    entityType:'industry_v1:class_enrollment',entityId:replacement.id,metadata:{moduleSlug:slug,status:'reserved',source:'class_makeup',makeupId:current.id}});
}
