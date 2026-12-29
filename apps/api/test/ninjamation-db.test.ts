process.env.SESSION_SECRET ||= 'operatoros-ninjamation-phase12a-db-test-v1';
process.env.NODE_ENV = 'test';
process.env.APP_ENV = 'test';

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import cookie from '@fastify/cookie';
import Fastify from 'fastify';
import { eq, sql } from 'drizzle-orm';
import { db } from '../src/db.js';
import {
  modules,
  tenantModules,
  tenantUserModuleAccess,
  tenantUsers,
} from '../src/schema.js';
import {
  cleanupModule,
  cleanupUser,
  createTestModule,
  createTestUser,
  ensureSchemaReady,
} from './_setup.js';
import { ensureNinjamationTables } from '../src/lib/ninjamation-db-init.js';

let app: ReturnType<typeof Fastify>;
let ownerA: Awaited<ReturnType<typeof createTestUser>>;
let ownerB: Awaited<ReturnType<typeof createTestUser>>;
let viewer: Awaited<ReturnType<typeof createTestUser>>;
let moduleRow: typeof modules.$inferSelect;
let createdModule = false;
let signToken: typeof import('../src/lib/auth.js').signToken;
let scriptId = '';

function headers(user: typeof ownerA, tenantId: string) {
  return {
    authorization: `Bearer ${signToken({
      userId: user.id,
      email: user.email,
      role: user.role,
      tokenVersion: user.tokenVersion,
      sessionType: 'platform',
    })}`,
    'x-tenant-id': tenantId,
  };
}

async function makeApp() {
  const instance = Fastify();
  await instance.register(cookie);
  const { registerNinjamationRoutes } = await import('../src/routes/ninjamation-routes.js');
  await registerNinjamationRoutes(instance);
  const {registerNinjamationReviewedCatalogRoutes}=await import('../src/routes/ninjamation-reviewed-catalog-routes.js');registerNinjamationReviewedCatalogRoutes(instance);
  await instance.ready();
  return instance;
}

async function cleanTenant(tenantId: string) {
  await db.execute(sql`DELETE FROM ninjamation_generations WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM ninjamation_downloads WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM ninjamation_reviews WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM ninjamation_script_versions WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM ninjamation_scripts WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM shared_usage_events WHERE tenant_id=${tenantId} AND module_id=${moduleRow.id}`);
  await db.execute(sql`DELETE FROM shared_activity_events WHERE tenant_id=${tenantId} AND module_id=${moduleRow.id}`);
  await db.execute(sql`DELETE FROM shared_idempotency_keys WHERE tenant_id=${tenantId} AND module_id=${moduleRow.id}`);
}

before(async () => {
  await ensureSchemaReady();
  await ensureNinjamationTables();
  ({ signToken } = await import('../src/lib/auth.js'));
  ownerA = await createTestUser();
  ownerB = await createTestUser();
  viewer = await createTestUser();
  const [existing] = await db.select().from(modules).where(eq(modules.slug, 'ninjamation')).limit(1);
  moduleRow = existing ?? await createTestModule('ninjamation');
  createdModule = !existing;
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
  await db.insert(tenantUsers).values({
    tenantId: ownerA.currentTenantId,
    userId: viewer.id,
    role: 'member',
  });
  await db.insert(tenantUserModuleAccess).values({
    tenantId: ownerA.currentTenantId,
    userId: viewer.id,
    moduleId: moduleRow.id,
    accessLevel: 'viewer',
  });
  app = await makeApp();
});

after(async () => {
  if (app) await app.close();
  if (ownerA && moduleRow) await cleanTenant(ownerA.currentTenantId);
  if (ownerB && moduleRow) await cleanTenant(ownerB.currentTenantId);
  if (moduleRow) {
    await db.delete(tenantUserModuleAccess).where(eq(tenantUserModuleAccess.moduleId, moduleRow.id));
    await db.delete(tenantModules).where(eq(tenantModules.moduleId, moduleRow.id));
  }
  for (const user of [viewer, ownerA, ownerB]) if (user) await cleanupUser(user.id);
  if (createdModule && moduleRow) await cleanupModule(moduleRow.id);
});

