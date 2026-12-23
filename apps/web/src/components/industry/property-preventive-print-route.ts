type Plan={id:string;unitId:string|null;assetLabel:string;checkScope:string;intervalDays:number;nextDue:string;timing?:string};
type Queue={units:Array<{id:string;name:string}>;plans:Plan[]};
type RouteRow={id:string;unitId:string;unit:string;asset:string;scope:string;days:number;due:string;timing:'due'|'overdue'};
const date=(s:string)=>/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
export function preventiveRoute(queue:Queue|null,selectedUnit:string,search:string):RouteRow[]|null{
 if(!queue||!Array.isArray(queue.units)||!Array.isArray(queue.plans))return null;
 const units=new Map<string,string>();
 for(const unit of queue.units){
  if(!unit||typeof unit.id!=='string'||!unit.id||typeof unit.name!=='string'||units.has(unit.id))return null;
  units.set(unit.id,unit.name);
 }
 if(selectedUnit&&!units.has(selectedUnit))return null;
 const terms=search.trim().toLowerCase().split(/\s+/).filter(Boolean),seen=new Set<string>(),rows:RouteRow[]=[];
 for(const plan of queue.plans){
  if(!plan||typeof plan.id!=='string'||!plan.id||seen.has(plan.id)||typeof plan.assetLabel!=='string')return null;
  seen.add(plan.id);
  if((plan.timing!=='due'&&plan.timing!=='overdue')||selectedUnit&&plan.unitId!==selectedUnit||!terms.every(term=>plan.assetLabel.toLowerCase().includes(term)))continue;
  if(!plan.unitId||!units.has(plan.unitId)||typeof plan.checkScope!=='string'||!date(plan.nextDue)||!Number.isInteger(plan.intervalDays)||plan.intervalDays<1||plan.intervalDays>366)return null;
  rows.push({id:plan.id,unitId:plan.unitId,unit:units.get(plan.unitId)!,asset:plan.assetLabel,scope:plan.checkScope,days:plan.intervalDays,due:plan.nextDue,timing:plan.timing});
 }
 return rows.sort((a,b)=>a.unit.localeCompare(b.unit)||a.due.localeCompare(b.due)||a.asset.localeCompare(b.asset)||a.id.localeCompare(b.id));
}
export const samePreventiveRoute=(left:RouteRow[]|null,right:RouteRow[]|null)=>!!left&&!!right&&JSON.stringify(left)===JSON.stringify(right);
const esc=(s:string)=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
export function printPreventiveRoute(rows:RouteRow[]):string{
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Preventive inspection route</title><style>body{font:14px system-ui;margin:24px;color:#17202a}article{border:1px solid #777;padding:12px;margin:12px 0;break-inside:avoid}p{white-space:pre-wrap;overflow-wrap:anywhere}.line{border-bottom:1px solid #aaa;height:32px}@media print{body{margin:8mm}}</style></head><body><h1>Due preventive inspection route</h1><p>Internal field worksheet. Dates UTC. Record completed inspections separately in OperatorOS; no work is dispatched or recorded by this printout.</p>'+
 rows.map(row=>'<article><h2>'+esc(row.unit)+' · '+esc(row.asset)+'</h2><p>'+esc(row.timing)+' · Due '+esc(row.due)+' UTC · Every '+row.days+' days</p><p>'+esc(row.scope)+'</p><strong>Observation / initials</strong><div class="line"></div><div class="line"></div></article>').join('')+'</body></html>';
}
