import {and,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';

type Interval={start:number;end:number};
type Data=Record<string,string|number|boolean|null>;
type Item=typeof items.$inferSelect;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];

export function petRoomInterval(start:string,duration:number,turnaroundMinutes:number):Interval|null {
  if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(start)||!Number.isInteger(duration)||duration<5||duration>480||
    !Number.isInteger(turnaroundMinutes)||turnaroundMinutes<0||turnaroundMinutes>60)return null;
  const [h,m]=start.split(':').map(Number);
  const from=h*60+m;
  const through=from+duration+turnaroundMinutes;
  return through<=1440?{start:from,end:through}:null;
}

export function canFitPetRoomVisit(candidate:Interval,booked:readonly Interval[],capacity:number):boolean {
  const deltas=booked.flatMap((other):[number,number][]=>{
    const start=Math.max(candidate.start,other.start),end=Math.min(candidate.end,other.end);
    return start<end?[[start,1],[end,-1]]:[];
  }).sort((a,b)=>a[0]-b[0]||a[1]-b[1]); // End first; [start,end) boundaries never overlap.
  let load=1;
  for(const [,delta] of deltas)if((load+=delta)>capacity)return false;
  return Number.isInteger(capacity)&&capacity>=1;
}

const civilDate=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const minute=(v:unknown)=>typeof v==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(v)?Number(v.slice(0,2))*60+Number(v.slice(3)):null;
type ClosureWindow={from:string;through:string;interval:Interval|null};
function closureWindow(data:Data):ClosureWindow|null{
 const {fromDate,throughDate,fromTime,throughTime}=data;
 if(!civilDate(fromDate)||!civilDate(throughDate)||fromDate>throughDate||Date.parse(throughDate)-Date.parse(fromDate)>30*86400000)return null;
 const partial=Object.hasOwn(data,'fromTime')||Object.hasOwn(data,'throughTime');
 if(!partial)return {from:fromDate,through:throughDate,interval:null};
 const start=minute(fromTime),end=minute(throughTime);
 return fromDate===throughDate&&start!==null&&end!==null&&start<end?{from:fromDate,through:throughDate,interval:{start,end}}:null;
}
const intersects=(a:Interval,b:Interval)=>a.start<b.end&&b.start<a.end;
function overlappingClosures(a:ClosureWindow,b:ClosureWindow){return a.from<=b.through&&b.from<=a.through&&(!a.interval||!b.interval||intersects(a.interval,b.interval));}
function affectsVisit(w:ClosureWindow,day:string,candidate:Interval|null){return day>=w.from&&day<=w.through&&(!w.interval||!candidate||intersects(w.interval,candidate));}
export async function enforcePetRoomCapacity({tx,tenantId,kind,next,current,badState,notFound}:{
  tx:Tx;tenantId:string;kind:string;next:{status:string;data:Data};current?:Item;badState(message:string):Error;notFound():Error;
}) {
  const scope=(record:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,'pet-service-manager'),
    isNull(items.deletedAt),eq(items.itemType,'industry_v1:'+record));
  const bookings=(roomId:string)=>and(scope('service_booking'),sql`${items.data}->>'roomId'=${roomId}`);
  const date=civilDate;
  const closureLimit=256;
  const closures=async(roomId:string)=>{
    const rows=await tx.select().from(items).where(and(scope('pet_room_closure'),eq(items.status,'closed_for_booking'),sql`${items.data}->>'roomId'=${roomId}`)).limit(closureLimit+1);
    if(rows.length>closureLimit||rows.some(r=>!closureWindow(r.data)||r.version!==1))throw badState('Managed room closure evidence needs review.');
    return rows;
  };
  if(kind==='pet_room_closure'){
    const roomId=String(next.data.roomId);
    const [room]=await tx.select().from(items).where(and(scope('pet_room'),eq(items.id,roomId))).limit(1);
    if(!room)throw notFound();
    if(room.status!=='available'||room.version!==next.data.roomVersion)throw badState('Select the exact current available room.');
    if(current)return; // Contract verifies immutable dates and exact release transition.
    const proposed=closureWindow(next.data);if(!proposed)throw badState('Choose a verified full-date or single local room closure window.');
    const from=proposed.from;
    const clock=await tx.execute<{today:string}>(sql`select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD') as today`);
    if(!date(clock.rows[0]?.today)||from<=clock.rows[0].today)throw badState('Choose future room dates beyond the current UTC date.');
    const active=await closures(roomId);
    if(active.some(r=>overlappingClosures(closureWindow(r.data)!,proposed)))throw badState('Release the existing overlapping room closure before changing its dates.');
    if(active.length>=closureLimit)throw badState('Release existing room closures before adding another.');
    const openLimit=500;
    const open=await tx.select({id:items.id,data:items.data}).from(items).where(and(bookings(roomId),sql`${items.status} in ('booked','arrived')`)).limit(openLimit+1);
    if(open.length>openLimit||open.some(r=>!date(r.data.date)||affectsVisit(proposed,r.data.date,petRoomInterval(String(r.data.startTime),Number(r.data.duration),Number(room.data.turnaroundMinutes)))))throw badState('Move or finish open visits on the affected room dates before closing them.');
    return;
  }
  // The enclosing tenant/module transaction locks the room command and all visits together.
  if(kind==='pet_room') {
    if(!current) {
      const [duplicate]=await tx.select({id:items.id}).from(items).where(and(scope('pet_room'),
        sql`lower(${items.data}->>'roomLabel')=lower(${next.data.roomLabel})`)).limit(1);
      if(duplicate)throw badState('Use the existing room or choose a distinct room name.');
      const [unlinked]=await tx.select({id:items.id}).from(items).where(and(scope('service_booking'),
        sql`${items.status} in ('booked','arrived')`,sql`${items.data}->>'roomId' is null`,
        sql`lower(btrim(${items.data}->>'location'))=lower(${next.data.roomLabel})`)).limit(1);
      if(unlinked)throw badState('Resolve open visits using this location name before turning it into a room.');
    } else if(next.status==='retired') {
      if((await closures(current.id)).length)throw badState('Release active room closures before retiring this room.');
      const [open]=await tx.select({id:items.id}).from(items).where(and(bookings(current.id),
        sql`${items.status} in ('booked','arrived')`)).limit(1);
      if(open)throw badState('Move or finish open visits before retiring this room.');
    }
    return;
  }
  if(kind!=='service_booking'||!['booked','arrived'].includes(next.status))return;
  const roomId=next.data.roomId;
  if(typeof roomId!=='string') {
    const [known]=await tx.select({id:items.id}).from(items).where(and(scope('pet_room'),
      sql`lower(${items.data}->>'roomLabel')=lower(btrim(${next.data.location}))`)).limit(1);
    if(known)throw badState('Select this workspace room instead of entering its name as an external location.');
    return;
  }
  const [room]=await tx.select({data:items.data,status:items.status}).from(items)
    .where(and(scope('pet_room'),eq(items.id,roomId))).limit(1);
  if(!room)throw notFound();
  if(room.status!=='available')throw badState('This room is retired. Choose an available room.');
  const day=next.data.date;
  if(!date(day))throw badState('The managed room service date cannot be verified.');
  if(next.data.location!==room.data.roomLabel)throw badState('Use the selected room name as the visit location.');
  const turnaroundMinutes=Number(room.data.turnaroundMinutes);
  const candidate=petRoomInterval(String(next.data.startTime),Number(next.data.duration),turnaroundMinutes);
  if(!candidate)throw badState('The visit and room turnaround must fit on the same calendar day.');
  if((await closures(roomId)).some(r=>affectsVisit(closureWindow(r.data)!,day,candidate)))throw badState('This managed room is closed for booking during the selected visit or its turnaround.');
  const existing=await tx.select({id:items.id,data:items.data}).from(items).where(and(bookings(roomId),
    sql`${items.data}->>'date'=${next.data.date}`,sql`${items.status} in ('booked','arrived','completed')`));
  const intervals:Interval[]=[];
  for(const visit of existing) {
    if(visit.id===current?.id)continue;
    const time=petRoomInterval(String(visit.data.startTime),Number(visit.data.duration),turnaroundMinutes);
    if(!time)throw badState('A saved room interval needs manager review.');
    intervals.push(time);
  }
  if(!canFitPetRoomVisit(candidate,intervals,Number(room.data.capacity)))throw badState('This room is at capacity during the visit or its turnaround.');
}
