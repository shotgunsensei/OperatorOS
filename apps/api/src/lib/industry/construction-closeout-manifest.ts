import { createHash } from 'node:crypto';

type Data=Record<string,string|number|boolean|null>;
export type ConstructionPacketRow={id:string;tenantId:string;kind:string;title:string;status:string;version:number;updatedAt:string;createdBy?:string;data:Data};
export type ConstructionPacketScope={tenantId:string;projectId:string;attestedBy:string;attestedAt:string};
export type ConstructionPacketPrior={tenantId:string;projectId:string;version:number;sha256:string};
const digestPattern=/^[a-f0-9]{64}$/;
const get=(r:ConstructionPacketRow,k:string)=>String(r.data[k]??'');
const byId=(a:ConstructionPacketRow,b:ConstructionPacketRow)=>a.id.localeCompare(b.id);
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value),'utf8').digest('hex');
const binding=(row:ConstructionPacketRow)=>({
  id:row.id,kind:row.kind,state:row.status,version:row.version,updatedAt:row.updatedAt,
});
type Detail={kind:string;id?:string;title?:string;reference?:string;outcome?:string;recordedSigner?:string};
function seal(row:ConstructionPacketRow,value:Detail,links:ConstructionPacketRow[]=[],referenceOnly=false) {
  const unsigned={id:value.id??row.id,title:value.title??row.title,rowVersion:row.version,...value,
    source:binding(row),relatedSources:links.map(binding),
    fileContent:referenceOnly?'no_original_file':'not_applicable'};
  return {...unsigned,entrySha256:hash(unsigned)};
}
function coverage<T extends {fileContent:string}>(entries:T[]){
  return {verifiedInternalEntries:entries.length,referenceOnlyEntries:entries.filter(entry=>entry.fileContent==='no_original_file').length,
    originalFilesIncluded:0,externalSignaturesVerified:false};
}

