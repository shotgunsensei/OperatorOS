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
