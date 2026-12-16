type DateEdition={id:string;data:{assetTag:string;edition:number;startsOn:string;endsOn:string;sourceId:string;sourceSerial:number;sourceSha256:string}};
type Attestation={state:string;version:number;digest:string};
const isoDay=(v:string)=>/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&
  new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;

export function latestWarrantyEditions<T extends DateEdition>(editions:readonly T[]):Map<string,T>{
  const latest=new Map<string,T>();
  for(const row of editions){
    const prior=latest.get(row.data.assetTag);
    if(!prior||prior.data.edition<row.data.edition)latest.set(row.data.assetTag,row);
  }
  return latest;
}
export function dueWarrantyDateReviews<T extends DateEdition>(latest:Iterable<T>,today:string):T[]{
  if(!isoDay(today))return [];
  const day=new Date(today+'T00:00:00Z');day.setUTCDate(day.getUTCDate()+30);
  const cutoff=day.toISOString().slice(0,10);
  return [...latest].filter(({data})=>isoDay(data.startsOn)&&isoDay(data.endsOn)&&data.startsOn<=data.endsOn&&
    data.endsOn>=today&&data.endsOn<=cutoff).sort((a,b)=>a.data.endsOn.localeCompare(b.data.endsOn)||a.data.assetTag.localeCompare(b.data.assetTag));
}
export function isCurrentWarrantyDateReview(selected:DateEdition,editions:readonly DateEdition[],source:Attestation):boolean{
  const rows=editions.filter(row=>row.data.assetTag===selected.data.assetTag&&row.data.edition>=selected.data.edition);
  if(rows.length!==1)return false;
  const row=rows[0];
  return row.id===selected.id&&row.data.edition===selected.data.edition&&row.data.startsOn===selected.data.startsOn&&
    row.data.endsOn===selected.data.endsOn&&row.data.sourceId===selected.data.sourceId&&row.data.sourceSha256===selected.data.sourceSha256&&
    row.data.sourceSerial===selected.data.sourceSerial&&source.state==='current'&&source.version===row.data.sourceSerial&&source.digest===row.data.sourceSha256;
}
