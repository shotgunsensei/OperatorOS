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

type RequirementKind='permit'|'inspection'|'assigned_correction'|'field_punch'|'crew_milestone'|'closeout';
type Requirement={id:string|null;kind:RequirementKind;title:string;version:number|null;state:'ready'|'blocked';code:string|null;message:string|null};
const messages={
  punch_pending:'Accept every listed punch item before attesting closeout.',
  correction_pending:'Verify assigned inspection corrections before attesting closeout.',
  signoff_required:'Require at least one turnover item and record every required sign-off first.',
  permit_pending:'Resolve every listed permit before attesting closeout.',
  inspection_pending:'Resolve inspections with corrections or no passing result before attesting closeout.',
  crew_pending:'Finish listed crew work and record its proof first.',
  punch_lineage:'A punch item is missing its exact same-job before/after evidence or independent acceptance.',
  punch_receipt:'An accepted punch receipt does not match the verified evidence.',
  correction_lineage:'A verified correction is missing its exact same-inspection failure, owned repair proof, or passing reinspection.',
};
type Code=keyof typeof messages;
type Proof={links:ConstructionPacketRow[]}|{code:Code};
function projectEvidence(tenantId:string,projectId:string,records:readonly ConstructionPacketRow[]){
  const rows=records.filter(row=>row.tenantId===tenantId);
  const project=rows.find(row=>row.kind==='project'&&row.id===projectId);
  if(!project)throw new Error('Project not found.');
  const linked=(kind:string,link:string,parents:ReadonlySet<string>)=>rows.filter(row=>row.kind===kind&&parents.has(get(row,link))).sort(byId);
  const ids=(r:ConstructionPacketRow[])=>new Set(r.map(row=>row.id));
  const job=new Set([projectId]);
  const permits=linked('permit','projectId',job),inspections=linked('inspection','permitId',ids(permits));
  const attempts=linked('inspection_attempt','inspectionId',ids(inspections)),evidence=linked('inspection_evidence','inspectionId',ids(inspections));
  const punch=linked('field_punch','projectId',job),corrections=linked('assigned_correction','projectId',job);
  const signoffs=linked('closeout','projectId',job),crew=linked('crew_milestone','projectId',job);
  const lastAttempts=new Map(inspections.map(row=>[row.id,latestCompletedAttempt(attempts.filter(a=>get(a,'inspectionId')===row.id))]));
  const attemptRows=new Map(attempts.map(row=>[row.id,row])),evidenceRows=new Map(evidence.map(row=>[row.id,row]));
  const punchReviews=linked('field_punch_review','projectId',job);
  const pProof=new Map<string,Proof>(),cProof=new Map<string,Proof>();
  for(const row of punch){
    const before=evidenceRows.get(get(row,'beforeEvidenceId')),after=evidenceRows.get(get(row,'afterEvidenceId'));
    const worker=get(row,'submittedBy'),manager=get(row,'acceptedBy');
    if(!before||!after||before.id===after.id||!worker||worker===manager||worker!==get(row,'assigneeId')||after.createdBy!==worker||
      get(before,'reference')!==get(row,'beforeReference')||get(after,'reference')!==get(row,'afterReference')||get(before,'observed')>get(after,'observed')){
      pProof.set(row.id,{code:'punch_lineage'});continue;
    }
    const history=punchReviews.filter(r=>r.status==='accepted'&&get(r,'punchId')===row.id);
    const reviews=history.filter(r=>get(r,'reviewedVersion')===String(row.version-1)),decision=reviews[0];
    if(reviews.length>1||(history.length>0&&!decision)||(decision&&(get(decision,'beforeEvidenceId')!==before.id||get(decision,'afterEvidenceId')!==after.id||
      get(decision,'afterReference')!==get(after,'reference')||get(decision,'beforeReference')!==get(before,'reference')||
      get(decision,'submittedBy')!==worker||get(decision,'reviewedBy')!==manager||decision.createdBy!==manager))){
      pProof.set(row.id,{code:'punch_receipt'});continue;
    }
    const reopenId=get(row,'lastReopenId');
    const reopen=reopenId?punchReviews.find(r=>r.id===reopenId&&r.status==='reopened'&&get(r,'punchId')===row.id):undefined;
    const earlier=reopen?history.find(r=>r.id===get(reopen,'acceptanceId')):undefined;
    if((history.length>1||reopenId)&&(!reopen||!earlier||earlier.id===decision?.id||
      get(reopen,'reviewedVersion')!==String(Number(get(earlier,'reviewedVersion'))+1)||
      get(reopen,'afterEvidenceId')!==get(earlier,'afterEvidenceId')||get(reopen,'afterEvidenceId')===after.id||
      get(reopen,'reviewedBy')!==reopen.createdBy||Number(get(reopen,'reviewedVersion'))>=row.version-1)){
      pProof.set(row.id,{code:'punch_receipt'});continue;
    }
    pProof.set(row.id,{links:decision?[before,after,decision,...(reopen&&earlier?[reopen,earlier]:[])]:[before,after]});
  }
  for(const row of corrections){
    const failed=attemptRows.get(get(row,'failureId')),passed=attemptRows.get(get(row,'reinspectionId')),proof=evidenceRows.get(get(row,'evidenceId'));
    const worker=get(row,'submittedBy'),reviewer=get(row,'verifiedBy');
    if(!failed||!passed||!proof||failed.id===passed.id||get(failed,'outcome')!=='corrections_required'||get(passed,'outcome')!=='passed'||
      get(failed,'inspectionId')!==get(passed,'inspectionId')||get(failed,'inspectionId')!==get(proof,'inspectionId')||
      !worker||worker===reviewer||worker!==get(row,'assigneeId')||proof.createdBy!==worker||
      get(failed,'occurred')>get(proof,'observed')||get(proof,'observed')>get(passed,'occurred')||
      !get(proof,'reference')||!get(passed,'reference')){
      cProof.set(row.id,{code:'correction_lineage'});continue;
    }
    cProof.set(row.id,{links:[failed,proof,passed]});
  }
  const req=(kind:RequirementKind,row:ConstructionPacketRow|null,code?:Code):Requirement=>({
    id:row?.id??null,kind,title:row?.title??'Add a turnover requirement',version:row?.version??null,state:code?'blocked':'ready',
    code:code??null,message:code?messages[code]:null});
  const problem=(proof:Proof|undefined):Code|undefined=>proof&&'code'in proof?proof.code:undefined;
  const requirements=[
    ...punch.map(row=>req('field_punch',row,row.status!=='accepted'||!get(row,'beforeReference')||!get(row,'afterReference')||!get(row,'acceptedBy')?
      'punch_pending':problem(pProof.get(row.id)))),
    ...corrections.map(row=>req('assigned_correction',row,row.status!=='verified'||!get(row,'verifiedBy')||!get(row,'evidenceId')||!get(row,'reinspectionId')?
      'correction_pending':problem(cProof.get(row.id)))),
    ...(signoffs.length?signoffs.map(row=>req('closeout',row,row.status!=='signed'||!get(row,'signedBy')?'signoff_required':undefined)):
      [req('closeout',null,'signoff_required')]),
    ...permits.map(row=>req('permit',row,row.status!=='issued'||!get(row,'number')?'permit_pending':undefined)),
    ...inspections.map(row=>{const last=lastAttempts.get(row.id);return req('inspection',row,(last?get(last,'outcome')!=='passed':row.status!=='passed')?
      'inspection_pending':undefined);}),
    ...crew.map(row=>req('crew_milestone',row,row.status!=='complete'||!get(row,'proofRef')?'crew_pending':undefined)),
  ];
  return {project,permits,inspections,attempts,evidence,punch,corrections,signoffs,crew,lastAttempts,pProof,cProof,requirements};
}
export function inspectConstructionCloseoutReadiness(tenantId:string,projectId:string,records:readonly ConstructionPacketRow[]){
  const found=projectEvidence(tenantId,projectId,records);
  const unreferencedPassingVisits=found.inspections.flatMap(inspection=>{
    const visit=found.lastAttempts.get(inspection.id);
    return visit&&get(visit,'outcome')==='passed'&&!get(visit,'reference').trim()
      ?[{id:visit.id,title:visit.title,version:visit.version,inspectionId:inspection.id}]:[];
  });
  return {projectId,projectVersion:found.project.version,requirements:found.requirements,unreferencedPassingVisits};
}

