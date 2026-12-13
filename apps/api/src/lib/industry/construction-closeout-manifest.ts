import { createHash } from 'node:crypto';

type Data=Record<string,string|number|boolean|null>;
export type ConstructionPacketRow={id:string;tenantId:string;kind:string;title:string;status:string;version:number;updatedAt:string;data:Data};
export type ConstructionPacketScope={tenantId:string;projectId:string;attestedBy:string;attestedAt:string};
export type ConstructionPacketPrior={tenantId:string;projectId:string;version:number;sha256:string};
const digestPattern=/^[a-f0-9]{64}$/;
const get=(r:ConstructionPacketRow,k:string)=>String(r.data[k]??'');
const byId=(a:ConstructionPacketRow,b:ConstructionPacketRow)=>a.id.localeCompare(b.id);

function latestCompletedAttempt(rows:ConstructionPacketRow[]) {
  return rows.sort((a,b)=>get(b,'occurred').localeCompare(get(a,'occurred'))||
    b.updatedAt.localeCompare(a.updatedAt)||b.id.localeCompare(a.id))[0];
}

/** All rows must be loaded from the same authorized transaction using a trusted tenant. */
export function buildConstructionCloseout(scope:ConstructionPacketScope,records:readonly ConstructionPacketRow[],prior?:ConstructionPacketPrior) {
  const {tenantId,projectId,attestedBy,attestedAt}=scope;
  const validTime=Date.parse(attestedAt);
  if(!tenantId||!projectId||!attestedBy||!Number.isFinite(validTime)||new Date(validTime).toISOString()!==attestedAt)
    throw new Error('The closeout attestation is incomplete.');
  const rows=records.filter(row=>row.tenantId===tenantId);
  const [project]=rows.filter(row=>row.kind==='project'&&row.id===projectId);
  if(!project)throw new Error('Project not found.');
  if(prior&&(prior.tenantId!==tenantId||prior.projectId!==projectId||!Number.isSafeInteger(prior.version)||
    prior.version<1||prior.version>=Number.MAX_SAFE_INTEGER||!digestPattern.test(prior.sha256))) {
    throw new Error('The previous closeout packet does not belong to this project.');
  }
  const linked=(kind:string,link:string,parents:ReadonlySet<string>)=>
    rows.filter(row=>row.kind===kind&&parents.has(get(row,link))).sort(byId);
  const ids=(r:ConstructionPacketRow[])=>new Set(r.map(row=>row.id));
  const job=new Set([projectId]);
  const permits=linked('permit','projectId',job);
  const inspections=linked('inspection','permitId',ids(permits));
  const attempts=linked('inspection_attempt','inspectionId',ids(inspections));
  const evidence=linked('inspection_evidence','inspectionId',ids(inspections));
  const punch=linked('field_punch','projectId',job);
  if(punch.some(row=>row.status!=='accepted'||!get(row,'beforeReference')||!get(row,'afterReference')||!get(row,'acceptedBy')))
    throw new Error('Accept every listed punch item before attesting closeout.');
  const corrections=linked('assigned_correction','projectId',job);
  if(corrections.some(row=>row.status!=='verified'||!get(row,'verifiedBy')||!get(row,'evidenceId')||!get(row,'reinspectionId')))
    throw new Error('Verify assigned inspection corrections before attesting closeout.');
  const signoffs=linked('closeout','projectId',job);
  const crew=linked('crew_milestone','projectId',job);
  if(!signoffs.length||signoffs.some(row=>row.status!=='signed'||!get(row,'signedBy'))) {
    throw new Error('Require at least one turnover item and record every required sign-off first.');
  }
  if(permits.some(row=>row.status!=='issued'||!get(row,'number')))throw new Error('Resolve every listed permit before attesting closeout.');
  const lastAttempts=new Map(inspections.map(row=>[row.id,latestCompletedAttempt(attempts.filter(a=>get(a,'inspectionId')===row.id))]));
  if(inspections.some(row=>{
    const recorded=lastAttempts.get(row.id);
    return recorded?get(recorded,'outcome')!=='passed':row.status!=='passed';
  }))throw new Error('Resolve inspections with corrections or no passing result before attesting closeout.');
  if(crew.some(row=>row.status!=='complete'||!get(row,'proofRef')))throw new Error('Finish listed crew work and record its proof first.');
  const entries=[
    ...permits.map(row=>({kind:'permit',id:row.id,title:row.title,rowVersion:row.version,reference:get(row,'number')})),
    ...inspections.map(row=>({kind:'inspection',id:row.id,title:row.title,rowVersion:row.version,
      outcome:lastAttempts.get(row.id)?get(lastAttempts.get(row.id)!,'outcome'):row.status})),
    ...attempts.map(row=>({kind:'inspection_attempt',id:row.id,title:row.title,rowVersion:row.version,
      outcome:get(row,'outcome'),reference:get(row,'reference')})),
    ...evidence.map(row=>({kind:'inspection_evidence',id:row.id,title:row.title,rowVersion:row.version,reference:get(row,'reference')})),
    ...punch.flatMap(row=>[
      {kind:'punch_before_reference',id:row.id+':before',title:row.title,rowVersion:row.version,reference:get(row,'beforeReference')},
      {kind:'punch_after_reference',id:row.id+':after',title:row.title,rowVersion:row.version,reference:get(row,'afterReference')},
    ]),
    ...corrections.map(row=>({kind:'verified_correction',id:row.id,title:row.title,rowVersion:row.version,
      reference:get(row,'reinspectionId')})),
    ...signoffs.map(row=>({kind:'turnover_signoff',id:row.id,title:row.title,rowVersion:row.version,recordedSigner:get(row,'signedBy'),
      reference:get(row,'note')})),
    ...crew.map(row=>({kind:'crew_proof',id:row.id,title:row.title,rowVersion:row.version,reference:get(row,'proofRef')})),
  ];
  const sourceCanonical=JSON.stringify({projectId,projectTitle:project.title,projectVersion:project.version,entries});
  const sourceSha256=createHash('sha256').update(sourceCanonical,'utf8').digest('hex');
  const packet={format:'operatoros-permit-closeout-v1',tenantId,projectId,projectTitle:project.title,
    attestedBy,attestedAt,sourceSha256,version:prior?prior.version+1:1,previousSha256:prior?.sha256??null,
    documentPolicy:'References only. Original files and external signatures are not embedded.',entries};
  const canonical=JSON.stringify(packet);
  if(Buffer.byteLength(canonical,'utf8')>64*1024)throw new Error('This manifest exceeds the supported closeout packet size.');
  return {packet,canonical,sourceSha256,sha256:createHash('sha256').update(canonical,'utf8').digest('hex')};
}
