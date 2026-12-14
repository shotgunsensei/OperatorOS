type Day=[string,number,number,number];
const validDate=(value:unknown)=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&
  new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
export function timeSnapshotDays(encoded:unknown):Day[]|null {
  if(typeof encoded!=='string')return null;
  try{
    const items:unknown=JSON.parse(encoded);
    if(!Array.isArray(items)||items.length>14)return null;
    let previous='';
    for(const row of items){
      if(!Array.isArray(row)||row.length!==4||!validDate(row[0])||row[0]<=previous||
        !row.slice(1).every(field=>typeof field==='number'&&Number.isSafeInteger(field)&&field>=0)||
        row[1]+row[3]>1800||row[2]>row[1]*86400000||row[1]+row[3]<1)return null;
      previous=row[0];
    }
    return items as Day[];
  }catch{return null;}
}
export function timeSnapshotCsv(encoded:unknown){
  const days=timeSnapshotDays(encoded);
  if(!days||!days.some(row=>row[1]>0))return null;
  return ['service_date,verified_visits,whole_observed_minutes,remaining_observed_milliseconds,excluded_visits',
    ...days.map(([date,visits,ms,excluded])=>[date,visits,Math.floor(ms/60000),ms%60000,excluded].join(','))].join('\r\n')+'\r\n';
}

export function cleanVisitDurationHandoffCsv(snapshot:{state?:unknown;unplaced?:unknown;from?:unknown;through?:unknown;snapshotJson?:unknown}){
  const {state,unplaced,from,through,snapshotJson}=snapshot;
  if(state!=='recorded'||unplaced!==0||!validDate(from)||!validDate(through)||typeof from!=='string'||typeof through!=='string')return null;
  const range=(Date.parse(through+'T00:00:00Z')-Date.parse(from+'T00:00:00Z'))/86400000+1;
  if(!Number.isInteger(range)||range<1||range>14)return null;
  const days=timeSnapshotDays(snapshotJson);
  if(!days?.length||days.some(([date,count,ms,excluded])=>date<from||date>through||!count||!ms||excluded!==0))return null;
  return ['service_date,verified_visit_count,observed_duration_ms',
    ...days.map(([date,count,ms])=>[date,count,ms].join(','))].join('\r\n')+'\r\n';
}

export function verifyFrozenVisitTimeExport(expected:{id:string;version:number;data:Record<string,unknown>},received:unknown,clean:boolean){
  if(!received||typeof received!=='object')return null;
  const row=received as Record<string,unknown>,data=expected.data;
  if(row.id!==expected.id||row.version!==expected.version||row.state!=='recorded'||row.state!==data.state||
    row.from!==data.from||row.through!==data.through||row.snapshotJson!==data.snapshotJson||row.unplaced!==data.unplaced||
    typeof row.unplaced!=='number'||!Number.isSafeInteger(row.unplaced)||row.unplaced<0)return null;
  return clean?cleanVisitDurationHandoffCsv(row):timeSnapshotCsv(row.snapshotJson);
}