test('Ninjamation requires OperatorOS auth, entitlement, write access, and server tenant authority', async () => {
  const anonymous = await app.inject({
    method: 'GET',
    url: '/v1/modules/ninjamation/workspace',
  });
  assert.equal(anonymous.statusCode, 401, anonymous.body);

  const viewerRead = await app.inject({
    method: 'GET',
    url: '/v1/modules/ninjamation/workspace',
    headers: headers(viewer, ownerA.currentTenantId),
  });
  assert.equal(viewerRead.statusCode, 200, viewerRead.body);
  assert.equal(viewerRead.json().executionSupported, false);

  const viewerWrite = await app.inject({
    method: 'POST',
    url: '/v1/modules/ninjamation/scripts',
    headers: headers(viewer, ownerA.currentTenantId),
    payload: {
      name: 'Unauthorized',
      language: 'powershell',
      content: 'Write-Output "blocked"',
    },
  });
  assert.equal(viewerWrite.statusCode, 403, viewerWrite.body);

  const tenantOverride = await app.inject({
    method: 'POST',
    url: '/v1/modules/ninjamation/scripts',
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: {
      name: 'Rejected authority',
      language: 'powershell',
      content: 'Write-Output "blocked"',
      tenantId: ownerB.currentTenantId,
    },
  });
  assert.equal(tenantOverride.statusCode, 400, tenantOverride.body);
  assert.equal(tenantOverride.json().field, 'tenantId');
});

test('Ninjamation persists versions, blocks unsafe approval, and isolates foreign tenant records', async () => {
  const created = await app.inject({
    method: 'POST',
    url: '/v1/modules/ninjamation/scripts',
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: {
      name: 'Phase 12A inventory',
      description: 'Validated local inventory',
      language: 'powershell',
      category: 'Inventory',
      riskTier: 'low',
      content: 'param([string]$Path)\nGet-Item -LiteralPath $Path',
    },
  });
  assert.equal(created.statusCode, 201, created.body);
  scriptId = created.json().script.id;
  assert.equal(created.json().script.status, 'draft');
  assert.equal(created.json().script.fileName, 'Phase-12A-inventory.ps1');
  assert.equal(created.json().script.staticAnalysis.criticalCount, 0);

  const foreign = await app.inject({
    method: 'GET',
    url: `/v1/modules/ninjamation/scripts/${scriptId}`,
    headers: headers(ownerB, ownerB.currentTenantId),
  });
  assert.equal(foreign.statusCode, 404, foreign.body);

  const unsafeUpdate = await app.inject({
    method: 'PATCH',
    url: `/v1/modules/ninjamation/scripts/${scriptId}`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: {
      expectedVersion: created.json().script.version,
      content: 'powershell -EncodedCommand ZQB2AGkAbAA=',
    },
  });
  assert.equal(unsafeUpdate.statusCode, 200, unsafeUpdate.body);
  assert.equal(unsafeUpdate.json().script.currentVersionNumber, 2);

  const submitted = await app.inject({
    method: 'POST',
    url: `/v1/modules/ninjamation/scripts/${scriptId}/review`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: { expectedVersion: unsafeUpdate.json().script.version },
  });
  assert.equal(submitted.statusCode, 200, submitted.body);

  const blockedApproval = await app.inject({
    method: 'POST',
    url: `/v1/modules/ninjamation/scripts/${scriptId}/approve`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: { expectedVersion: submitted.json().script.version },
  });
  assert.equal(blockedApproval.statusCode, 409, blockedApproval.body);
  assert.equal(blockedApproval.json().code, 'NINJAMATION_CRITICAL_FINDINGS');

  const rejected = await app.inject({
    method: 'POST',
    url: `/v1/modules/ninjamation/scripts/${scriptId}/reject`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: { expectedVersion: submitted.json().script.version, note: 'Remove encoded execution' },
  });
  assert.equal(rejected.statusCode, 200, rejected.body);

  const safeUpdate = await app.inject({
    method: 'PATCH',
    url: `/v1/modules/ninjamation/scripts/${scriptId}`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: {
      expectedVersion: rejected.json().script.version,
      content: 'param([string]$Path)\nGet-ChildItem -LiteralPath $Path -ErrorAction Stop',
    },
  });
  assert.equal(safeUpdate.statusCode, 200, safeUpdate.body);
  assert.equal(safeUpdate.json().script.currentVersionNumber, 3);
});

