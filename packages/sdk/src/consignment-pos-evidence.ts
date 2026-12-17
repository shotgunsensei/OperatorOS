/** Privacy-minimal immutable classification evidence: no raw CSV keys, SKU strings or source text. */
export const CONSIGNMENT_POS_MAPPING='normalized-pos-v1';
export const CONSIGNMENT_MAPPED_POS_MAPPING='mapped-pos-sales-v1';
export const CONSIGNMENT_MAPPED_POS_FIELDS=['sourceProfile','mappingSha256','normalizedRowsSha256'] as const;
export const CONSIGNMENT_POS_CHUNKS=['evidenceA','evidenceB','evidenceC','evidenceD'] as const;
export const CONSIGNMENT_POS_REASONS={
  matched:{flag:'reviewed',text:'File and inventory matched at review time.'},
  repeated:{flag:'duplicate',text:'Repeated transaction line excluded.'},
  changed:{flag:'conflict',text:'Source lines with the same key conflicted.'},
  invalid:{flag:'invalid',text:'Required format or fields were invalid.'},
  missing_sku:{flag:'unresolved',text:'SKU not found in this workspace.'},
  ambiguous_sku:{flag:'unresolved',text:'Multiple inventory items use this SKU.'},
  resale:{flag:'unresolved',text:'More than one sale uses this stock lifecycle.'},
  origin:{flag:'unresolved',text:'Refund lacked an eligible original in this file.'},
  refund_cap:{flag:'unresolved',text:'Refund exceeded the original sale or tax basis.'},
} as const;
export type ConsignmentPosReason=keyof typeof CONSIGNMENT_POS_REASONS;
type Reason=ConsignmentPosReason;
export type PosEvidenceLine={line:number;reason:Reason;basis:number;flag:(typeof CONSIGNMENT_POS_REASONS)[Reason]['flag'];detail:string};
const ids:Record<Reason,string>={
  matched:'M',repeated:'D',changed:'C',invalid:'I',missing_sku:'U',ambiguous_sku:'A',resale:'S',origin:'O',refund_cap:'R',
};
const byId=new Map(Object.entries(ids).map(([reason,id])=>[id,reason as Reason]));
const chunkSize=2000,maxLines=1000,maxBasis=100_000_000,rowWidth=8;
const invalid=():never=>{throw new Error('CONSIGNMENT_EVIDENCE_INVALID');};
function validate(reason:Reason,basis:number) {
  if(!Object.hasOwn(CONSIGNMENT_POS_REASONS,reason)||!Number.isSafeInteger(basis)||Math.abs(basis)>maxBasis||
    (reason==='matched'?basis===0:basis!==0))invalid();
}
export function encodeConsignmentPosEvidence(lines:readonly Pick<PosEvidenceLine,'line'|'reason'|'basis'>[]){
  if(!lines.length||lines.length>maxLines)invalid();
  const wire=lines.map(({line,reason,basis},index)=>{
    if(line!==index+2)invalid();validate(reason,basis);
    return ids[reason]+(basis<0?'-':'+')+Math.abs(basis).toString(36).padStart(6,'0');
  }).join('');
  return {mappingVersion:CONSIGNMENT_POS_MAPPING,evidenceA:wire.slice(0,chunkSize),evidenceB:wire.slice(chunkSize,2*chunkSize),
    evidenceC:wire.slice(2*chunkSize,3*chunkSize),evidenceD:wire.slice(3*chunkSize)};
}
export function decodeConsignmentPosEvidence(data:Record<string,unknown>) {
  if(data.mappingVersion===CONSIGNMENT_MAPPED_POS_MAPPING){
    if(!['item_lines','item_detail'].some(p=>p===data.sourceProfile)||
      ['mappingSha256','normalizedRowsSha256'].some(k=>typeof data[k]!=='string'||!/^[a-f0-9]{64}$/.test(String(data[k]))))invalid();
  }else if(data.mappingVersion!==CONSIGNMENT_POS_MAPPING)invalid();
  const chunks=CONSIGNMENT_POS_CHUNKS.map(key=>data[key]);
  let wire='',finished=false;
  for(const part of chunks) {
    if(typeof part!=='string'||part.length>chunkSize||part.length%rowWidth!==0||(finished&&part.length>0))return invalid();
    wire+=part;
    if(part.length<chunkSize)finished=true;
  }
  if(!wire.length||wire.length>maxLines*rowWidth)invalid();
  const lines:PosEvidenceLine[]=[];
  const summary={totalRows:wire.length/rowWidth,reviewed:0,duplicates:0,conflicts:0,invalid:0,unresolved:0,saleBasisCents:0,refundBasisCents:0};
  for(let i=0;i<wire.length;i+=rowWidth){
    const chunk=wire.slice(i,i+rowWidth);
    const reason=byId.get(chunk[0]);
    if(!reason||!/^[A-Z][+-][0-9a-z]{6}$/.test(chunk)||chunk.slice(1)==='-000000')return invalid();
    const basis=parseInt(chunk.slice(2),36)*(chunk[1]==='-'?-1:1);
    validate(reason,basis);
    const {flag,text:detail}=CONSIGNMENT_POS_REASONS[reason];
    lines.push({line:i/rowWidth+2,reason,basis,flag,detail});
    if(flag==='duplicate')summary.duplicates++;
    else if(flag==='conflict')summary.conflicts++;
    else summary[flag]++;
    if(basis>0)summary.saleBasisCents+=basis;
    if(basis<0)summary.refundBasisCents-=basis;
  }
  return {lines,summary};
}
