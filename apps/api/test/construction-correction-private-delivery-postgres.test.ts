import assert from 'node:assert/strict';
import test from 'node:test';
import {eq,sql} from 'drizzle-orm';
import {db} from '../src/db.js';
import {adminAuditLogs,modules,moduleWorkflowItems as items,tenantModules,tenantUsers} from '../src/schema.js';
import * as store from '../src/lib/industry/construction-correction-store.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('disposable PostgreSQL: delivery records a minimal audit before returning exact clean worker bytes',async()=>{
  const deliver=store.deliverWorkerCorrectionAttachment;
  assert.equal(typeof deliver,'function','The dedicated audited delivery boundary must exist');
  await ensureSchemaReady();
  const owner=await createTestUser(), worker=await createTestUser(),tenantId=owner.currentTenantId!;
  const slug='permit-warranty',action='permit_correction_private_file_delivery_prepared';
  const bytes=Buffer.from([255,216,255,224,0,16,74,70,73,70,0,255,217]);
  let createdModule:string|null=null;
  try {
    const prior=(await db.select().from(modules).where(eq(modules.slug,slug)).limit(1))[0];
    const module=prior??await createTestModule(slug);
    if(!prior)createdModule=module.id;
    await db.insert(tenantModules).values({tenantId,moduleId:module.id,status:'enabled',source:'included',allowAllMembers:true});
    await db.insert(tenantUsers).values({tenantId,userId:worker.id,role:'member'});
    const common={tenantId,moduleSlug:slug,createdByUserId:owner.id};
    const [project]=await db.insert(items).values({...common,itemType:'industry_v1:project',title:'Synthetic project',status:'open'}).returning();
    const [correction]=await db.insert(items).values({...common,itemType:'construction_inspection_correction_v1',title:'Synthetic correction',
      status:'assigned',data:{projectId:project.id,assigneeId:worker.id}}).returning();
    const scope={tenantId,actorId:worker.id,projectId:project.id,correctionId:correction.id,revision:correction.version};
    const audit=()=>db.select().from(adminAuditLogs).where(eq(adminAuditLogs.tenantId,tenantId));
    assert.deepEqual(await store.stageWorkerCorrectionAttachment(scope,{content:bytes,fileName:'private-original.jpg'}),{duplicate:false});
    assert.equal(await deliver(scope),null);
    assert.equal((await audit()).length,0);
    const clean=await store.scanWorkerCorrectionAttachment(scope,{name:'fixture',configured:true,scan:async()=> 'clean'});
    assert.equal(clean,'clean');
    assert.equal(await deliver({...scope,actorId:owner.id}),null);
    assert.equal(await deliver({...scope,tenantId:worker.currentTenantId!}),null);
    assert.equal(await deliver({...scope,revision:scope.revision+1}),null);
    assert.equal((await audit()).length,0,'No cross-tenant or denied reads are presented as deliveries');

    const receipt=await deliver(scope);
    assert.deepEqual(receipt,{content:bytes,mime:'image/jpeg'});
    const log=await audit();
    assert.equal(log.length,1);
    assert.equal(log[0].action,action);
    assert.equal(log[0].adminId,worker.id);
    assert.equal(log[0].actorEmailSnapshot,null);
    assert.equal(log[0].ipAddress,null);
    assert.deepEqual(log[0].details,{targetType:'permit_inspection_correction',targetId:correction.id,before:null,after:null,
      correctionRevision:scope.revision,attachmentVersion:2});

    // Simulate a failed mandatory audit with a reversible disposable-table constraint.
    await db.execute(sql`ALTER TABLE admin_audit_logs ADD CONSTRAINT reject_fixture_delivery
      CHECK (action <> 'permit_correction_private_file_delivery_prepared') NOT VALID`);
    try{
      await assert.rejects(()=>deliver(scope),/reject_fixture_delivery|Failed query/);
    }finally{
      await db.execute(sql`ALTER TABLE admin_audit_logs DROP CONSTRAINT reject_fixture_delivery`);
    }
    assert.equal((await audit()).length,1);
    await db.update(items).set({version:scope.revision+1,status:'submitted'}).where(eq(items.id,correction.id));
    assert.equal(await deliver(scope),null);
    assert.equal((await audit()).length,1);
  }finally{
    await db.delete(adminAuditLogs).where(eq(adminAuditLogs.tenantId,tenantId));
    await cleanupUser(owner.id);await cleanupUser(worker.id);
    if(createdModule)await cleanupModule(createdModule);
  }
});
