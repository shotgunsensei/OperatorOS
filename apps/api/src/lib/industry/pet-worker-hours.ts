import {and,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {petClassStaffingKind,petClassStaffingReleaseKind} from './pet-class-staffing.js';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;type Data=Record<string,string|number|boolean|null>;
const slug='pet-service-manager',kind='worker_availability';
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+k),isNull(items.deletedAt));
const day=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const minute=(v:unknown)=>typeof v==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(v)?Number(v.slice(0,2))*60+Number(v.slice(3)):NaN;
function valid(d:Record<string,unknown>){return day(d.from)&&day(d.through)&&d.from<=d.through&&Date.parse(d.through)-Date.parse(d.from)<=89*86400000&&typeof d.weekdayMask==='number'&&Number.isInteger(d.weekdayMask)&&d.weekdayMask>0&&d.weekdayMask<=127&&Number.isFinite(minute(d.opens))&&Number.isFinite(minute(d.closes))&&minute(d.opens)<minute(d.closes);}
function fits(d:Record<string,unknown>,v:Record<string,unknown>){
 if(!day(v.date)||typeof v.duration!=='number'||!Number.isInteger(v.duration)||v.duration<5||v.duration>480)return false;
 const start=minute(v.startTime),end=start+v.duration,weekday=new Date(v.date+'T00:00:00Z').getUTCDay();
 return Number.isFinite(start)&&!!(Number(d.weekdayMask)&(1<<weekday))&&start>=minute(d.opens)&&end<=minute(d.closes);
}
async function active(tx:Tx,t:string,workerId:string){return tx.select().from(items).where(and(scope(t,kind),eq(items.status,'active'),sql`${items.data}->>'workerId'=${workerId}`)).limit(51);}
export async function petWorkerHoursEvidence(tx:Tx,t:string,workerId:string,slot:Record<string,unknown>){
 const rows=await active(tx,t,workerId);if(rows.length>50||rows.some(r=>!valid(r.data)||r.version!==1))return {state:'unknown' as const};
 if(!day(slot.date))return {state:'unknown' as const};const now=slot.date,matching=rows.filter(r=>String(r.data.from)<=now&&String(r.data.through)>=now);
 if(matching.length>1)return {state:'unknown' as const};if(!matching.length)return {state:'unrestricted' as const};
 const r=matching[0],source=[r.id,r.version,r.data.from,r.data.through,r.data.weekdayMask,r.data.opens,r.data.closes];return fits(r.data,slot)?{state:'within' as const,source}:{state:'outside' as const,source};
}
export async function enforcePetWorkerHours({tx,tenantId:t,next,current,badState,notFound}:{tx:Tx;tenantId:string;next:{status:string;data:Data};current?:Row;badState:(m:string)=>Error;notFound:()=>Error}){
 if(current)return; // Generic contract permits only exact immutable release.
 const d=next.data;if(!valid(d))throw badState('Choose a valid dated working-hours pattern.');
 const [q]=await tx.select().from(items).where(and(scope(t,'worker_qualification'),eq(items.id,String(d.qualificationId)))).limit(1);if(!q)throw notFound();
 if(q.status!=='qualified'||q.version!==d.qualificationVersion||q.data.workerId!==d.workerId||!day(q.data.effectiveFrom)||!day(q.data.validThrough)||String(d.from)<q.data.effectiveFrom||String(d.through)>q.data.validThrough)throw badState('Choose the exact current qualification covering the full schedule period.');
 const clock=await tx.execute<{today:string}>(sql`select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD') as today`);if(!day(clock.rows[0]?.today)||String(d.from)<=clock.rows[0].today)throw badState('Choose future service dates beyond the current UTC day.');
 const existing=await active(tx,t,String(d.workerId));if(existing.length>=50||existing.some(r=>!valid(r.data)||r.version!==1||String(r.data.from)<=String(d.through)&&String(r.data.through)>=String(d.from)))throw badState('Release the overlapping current working-hours pattern before creating a new one.');
 const from=String(d.from),through=String(d.through),worker=String(d.workerId),evidenceLimit=500;
 const bookings=await tx.execute<{data:Record<string,unknown>}>(sql`select b.data from module_workflow_items b join module_workflow_items q on q.tenant_id=b.tenant_id and q.module_slug=b.module_slug and q.id::text=b.data->>'workerQualificationId' and q.item_type='industry_v1:worker_qualification' and q.deleted_at is null where b.tenant_id=${t} and b.module_slug=${slug} and b.item_type='industry_v1:service_booking' and b.deleted_at is null and b.status in ('booked','arrived') and q.data->>'workerId'=${worker} and (b.data->>'date' is null or b.data->>'date' between ${from} and ${through}) limit ${evidenceLimit+1}`);
 const classes=await tx.execute<{data:Record<string,unknown>}>(sql`select c.data from module_workflow_items c where c.tenant_id=${t} and c.module_slug=${slug} and c.item_type='industry_v1:group_class' and c.deleted_at is null and c.status='open' and (c.data->>'date' is null or c.data->>'date' between ${from} and ${through}) and exists(select 1 from module_workflow_items claim where claim.tenant_id=c.tenant_id and claim.module_slug=c.module_slug and claim.item_type=${petClassStaffingKind} and claim.deleted_at is null and claim.status='confirmed' and claim.data->>'classId'=c.id::text and claim.data->>'workerId'=${worker} and not exists(select 1 from module_workflow_items rel where rel.tenant_id=claim.tenant_id and rel.module_slug=claim.module_slug and rel.item_type=${petClassStaffingReleaseKind} and rel.deleted_at is null and rel.status='released' and rel.data->>'staffingId'=claim.id::text)) limit ${evidenceLimit+1}`);
 if(bookings.rows.length>evidenceLimit||classes.rows.length>evidenceLimit||[...bookings.rows,...classes.rows].some(r=>!fits(d,r.data)))throw badState('Move or resolve existing assigned visits and staffed classes outside these hours before activating the pattern. No assignment was changed.');
}