/** Old v1 bytes remain readable; v2 additionally binds every exported row and the internal review source. */
export function verifyConstructionCloseoutV2(payload:Record<string,unknown>) {
  if(payload.format==='operatoros-permit-closeout-v1')return true;
  if(payload.format!=='operatoros-permit-closeout-v2'||!Array.isArray(payload.entries)||!payload.coverage||typeof payload.coverage!=='object'||!Number.isSafeInteger(payload.projectVersion))
    return false;
  if(payload.entries.some(entry=>{
    if(!entry||typeof entry!=='object'||!['no_original_file','not_applicable'].includes(entry.fileContent)||
      !entry.source||!Array.isArray(entry.relatedSources))return true;
    const {entrySha256,...unsigned}=entry;
    return typeof entrySha256!=='string'||!digestPattern.test(entrySha256)||hash(unsigned)!==entrySha256;
  }))return false;
  return hash(payload.coverage)===hash(coverage(payload.entries))&&
    hash({projectId:payload.projectId,projectTitle:payload.projectTitle,projectVersion:payload.projectVersion,entries:payload.entries})===payload.sourceSha256;
}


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
  const inspectionRows=new Map(inspections.map(row=>[row.id,row]));
  const permitRows=new Map(permits.map(row=>[row.id,row]));
  const attemptRows=new Map(attempts.map(row=>[row.id,row]));
  const evidenceRows=new Map(evidence.map(row=>[row.id,row]));
  const punchReviews=linked('field_punch_review','projectId',job);
  const verifiedPunch=punch.flatMap(row=>{
    const before=evidenceRows.get(get(row,'beforeEvidenceId')),after=evidenceRows.get(get(row,'afterEvidenceId'));
    const worker=get(row,'submittedBy'),manager=get(row,'acceptedBy');
    if(!before||!after||before.id===after.id||!worker||worker===manager||worker!==get(row,'assigneeId')||after.createdBy!==worker||
      get(before,'reference')!==get(row,'beforeReference')||get(after,'reference')!==get(row,'afterReference')||
      get(before,'observed')>get(after,'observed')) {
      throw new Error('A punch item is missing its exact same-job before/after evidence or independent acceptance.');
    }
    const reviews=punchReviews.filter(r=>r.status==='accepted'&&get(r,'punchId')===row.id);
    const decision=reviews[0];
    if(reviews.length>1||(decision&&(get(decision,'beforeEvidenceId')!==before.id||get(decision,'afterEvidenceId')!==after.id||
      get(decision,'afterReference')!==get(after,'reference')||get(decision,'beforeReference')!==get(before,'reference')||
      get(decision,'submittedBy')!==worker||get(decision,'reviewedBy')!==manager||decision.createdBy!==manager))) {
      throw new Error('An accepted punch receipt does not match the verified evidence.');
    }
    const proof=decision?[before,after,decision]:[before,after];
    return [
      seal(row,{kind:'punch_before_reference',id:row.id+':before',reference:get(row,'beforeReference')},proof,true),
      seal(row,{kind:'punch_after_reference',id:row.id+':after',reference:get(row,'afterReference')},proof,true),
    ];
  });
  const verifiedCorrections=corrections.map(row=>{
    const failed=attemptRows.get(get(row,'failureId')),passed=attemptRows.get(get(row,'reinspectionId')),proof=evidenceRows.get(get(row,'evidenceId'));
    const worker=get(row,'submittedBy'),reviewer=get(row,'verifiedBy');
    if(!failed||!passed||!proof||failed.id===passed.id||get(failed,'outcome')!=='corrections_required'||get(passed,'outcome')!=='passed'||
      get(failed,'inspectionId')!==get(passed,'inspectionId')||get(failed,'inspectionId')!==get(proof,'inspectionId')||
      !worker||worker===reviewer||worker!==get(row,'assigneeId')||proof.createdBy!==worker||
      get(failed,'occurred')>get(proof,'observed')||get(proof,'observed')>get(passed,'occurred')||
      !get(proof,'reference')||!get(passed,'reference')) {
      throw new Error('A verified correction is missing its exact same-inspection failure, owned repair proof, or passing reinspection.');
    }
    return seal(row,{kind:'verified_correction',reference:passed.id},[failed,proof,passed]);
  });
  const entries=[
    ...permits.map(row=>seal(row,{kind:'permit',reference:get(row,'number')},[project])),
    ...inspections.map(row=>seal(row,{kind:'inspection',
      outcome:lastAttempts.get(row.id)?get(lastAttempts.get(row.id)!,'outcome'):row.status},[permitRows.get(get(row,'permitId'))!])),
    ...attempts.map(row=>seal(row,{kind:'inspection_attempt',outcome:get(row,'outcome'),reference:get(row,'reference')},
      [inspectionRows.get(get(row,'inspectionId'))!])),
    ...evidence.map(row=>seal(row,{kind:'inspection_evidence',reference:get(row,'reference')},
      [inspectionRows.get(get(row,'inspectionId'))!],!!get(row,'reference'))),
    ...verifiedPunch,...verifiedCorrections,
    ...signoffs.map(row=>seal(row,{kind:'turnover_signoff',recordedSigner:get(row,'signedBy'),reference:get(row,'note')},[project])),
    ...crew.map(row=>seal(row,{kind:'crew_proof',reference:get(row,'proofRef')},[project],true)),
  ];
  const sourceSha256=hash({projectId,projectTitle:project.title,projectVersion:project.version,entries});
  const packet={format:'operatoros-permit-closeout-v2',tenantId,projectId,projectTitle:project.title,projectVersion:project.version,
    attestedBy,attestedAt,sourceSha256,version:prior?prior.version+1:1,previousSha256:prior?.sha256??null,
    documentPolicy:'References only. The internal records were checked; no original files were included or checked. No external signatures or authority decisions were authenticated.',
    coverage:coverage(entries),entries};
  const canonical=JSON.stringify(packet);
  if(Buffer.byteLength(canonical,'utf8')>64*1024)throw new Error('This manifest exceeds the supported closeout packet size.');
  return {packet,canonical,sourceSha256,sha256:createHash('sha256').update(canonical,'utf8').digest('hex')};
}
