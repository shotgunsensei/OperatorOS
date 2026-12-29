process.env.SESSION_SECRET ||= 'operatoros-faultlinelab-workflow-test-v1';
process.env.APP_ENV ||= 'test';
process.env.NODE_ENV ||= 'test';

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { db } from '../src/db.js';
import { modules, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { faultlineContentHash } from '../src/lib/faultlinelab-domain.js';
import { FAULTLINELAB_STARTER_CHALLENGES } from '../src/lib/faultlinelab-starter-content.js';
import { createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

let app: any;
let ownerA: any;
let ownerB: any;
let viewer: any;
let moduleRow: any;
let signToken: typeof import('../src/lib/auth.js').signToken;

function headers(actor: any) {
  const tenantId = actor === ownerB ? ownerB.currentTenantId : ownerA.currentTenantId;
  return {
    authorization: `Bearer ${signToken({
      userId: actor.id,
      email: actor.email,
      role: actor.role,
      tokenVersion: actor.tokenVersion,
      sessionType: 'platform',
    })}`,
    'x-tenant-id': tenantId,
  };
}

function inject(method: string, url: string, actor: any, payload?: unknown) {
  return app.inject({
    method,
    url,
    headers: headers(actor),
    ...(payload === undefined ? {} : { payload }),
  });
}

async function buildApp() {
  const Fastify = (await import('fastify')).default;
  const cookie = (await import('@fastify/cookie')).default;
  const { registerFaultlineLabRoutes } = await import('../src/routes/faultlinelab-routes.js');
  const instance = Fastify();
  await instance.register(cookie);
  await registerFaultlineLabRoutes(instance);
  await instance.ready();
  return instance;
}

before(async () => {
  await ensureSchemaReady();
  const { ensureFaultlineLabTables } = await import('../src/lib/faultlinelab-db-init.js');
  await ensureFaultlineLabTables();
  ({ signToken } = await import('../src/lib/auth.js'));
  ownerA = await createTestUser();
  ownerB = await createTestUser();
  viewer = await createTestUser();
  [moduleRow] = await db.select().from(modules).where(eq(modules.slug, 'faultlinelab')).limit(1);
  moduleRow ??= await createTestModule('faultlinelab');
  await db.insert(tenantUsers).values({
    tenantId: ownerA.currentTenantId,
    userId: viewer.id,
    role: 'member',
  });
  await db.insert(tenantModules).values([
    {
      tenantId: ownerA.currentTenantId,
      moduleId: moduleRow.id,
      status: 'enabled',
      source: 'admin',
      allowAllMembers: true,
    },
    {
      tenantId: ownerB.currentTenantId,
      moduleId: moduleRow.id,
      status: 'enabled',
      source: 'admin',
      allowAllMembers: true,
    },
  ]);
  await db.insert(tenantUserModuleAccess).values({
    tenantId: ownerA.currentTenantId,
    userId: viewer.id,
    moduleId: moduleRow.id,
    accessLevel: 'viewer',
  });
  app = await buildApp();
});

after(async () => {
  if (app) await app.close();
  // The database is a disposable Phase 10A container. Append-only challenge
  // evidence is intentionally not weakened merely to make fixture cleanup easy.
});

test('FaultlineLab persists a server-scored investigation with strict tenant and role boundaries', async () => {
  const catalogResponse = await inject('GET', '/v1/modules/faultlinelab/challenges', ownerA);
  assert.equal(catalogResponse.statusCode, 200, catalogResponse.body);
  const catalog = catalogResponse.json().challenges;
  assert.equal(catalog.length, FAULTLINELAB_STARTER_CHALLENGES.length);
  assert.equal(catalogResponse.json().facets.total, FAULTLINELAB_STARTER_CHALLENGES.length);
  assert.ok(catalog.every((item: any) => item.sourceId), 'every compiled source case must expose its provenance id');
  const source = FAULTLINELAB_STARTER_CHALLENGES[0]!;
  const challenge = catalog.find((item: any) => item.slug === source.slug);
  assert.ok(challenge);

  const detailResponse = await inject(
    'GET',
    `/v1/modules/faultlinelab/challenges/${challenge.id}`,
    ownerA,
  );
  assert.equal(detailResponse.statusCode, 200, detailResponse.body);
  assert.equal(detailResponse.body.includes(source.content.rootCause.technicalDetail), false);
  assert.equal(detailResponse.body.includes(source.content.commands[0]!.output), false);
  assert.equal(
    (await inject('GET', `/v1/modules/faultlinelab/challenges/${challenge.id}`, ownerB)).statusCode,
    404,
  );
  assert.equal(
    (await inject('POST', '/v1/modules/faultlinelab/sessions', viewer, {
      challengeId: challenge.id,
      mode: 'standard',
      clientStartKey: 'viewer-write-denied-001',
    })).statusCode,
    403,
  );

  const startPayload = {
    challengeId: challenge.id,
    mode: 'standard',
    clientStartKey: 'phase10a-standard-attempt-001',
  };
  const startResponse = await inject('POST', '/v1/modules/faultlinelab/sessions', ownerA, startPayload);
  assert.equal(startResponse.statusCode, 201, startResponse.body);
  let session = startResponse.json();
  assert.equal(session.session.state, 'active');
  assert.equal(session.evidence.length, 0);
  const sessionId = session.session.id;
  const duplicateStart = await inject('POST', '/v1/modules/faultlinelab/sessions', ownerA, startPayload);
  assert.equal(duplicateStart.statusCode, 200, duplicateStart.body);
  assert.equal(duplicateStart.json().session.id, sessionId);
  assert.equal(
    (await inject('GET', `/v1/modules/faultlinelab/sessions/${sessionId}`, ownerB)).statusCode,
    404,
  );
  assert.equal(
    (await inject('GET', `/v1/modules/faultlinelab/sessions/${sessionId}`, viewer)).statusCode,
    404,
  );

  const lockedEvidence = source.content.evidence.find((item) => item.category === 'clue')!.id;
  const lockedSubmission = await inject(
    'POST',
    `/v1/modules/faultlinelab/sessions/${sessionId}/submit`,
    ownerA,
    {
      expectedVersion: session.session.version,
      clientSubmissionId: 'phase10a-locked-submit-001',
      hypothesis: 'A deliberately premature hypothesis.',
      selectedRootCauseId: source.content.rootCause.id,
      evidenceIds: [lockedEvidence],
      remediation: source.content.remediationKeywords.join(' '),
      proofNote: 'Locked evidence must fail closed.',
    },
  );
  assert.equal(lockedSubmission.statusCode, 422, lockedSubmission.body);
  assert.equal(lockedSubmission.json().code, 'FAULTLINE_EVIDENCE_LOCKED');

  const actions = [
    ...source.content.commands.map((item) => ({ kind: 'command', target: item.command })),
    ...source.content.events.map((item) => ({ kind: 'event', target: item.id })),
    ...source.content.tickets.map((item) => ({ kind: 'ticket', target: item.id })),
  ];
  for (const [index, action] of actions.entries()) {
    const response = await inject(
      'POST',
      `/v1/modules/faultlinelab/sessions/${sessionId}/actions`,
      ownerA,
      {
        expectedVersion: session.session.version,
        clientActionId: `phase10a-action-${String(index).padStart(3, '0')}`,
        ...action,
      },
    );
    assert.equal(response.statusCode, 200, response.body);
    session = response.json();
  }
  const clueIds = source.content.evidence
    .filter((item) => item.category === 'clue')
    .map((item) => item.id);
  for (const id of clueIds) assert.ok(session.session.unlockedEvidence.includes(id), `missing ${id}`);

  const submitPayload = {
    expectedVersion: session.session.version,
    clientSubmissionId: 'phase10a-final-submit-001',
    hypothesis: source.content.rootCause.description,
    selectedRootCauseId: source.content.rootCause.id,
    evidenceIds: clueIds,
    remediation: source.content.remediationKeywords.join(' '),
    proofNote: 'Validated against the original failure conditions.',
  };
  const submissionResponse = await inject(
    'POST',
    `/v1/modules/faultlinelab/sessions/${sessionId}/submit`,
    ownerA,
    submitPayload,
  );
  assert.equal(submissionResponse.statusCode, 200, submissionResponse.body);
  session = submissionResponse.json();
  assert.equal(session.session.state, 'completed');
  assert.equal(session.session.passed, true);
  assert.equal(session.submission.scoreBreakdown.diagnosisAccuracy, 45);
  assert.equal(session.submission.scoreBreakdown.evidenceQuality, 25);
  assert.equal(session.debrief.rootCause.id, source.content.rootCause.id);

  const duplicateSubmission = await inject(
    'POST',
    `/v1/modules/faultlinelab/sessions/${sessionId}/submit`,
    ownerA,
    submitPayload,
  );
  assert.equal(duplicateSubmission.statusCode, 200, duplicateSubmission.body);
  assert.equal(duplicateSubmission.json().submission.id, session.submission.id);

  const assignmentResponse = await inject('POST', '/v1/modules/faultlinelab/assignments', ownerA, {
    challengeId: challenge.id,
    assigneeUserId: viewer.id,
    title: 'Phase 10A bounded assignment',
    instructions: 'Investigate without relying on client-side answer state.',
  });
  assert.equal(assignmentResponse.statusCode, 201, assignmentResponse.body);
  const assignmentId = assignmentResponse.json().assignment.id;
  const viewerAssignments = await inject('GET', '/v1/modules/faultlinelab/assignments', viewer);
  assert.equal(viewerAssignments.statusCode, 200, viewerAssignments.body);
  assert.ok(viewerAssignments.json().assignments.some((item: any) => item.id === assignmentId));
  assert.equal(
    (await inject('POST', '/v1/modules/faultlinelab/assignments', viewer, {
      challengeId: challenge.id,
      assigneeUserId: viewer.id,
    })).statusCode,
    403,
  );

  const assignmentPath=`/v1/modules/faultlinelab/assignments/${assignmentId}`;
  const ownAssignment=await inject('GET',assignmentPath,viewer);
  assert.equal(ownAssignment.statusCode,200,ownAssignment.body);
  assert.equal(ownAssignment.json().assignment.challengeVersionNumber,assignmentResponse.json().assignment.challengeVersionNumber);
  assert.match(String(ownAssignment.headers['cache-control']),/no-store/);
  const teamAssignments=await inject('GET','/v1/modules/faultlinelab/assignments?scope=tenant',ownerA);
  assert.ok(teamAssignments.json().assignments.some((r:any)=>r.id===assignmentId));
  assert.equal((await inject('GET',assignmentPath,ownerB)).statusCode,404);
  const deadline={expectedVersion:assignmentResponse.json().assignment.version,dueAt:'2028-01-15T15:00:00.000Z'};
  assert.equal((await inject('PATCH',assignmentPath+'/deadline',viewer,deadline)).statusCode,403);
  const scheduled=await inject('PATCH',assignmentPath+'/deadline',ownerA,deadline);
  assert.equal(scheduled.statusCode,200,scheduled.body);
  assert.equal(new Date(scheduled.json().assignment.dueAt).toISOString(),deadline.dueAt);
  assert.equal(scheduled.json().assignment.instructions,assignmentResponse.json().assignment.instructions);
  assert.equal(scheduled.json().assignment.assigneeUserId,viewer.id);
  assert.equal(scheduled.json().assignment.challengeVersionNumber,assignmentResponse.json().assignment.challengeVersionNumber);
  assert.equal((await inject('PATCH',assignmentPath+'/deadline',ownerA,deadline)).statusCode,409);
  assert.equal((await inject('PATCH',assignmentPath+'/deadline',ownerA,{expectedVersion:scheduled.json().assignment.version,dueAt:null,assigneeUserId:ownerB.id})).statusCode,422);
  const cleared=await inject('PATCH',assignmentPath+'/deadline',ownerA,{expectedVersion:scheduled.json().assignment.version,dueAt:null});
  assert.equal(cleared.statusCode,200,cleared.body);
  assert.equal(cleared.json().assignment.dueAt,null);
  const brief={expectedVersion:cleared.json().assignment.version,title:'Updated training project',instructions:'Review system logs and document the observed evidence.'};
  assert.equal((await inject('PATCH',assignmentPath+'/brief',viewer,brief)).statusCode,403);
  assert.equal((await inject('PATCH',assignmentPath+'/brief',ownerB,brief)).statusCode,404);
  assert.equal((await inject('PATCH',assignmentPath+'/brief',ownerA,{...brief,assigneeUserId:ownerB.id})).statusCode,422);
  const changedBrief=await inject('PATCH',assignmentPath+'/brief',ownerA,brief);
  assert.equal(changedBrief.statusCode,200,changedBrief.body);assert.match(String(changedBrief.headers['cache-control']),/no-store/);
  const currentBrief=changedBrief.json().assignment;
  assert.equal(currentBrief.version,brief.expectedVersion+1);assert.equal(currentBrief.title,brief.title);assert.equal(currentBrief.instructions,brief.instructions);
  for(const key of ['assigneeUserId','challengeId','challengeVersionNumber','status','dueAt','completedSessionId','completedAt'])assert.deepEqual(currentBrief[key],cleared.json().assignment[key]);
  const learnerBrief=await inject('GET',assignmentPath,viewer);
  assert.equal(learnerBrief.json().assignment.instructions,brief.instructions);assert.equal(learnerBrief.json().assignment.version,currentBrief.version);
  assert.equal((await inject('PATCH',assignmentPath+'/brief',ownerA,brief)).statusCode,409);
  assert.equal((await inject('PATCH',assignmentPath+'/brief',ownerA,{...brief,expectedVersion:currentBrief.version})).statusCode,409);
  const audits=await db.execute(sql`SELECT details FROM admin_audit_logs WHERE tenant_id=${ownerA.currentTenantId} AND action='faultlinelab_assignment_brief_changed'`);
  assert.equal(audits.rows.length,1);assert.ok(!JSON.stringify(audits.rows[0]).includes(brief.instructions));


  const transfer={expectedVersion:currentBrief.version,assigneeUserId:ownerA.id,confirmUnstartedTransfer:true};
  assert.equal((await inject('PATCH',assignmentPath+'/learner',viewer,transfer)).statusCode,403);
  assert.equal((await inject('PATCH',assignmentPath+'/learner',ownerA,{...transfer,assigneeUserId:ownerB.id})).statusCode,409);
  const transferred=await inject('PATCH',assignmentPath+'/learner',ownerA,transfer);
  assert.equal(transferred.statusCode,200,transferred.body);
  assert.equal(transferred.json().assignment.assigneeUserId,ownerA.id);
  assert.equal(transferred.json().assignment.version,currentBrief.version+1);
  assert.equal((await inject('GET',assignmentPath,viewer)).statusCode,404);
  assert.equal((await inject('PATCH',assignmentPath+'/learner',ownerA,transfer)).statusCode,409);
  for(const key of ['challengeId','challengeVersionNumber','status','dueAt','title','instructions'])assert.deepEqual(transferred.json().assignment[key],currentBrief[key]);
  const startTransfer={mode:'assignment',assignmentId,clientStartKey:randomUUID()};
  const newAttempt=await inject('POST','/v1/modules/faultlinelab/sessions',ownerA,startTransfer);
  assert.equal(newAttempt.statusCode,201,newAttempt.body);
  const attemptRows=await db.execute(sql`SELECT user_id,assignment_id FROM faultlinelab_sessions WHERE tenant_id=${ownerA.currentTenantId} AND assignment_id=${assignmentId}`);
  assert.equal(attemptRows.rows.length,1);assert.equal(attemptRows.rows[0].user_id,ownerA.id);
  assert.equal((await inject('GET',assignmentPath,ownerA)).json().assignment.status,'in_progress');
  assert.equal((await inject('PATCH',assignmentPath+'/learner',ownerA,{...transfer,expectedVersion:transferred.json().assignment.version+1,assigneeUserId:viewer.id})).statusCode,409);

  const draftResponse = await inject(
    'POST',
    '/v1/modules/faultlinelab/authoring/challenges',
    ownerA,
    {
      slug: 'phase10a-private-lab',
      title: 'Phase 10A Private Lab',
      category: source.category,
      difficulty: source.difficulty,
      content: source.content,
      scope: 'personal',
      changeNote: 'Acceptance-test authoring fixture',
    },
  );
  assert.equal(draftResponse.statusCode, 201, draftResponse.body);
  const draft = draftResponse.json().challenge;
  assert.equal(
    (await inject('GET', `/v1/modules/faultlinelab/challenges/${draft.id}`, ownerB)).statusCode,
    404,
  );
  const staleUpdate = await inject(
    'PATCH',
    `/v1/modules/faultlinelab/authoring/challenges/${draft.id}`,
    ownerA,
    { expectedVersion: 99, content: source.content },
  );
  assert.equal(staleUpdate.statusCode, 409, staleUpdate.body);
  assert.equal(staleUpdate.json().code, 'FAULTLINE_VERSION_CONFLICT');
  const authorPath=`/v1/modules/faultlinelab/authoring/challenges/${draft.id}`;
  const nextContent={...source.content,description:source.content.description+' Reviewed draft revision.'};
  const revised=await inject('PATCH',authorPath,ownerA,{expectedVersion:draft.version,content:nextContent,changeNote:'Review changed briefing'});
  assert.equal(revised.statusCode,200,revised.body);
  const exactPath=authorPath+'/revisions/1?expectedChallengeVersion='+revised.json().challenge.version;
  const historical=await inject('GET',exactPath,ownerA);assert.equal(historical.statusCode,200,historical.body);assert.equal(historical.headers['cache-control'],'no-store');
  assert.equal(historical.json().revision.contentSha256,faultlineContentHash(source.content));assert.deepEqual(historical.json().revision.content,source.content);
  assert.equal((await inject('GET',exactPath,viewer)).statusCode,403);assert.equal((await inject('GET',exactPath,ownerB)).statusCode,404);
  assert.equal((await inject('GET',authorPath+'/revisions/1?expectedChallengeVersion='+draft.version,ownerA)).statusCode,409);
  const duplicate=await inject('PATCH',authorPath,ownerA,{expectedVersion:revised.json().challenge.version,content:historical.json().revision.content,changeNote:'Exact existing historical content'});
  assert.equal(duplicate.statusCode,409,duplicate.body);
  const restored=await inject('PATCH',authorPath,ownerA,{expectedVersion:revised.json().challenge.version,content:{...historical.json().revision.content,description:source.content.description+' Recovered and clarified.'},changeNote:'Restore and revise historical content'});
  assert.equal(restored.statusCode,200,restored.body);assert.equal(restored.json().challenge.currentVersionNumber,3);
  assert.notEqual(restored.json().contentHash,historical.json().revision.contentSha256);assert.equal(restored.json().challenge.status,'draft');
  const fork=await inject('POST','/v1/modules/faultlinelab/authoring/challenges',ownerA,{slug:'phase10a-recovered-fork',title:'Recovered personal copy',category:source.category,difficulty:source.difficulty,content:historical.json().revision.content,scope:'personal',changeNote:'Exact earlier content recovered into separate draft'});
  assert.equal(fork.statusCode,201,fork.body);assert.equal(fork.json().contentHash,historical.json().revision.contentSha256);assert.equal(fork.json().challenge.status,'draft');
  const unchangedPrior=await inject('GET',authorPath+'/revisions/2?expectedChallengeVersion='+restored.json().challenge.version,ownerA);
  assert.equal(unchangedPrior.statusCode,200,unchangedPrior.body);assert.equal(unchangedPrior.json().revision.content.description,nextContent.description);


  await assert.rejects(
    db.execute(sql`
      UPDATE faultlinelab_session_actions SET output='tampered'
      WHERE tenant_id=${ownerA.currentTenantId} AND session_id=${sessionId}
    `),
    (error: any) => error?.cause?.code === '55000' || error?.code === '55000',
  );

  const progress = await inject('GET', '/v1/modules/faultlinelab/progress', ownerA);
  assert.equal(progress.statusCode, 200, progress.body);
  assert.equal(progress.json().progress.attemptsCompleted, 1);
  assert.equal(progress.json().progress.challengesSolved, 1);

  await app.close();
  app = await buildApp();
  const persisted = await inject('GET', `/v1/modules/faultlinelab/sessions/${sessionId}`, ownerA);
  assert.equal(persisted.statusCode, 200, persisted.body);
  assert.equal(persisted.json().session.state, 'completed');
  assert.equal(persisted.json().submission.id, session.submission.id);
});

test('an imported workflow draft stays private and unpublishable until a trainer saves a reviewed revision', async () => {
  const source = FAULTLINELAB_STARTER_CHALLENGES[0]!;
  const imported = await db.execute(sql`
    INSERT INTO faultlinelab_challenges(
      tenant_id,owner_user_id,scope,slug,title,category,difficulty,status,
      current_version_number,created_by_user_id,updated_by_user_id
    ) VALUES (
      ${ownerA.currentTenantId},${ownerA.id},'tenant',${`imported-review-${randomUUID().slice(0,8)}`},
      'Imported workflow review gate',${source.category},${source.difficulty},'draft',1,${ownerA.id},${ownerA.id}
    ) RETURNING id,version,status
  `);
  const challengeId = String(imported.rows[0].id);
  await db.execute(sql`
    INSERT INTO faultlinelab_challenge_versions(
      tenant_id,challenge_id,version_number,content,content_sha256,validation,change_note,created_by_user_id
    ) VALUES (
      ${ownerA.currentTenantId},${challengeId},1,${JSON.stringify(source.content)}::jsonb,
      ${faultlineContentHash(source.content)},
      ${JSON.stringify({
        valid:false,
        errors:[{ code:'FAULTLINE_IMPORTED_DRAFT_REVIEW_REQUIRED',path:'content',message:'Trainer review required.' }],
        warnings:[],
        importedWorkflowDraft:true,
        requiresAuthorReview:true,
        structuralValidationPassed:true,
      })}::jsonb,
      'Imported workflow draft',${ownerA.id}
    )
  `);

  const authoring = await inject('GET', `/v1/modules/faultlinelab/authoring/challenges/${challengeId}`, ownerA);
  assert.equal(authoring.statusCode,200,authoring.body);
  assert.equal(authoring.json().challenge.status,'draft');
  assert.equal(authoring.json().content.description,source.content.description);
  assert.equal(
    (await inject('GET', `/v1/modules/faultlinelab/authoring/challenges/${challengeId}`, ownerB)).statusCode,
    404,
  );

  const blocked = await inject('POST', `/v1/modules/faultlinelab/authoring/challenges/${challengeId}/publish`, ownerA, {
    expectedVersion:Number(imported.rows[0].version),
    versionNumber:1,
  });
  assert.equal(blocked.statusCode,422,blocked.body);
  assert.equal(blocked.json().code,'FAULTLINE_IMPORTED_DRAFT_REVIEW_REQUIRED');

  const reviewedContent = {
    ...source.content,
    briefing: `${source.content.briefing}\n\nTRAINER REVIEW: Compared with the approved source record; private details and instructional framing were checked.`,
  };
  const reviewed = await inject('PATCH', `/v1/modules/faultlinelab/authoring/challenges/${challengeId}`, ownerA, {
    expectedVersion:Number(imported.rows[0].version),
    content:reviewedContent,
    changeNote:'Trainer compared the draft with the approved source record.',
  });
  assert.equal(reviewed.statusCode,200,reviewed.body);
  assert.equal(reviewed.json().challenge.currentVersionNumber,2);
  assert.equal(reviewed.json().validation.valid,true);

  const published = await inject('POST', `/v1/modules/faultlinelab/authoring/challenges/${challengeId}/publish`, ownerA, {
    expectedVersion:Number(reviewed.json().challenge.version),
    versionNumber:2,
  });
  assert.equal(published.statusCode,200,published.body);
  assert.equal(published.json().challenge.status,'published');
});
