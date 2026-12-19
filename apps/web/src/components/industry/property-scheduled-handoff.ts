import type {IndustryRecord} from '@/lib/auth';

const categories={plumbing:'Plumbing',electrical:'Electrical',exterior:'Exterior',grounds:'Grounds',common_area:'Common area',other:'Other'} as const;
const priorities={urgent:'Urgent',standard:'Standard',planned:'Planned'} as const;
const limit=50;
export const staleHandoff='This scheduled day changed or is no longer available. Refresh records and review the day again.';
const dateText=(value:unknown):value is string=>{
  if(typeof value!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(value))return false;
  const date=new Date(value+'T00:00:00Z');
  return Number.isFinite(+date)&&date.toISOString().slice(0,10)===value;
};
const clean=(value:unknown)=>typeof value==='string'?value.replace(/\s+/gu,' ').replaceAll('|','/').trim():'';
const version=(value:number)=>Number.isSafeInteger(value)&&value>0;
export type ScheduledHandoffPlan={date:string;pin:string;lines:string[];priorities:Record<keyof typeof priorities,number>};
export function buildPropertyScheduledHandoff(records:IndustryRecord[],tenantId:string,date:string):ScheduledHandoffPlan{
  if(!dateText(date))throw new Error('Choose one valid work date.');
  const ids=new Set<string>();
  const units=new Map<string,IndustryRecord>();
  for(const row of records){
    if(!row||row.tenantId!==tenantId||typeof row.id!=='string'||!row.id||ids.has(row.id))throw new Error(staleHandoff);
    ids.add(row.id);
    if(row.kind==='unit'&&row.status==='active')units.set(row.id,row);
  }
  const visits=records.filter(row=>row.kind==='maintenance'&&row.status==='scheduled'&&row.data?.scheduledDate===date)
    .sort((a,b)=>a.id.localeCompare(b.id));
  if(visits.length>limit)throw new Error('The scheduled day exceeds the '+limit+' visit handoff limit. Use the live agenda instead.');
  const entries=visits.map(row=>{
    const unit=units.get(String(row.data.unitId));
    const property=clean(unit?.data?.propertyName),unitCode=clean(unit?.data?.unitCode);
    const category=String(row.data.category) as keyof typeof categories,priority=String(row.data.priority) as keyof typeof priorities;
    if(!unit||!property||!unitCode||!version(unit.version)||!version(row.version)||!Object.hasOwn(categories,category)||
      !Object.hasOwn(priorities,priority)||!dateText(row.data.dueDate))throw new Error('A scheduled visit or managed unit could not be verified. No partial handoff was prepared.');
    const label=property+' / '+unitCode+' | '+categories[category]+' | '+priorities[priority]+' | Due '+row.data.dueDate;
    return {proof:[row.id,row.version,unit.id,unit.version,label],id:row.id,label,priority,due:row.data.dueDate};
  });
  const rank={urgent:0,standard:1,planned:2};
  const counts={urgent:0,standard:0,planned:0};
  const ordered=[...entries].sort((a,b)=>rank[a.priority]-rank[b.priority]||a.due.localeCompare(b.due)||
    a.label.localeCompare(b.label,'en-US')||a.id.localeCompare(b.id));
  for(const row of ordered)counts[row.priority]++;
  return {date,pin:JSON.stringify(entries.map(row=>row.proof)),lines:ordered.map(row=>row.label),priorities:counts};
}

export function formatPropertyScheduledHandoff(plan:ScheduledHandoffPlan){
  const {urgent,standard,planned}=plan.priorities;
  return ['Internal maintenance handoff','Scheduled work date: '+plan.date,'Scheduled visits: '+plan.lines.length,
    'Urgent: '+urgent+' | Standard: '+standard+' | Planned: '+planned,
    'Planning only. This does not change visits or approve completed work.','',...plan.lines,''].join('\n');
}