test('Ninjamation requires admin approval and records an immutable approved download', async () => {
  const current = await app.inject({
    method: 'GET',
    url: `/v1/modules/ninjamation/scripts/${scriptId}`,
    headers: headers(ownerA, ownerA.currentTenantId),
  });
  const submitted = await app.inject({
    method: 'POST',
    url: `/v1/modules/ninjamation/scripts/${scriptId}/review`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: { expectedVersion: current.json().script.version },
  });
  assert.equal(submitted.statusCode, 200, submitted.body);

  const viewerApproval = await app.inject({
    method: 'POST',
    url: `/v1/modules/ninjamation/scripts/${scriptId}/approve`,
    headers: headers(viewer, ownerA.currentTenantId),
    payload: { expectedVersion: submitted.json().script.version },
  });
  assert.equal(viewerApproval.statusCode, 403, viewerApproval.body);

  const approved = await app.inject({
    method: 'POST',
    url: `/v1/modules/ninjamation/scripts/${scriptId}/approve`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: { expectedVersion: submitted.json().script.version, note: 'Reviewed for local use' },
  });
  assert.equal(approved.statusCode, 200, approved.body);
  assert.equal(approved.json().script.status, 'approved');

  const downloaded = await app.inject({
    method: 'POST',
    url: `/v1/modules/ninjamation/scripts/${scriptId}/downloads`,
    headers: headers(viewer, ownerA.currentTenantId),
  });
  assert.equal(downloaded.statusCode, 200, downloaded.body);
  assert.match(downloaded.headers['content-disposition'] ?? '', /\.ps1"/);
  assert.match(downloaded.headers['x-ninjamation-content-sha256'] ?? '', /^[0-9a-f]{64}$/);
  assert.match(downloaded.body, /Get-ChildItem -LiteralPath/);

  const count = await db.execute(sql`
    SELECT COUNT(*)::integer AS count FROM ninjamation_downloads
    WHERE tenant_id=${ownerA.currentTenantId} AND script_id=${scriptId}
  `);
  assert.equal(Number(count.rows[0].count), 1);
});

test('Ninjamation AI generation is a persistent unapproved draft with one usage charge on replay', async () => {
  const idempotencyKey = `ninjamation-${crypto.randomUUID()}`;
  const payload = {
    idempotencyKey,
    name: `AI inventory ${crypto.randomUUID()}`,
    prompt: 'Validate a supplied local path and report its metadata without changing the file.',
    language: 'powershell',
    category: 'Inventory',
    riskTier: 'low',
  };
  const first = await app.inject({
    method: 'POST',
    url: '/v1/modules/ninjamation/generations',
    headers: headers(ownerA, ownerA.currentTenantId),
    payload,
  });
  assert.equal(first.statusCode, 201, first.body);
  assert.equal(first.json().script.status, 'draft');
  assert.equal(first.json().reviewRequired, true);
  assert.equal(first.json().executionSupported, false);

  const replay = await app.inject({
    method: 'POST',
    url: '/v1/modules/ninjamation/generations',
    headers: headers(ownerA, ownerA.currentTenantId),
    payload,
  });
  assert.equal(replay.statusCode, 201, replay.body);
  assert.equal(replay.json().replayed, true);
  assert.equal(replay.json().script.id, first.json().script.id);

  const [generations, usage] = await Promise.all([
    db.execute(sql`
      SELECT COUNT(*)::integer AS count FROM ninjamation_generations
      WHERE tenant_id=${ownerA.currentTenantId} AND idempotency_key=${idempotencyKey}
    `),
    db.execute(sql`
      SELECT COUNT(*)::integer AS count FROM shared_usage_events
      WHERE tenant_id=${ownerA.currentTenantId} AND module_id=${moduleRow.id}
        AND operation='ninjamation.ai_generation'
        AND external_reference=${first.json().generation.id}
    `),
  ]);
  assert.equal(Number(generations.rows[0].count), 1);
  assert.equal(Number(usage.rows[0].count), 1);
});

test('signed reviewed ScriptOps adoption creates an exact separate editable adaptation and independent review',async()=>{
 const base='/v1/modules/ninjamation',request=(method:'GET'|'POST'|'PATCH',path:string,payload?:Record<string,unknown>,actor=ownerA,tenantId=actor.currentTenantId)=>app.inject({method,url:base+path,headers:headers(actor,tenantId),payload});
 const ok=(r:Awaited<ReturnType<typeof request>>,status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
 const catalog=ok(await request('GET','/product/reviewed-catalog'),200);assert.ok(catalog.entries.length>0);const entry=catalog.entries[0];
 const adopted=ok(await request('POST','/product/reviewed-catalog/adopt',{manifestDigest:entry.manifestDigest,confirmed:true}),201);const sourcePath='/scripts/'+adopted.scriptId;
 const original=ok(await request('GET',sourcePath),200).script;assert.equal(original.status,'approved');assert.equal(original.contentSha256,entry.contentSha256);assert.equal(original.sourceLicense,entry.license);
 const raw=original.content;
 ok(await request('PATCH',sourcePath,{expectedVersion:original.version,content:'Write-Output "must not overwrite original"'}),409);
 const cmd={requestId:crypto.randomUUID(),expectedVersion:original.version,expectedSourceVersion:original.currentVersionNumber,expectedSha256:original.contentSha256,name:'Synthetic organization adaptation',reason:'Adapt for isolated fixture review',confirmed:true};
 ok(await request('POST',sourcePath+'/adapt',{...cmd,expectedVersion:original.version+1}),409);ok(await request('POST',sourcePath+'/adapt',{...cmd,expectedSha256:'0'.repeat(64)}),409);ok(await request('POST',sourcePath+'/adapt',cmd,viewer,ownerA.currentTenantId),403);ok(await request('POST',sourcePath+'/adapt',cmd,ownerB),404);
 const first=ok(await request('POST',sourcePath+'/adapt',cmd),201);assert.equal(first.draftStatus,'draft');assert.equal(first.draftVersion,1);assert.equal(first.reviewRequired,true);assert.equal(first.replayed,false);assert.notEqual(first.draftId,original.id);assert.equal(first.sourceSha256,original.contentSha256);
 const replay=ok(await request('POST',sourcePath+'/adapt',cmd),200);assert.equal(replay.replayed,true);assert.equal(replay.id,first.id);assert.equal(replay.draftId,first.draftId);
 ok(await request('POST',sourcePath+'/adapt',{...cmd,requestId:crypto.randomUUID()}),409);
 const path='/scripts/'+first.draftId,initial=ok(await request('GET',path),200).script;assert.equal(initial.status,'draft');assert.equal(initial.source,'manual');assert.equal(initial.content,raw);assert.equal(initial.contentSha256,original.contentSha256);assert.equal(initial.sourceLicense,entry.license);assert.equal(initial.approvedAt,null);assert.equal(initial.sourceRepository,null);assert.equal(initial.provenanceJson.derivedFrom.scriptId,original.id);assert.equal(initial.provenanceJson.rootSource.contentSha256,original.contentSha256);assert.equal(initial.safetyStatus,'review_required');
 ok(await request('POST',path+'/downloads'),409);
 const content='Write-Output "Synthetic isolated edited draft"';ok(await request('PATCH',path,{expectedVersion:initial.version,expectedContentSha256:'0'.repeat(64),draftOnly:true,content}),409);
 const edited=ok(await request('PATCH',path,{expectedVersion:initial.version,expectedContentSha256:initial.contentSha256,draftOnly:true,content}),200).script;assert.equal(edited.version,initial.version+1);assert.equal(edited.currentVersionNumber,2);assert.equal(edited.status,'draft');assert.equal(edited.content,content);assert.equal(edited.provenanceJson.derivedFrom.scriptId,original.id);assert.equal(edited.provenanceJson.rootSource.contentSha256,original.contentSha256);assert.equal(edited.sourceLicense,entry.license);assert.notEqual(edited.contentSha256,initial.contentSha256);
 ok(await request('POST',sourcePath+'/adapt',cmd),409);const submitted=ok(await request('POST',path+'/review',{expectedVersion:edited.version,note:'Review separate synthetic source'}),200).script;assert.equal(submitted.status,'review');ok(await request('PATCH',path,{expectedVersion:submitted.version,expectedContentSha256:submitted.contentSha256,draftOnly:true,content:'Write-Output "not permitted during review"'}),409);
 const approved=ok(await request('POST',path+'/approve',{expectedVersion:submitted.version,note:'Reviewed exact synthetic edited edition'}),200).script;assert.equal(approved.status,'approved');assert.equal(approved.currentVersionNumber,2);
 const unchanged=ok(await request('GET',sourcePath),200).script;assert.equal(unchanged.version,original.version);assert.equal(unchanged.content,raw);assert.equal(unchanged.status,'approved');assert.equal(unchanged.contentSha256,entry.contentSha256);
 const events=await db.execute(sql`SELECT id FROM shared_activity_events WHERE tenant_id=${ownerA.currentTenantId} AND module_id=${moduleRow.id} AND object_id=${first.draftId} AND event_type='script.adaptation_created'`);assert.deepEqual(events.rows.map(r=>r.id),[first.id]);
});
test('signed independent ScriptOps group decides exact organization source editions atomically without execution or download',async()=>{
 const base='/v1/modules/ninjamation',tenant=ownerA.currentTenantId,request=(method:'GET'|'POST',path:string,payload?:Record<string,unknown>,actor=ownerA,org=tenant)=>app.inject({method,url:base+path,headers:headers(actor,org),payload});
 const ok=(r:Awaited<ReturnType<typeof request>>,status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
 await db.update(tenantUserModuleAccess).set({accessLevel:'user'}).where(eq(tenantUserModuleAccess.userId,viewer.id));
 try{
  const submitted=async(name:string,content:string,actor=viewer)=>{const draft=ok(await request('POST','/scripts',{name,content,language:'powershell',category:'Synthetic review',riskTier:'low'},actor),201).script;return ok(await request('POST','/scripts/'+draft.id+'/review',{expectedVersion:draft.version,note:'Submitted actual isolated synthetic source for independent review.'},actor),200).script;};
  const a=await submitted('Synthetic independent review A','Write-Output "Synthetic A"'),b=await submitted('Synthetic independent review B','Write-Output "Synthetic B"'),own=await submitted('Synthetic independent own source','Write-Output "Synthetic own"',ownerA);
  const queue=ok(await request('GET','/review-batch'),200);assert.ok(queue.scripts.some((s:any)=>s.id===a.id));assert.ok(queue.scripts.some((s:any)=>s.id===b.id));assert.ok(!queue.scripts.some((s:any)=>s.id===own.id));assert.ok(queue.scripts.every((s:any)=>s.content===undefined));
  const item=(s:any,decision:string)=>({id:s.id,scriptVersionId:s.scriptVersionId,expectedVersion:s.version,expectedSourceVersion:s.currentVersionNumber,expectedSha256:s.contentSha256,decision,note:'Actual independent review of this isolated source.'});
  const command={requestId:crypto.randomUUID(),confirmed:true,items:[item(a,'approve'),item(b,'reject')]};
  ok(await request('POST','/review-batch',command,viewer),403);
  ok(await request('POST','/review-batch',command,ownerB,ownerB.currentTenantId),409);
  ok(await request('POST','/review-batch',{...command,items:[command.items[0],item(own,'approve')]}),409);
  ok(await request('POST','/review-batch',{...command,items:[command.items[0],{...command.items[1],expectedSha256:'0'.repeat(64)}]}),409);
  assert.equal(ok(await request('GET','/scripts/'+a.id),200).script.status,'review');assert.equal(ok(await request('GET','/scripts/'+b.id),200).script.status,'review');
  const receipt=ok(await request('POST','/review-batch',command),201);assert.deepEqual(receipt.items.map((x:any)=>[x.scriptId,x.status]),[[a.id,'approved'],[b.id,'draft']]);assert.equal(receipt.items[0].contentSha256,a.contentSha256);assert.equal(receipt.items[1].contentSha256,b.contentSha256);
  assert.equal(ok(await request('GET','/scripts/'+a.id),200).script.status,'approved');assert.equal(ok(await request('GET','/scripts/'+b.id),200).script.status,'draft');assert.equal(ok(await request('GET','/scripts/'+a.id),200).script.content,a.content);
  const replay=ok(await request('POST','/review-batch',command),200);assert.equal(replay.id,receipt.id);assert.deepEqual(replay.items,receipt.items);const recovered=ok(await request('GET','/review-batch/receipts/'+command.requestId),200);assert.equal(recovered.id,receipt.id);assert.deepEqual(recovered.items,receipt.items);
  ok(await request('POST','/review-batch',{...command,items:[command.items[0],{...command.items[1],note:'Different later decision.'}]}),409);ok(await request('GET','/review-batch/receipts/'+command.requestId,undefined,ownerB,ownerB.currentTenantId),404);
  const native=await db.execute(sql`SELECT id,decision,note FROM ninjamation_reviews WHERE tenant_id=${tenant} AND id IN (${receipt.items[0].reviewId},${receipt.items[1].reviewId})`);assert.equal(native.rows.length,2);assert.ok(native.rows.every((r:any)=>r.note==='Actual independent review of this isolated source.'));
  const downloads=await db.execute(sql`SELECT id FROM ninjamation_downloads WHERE tenant_id=${tenant} AND script_id IN (${a.id},${b.id})`);assert.equal(downloads.rows.length,0);
 }finally{await db.update(tenantUserModuleAccess).set({accessLevel:'viewer'}).where(eq(tenantUserModuleAccess.userId,viewer.id));}
});
