import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { eq, sql } from 'drizzle-orm';
import { db } from '../src/db.js';
import { modules, moduleWorkflowItems as items, tenantModules } from '../src/schema.js';
import * as correction from '../src/lib/industry/construction-correction-store.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

test('disposable PostgreSQL: a private scan result belongs to the exact unchanged bytes and assignment', {timeout:20000}, async () => {
  assert.equal(typeof correction.scanWorkerCorrectionAttachment, 'function','A dedicated exact-file scanner boundary must exist');
  assert.equal(typeof correction.readWorkerCorrectionAttachmentProgress,'function','The assigned worker needs a non-content progress read');
  await ensureSchemaReady();
  const owner=await createTestUser(), tenantId=owner.currentTenantId!, slug='permit-warranty';
  let createdModule:string|null=null;
  const bytes=Buffer.from([255,216,255,224,0,16,74,70,73,70,0,255,217]);
  const sha256=createHash('sha256').update(bytes).digest('hex');
  try {
    const existing=(await db.select().from(modules).where(eq(modules.slug,slug)).limit(1))[0];
    const mod=existing??await createTestModule(slug);
    if(!existing)createdModule=mod.id;
    await db.insert(tenantModules).values({tenantId,moduleId:mod.id,status:'enabled',source:'included',allowAllMembers:true});
    const common={tenantId,moduleSlug:slug,createdByUserId:owner.id};
    const [project]=await db.insert(items).values({...common,itemType:'industry_v1:project',title:'Synthetic job',status:'open'}).returning();
    const stage=async()=>{
      const [row]=await db.insert(items).values({...common,itemType:'construction_inspection_correction_v1',title:'Synthetic correction',status:'assigned',
        data:{projectId:project.id,assigneeId:owner.id}}).returning();
      const scope={tenantId,actorId:owner.id,projectId:project.id,correctionId:row.id,revision:row.version};
      assert.deepEqual(await correction.stageWorkerCorrectionAttachment(scope,{content:bytes,fileName:'synthetic.jpg'}),{duplicate:false});
      return scope;
    };
    const scan=correction.scanWorkerCorrectionAttachment;
    let calls=0;
    const clean=async (input:{content:Buffer;sha256:string;detectedMimeType:string})=>{
      calls++;
      assert.deepEqual(input,{content:bytes,sha256,detectedMimeType:'image/jpeg'});
      return 'clean' as const;
    };
    const scope=await stage();
    const progress=correction.readWorkerCorrectionAttachmentProgress;
    assert.deepEqual(await progress(scope),{state:'awaiting_check'});
    assert.equal(await progress({...scope,revision:scope.revision+1}),null);
    assert.equal(await progress({...scope,tenantId:'different-tenant'}),null);
    assert.equal(await progress({...scope,projectId:'different-job'}),null);
    assert.equal(await progress({...scope,actorId:'different-worker'}),null);
    assert.equal(calls,0,'Progress never invokes the scanner');
    assert.equal(await scan({...scope, revision:2},{name:'fixture',configured:true,scan:clean}),null);
    assert.equal(calls,0);
    assert.equal(await scan(scope,{name:'fixture',configured:false,scan:clean}),'unavailable');
    assert.deepEqual(await progress(scope),{state:'check_unavailable'});
    assert.equal(calls,0);
    assert.equal(await correction.readWorkerCorrectionAttachment(scope),null);
    assert.equal(await scan(scope,{name:'fixture',configured:true,scan:async()=>{throw new Error('fixture unavailable');}}),'error');
    assert.deepEqual(await progress(scope),{state:'check_unavailable'});
    assert.equal(await correction.readWorkerCorrectionAttachment(scope),null);
    assert.equal(await scan(scope,{name:'fixture',configured:true,scan:clean}),'clean');
    assert.deepEqual(await progress(scope),{state:'checked'});
    assert.deepEqual(await correction.readWorkerCorrectionAttachment(scope),{content:bytes,sha256});
    assert.equal(await scan(scope,{name:'fixture',configured:true,scan:clean}),null);
    assert.equal(calls,1);

    const rejected=await stage();
    assert.equal(await scan(rejected,{name:'fixture',configured:true,scan:async()=>'infected'}),'infected');
    assert.deepEqual(await progress(rejected),{state:'blocked'});
    assert.equal(await correction.readWorkerCorrectionAttachment(rejected),null);
    assert.equal(await scan(rejected,{name:'fixture',configured:true,scan:clean}),null);

    const drift=await stage();
    const late=await scan(drift,{name:'fixture',configured:true,scan:async input=>{
      await clean(input);
      await db.execute(sql`UPDATE shared_attachment_blobs b SET content=${Buffer.alloc(bytes.length,7)}
        FROM shared_attachments a WHERE b.attachment_id=a.id AND a.tenant_id=b.tenant_id
          AND a.tenant_id=${tenantId} AND a.object_id=${drift.correctionId}`);
      return 'clean';
    }});
    assert.equal(late,null,'A result cannot certify modified bytes');
    assert.equal(await progress(drift),null);
    assert.equal(await correction.readWorkerCorrectionAttachment(drift),null);

    const superseded=await stage();
    const former=await scan(superseded,{name:'fixture',configured:true,scan:async input=>{
      await clean(input);
      await db.update(items).set({version:2,status:'submitted'}).where(eq(items.id,superseded.correctionId));
      return 'clean';
    }});
    assert.equal(former,null,'A result cannot certify a changed assignment');
    assert.equal(await progress(superseded),null);
    const expires=await stage();
    assert.equal(await scan(expires,{name:'fixture',configured:true,scan:async()=>{
      await db.execute(sql`UPDATE shared_attachments SET retention_until=NOW()-INTERVAL '1 minute'
        WHERE tenant_id=${tenantId} AND object_id=${expires.correctionId}`);
      return 'clean';
    }}),null);
    assert.equal(await correction.readWorkerCorrectionAttachment(expires),null);
    assert.equal(await progress(expires),null);

    const concurrent=await stage();
    let arrivals=0, release:()=>void=()=>{};
    const barrier=new Promise<void>(resolve=>{release=resolve;});
    const race={name:'fixture',configured:true,scan:async()=>{
      if(++arrivals===2)release();
      await barrier;
      return 'clean' as const;
    }};
    const results=await Promise.all([scan(concurrent,race),scan(concurrent,race)]);
    assert.equal(results.filter(r=>r==='clean').length,1);
    assert.equal(results.filter(r=>r===null).length,1);
    assert.deepEqual(await correction.readWorkerCorrectionAttachment(concurrent),{content:bytes,sha256});

    const statuses=await db.execute(sql`SELECT scan_status FROM shared_attachments
      WHERE tenant_id=${tenantId} AND object_id IN (${drift.correctionId},${superseded.correctionId})`);
    assert.deepEqual(statuses.rows,[{scan_status:'pending'},{scan_status:'pending'}]);
  } finally {
    await cleanupUser(owner.id);
    if(createdModule)await cleanupModule(createdModule);
  }
});
