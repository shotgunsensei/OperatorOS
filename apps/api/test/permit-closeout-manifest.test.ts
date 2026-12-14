import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {inspectConstructionCloseoutReadiness,buildConstructionCloseout,verifyConstructionCloseoutV2,type ConstructionPacketRow} from '../src/lib/industry/construction-closeout-manifest.js';
const scope={tenantId:'first',projectId:'job',attestedBy:'verified-manager-id',attestedAt:'2026-12-20T12:00:00.000Z'};
const row=(id:string,kind:string,status:string,data:ConstructionPacketRow['data'],tenantId='first'):ConstructionPacketRow=>({
  id,tenantId,kind,title:id,status,version:1,updatedAt:scope.attestedAt,data,
});
const project=row('job','project','active',{}), permit=row('permit','permit','issued',{projectId:project.id,number:'SYN-PERMIT-1'});
const inspection=row('inspection','inspection','failed',{permitId:permit.id});
const failed=row('old visit','inspection_attempt','recorded',{inspectionId:inspection.id,occurred:'2026-12-16',outcome:'corrections_required',reference:'SYN-OLD-1'});
const pass=row('pass visit','inspection_attempt','recorded',{inspectionId:inspection.id,occurred:'2026-12-18',outcome:'passed',reference:'SYN-PASS-1'});
const evidence=row('field proof','inspection_evidence','recorded',{inspectionId:inspection.id,reference:'SYN-FILE-NAME-001'});
const signoff=row('turnover','closeout','signed',{projectId:project.id,signedBy:'Example owner delegate',note:'Original retained externally'});
const crew=row('job done','crew_milestone','complete',{projectId:project.id,proofRef:'SYN-CREW-001'});
const ready=[project,permit,inspection,failed,pass,evidence,signoff,crew];
test('closeout blocks missing signed items, unresolved permit/inspection, and incomplete crew evidence',()=>{
  assert.throws(()=>buildConstructionCloseout(scope,ready.filter(row=>row!==signoff)),/sign-off/);
  assert.throws(()=>buildConstructionCloseout(scope,ready.map(row=>row===permit?{...row,status:'pending'}:row)),/permit/);
  assert.throws(()=>buildConstructionCloseout(scope,ready.filter(row=>row!==pass)),/inspection/);
  assert.throws(()=>buildConstructionCloseout(scope,ready.map(row=>row===crew?{...row,status:'in_progress'}:row)),/crew work/);
});
test('packet fingerprints scoped references deterministically and never includes unrelated quotes or contacts',()=>{
  const result=buildConstructionCloseout(scope,[...ready,
    row('neighbor photo','inspection_evidence','recorded',{inspectionId:inspection.id,reference:'NEIGHBOR SECRET'},'second'),
    row('outside job note','closeout','signed',{projectId:'outside',signedBy:'NEIGHBOR SECRET'}),
    row('private estimate','job_estimate','accepted',{projectId:project.id,laborCents:'123456789',approvalRef:'PRICE SECRET'}),
    row('private callback','warranty','scheduled',{projectId:project.id,contact:'CALLBACK SECRET'}),
  ]);
  assert.doesNotMatch(result.canonical,/SECRET|123456789/);
  assert.match(result.canonical,/SYN-OLD-1.*SYN-PASS-1/);
  assert.match(result.canonical,/References only/);
  assert.equal(result.sha256,createHash('sha256').update(result.canonical).digest('hex'));
  assert.equal(buildConstructionCloseout(scope,[...ready].reverse()).sha256,result.sha256);
  assert.equal(result.packet.attestedBy,scope.attestedBy);
});
test('new private attestations retain prior digest and version without rewriting prior bytes',()=>{
  const first=buildConstructionCloseout(scope,ready);
  const prior={tenantId:scope.tenantId,projectId:scope.projectId,version:first.packet.version,sha256:first.sha256};
  const second=buildConstructionCloseout({...scope,attestedAt:'2026-12-21T12:00:00.000Z'},ready,prior);
  assert.equal(first.packet.version,1);
  assert.equal(first.packet.previousSha256,null);
  assert.equal(second.packet.version,2);
  assert.equal(second.packet.previousSha256,first.sha256);
  assert.notEqual(second.sha256,first.sha256);
  assert.throws(()=>buildConstructionCloseout(scope,ready,{...prior,projectId:'foreign'}),/previous/);
});

test('each v2 export reference has verified internal lineage while original files remain absent',()=>{
  const built=buildConstructionCloseout(scope,ready);
  assert.equal(verifyConstructionCloseoutV2(built.packet),true);
  assert.deepEqual(built.packet.coverage,{verifiedInternalEntries:7,referenceOnlyEntries:2,originalFilesIncluded:0,externalSignaturesVerified:false});
  const proof=built.packet.entries.find(entry=>entry.id===evidence.id)!;
  assert.equal(proof.source.id,evidence.id);
  assert.equal(proof.relatedSources[0].id,inspection.id);
  assert.equal(proof.fileContent,'no_original_file');
  const forged={...built.packet,entries:built.packet.entries.map(entry=>entry===proof?{...entry,reference:'WRONG'}:entry)};
  assert.equal(verifyConstructionCloseoutV2(forged),false);
  assert.equal(verifyConstructionCloseoutV2({...built.packet,coverage:undefined}),false);
});

test('readiness flags the exact current native pass missing its authority reference without rewriting or blocking the packet',()=>{
  const unreferenced={...pass,data:{...pass.data,reference:'  '}};
  const source=[...ready.filter(item=>item!==pass),unreferenced];
  const preview=inspectConstructionCloseoutReadiness(scope.tenantId,scope.projectId,source);
  assert.deepEqual(preview.unreferencedPassingVisits,[{id:pass.id,title:pass.title,version:pass.version,inspectionId:inspection.id}]);
  assert.equal(preview.requirements.find(item=>item.id===inspection.id)?.state,'ready');
  assert.equal(buildConstructionCloseout(scope,source).packet.entries.find(item=>item.id===pass.id)?.reference,'  ');
  const later={...pass,id:'referenced subsequent actual visit',data:{...pass.data,occurred:'2026-12-19'}};
  assert.deepEqual(inspectConstructionCloseoutReadiness(scope.tenantId,scope.projectId,[...source,later]).unreferencedPassingVisits,[]);
  assert.deepEqual(inspectConstructionCloseoutReadiness(scope.tenantId,scope.projectId,[...ready,{...unreferenced,id:'foreign',tenantId:'other'}]).unreferencedPassingVisits,[]);
});
