import { test } from 'node:test';
import assert from 'node:assert/strict';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

const church = 'church-ops', construction = 'permit-warranty';
const endpoint = (slug: string) => '/v1/modules/' + slug + '/industry-operations';

test('church service coverage and construction job closeout are durable, authorized native workflows', async () => {
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'operatoros-church-construction-industry-test-only';
  const fastify = (await import('fastify')).default;
  const cookie = (await import('@fastify/cookie')).default;
  const { signToken } = await import('../src/lib/auth.js');
  const { registerIndustryOperationsRoutes } = await import('../src/routes/industry-operations-routes.js');
  const users: Awaited<ReturnType<typeof createTestUser>>[] = [];
  const modules: Awaited<ReturnType<typeof createTestModule>>[] = [];
  const app = fastify();
  try {
    const owner = await createTestUser(); users.push(owner);
    const other = await createTestUser(); users.push(other);
    for (const slug of [church, construction]) {
      const module = await createTestModule(slug); modules.push(module);
      await db.insert(tenantModules).values(users.map(user => ({
        tenantId: user.currentTenantId, moduleId: module.id, status: 'enabled' as const, source: 'admin' as const, allowAllMembers: true,
      })));
    }
    const headers = (u: typeof owner) => ({
      authorization: 'Bearer ' + signToken({ userId: u.id, email: u.email, role: u.role, tokenVersion: u.tokenVersion, sessionType: 'platform' }),
      'x-tenant-id': u.currentTenantId,
    });
    await app.register(cookie);
    await registerIndustryOperationsRoutes(app);
    await app.ready();

    const post = (slug: string, kind: string, title: string, data: Record<string, unknown>, u = owner) =>
      app.inject({ method: 'POST', url: endpoint(slug), headers: headers(u), payload: { kind, title, data } });
    const patch = (slug: string, row: { id: string; version: number }, payload: Record<string, unknown>, u = owner) =>
      app.inject({ method: 'PATCH', url: endpoint(slug) + '/' + row.id, headers: headers(u), payload: { ...payload, expectedVersion: row.version } });
    const list = (slug: string, u = owner) => app.inject({ method: 'GET', url: endpoint(slug), headers: headers(u) });
    function check(result: { statusCode: number; body: string; json: () => any }, status: number) {
      assert.equal(result.statusCode, status, result.body);
      return result.json();
    }

    const [legacy] = await db.insert(moduleWorkflowItems).values({
      tenantId: owner.currentTenantId, createdByUserId: owner.id, moduleSlug: church, itemType: 'service_readiness',
      title: 'Earlier v2 intake', status: 'planning', data: { serviceDate: '2027-01-03', roleCoverage: 'Historical intake only.' },
    }).returning();
    check(await patch(church, legacy, { title: 'Wrong generation' }), 404);
    const details = { date: '2027-01-10', time: '09:30', location: 'Main sanctuary', handoff: 'Open the west entrance.' };
    check(await post(church, 'service', 'Sunday gathering', { ...details, date: '2027-02-29' }), 400);
    const service = check(await post(church, 'service', 'Sunday gathering', details), 201);
    const volunteer = check(await post(church, 'volunteer', 'Taylor Example', { team: 'Hospitality', roleNotes: 'Trained for door coverage.' }), 201);
    const opening = { serviceId: service.id, assignment: '', handoff: 'Pick up sign-in sheet.' };
    check(await post(church, 'coverage', 'West door greeter', opening, other), 404);
    const slot = check(await post(church, 'coverage', 'West door greeter', opening), 201);
    check(await patch(church, slot, { status: 'confirmed' }), 409);
    check(await patch(church, slot, { status: 'assigned' }), 409);
    const assigned = check(await patch(church, slot, { status: 'assigned', data: { assignment: volunteer.title, volunteerId:volunteer.id } }), 200);
    assert.equal(check(await patch(church, slot, { status: 'assigned', data: { assignment: 'Stale name' } }), 409).code, 'INDUSTRY_VERSION_CONFLICT');
    check(await patch(church, assigned, { status: 'confirmed' }, other), 404);
    const confirmed = check(await patch(church, assigned, { status: 'confirmed' }), 200);
    const records = check(await list(church), 200).records as Array<{ id: string; status: string; data: Record<string, unknown> }>;
    assert.equal(records.some(row => row.id === legacy.id), false);
    assert.equal(records.find(row => row.id === confirmed.id)?.status, 'confirmed');
    assert.equal(records.find(row => row.id === service.id)?.data.handoff, details.handoff);
    assert.deepEqual(check(await list(church, other), 200).records, []);
    const substitute = check(await post(church,'volunteer','Riley Example',{team:'Hospitality',roleNotes:''}),201);
    const foreign = check(await post(church,'volunteer','Riley Example',{team:'Hospitality',roleNotes:''},other),201);
    check(await patch(church,confirmed,{status:'assigned',data:{assignment:foreign.title,volunteerId:foreign.id}}),404);
    const replacement = check(await patch(church,confirmed,{status:'assigned',data:{assignment:substitute.title,volunteerId:substitute.id}}),200);
    check(await patch(church,confirmed,{status:'confirmed'}),409);
    const signedReplacement = check(await patch(church,replacement,{status:'confirmed'}),200);
    const receipts = check(await list(church),200).records.filter((r: any) => r.kind === 'coverage_receipt' && r.data.coverageId === slot.id).sort((a:any,b:any) => a.data.version-b.data.version);
    assert.deepEqual(receipts.map((r:any) => [r.data.fromStatus,r.data.toStatus,r.data.previous,r.data.replacement,r.data.version]),[
      ['open','assigned','',volunteer.title,assigned.version],['assigned','confirmed',volunteer.title,volunteer.title,confirmed.version],
      ['confirmed','assigned',volunteer.title,substitute.title,replacement.version],['assigned','confirmed',substitute.title,substitute.title,signedReplacement.version],
    ]);
    assert.equal(receipts[2].data.previousVolunteerId,volunteer.id);
    assert.equal(receipts[2].data.replacementVolunteerId,substitute.id);
    const cue = check(await post(church,'service_cue','Open west doors',{serviceId:service.id,time:'09:10',owner:'Hospitality lead',instruction:'Welcome families at the west entrance.'}),201);
    const doneCue = check(await patch(church,cue,{status:'done'}),200);
    assert.equal(check(await list(church),200).records.find((r:any) => r.id === doneCue.id).status,'done');
    check(await post(church,'coverage_receipt','Fabricated confirmation',receipts[0].data),400);
    check(await patch(church,receipts[0],{title:'Supersede prior confirmation'}),404);

    const project = check(await post(construction, 'project', 'Mill renovation', { site: 'Example Industrial Park', owner: 'General contractor', targetDate: '2027-03-20' }), 201);
    const permit = check(await post(construction, 'permit', 'Building permit', { projectId: project.id, authority: 'Town office', number: '', nextDate: '2027-02-13', note: '' }), 201);
    const submitted = check(await patch(construction, permit, { status: 'submitted' }), 200);
    check(await patch(construction, submitted, { status: 'issued' }), 409);
    const issued = check(await patch(construction, submitted, { status: 'issued', data: { number: 'P-2027-18' } }), 200);
    const inspection = check(await post(construction, 'inspection', 'Final inspection', { permitId: issued.id, date: '2027-03-01', inspector: 'Town office', result: '' }), 201);
    check(await patch(construction, inspection, { status: 'failed' }), 409);
    const failed = check(await patch(construction, inspection, { status: 'failed', data: { result: 'Correct the door closer.' } }), 200);
    const observation = { inspectionId:failed.id, observed:'2027-03-01',category:'photo_reference',observation:'Adjust closer to latch.',reference:'FIELD-PHOTO-041' };
    check(await post(construction,'inspection_evidence','Missing file reference',{...observation,reference:''}),409);
    check(await post(construction,'inspection_evidence','Cross-project attachment',observation,other),404);
    const evidence = check(await post(construction,'inspection_evidence','Original door closer',observation),201);
    check(await patch(construction,evidence,{title:'Rewrite the original record'}),409);
    const reinspect = check(await patch(construction, failed, { status: 'scheduled', data: { date: '2027-03-03' } }), 200);
    const passed = check(await patch(construction, reinspect, { status: 'passed', data: { result: 'Corrected door closer; passed.' } }), 200);
    const turnover = check(await post(construction, 'closeout', 'Owner handoff', { projectId: project.id, due: '2027-03-10', signedBy: '', note: 'Handoff checklist ref C-1' }), 201);
    check(await patch(construction, turnover, { status: 'signed' }), 409);
    const signed = check(await patch(construction, turnover, { status: 'signed', data: { signedBy: 'Fictional project owner' } }), 200);
    const term = {projectId:project.id, starts:'2027-03-10',expires:'2028-03-10',provider:'Example Door Co.',reference:'BINDER-4',terms:'Workmanship; notify doors team within 30 days.'};
    check(await post(construction,'warranty_term','Door closer guarantee',{...term,expires:'2027-01-01'}),409);
    const coverageTerm = check(await post(construction,'warranty_term','Door closer guarantee',term),201);
    const warranty = check(await post(construction, 'warranty', 'Door alignment callback', {
      projectId: project.id, reported: '2027-03-22', due: '2027-03-24', contact: 'Door specialist', note: 'Door rubs jamb.', resolution: '',
    }), 201);
    const scheduled = check(await patch(construction, warranty, { status: 'scheduled' }), 200);
    const fixed = check(await patch(construction, scheduled, { status: 'resolved', data: { resolution: 'Aligned hinges and checked clearances.' } }), 200);
    const result = check(await list(construction), 200).records as Array<{ id: string; status: string; data: Record<string, unknown> }>;
    assert.equal(result.find(row => row.id === issued.id)?.data.number, 'P-2027-18');
    assert.equal(result.find(row => row.id === passed.id)?.data.date, '2027-03-03');
    assert.equal(result.find(row => row.id === evidence.id)?.data.inspectionId, passed.id);
    assert.equal(result.find(row => row.id === evidence.id)?.data.reference, 'FIELD-PHOTO-041');
    assert.equal(result.find(row => row.id === signed.id)?.data.signedBy, 'Fictional project owner');
    assert.equal(result.find(row => row.id === fixed.id)?.data.note, 'Door rubs jamb.');
    assert.equal(result.find(row => row.id === coverageTerm.id)?.data.reference,'BINDER-4');
    assert.equal(result.find(row => row.id === fixed.id)?.data.resolution, 'Aligned hinges and checked clearances.');
    assert.deepEqual(check(await list(construction, other), 200).records, []);
  } finally {
    await app.close();
    const ids = users.map(user => user.currentTenantId);
    if (ids.length) {
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId, ids));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId, ids));
      if (modules.length) await db.delete(tenantModules).where(and(
        inArray(tenantModules.tenantId, ids), inArray(tenantModules.moduleId, modules.map(module => module.id)),
      ));
    }
    for (const user of users) await cleanupUser(user.id);
    for (const module of modules) await cleanupModule(module.id);
  }
});