/** All rows must be loaded from the same authorized transaction using a trusted tenant. */
export function buildConstructionCloseout(scope:ConstructionPacketScope,records:readonly ConstructionPacketRow[],prior?:ConstructionPacketPrior) {
  const {tenantId,projectId,attestedBy,attestedAt}=scope;
  const validTime=Date.parse(attestedAt);
  if(!tenantId||!projectId||!attestedBy||!Number.isFinite(validTime)||new Date(validTime).toISOString()!==attestedAt)
    throw new Error('The closeout attestation is incomplete.');
  if(prior&&(prior.tenantId!==tenantId||prior.projectId!==projectId||!Number.isSafeInteger(prior.version)||
    prior.version<1||prior.version>=Number.MAX_SAFE_INTEGER||!digestPattern.test(prior.sha256))) {
    throw new Error('The previous closeout packet does not belong to this project.');
  }
  const {project,permits,inspections,attempts,evidence,punch,corrections,signoffs,crew,lastAttempts,pProof,cProof,requirements}=projectEvidence(tenantId,projectId,records);
  const priority=['punch_pending','correction_pending','signoff_required','permit_pending','inspection_pending','crew_pending',
    'punch_lineage','punch_receipt','correction_lineage'];
  const blocker=priority.map(code=>requirements.find(r=>r.code===code)).find(Boolean);
  if(blocker)throw new Error(blocker.message??'Closeout is not ready.');
  const inspectionRows=new Map(inspections.map(row=>[row.id,row])),permitRows=new Map(permits.map(row=>[row.id,row]));
  const verifiedPunch=punch.flatMap(row=>{
    const proof=pProof.get(row.id);
    if(!proof||!('links'in proof))throw new Error(messages.punch_lineage);
    return [seal(row,{kind:'punch_before_reference',id:row.id+':before',reference:get(row,'beforeReference')},proof.links,true),
      seal(row,{kind:'punch_after_reference',id:row.id+':after',reference:get(row,'afterReference')},proof.links,true)];
  });
  const verifiedCorrections=corrections.map(row=>{
    const proof=cProof.get(row.id);
    if(!proof||!('links'in proof))throw new Error(messages.correction_lineage);
    return seal(row,{kind:'verified_correction',reference:proof.links[2].id},proof.links);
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
