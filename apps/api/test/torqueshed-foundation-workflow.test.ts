process.env.SESSION_SECRET ||= 'operatoros-torqueshed-foundation-test-v1';
process.env.APP_ENV ||= 'test';
process.env.NODE_ENV ||= 'test';

import { after, before, test } from 'node:test';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../src/db.js';
import { modules, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import {
  cleanupModule,
  cleanupUser,
  createTestModule,
  createTestUser,
  ensureSchemaReady,
} from './_setup.js';

let app: any;
let ownerA: any;
let ownerB: any;
let member: any;
let viewer: any;
let moduleRow: any;
let moduleCreated = false;
let signToken: typeof import('../src/lib/auth.js').signToken;

function headers(actor: any, extra: Record<string, string> = {}) {
  const tenantId = actor === ownerB ? ownerB.currentTenantId : ownerA.currentTenantId;
  return {
    authorization: `Bearer ${signToken({ userId: actor.id, email: actor.email, role: actor.role, tokenVersion: actor.tokenVersion, sessionType: 'platform' })}`,
    'x-tenant-id': tenantId,
    ...extra,
  };
}

async function inject(
  method: string,
  url: string,
  actor: any,
  payload?: unknown,
  extra: Record<string, string> = {},
) {
  return app.inject({
    method,
    url,
    headers: headers(actor, extra),
    ...(payload === undefined ? {} : { payload }),
  });
}

async function buildApp() {
  const Fastify = (await import('fastify')).default;
  const cookie = (await import('@fastify/cookie')).default;
  const { registerTorqueShedRoutes } = await import('../src/routes/torqueshed-routes.js');
  const { registerTorqueAssistRoutes } = await import('../src/routes/torque-assist-routes.js');
  const instance = Fastify();
  await instance.register(cookie);
  await registerTorqueShedRoutes(instance);
  await registerTorqueAssistRoutes(instance);
  await instance.ready();
  return instance;
}

before(async () => {
  await ensureSchemaReady();
  ({ signToken } = await import('../src/lib/auth.js'));
  ownerA = await createTestUser();
  ownerB = await createTestUser();
  member = await createTestUser();
  viewer = await createTestUser();
  [moduleRow] = await db.select().from(modules).where(eq(modules.slug, 'torqueshed')).limit(1);
  if (!moduleRow) {
    moduleRow = await createTestModule('torqueshed');
    moduleCreated = true;
  }
  await db.insert(tenantUsers).values([
    { tenantId: ownerA.currentTenantId, userId: member.id, role: 'member' },
    { tenantId: ownerA.currentTenantId, userId: viewer.id, role: 'member' },
  ]);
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
  await db.insert(tenantUserModuleAccess).values([
    {
      tenantId: ownerA.currentTenantId,
      userId: member.id,
      moduleId: moduleRow.id,
      accessLevel: 'user',
    },
    {
      tenantId: ownerA.currentTenantId,
      userId: viewer.id,
      moduleId: moduleRow.id,
      accessLevel: 'viewer',
    },
  ]);
  app = await buildApp();
});

after(async () => {
  if (app) await app.close();
  for (const actor of [ownerA, ownerB]) {
    if (!actor) continue;
    const tenantId = String(actor.currentTenantId).replaceAll("'", "''");
    for (const table of [
      'shared_attachment_blobs',
      'shared_jobs',
      'shared_attachments',
      'shared_idempotency_keys',
      'torqueshed_assist_rate_windows',
      'torqueshed_ai_provider_circuits',
      'torqueshed_assist_requests',
      'operatoros_token_purchase_intents',
      'torqueshed_diagnostic_entries',
      'torqueshed_diagnostic_trouble_codes',
      'torqueshed_diagnostic_sessions',
      'torqueshed_service_parts',
      'torqueshed_service_records',
      'torqueshed_mileage_events',
      'torqueshed_service_reminders',
      'torqueshed_build_tasks',
      'torqueshed_build_stages',
      'torqueshed_builds',
      'torqueshed_diagnostic_templates',
      'torqueshed_vendors',
      'torqueshed_migration_refs',
      'torqueshed_vehicles',
      'activity_feed',
    ]) {
      try {
        await db.execute(sql.raw(`DELETE FROM ${table} WHERE tenant_id = '${tenantId}'`));
      } catch {}
    }
  }
  if (moduleRow && ownerA && ownerB) {
    const tenantIds = [ownerA.currentTenantId, ownerB.currentTenantId];
    await db
      .delete(tenantUserModuleAccess)
      .where(
        and(
          eq(tenantUserModuleAccess.moduleId, moduleRow.id),
          inArray(tenantUserModuleAccess.tenantId, tenantIds),
        ),
      );
    await db
      .delete(tenantModules)
      .where(
        and(eq(tenantModules.moduleId, moduleRow.id), inArray(tenantModules.tenantId, tenantIds)),
      );
  }
  for (const actor of [viewer, member, ownerA, ownerB]) if (actor) await cleanupUser(actor.id);
  if (moduleRow && moduleCreated) await cleanupModule(moduleRow.id);
});

test('TorqueShed completes a durable garage-to-repair diagnostic workflow with ownership and tenant isolation', async () => {
  const vehicleResponse = await inject('POST', '/v1/modules/torqueshed/vehicles', ownerA, {
    nickname: 'Trail Ranger',
    year: 1997,
    make: 'Ford',
    model: 'Ranger',
    trim: 'XLT',
    engine: '4.0L V6',
    transmission: '5-speed manual',
    drivetrain: '4WD',
    currentMileage: 181200,
    vin: '1FTCR15X0VTA12345',
    visibility: 'private',
  });
  assert.equal(vehicleResponse.statusCode, 201, vehicleResponse.body);
  let vehicle = vehicleResponse.json();
  assert.equal(vehicle.vinMasked, '***********A12345');
  assert.ok(!vehicleResponse.body.includes('1FTCR15X0VTA12345'));
  assert.equal(vehicle.version, 1);

  const vinStorage = await db.execute(
    sql`SELECT vin_sha256, vin_last6, to_jsonb(v.*)::text AS serialized FROM torqueshed_vehicles v WHERE tenant_id=${ownerA.currentTenantId} AND id=${vehicle.id}`,
  );
  assert.equal(String(vinStorage.rows[0]!.vin_sha256).length, 64);
  assert.equal(vinStorage.rows[0]!.vin_last6, 'A12345');
  assert.ok(!String(vinStorage.rows[0]!.serialized).includes('1FTCR15X0VTA12345'));

  const privateRead = await inject('GET', `/v1/modules/torqueshed/vehicles/${vehicle.id}`, member);
  assert.equal(privateRead.statusCode, 404, privateRead.body);
  const foreignRead = await inject('GET', `/v1/modules/torqueshed/vehicles/${vehicle.id}`, ownerB);
  assert.equal(foreignRead.statusCode, 404, foreignRead.body);
  const viewerWrite = await inject('POST', '/v1/modules/torqueshed/vehicles', viewer, {
    year: 2000,
    make: 'Denied',
    model: 'Vehicle',
  });
  assert.equal(viewerWrite.statusCode, 403, viewerWrite.body);

  const shareVehicle = await inject(
    'PATCH',
    `/v1/modules/torqueshed/vehicles/${vehicle.id}`,
    ownerA,
    { expectedVersion: vehicle.version, visibility: 'tenant' },
  );
  assert.equal(shareVehicle.statusCode, 200, shareVehicle.body);
  vehicle = shareVehicle.json();
  assert.equal(vehicle.version, 2);
  const staleVehicle = await inject(
    'PATCH',
    `/v1/modules/torqueshed/vehicles/${vehicle.id}`,
    ownerA,
    { expectedVersion: 1, nickname: 'Stale edit' },
  );
  assert.equal(staleVehicle.statusCode, 409, staleVehicle.body);
  assert.equal(
    (await inject('GET', `/v1/modules/torqueshed/vehicles/${vehicle.id}`, member)).statusCode,
    200,
  );

  const mileageHeaders = { 'idempotency-key': 'phase7-mileage-ranger-001' };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const mileage = await inject(
      'POST',
      `/v1/modules/torqueshed/vehicles/${vehicle.id}/mileage-events`,
      ownerA,
      { mileage: 181250, source: 'maintenance' },
      mileageHeaders,
    );
    assert.equal(mileage.statusCode, 201, mileage.body);
  }
  const mileageCount = await db.execute(
    sql`SELECT COUNT(*)::int AS count FROM torqueshed_mileage_events WHERE tenant_id=${ownerA.currentTenantId} AND vehicle_id=${vehicle.id}`,
  );
  assert.equal(mileageCount.rows[0]!.count, 1);

  const vendorResponse = await inject('POST', '/v1/modules/torqueshed/vendors', ownerA, {
    name: 'Northside Parts',
    phone: '555-0100',
  });
  assert.equal(vendorResponse.statusCode, 201, vendorResponse.body);
  const vendor = vendorResponse.json();
  const serviceResponse = await inject(
    'POST',
    `/v1/modules/torqueshed/vehicles/${vehicle.id}/service-records`,
    ownerA,
    {
      vendorId: vendor.id,
      kind: 'maintenance',
      title: 'Engine oil and filter',
      description: '5W-30 synthetic and inspection',
      mileage: 181250,
      laborMinutes: 35,
      laborCostMinor: 3500,
      partsCostMinor: 4899,
      status: 'completed',
      parts: [
        {
          name: 'Oil filter',
          manufacturer: 'Motorcraft',
          partNumber: 'FL-1A',
          quantity: 1,
          unitCostMinor: 899,
        },
      ],
    },
    { 'idempotency-key': 'phase7-service-ranger-001' },
  );
  assert.equal(serviceResponse.statusCode, 201, serviceResponse.body);
  const service = serviceResponse.json();
  assert.equal(service.partsCostMinor, 4899);
  const partCount = await db.execute(
    sql`SELECT COUNT(*)::int AS count FROM torqueshed_service_parts WHERE tenant_id=${ownerA.currentTenantId} AND service_record_id=${service.id}`,
  );
  const partRoute=`/v1/modules/torqueshed/vehicles/${vehicle.id}/service-records/${service.id}/parts`;
  const partsRead=await inject('GET',partRoute,ownerA);assert.equal(partsRead.statusCode,200,partsRead.body);assert.deepEqual(partsRead.json().parts.map((p:any)=>[p.name,p.manufacturer,p.partNumber,p.quantity,p.unitCostMinor]),[['Oil filter','Motorcraft','FL-1A',1,899]]);assert.equal(partsRead.json().serviceId,service.id);assert.equal(partsRead.json().vehicleId,vehicle.id);
  assert.equal((await inject('GET',partRoute,member)).statusCode,404);assert.equal((await inject('GET',partRoute,ownerB)).statusCode,404);assert.equal((await inject('GET',partRoute.replace(service.id,randomUUID()),ownerA)).statusCode,404);
  assert.equal(partCount.rows[0]!.count, 1);
  const correctionPath=partRoute.replace('/parts','/cost-corrections'),correctionCommand=correctionPath+'/'+randomUUID(),correction={expectedVersion:service.version,laborMinutes:40,laborCostMinor:4000,partsCostMinor:4899,otherCostMinor:null,reference:'INVOICE-REV-1',reason:'Verified corrected technician time',reviewed:true};
  assert.equal((await inject('PUT',correctionCommand,member,correction)).statusCode,404);assert.equal((await inject('PUT',correctionCommand,ownerB,correction)).statusCode,404);assert.equal((await inject('PUT',correctionCommand,viewer,correction)).statusCode,403);
  const corrected=await inject('PUT',correctionCommand,ownerA,correction);assert.equal(corrected.statusCode,201,corrected.body);assert.equal(corrected.json().previous.laborMinutes,35);assert.equal(corrected.json().previous.laborCostMinor,3500);assert.deepEqual((await inject('PUT',correctionCommand,ownerA,correction)).json(),corrected.json());assert.equal((await inject('PUT',correctionCommand,ownerA,{...correction,laborCostMinor:999})).statusCode,409);
  const history=await inject('GET',correctionPath,ownerA);assert.equal(history.statusCode,200,history.body);assert.deepEqual(history.json().corrections,[corrected.json()]);assert.equal((await inject('GET',correctionPath,member)).statusCode,404);const correctedVehicle=await inject('GET',`/v1/modules/torqueshed/vehicles/${vehicle.id}`,ownerA);const currentService=correctedVehicle.json().serviceRecords.find((r:any)=>r.id===service.id);assert.equal(currentService.laborCostMinor,4000);assert.equal(currentService.mileage,service.mileage);assert.equal(currentService.status,'completed');assert.deepEqual((await inject('GET',partRoute,ownerA)).json(),partsRead.json());


  const reminderResponse = await inject(
    'POST',
    `/v1/modules/torqueshed/vehicles/${vehicle.id}/reminders`,
    ownerA,
    { title: 'Next oil service', dueMileage: 186250, intervalMiles: 5000 },
  );
  assert.equal(reminderResponse.statusCode, 201, reminderResponse.body);

  const buildResponse = await inject('POST', '/v1/modules/torqueshed/builds', ownerA, {
    vehicleId: vehicle.id,
    title: 'Trail reliability build',
    budgetMinor: 250000,
    visibility: 'tenant',
  });
  assert.equal(buildResponse.statusCode, 201, buildResponse.body);
  const build = buildResponse.json();
  const stageResponse = await inject(
    'POST',
    `/v1/modules/torqueshed/builds/${build.id}/stages`,
    ownerA,
    { title: 'Fuel system', position: 1 },
  );
  assert.equal(stageResponse.statusCode, 201, stageResponse.body);
  const stage = stageResponse.json();
  const taskResponse = await inject(
    'POST',
    `/v1/modules/torqueshed/builds/${build.id}/tasks`,
    ownerA,
    { stageId: stage.id, title: 'Verify fuel pressure under load', costMinor: 12500 },
  );
  assert.equal(taskResponse.statusCode, 201, taskResponse.body);
  const task = taskResponse.json();
  const nextStageResponse=await inject('POST',`/v1/modules/torqueshed/builds/${build.id}/stages`,ownerA,{title:'Road verification',position:2});assert.equal(nextStageResponse.statusCode,201,nextStageResponse.body);const nextStage=nextStageResponse.json();
  const sequencePath=`/v1/modules/torqueshed/builds/${build.id}/stage-sequence`,sequence={expectedBuildVersion:build.version,stages:[{id:nextStage.id,version:nextStage.version},{id:stage.id,version:stage.version}]};
  assert.equal((await inject('PUT',sequencePath,member,sequence)).statusCode,409);assert.equal((await inject('PUT',sequencePath,ownerB,sequence)).statusCode,409);assert.equal((await inject('PUT',sequencePath,viewer,sequence)).statusCode,403);
  assert.equal((await inject('PUT',sequencePath,ownerA,{...sequence,stages:[sequence.stages[0],sequence.stages[0]]})).statusCode,400);
  const reordered=await inject('PUT',sequencePath,ownerA,sequence);assert.equal(reordered.statusCode,200,reordered.body);assert.deepEqual(reordered.json().stages.map((r:any)=>[r.id,r.position,r.status]),[[nextStage.id,0,'open'],[stage.id,1,'open']]);assert.equal((await inject('PUT',sequencePath,ownerA,sequence)).statusCode,409);
  const orderedRead=await inject('GET',`/v1/modules/torqueshed/builds/${build.id}`,ownerA);assert.equal(orderedRead.statusCode,200,orderedRead.body);assert.deepEqual(orderedRead.json().stages.map((r:any)=>r.id),[nextStage.id,stage.id]);assert.equal(orderedRead.json().tasks.find((r:any)=>r.id===task.id).stageId,stage.id);
  const taskPath=`/v1/modules/torqueshed/build-tasks/${task.id}`,revision={expectedVersion:task.version,title:'Verify fuel pressure under road load',notes:'Revised test plan',dueAt:'2026-04-01T12:00:00.000Z',stageId:nextStage.id,costMinor:15000};
  assert.equal((await inject('PATCH',taskPath,member,revision)).statusCode,409);assert.equal((await inject('PATCH',taskPath,ownerB,revision)).statusCode,409);assert.equal((await inject('PATCH',taskPath,viewer,revision)).statusCode,403);
  assert.equal((await inject('PATCH',taskPath,ownerA,{...revision,stageId:randomUUID()})).statusCode,409);
  const revised=await inject('PATCH',taskPath,ownerA,revision);assert.equal(revised.statusCode,200,revised.body);assert.equal(revised.json().stageId,nextStage.id);assert.equal(revised.json().costMinor,15000);assert.equal(revised.json().status,'open');assert.equal(revised.json().currency,'USD');assert.equal((await inject('PATCH',taskPath,ownerA,revision)).statusCode,409);
  const reread=await inject('GET',`/v1/modules/torqueshed/builds/${build.id}`,ownerA);assert.equal(reread.statusCode,200,reread.body);assert.equal(reread.json().tasks.find((r:any)=>r.id===task.id).stageId,nextStage.id);
  const taskUpdate = await inject(
    'PATCH',
    `/v1/modules/torqueshed/build-tasks/${task.id}`,
    ownerA,
    { expectedVersion: revised.json().version, status: 'completed' },
  );
  assert.equal(taskUpdate.statusCode, 200, taskUpdate.body);
  assert.ok(taskUpdate.json().completedAt);
  assert.equal((await inject('PATCH',taskPath,ownerA,{...revision,expectedVersion:taskUpdate.json().version,costMinor:999})).statusCode,409);

  const diagnosticResponse = await inject('POST', '/v1/modules/torqueshed/diagnostics', ownerA, {
    vehicleId: vehicle.id,
    title: 'Lean bank one under load',
    customerConcern: 'Hesitation during warm acceleration',
    symptoms: 'Intermittent stumble above 2500 RPM',
    conditions: { coolantTemperatureF: 195, ambientTemperatureF: 82 },
    visibility: 'private',
  });
  assert.equal(diagnosticResponse.statusCode, 201, diagnosticResponse.body);
  let diagnostic = diagnosticResponse.json();
  assert.equal(
    (await inject('GET', `/v1/modules/torqueshed/diagnostics/${diagnostic.id}`, member)).statusCode,
    404,
  );
  const codeResponse = await inject(
    'POST',
    `/v1/modules/torqueshed/diagnostics/${diagnostic.id}/trouble-codes`,
    ownerA,
    {
      code: 'P0171',
      description: 'System too lean bank 1',
      freezeFrame: { rpm: 2680, shortTermFuelTrimPercent: 18.2 },
    },
  );
  assert.equal(codeResponse.statusCode, 201, codeResponse.body);
  const observedSource=codeResponse.json(),scanCommand=randomUUID(),scanPath=`/v1/modules/torqueshed/diagnostics/${diagnostic.id}/trouble-codes/${observedSource.id}/observations/${scanCommand}`,scanInput={expectedVersion:observedSource.version,observedStatus:'history',notes:'Observed history code on a repeat synthetic scan',reviewed:true};
  assert.equal((await inject('PUT',scanPath,viewer,scanInput)).statusCode,403);assert.equal((await inject('PUT',scanPath,member,scanInput)).statusCode,404);assert.equal((await inject('PUT',scanPath,ownerB,scanInput)).statusCode,404);assert.equal((await inject('PUT',scanPath,ownerA,{...scanInput,expectedVersion:2})).statusCode,409);
  const scan=await inject('PUT',scanPath,ownerA,scanInput);assert.equal(scan.statusCode,201,scan.body);assert.equal(scan.json().previousStatus,'active');const replayScan=await inject('PUT',scanPath,ownerA,scanInput);assert.equal(replayScan.statusCode,200,replayScan.body);assert.deepEqual(replayScan.json(),scan.json());assert.equal((await inject('PUT',scanPath,ownerA,{...scanInput,observedStatus:'cleared'})).statusCode,409);
  const readCode=await inject('GET',`/v1/modules/torqueshed/diagnostics/${diagnostic.id}`,ownerA);assert.equal(readCode.statusCode,200,readCode.body);assert.equal(readCode.json().codes.length,2);assert.equal(readCode.json().codes.find((r:any)=>r.id===observedSource.id).codeStatus,'active');assert.equal(readCode.json().codes.find((r:any)=>r.id===scan.json().observationId).codeStatus,'history');assert.equal(readCode.json().diagnostic.status,diagnostic.status);
  await db.execute(sql`DELETE FROM module_workflow_items WHERE tenant_id=${ownerA.currentTenantId} AND module_slug='torqueshed' AND item_type='private_torqueshed_trouble_code_observation_v1' AND id=${scanCommand}`);

  const measurementHeaders = { 'idempotency-key': 'phase7-diagnostic-pressure-001' };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const measurement = await inject(
      'POST',
      `/v1/modules/torqueshed/diagnostics/${diagnostic.id}/entries`,
      ownerA,
      {
        kind: 'measurement',
        title: 'Fuel pressure',
        valueNumeric: 35,
        unit: 'psi',
        referenceMin: 40,
        referenceMax: 55,
        outcome: 'Below specification under load',
      },
      measurementHeaders,
    );
    assert.equal(measurement.statusCode, attempt === 0 ? 201 : 200, measurement.body);
  }
  const hypothesis = await inject(
    'POST',
    `/v1/modules/torqueshed/diagnostics/${diagnostic.id}/entries`,
    ownerA,
    {
      kind: 'hypothesis',
      title: 'Weak fuel delivery',
      valueText: 'Pressure falls below specification under load.',
    },
    { 'idempotency-key': 'phase7-diagnostic-hypothesis-001' },
  );
  assert.equal(hypothesis.statusCode, 201, hypothesis.body);
  const attachment = await inject(
    'POST',
    `/v1/modules/torqueshed/diagnostics/${diagnostic.id}/attachments`,
    ownerA,
    {
      originalName: 'fuel-pressure.txt',
      declaredMimeType: 'text/plain',
      contentBase64: Buffer.from('35 psi under load').toString('base64'),
    },
  );
  assert.equal(attachment.statusCode, 201, attachment.body);

  const invalidTransition = await inject(
    'PATCH',
    `/v1/modules/torqueshed/diagnostics/${diagnostic.id}`,
    ownerA,
    { expectedVersion: diagnostic.version, status: 'resolved' },
  );
  assert.equal(invalidTransition.statusCode, 409, invalidTransition.body);
  for (const status of ['testing', 'repairing', 'verified', 'resolved']) {
    const update = await inject(
      'PATCH',
      `/v1/modules/torqueshed/diagnostics/${diagnostic.id}`,
      ownerA,
      {
        expectedVersion: diagnostic.version,
        status,
        ...(status === 'repairing'
          ? {
              confirmedCause: 'Restricted fuel delivery',
              repairPerformed: 'Replaced restricted filter',
            }
          : {}),
        ...(status === 'verified' ? { verification: 'Fuel pressure held 47 psi under load' } : {}),
        ...(status === 'resolved'
          ? { resolution: 'Warm acceleration verified without hesitation' }
          : {}),
      },
    );
    assert.equal(update.statusCode, 200, update.body);
    diagnostic = update.json();
  }
  const shareDiagnostic = await inject(
    'PATCH',
    `/v1/modules/torqueshed/diagnostics/${diagnostic.id}`,
    ownerA,
    { expectedVersion: diagnostic.version, visibility: 'tenant' },
  );
  assert.equal(shareDiagnostic.statusCode, 200, shareDiagnostic.body);
  diagnostic = shareDiagnostic.json();
  const memberDetail = await inject(
    'GET',
    `/v1/modules/torqueshed/diagnostics/${diagnostic.id}`,
    member,
  );
  assert.equal(memberDetail.statusCode, 200, memberDetail.body);
  assert.equal(memberDetail.json().timeline.length, 5);
  assert.equal(
    (
      await inject('POST', `/v1/modules/torqueshed/diagnostics/${diagnostic.id}/entries`, viewer, {
        kind: 'test',
        title: 'Denied',
        valueText: 'Denied',
      })
    ).statusCode,
    403,
  );
  assert.equal(
    (await inject('GET', `/v1/modules/torqueshed/diagnostics/${diagnostic.id}`, ownerB)).statusCode,
    404,
  );

  const template = await inject('POST', '/v1/modules/torqueshed/diagnostic-templates', ownerA, {
    name: 'Lean condition under load',
    concernPattern: 'Hesitation and positive trims',
    testPlan: [{ title: 'Capture freeze frame' }, { title: 'Measure fuel pressure' }],
    visibility: 'tenant',
  });
  assert.equal(template.statusCode, 201, template.body);
  assert.equal(
    (await inject('GET', '/v1/modules/torqueshed/diagnostic-templates', member)).json().templates
      .length,
    1,
  );
  const assistWithoutBalance = await inject(
    'POST',
    '/v1/modules/torqueshed/torque-assist',
    ownerA,
    { diagnosticSessionId: diagnostic.id },
    { 'idempotency-key': 'phase7-assist-no-balance-001' },
  );
  assert.equal(assistWithoutBalance.statusCode, 402, assistWithoutBalance.body);

  const dashboard = await inject('GET', '/v1/modules/torqueshed/dashboard', ownerA);
  assert.equal(dashboard.statusCode, 200, dashboard.body);
  assert.deepEqual(dashboard.json().metrics, {
    vehicles: 1,
    serviceRecords: 1,
    builds: 1,
    diagnostics: 1,
    reminders: 1,
    serviceCostMinor: '8899',
  });
  const planResponse=await inject('POST',`/v1/modules/torqueshed/vehicles/${vehicle.id}/service-records`,ownerA,{title:'Planned brake inspection',kind:'inspection',description:'Planned safety inspection only',status:'planned',occurredAt:'2026-06-01T12:00:00.000Z'},{'idempotency-key':'planned-service-fixture'});assert.equal(planResponse.statusCode,201,planResponse.body);const plan=planResponse.json(),planClose=`/v1/modules/torqueshed/vehicles/${vehicle.id}/service-records/${plan.id}/closeout/${randomUUID()}`;
  const closeInput={expectedVersion:plan.version,occurredAt:'2026-06-02T12:00:00.000Z',mileage:181260,laborMinutes:45,laborCostMinor:4500,partsCostMinor:1200,otherCostMinor:null,workPerformed:'Actual inspected and installed hardware',parts:[{name:'Brake hardware',manufacturer:null,partNumber:'BR-1',quantity:2,unitCostMinor:600}],reviewed:true};
  assert.equal((await inject('PUT',planClose,member,closeInput)).statusCode,404);assert.equal((await inject('PUT',planClose,ownerB,closeInput)).statusCode,404);assert.equal((await inject('PUT',planClose,viewer,closeInput)).statusCode,403);assert.equal((await inject('PUT',planClose,ownerA,{...closeInput,expectedVersion:plan.version+1})).statusCode,409);
  const closeout=await inject('PUT',planClose,ownerA,closeInput);assert.equal(closeout.statusCode,201,closeout.body);assert.equal(closeout.json().serviceId,plan.id);assert.equal(closeout.json().originalStatus,'planned');assert.equal(closeout.json().originalDescription,'Planned safety inspection only');assert.equal(closeout.json().partIds.length,1);assert.deepEqual((await inject('PUT',planClose,ownerA,closeInput)).json(),closeout.json());assert.equal((await inject('PUT',planClose,ownerA,{...closeInput,laborMinutes:60})).statusCode,409);
  const actualVehicle=await inject('GET',`/v1/modules/torqueshed/vehicles/${vehicle.id}`,ownerA),actualService=actualVehicle.json().serviceRecords.find((r:any)=>r.id===plan.id);assert.equal(actualService.status,'completed');assert.equal(actualService.version,plan.version+1);assert.equal(actualService.laborCostMinor,4500);assert.equal(actualService.mileage,181260);assert.equal(actualVehicle.json().serviceRecords.length,2);const actualParts=await inject('GET',`/v1/modules/torqueshed/vehicles/${vehicle.id}/service-records/${plan.id}/parts`,ownerA);assert.equal(actualParts.statusCode,200);assert.deepEqual(actualParts.json().parts.map((p:any)=>[p.id,p.quantity,p.unitCostMinor]),[[closeout.json().partIds[0],2,600]]);


  await app.close();
  app = await buildApp();
  const persisted = await inject(
    'GET',
    `/v1/modules/torqueshed/diagnostics/${diagnostic.id}`,
    ownerA,
  );
  assert.equal(persisted.statusCode, 200, persisted.body);
  assert.equal(persisted.json().diagnostic.status, 'resolved');
  assert.equal(persisted.json().entries.length, 2);
});


test('TorqueShed owner completes exact maintenance reminder and schedules next interval from actual service',async()=>{
 const base='/v1/modules/torqueshed',check=(r:any,status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
 const vehicle=check(await inject('POST',base+'/vehicles',ownerA,{year:2000,make:'Synthetic',model:'Service fixture',currentMileage:20000,visibility:'private'}),201);
 const path=base+'/vehicles/'+vehicle.id;
 const service=check(await inject('POST',path+'/service-records',ownerA,{title:'Synthetic completed oil service',kind:'maintenance',status:'completed',mileage:19000,occurredAt:'2026-01-01T12:00:00.000Z'}),201);
 const reminder=check(await inject('POST',path+'/reminders',ownerA,{title:'Oil reminder',dueMileage:19000,intervalMiles:5000,intervalDays:30,dueAt:'2026-01-01T12:00:00.000Z'}),201);
 const planCommand=randomUUID(),planPath=path+'/reminder-plans/'+planCommand;
 const revisionCommand=randomUUID();
 const command=randomUUID(),endpoint=path+'/reminders/'+reminder.id+'/complete/'+command,input={expectedVersion:reminder.version,serviceId:service.id,serviceVersion:service.version,scheduleNext:true,reviewed:true};
 try{
  const plan={title:'Synthetic brake inspect',notes:'Owner documented interval',dueAt:'2026-02-01T12:00:00.000Z',dueMileage:25000,intervalDays:180,intervalMiles:6000,reviewed:true};
  check(await inject('PUT',planPath,viewer,plan),403);check(await inject('PUT',planPath,member,plan),404);check(await inject('PUT',planPath,ownerB,plan),404);
  const planReceipt=check(await inject('PUT',planPath,ownerA,plan),201);assert.deepEqual(check(await inject('PUT',planPath,ownerA,plan),200),planReceipt);check(await inject('PUT',planPath,ownerA,{...plan,intervalMiles:5000}),409);
  const planRows=check(await inject('GET',path,ownerA),200).reminders.filter((r:any)=>r.id===planReceipt.reminderId);assert.equal(planRows.length,1);assert.equal(planRows[0].dueMileage,25000);assert.equal(planRows[0].intervalMiles,6000);assert.equal(planRows[0].intervalDays,180);
  const revisionPath=path+'/reminders/'+planReceipt.reminderId+'/reschedule/'+revisionCommand,revisionInput={expectedVersion:planRows[0].version,dueAt:'2026-03-01T12:00:00.000Z',dueMileage:26000,reason:'Documented service interval correction',reviewed:true};
  check(await inject('PUT',revisionPath,viewer,revisionInput),403);check(await inject('PUT',revisionPath,member,revisionInput),404);check(await inject('PUT',revisionPath,ownerB,revisionInput),404);
  const correction=check(await inject('PUT',revisionPath,ownerA,revisionInput),201);assert.equal(correction.previousDueMileage,25000);assert.equal(correction.newVersion,planRows[0].version+1);assert.deepEqual(check(await inject('PUT',revisionPath,ownerA,revisionInput),200),correction);check(await inject('PUT',revisionPath,ownerA,{...revisionInput,dueMileage:27000}),409);check(await inject('PUT',path+'/reminders/'+planReceipt.reminderId+'/reschedule/'+randomUUID(),ownerA,revisionInput),409);
  const revised=check(await inject('GET',path,ownerA),200).reminders.find((r:any)=>r.id===planReceipt.reminderId);assert.equal(revised.status,'open');assert.equal(revised.dueMileage,26000);assert.equal(revised.intervalMiles,6000);assert.equal(revised.intervalDays,180);
  check(await inject('PUT',endpoint,viewer,input),403);check(await inject('PUT',endpoint,member,input),404);check(await inject('PUT',endpoint,ownerB,input),404);
  check(await inject('PUT',endpoint,ownerA,{...input,serviceVersion:service.version+1}),409);
  const result=check(await inject('PUT',endpoint,ownerA,input),201);assert.equal(result.completedVersion,reminder.version+1);assert.equal(result.nextDueMileage,24000);assert.equal(result.nextDueAt,'2026-01-31T12:00:00.000Z');
  assert.deepEqual(check(await inject('PUT',endpoint,ownerA,input),200),result);check(await inject('PUT',endpoint,ownerA,{...input,scheduleNext:false}),409);
  const detail=check(await inject('GET',path,ownerA),200);assert.equal(detail.vehicle.currentMileage,20000);assert.equal(detail.serviceRecords.length,1);
  assert.equal(detail.reminders.find((r:any)=>r.id===reminder.id).status,'completed');const next=detail.reminders.find((r:any)=>r.id===result.nextReminderId);assert.equal(next.status,'open');assert.equal(next.dueMileage,24000);
  check(await inject('PUT',path+'/reminders/'+next.id+'/complete/'+randomUUID(),ownerA,{...input,expectedVersion:next.version}),409);
  const linkedPath=path+'/reminders/'+revised.id+'/service-plan',linkedCommand=linkedPath+'/'+randomUUID(),linkedInput={expectedVersion:revised.version,targetAt:new Date(Date.now()+3600000).toISOString(),notes:'Plan documented brake inspection',reviewed:true};
  check(await inject('GET',linkedPath,member),404);check(await inject('PUT',linkedCommand,ownerB,linkedInput),404);check(await inject('PUT',linkedCommand,viewer,linkedInput),403);check(await inject('PUT',linkedCommand,ownerA,{...linkedInput,expectedVersion:revised.version+1}),409);
  assert.equal(check(await inject('GET',linkedPath,ownerA),200).canPlan,true);const linked=check(await inject('PUT',linkedCommand,ownerA,linkedInput),201);assert.deepEqual(check(await inject('PUT',linkedCommand,ownerA,linkedInput),200),linked);check(await inject('PUT',linkedPath+'/'+randomUUID(),ownerA,linkedInput),409);
  const planned=check(await inject('GET',linkedPath,ownerA),200);assert.equal(planned.service.id,linked.serviceId);assert.equal(planned.service.status,'planned');const plannedVehicle=check(await inject('GET',path,ownerA),200);assert.equal(plannedVehicle.vehicle.currentMileage,20000);assert.equal(plannedVehicle.reminders.find((r:any)=>r.id===revised.id).status,'open');assert.equal(plannedVehicle.serviceRecords.find((r:any)=>r.id===linked.serviceId).laborCostMinor,null);
  const closed=check(await inject('PUT',path+'/service-records/'+linked.serviceId+'/closeout/'+randomUUID(),ownerA,{expectedVersion:planned.service.version,occurredAt:new Date(Date.now()-3600000).toISOString(),mileage:25000,laborMinutes:25,laborCostMinor:2500,partsCostMinor:null,otherCostMinor:null,workPerformed:'Actual completed brake inspection',parts:[],reviewed:true}),201);assert.equal(closed.serviceId,linked.serviceId);
  const ready=check(await inject('GET',linkedPath,ownerA),200);assert.equal(ready.service.status,'completed');assert.equal(ready.service.version,closed.version);
  const linkedCompletion={expectedVersion:revised.version,serviceId:linked.serviceId,serviceVersion:closed.version,scheduleNext:true,reviewed:true};check(await inject('PUT',path+'/reminders/'+next.id+'/complete/'+randomUUID(),ownerA,{...linkedCompletion,expectedVersion:next.version}),409);const completedLinked=check(await inject('PUT',path+'/reminders/'+revised.id+'/complete/'+randomUUID(),ownerA,linkedCompletion),201);assert.equal(completedLinked.nextDueMileage,31000);assert.equal(check(await inject('GET',path,ownerA),200).serviceRecords.filter((r:any)=>r.id===linked.serviceId).length,1);

 }finally{await db.execute(sql`DELETE FROM module_workflow_items WHERE tenant_id=${ownerA.currentTenantId} AND module_slug='torqueshed' AND ((item_type='private_torqueshed_reminder_completion_v1' AND id=${command}) OR (item_type='private_torqueshed_reminder_plan_v1' AND id=${planCommand}) OR (item_type='private_torqueshed_reminder_reschedule_v1' AND id=${revisionCommand}))`);}
});

test('TorqueShed owner converts exact observed diagnostic into one reviewed workshop plan without claiming repairs',async()=>{
 const base='/v1/modules/torqueshed',check=(r:any,status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
 const vehicle=check(await inject('POST',base+'/vehicles',ownerA,{year:2000,make:'Synthetic',model:'Diagnostic service fixture',currentMileage:20000,visibility:'private'}),201);
 const diagnostic=check(await inject('POST',base+'/diagnostics',ownerA,{vehicleId:vehicle.id,title:'Private test concern',customerConcern:'Private concern text not copied',visibility:'private'}),201);
 const vehiclePath=base+'/vehicles/'+vehicle.id,path=vehiclePath+'/diagnostics/'+diagnostic.id+'/service-plan',command=randomUUID(),endpoint=path+'/'+command;
 const input={expectedVersion:diagnostic.version,title:'Review and inspect steering',targetAt:new Date(Date.now()+3600000).toISOString(),notes:'Owner reviewed work instructions only',reviewed:true};
 try{
  check(await inject('GET',path,member),404);check(await inject('PUT',endpoint,viewer,input),403);check(await inject('PUT',endpoint,ownerB,input),404);check(await inject('PUT',endpoint,ownerA,{...input,expectedVersion:diagnostic.version+1}),409);
  assert.equal(check(await inject('GET',path,ownerA),200).canPlan,true);
  const plan=check(await inject('PUT',endpoint,ownerA,input),201);assert.deepEqual(check(await inject('PUT',endpoint,ownerA,input),200),plan);check(await inject('PUT',endpoint,ownerA,{...input,title:'Changed scope'}),409);check(await inject('PUT',path+'/'+randomUUID(),ownerA,input),409);
  const view=check(await inject('GET',path,ownerA),200);assert.equal(view.service.id,plan.serviceId);assert.equal(view.service.status,'planned');
  const history=check(await inject('GET',vehiclePath,ownerA),200),service=history.serviceRecords.find((r:any)=>r.id===plan.serviceId);assert.equal(history.vehicle.currentMileage,20000);assert.equal(history.serviceRecords.length,1);assert.equal(service.title,input.title);assert.equal(service.description,input.notes);assert.equal(service.laborCostMinor,null);assert.equal(service.partsCostMinor,null);assert.equal(service.mileage,null);
  const current=check(await inject('GET',base+'/diagnostics/'+diagnostic.id,ownerA),200).diagnostic;assert.equal(current.status,diagnostic.status);assert.equal(current.version,diagnostic.version);assert.equal(current.confirmedCause,null);
  const closed=check(await inject('PUT',vehiclePath+'/service-records/'+plan.serviceId+'/closeout/'+randomUUID(),ownerA,{expectedVersion:view.service.version,occurredAt:new Date(Date.now()-3600000).toISOString(),mileage:20100,laborMinutes:25,laborCostMinor:2500,partsCostMinor:null,otherCostMinor:null,workPerformed:'Documented actual inspection',parts:[],reviewed:true}),201);assert.equal(closed.serviceId,plan.serviceId);
  assert.equal(check(await inject('GET',path,ownerA),200).service.status,'completed');assert.equal(check(await inject('GET',base+'/diagnostics/'+diagnostic.id,ownerA),200).diagnostic.status,diagnostic.status);
 }finally{await db.execute(sql`DELETE FROM module_workflow_items WHERE tenant_id=${ownerA.currentTenantId} AND module_slug='torqueshed' AND item_type='private_torqueshed_diagnostic_service_plan_v1' AND id=${command}`);}
});

test('TorqueShed owner reschedules and cancels one unstarted service plan without changing cost or actual work',async()=>{
 const base='/v1/modules/torqueshed',check=(r:any,status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
 const vehicle=check(await inject('POST',base+'/vehicles',ownerA,{year:2000,make:'Synthetic',model:'Workshop schedule fixture',currentMileage:21000,visibility:'private'}),201);
 const path=base+'/vehicles/'+vehicle.id,planDate=new Date(Date.now()+3600000).toISOString();
 const planned=check(await inject('POST',path+'/service-records',ownerA,{title:'Planned inspection',kind:'inspection',status:'planned',occurredAt:planDate,description:'Preserved original work instructions'}),201);
 const command=randomUUID(),cancelCommand=randomUUID(),schedule=path+'/service-records/'+planned.id+'/schedule/',endpoint=schedule+command;
 const input={expectedVersion:planned.version,action:'reschedule',targetAt:new Date(Date.now()+7200000).toISOString(),reason:'Workshop staffing change',reviewed:true};
 const later={action:'cancel',expectedVersion:planned.version+1,reason:'Owner canceled unstarted work',reviewed:true};
 try{
  check(await inject('PUT',endpoint,viewer,input),403);check(await inject('PUT',endpoint,member,input),404);check(await inject('PUT',endpoint,ownerB,input),404);
  check(await inject('PUT',endpoint,ownerA,{...input,expectedVersion:planned.version+1}),409);
  const reschedule=check(await inject('PUT',endpoint,ownerA,input),201);assert.equal(reschedule.originalTargetAt,planDate);assert.equal(reschedule.targetAt,input.targetAt);assert.equal(reschedule.status,'planned');assert.deepEqual(check(await inject('PUT',endpoint,ownerA,input),200),reschedule);
  check(await inject('PUT',endpoint,ownerA,{...input,reason:'Changed reason'}),409);
  const canceled=check(await inject('PUT',schedule+cancelCommand,ownerA,later),201);assert.equal(canceled.originalTargetAt,input.targetAt);assert.equal(canceled.targetAt,input.targetAt);assert.equal(canceled.status,'canceled');assert.deepEqual(check(await inject('PUT',schedule+cancelCommand,ownerA,later),200),canceled);check(await inject('PUT',schedule+randomUUID(),ownerA,{...later,expectedVersion:canceled.version}),409);
  const detail=check(await inject('GET',path,ownerA),200);assert.equal(detail.vehicle.currentMileage,21000);assert.equal(detail.serviceRecords.length,1);const record=detail.serviceRecords[0];assert.equal(record.id,planned.id);assert.equal(record.status,'canceled');assert.equal(record.title,planned.title);assert.equal(record.description,planned.description);assert.equal(record.occurredAt,input.targetAt);for(const key of ['mileage','laborMinutes','laborCostMinor','partsCostMinor','otherCostMinor'])assert.equal(record[key],null);
  check(await inject('PUT',path+'/service-records/'+planned.id+'/closeout/'+randomUUID(),ownerA,{expectedVersion:canceled.version,occurredAt:new Date(Date.now()-1000).toISOString(),mileage:null,laborMinutes:null,laborCostMinor:null,partsCostMinor:null,otherCostMinor:null,workPerformed:'Not actually completed',parts:[],reviewed:true}),409);
  const actual=check(await inject('POST',path+'/service-records',ownerA,{title:'Planned with cost evidence',kind:'inspection',status:'planned',occurredAt:planDate,laborCostMinor:100}),201);check(await inject('PUT',path+'/service-records/'+actual.id+'/schedule/'+randomUUID(),ownerA,{...later,expectedVersion:actual.version}),409);
 }finally{await db.execute(sql`DELETE FROM module_workflow_items WHERE tenant_id=${ownerA.currentTenantId} AND module_slug='torqueshed' AND item_type='private_torqueshed_workshop_schedule_v1' AND id IN (${command},${cancelCommand})`);}
});

test('TorqueShed owner links exact completed service cost to one build and re-reviews corrected evidence without duplicate spend',async()=>{
 const base='/v1/modules/torqueshed',check=(r:any,status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
 const vehicle=check(await inject('POST',base+'/vehicles',ownerA,{year:2000,make:'Synthetic',model:'Build costs',currentMileage:12000,visibility:'private'}),201);
 const service=check(await inject('POST',base+'/vehicles/'+vehicle.id+'/service-records',ownerA,{title:'Actual installed assembly',kind:'repair',status:'completed',occurredAt:'2026-01-01T12:00:00.000Z',laborCostMinor:4000,partsCostMinor:6000,otherCostMinor:null}),201);
 const first=check(await inject('POST',base+'/builds',ownerA,{title:'Private restoration',vehicleId:vehicle.id,budgetMinor:20000,visibility:'private'}),201);
 const other=check(await inject('POST',base+'/builds',ownerA,{title:'Another private build',vehicleId:vehicle.id,budgetMinor:10000,visibility:'private'}),201);
 const path=base+'/builds/'+first.id+'/service-cost-evidence',otherPath=base+'/builds/'+other.id+'/service-cost-evidence',command=randomUUID(),correctedCommand=randomUUID(),endpoint=path+'/'+command;
 const input={expectedBuildVersion:first.version,serviceId:service.id,serviceVersion:service.version,reason:'Owner reviewed documented restoration work',reviewed:true};
 try{
  check(await inject('GET',path,member),404);check(await inject('PUT',endpoint,viewer,input),403);check(await inject('PUT',endpoint,ownerB,input),404);
  const before=check(await inject('GET',path,ownerA),200);assert.equal(before.budgetMinor,20000);assert.equal(before.entries.length,0);assert.equal(before.candidates.length,1);assert.equal(before.candidates[0].otherCostMinor,null);
  check(await inject('PUT',endpoint,ownerA,{...input,serviceVersion:service.version+1}),409);
  const linked=check(await inject('PUT',endpoint,ownerA,input),201);assert.equal(linked.service.id,service.id);assert.equal(linked.service.partsCostMinor,6000);assert.equal(linked.service.otherCostMinor,null);assert.deepEqual(check(await inject('PUT',endpoint,ownerA,input),200),linked);
  check(await inject('PUT',otherPath+'/'+randomUUID(),ownerA,{...input,expectedBuildVersion:other.version}),409);
  const view=check(await inject('GET',path,ownerA),200);assert.equal(view.entries.length,1);assert.equal(view.entries[0].state,'current');assert.equal(view.candidates.length,0);assert.equal(check(await inject('GET',otherPath,ownerA),200).candidates.length,0);
  const correction=check(await inject('PUT',base+'/vehicles/'+vehicle.id+'/service-records/'+service.id+'/cost-corrections/'+randomUUID(),ownerA,{expectedVersion:service.version,laborMinutes:null,laborCostMinor:4500,partsCostMinor:6000,otherCostMinor:0,reference:'SYNTHETIC-REV-2',reason:'Reviewed corrected workshop invoice',reviewed:true}),201);
  const stale=check(await inject('GET',path,ownerA),200).entries[0];assert.equal(stale.state,'changed');assert.equal(stale.receipt.service.laborCostMinor,4000);assert.equal(stale.current.laborCostMinor,4500);
  const revised=check(await inject('PUT',path+'/'+correctedCommand,ownerA,{...input,serviceVersion:correction.version,reason:'Owner reviewed corrected source invoice'}),201);assert.equal(revised.previousCommandId,command);assert.equal(revised.service.laborCostMinor,4500);assert.equal(revised.service.otherCostMinor,0);
  const final=check(await inject('GET',path,ownerA),200);assert.equal(final.entries.length,1);assert.equal(final.entries[0].state,'current');assert.equal(final.entries[0].receipt.commandId,correctedCommand);assert.equal(final.budgetMinor,20000);
  const actual=check(await inject('GET',base+'/vehicles/'+vehicle.id,ownerA),200);assert.equal(actual.vehicle.currentMileage,12000);assert.equal(actual.serviceRecords.length,1);assert.equal(actual.serviceRecords[0].laborCostMinor,4500);assert.equal(actual.serviceRecords[0].partsCostMinor,6000);
  assert.equal(check(await inject('GET',base+'/builds/'+first.id,ownerA),200).build.version,first.version);
 }finally{await db.execute(sql`DELETE FROM module_workflow_items WHERE tenant_id=${ownerA.currentTenantId} AND module_slug='torqueshed' AND item_type='private_torqueshed_build_service_cost_v1' AND id IN (${command},${correctedCommand})`);}
});
