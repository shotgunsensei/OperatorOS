import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import { and, eq, sql } from 'drizzle-orm';
import { db, databasePool } from '../src/db.js';
import { moduleWorkflowItems as items, tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { processSharedJobBatch } from '../src/lib/shared-background-jobs.js';
import { setAttachmentScannerForTests } from '../src/lib/shared-attachments.js';
import { createSnapProofPdf } from '../src/lib/snapproofos-exports.js';
import { createClamAvScanner } from '../src/lib/clamav-scanner.js';
import { rehearseExpiredPermitBlobPurge } from './fixtures/permit-retention-purge.js';
import { inspectFixturePermitRetention } from './fixtures/permit-retention-inventory.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

test('Assigned Permit worker uploads once; only current scoped reviewers can download clean exact bytes', async () => {
  const realScanner = process.env.PERMIT_REHEARSAL_REAL_CLAMD === '1';
  if (realScanner) {
    assert.equal(process.env.NODE_ENV, 'test');
    assert.equal(process.env.PARITY_DATABASE_IS_DISPOSABLE, '1');
    assert.equal(process.env.PERMIT_REHEARSAL_CHROMIUM, undefined,
      'Real adapter proof has no MIME-accepted infected fixture. Run the synthetic phone test separately.');
    const url = new URL(databasePool.options.connectionString ?? '');
    assert.equal(url.hostname, '127.0.0.1');
    assert.match(url.pathname, /^\/operatoros_permit_custody_test_[a-z0-9_]+$/);
    assert.equal(url.search + url.hash, '');
    const actual = await databasePool.query<{safe:boolean}>(`SELECT current_database()=$1
      AND inet_server_addr()='127.0.0.1'::inet AS safe`, [url.pathname.slice(1)]);
    assert.equal(actual.rows[0]?.safe, true);
  }
  await ensureSchemaReady();
  const { mountPermitCorrectionFilePilot }=await import('../src/routes/permit-correction-file-pilot.js');
  const {commandConstructionCorrection}=await import('../src/lib/industry/construction-correction-store.js');
  const Fastify=(await import('fastify')).default;
  const cookie=(await import('@fastify/cookie')).default;
  const {signToken}=await import('../src/lib/auth.js');
  const app=Fastify(), off=Fastify();
  const module=await createTestModule('permit-warranty');
  const title='Synthetic inspection';
  const [manager,worker,inTenant,outsider]=await Promise.all([createTestUser(),createTestUser(),createTestUser(),createTestUser()]);
  const tenant=manager.currentTenantId;
  type Actor=typeof manager;
  let finishScan:'clean'|'unavailable'|'infected'='unavailable';
  const fixtureDaemon = createClamAvScanner({host:'127.0.0.1',port:57542,timeoutMs:15_000});
  const unavailableDaemon = createClamAvScanner({host:'127.0.0.1',port:57543,timeoutMs:1_000});
  let scannedBytes = 0;
  setAttachmentScannerForTests({name:'disposable-permit-fixture',configured:true,async scan(input){
    if (!realScanner) return finishScan;
    assert.equal(finishScan==='clean'||finishScan==='unavailable',true);
    assert.equal(createHash('sha256').update(input.content).digest('hex'),input.sha256);
    if (finishScan === 'unavailable') return unavailableDaemon.scan(input);
    const verdict = await fixtureDaemon.scan(input);
    scannedBytes += input.content.length;
    return verdict;
  }});
  try {
    await db.insert(tenantUsers).values([worker,inTenant].map(a=>({tenantId:tenant,userId:a.id,role:'member'})));
    await db.insert(tenantModules).values([tenant,outsider.currentTenantId].map(tenantId=>({
      tenantId,moduleId:module.id,status:'enabled',source:'admin',allowAllMembers:true,
    })));
    await db.insert(tenantUserModuleAccess).values([manager,worker,inTenant].map(a=>({
      tenantId:tenant,moduleId:module.id,userId:a.id,accessLevel:a===manager?'manager':'user',
    })));
    const scope={tenantId:tenant,moduleSlug:'permit-warranty',createdByUserId:manager.id,title};
    const [project,otherProject]=await db.insert(items).values([1,2].map(()=>({
      ...scope,itemType:'industry_v1:project',status:'active',data:{},
    }))).returning();
    const add=async(itemType:string,data:Record<string,string>,creator=manager.id)=>{
      const [row]=await db.insert(items).values({...scope,itemType,status:'recorded',data,createdByUserId:creator}).returning();
      return row;
    };
    const permit=await add('industry_v1:permit',{projectId:project.id});
    const inspection=await add('industry_v1:inspection',{permitId:permit.id});
    const failure=await add('industry_v1:inspection_attempt',{inspectionId:inspection.id,outcome:'corrections_required',occurred:'2026-12-10'});
    const proof=await add('industry_v1:inspection_evidence',{inspectionId:inspection.id,category:'photo_reference',reference:'SYNTHETIC-PROOF',observed:'2026-12-11'},worker.id);
    const secondProof=await add('industry_v1:inspection_evidence',{inspectionId:inspection.id,category:'photo_reference',reference:'SECOND-SYNTHETIC-PROOF',observed:'2026-12-11'},worker.id);
    const [correction,otherCorrection]=await db.insert(items).values([1,2].map(()=>({
      ...scope,itemType:'construction_inspection_correction_v1',status:'assigned',
      data:{projectId:project.id,assigneeId:worker.id,failureId:failure.id},
    }))).returning();
    const base='/v1/modules/permit-warranty/projects/'+project.id+'/inspection-corrections/'+correction.id+'/private-file-pilot';
    await app.register(cookie);
    assert.equal(await mountPermitCorrectionFilePilot(off,tenant,{}),false);
    assert.equal(await mountPermitCorrectionFilePilot(app,tenant,process.env),true);
    await off.ready();await app.ready();
    assert.equal((await off.inject({method:'POST',url:base})).statusCode,404);
    const headers=(actor:Actor)=>({authorization:'Bearer '+signToken({
      userId:actor.id,email:actor.email,role:actor.role,tokenVersion:actor.tokenVersion,sessionType:'platform',
    }),'x-tenant-id':actor===outsider?outsider.currentTenantId:tenant});
    const call=(actor:Actor,method:'POST'|'GET',url:string,payload?:unknown)=>app.inject({
      method,url,headers:headers(actor),...(payload?{payload:payload as Record<string,unknown>}:{})});
    const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=','base64');
    const digest=createHash('sha256').update(bytes).digest('hex');
    const form={requestId:randomUUID(),expectedVersion:correction.version,evidenceId:proof.id,evidenceVersion:proof.version,mime:'image/png',contentBase64:bytes.toString('base64')};
    assert.equal((await call(inTenant,'POST',base,form)).statusCode,404);
    assert.equal((await call(manager,'POST',base,form)).statusCode,404);
    assert.equal((await call(outsider,'POST',base,form)).statusCode,404);
    assert.equal((await call(worker,'POST',base,{...form,expectedVersion:99})).statusCode,409);
    assert.equal((await call(worker,'POST',base,{...form,mime:'application/pdf'})).statusCode,400);
    assert.equal((await call(worker,'POST',base,{...form,evidenceVersion:proof.version+1})).statusCode,404);
    const race=await Promise.all([call(worker,'POST',base,form),call(worker,'POST',base,form)]);
    assert.deepEqual(race.map(response=>response.statusCode).sort(),[200,201]);
    const info=race.find(response=>response.statusCode===201)!.json();
    assert.deepEqual(race.find(response=>response.statusCode===200)!.json(),{...info,replayed:true});
    assert.deepEqual(Object.keys(info).sort(),['id','mime','replayed','sha256','size']);
    assert.equal(info.sha256,digest);
    assert.equal(info.size,bytes.length);
    const same=await call(worker,'POST',base,form);
    assert.equal(same.statusCode,200,same.body);
    assert.deepEqual(same.json(),{...info,replayed:true});
    assert.equal((await call(worker,'POST',base,{...form,requestId:randomUUID()})).statusCode,409);
    const workerStatus=base+'/receipt?version='+correction.version;
    const pendingReceipt=await call(worker,'GET',workerStatus);
    assert.equal(pendingReceipt.statusCode,200,pendingReceipt.body);
    assert.deepEqual(pendingReceipt.json(),{id:info.id,mime:'image/png',size:bytes.length,status:'pending'});
    assert.notEqual((await call(manager,'GET',workerStatus)).statusCode,200);
    const read=base+'/'+info.id+'?version='+correction.version;
    assert.equal((await call(manager,'GET',read)).statusCode,409); // pending
    const emptyInventory={state:'counted',attachments:0,attachmentsWithoutExactReceipt:0,noRetentionDeadline:0,
      expiredPrimaryBlobs:0,expiredPrimaryBytes:0,expiredOutsideSharedPurge:0,expiredWithOutstandingScan:0};
    await assert.rejects(inspectFixturePermitRetention('invalid-fixture-tenant',module.id),/verified disposable loopback fixture/);
    assert.deepEqual(await inspectFixturePermitRetention(outsider.currentTenantId,module.id),emptyInventory);
    assert.deepEqual(await inspectFixturePermitRetention(tenant,module.id),{...emptyInventory,attachments:1});
    const firstPurge={tenantId:tenant,moduleId:module.id,fileId:info.id,sha256:digest};
    const [firstRetention]=(await db.execute<{retention:string}>(sql`SELECT retention_until::text AS retention
      FROM shared_attachments WHERE tenant_id=${tenant} AND object_id=${info.id}`)).rows;
    assert.match(firstRetention?.retention??'',/^\d{4}-\d{2}-\d{2} /);
    // Age the synthetic pending file without touching its bytes or starting a job.
    await db.execute(sql`UPDATE shared_attachments SET retention_until=NOW()-INTERVAL '1 minute'
      WHERE tenant_id=${tenant} AND object_id=${info.id}`);
    try{
      const withPending={...emptyInventory,attachments:1,expiredPrimaryBlobs:1,expiredPrimaryBytes:bytes.length,
        expiredOutsideSharedPurge:1,expiredWithOutstandingScan:1};
      assert.deepEqual(await inspectFixturePermitRetention(tenant,module.id),withPending);
      assert.equal((await call(worker,'GET',workerStatus)).statusCode,409);
      assert.equal(await rehearseExpiredPermitBlobPurge(firstPurge),'withheld');
      assert.deepEqual(await inspectFixturePermitRetention(tenant,module.id),withPending,
        'inventory and expiry denial must not purge the blob or cancel the pending job');
    }finally{
      await db.execute(sql`UPDATE shared_attachments SET retention_until=${firstRetention.retention}::timestamp
        WHERE tenant_id=${tenant} AND object_id=${info.id}`);
    }
    assert.equal((await call(worker,'GET',workerStatus)).json().status,'pending');
    await processSharedJobBatch({workerId:'synthetic-permit-worker'});
    assert.equal((await call(manager,'GET',read)).statusCode,409); // scanner unavailable
    assert.equal((await call(worker,'GET',workerStatus)).json().status,realScanner?'pending':'withheld');
    let heldRetryId: string | undefined;
    if (realScanner) {
      const retry=await db.execute<{id:string}>(sql`SELECT id FROM shared_jobs WHERE tenant_id=${tenant}
        AND status='retry' AND last_error_code='ATTACHMENT_SCANNER_UNAVAILABLE'`);
      assert.equal(retry.rows.length,1,'a real unavailable scanner queues a retry and no read access');
      heldRetryId=retry.rows[0].id;
      // Control timing only in this disposable fixture. Keep the unavailable
      // job outside the next batch so it cannot hide the separate clean path.
      await db.execute(sql`UPDATE shared_jobs SET run_at=NOW()+INTERVAL '1 hour'
        WHERE tenant_id=${tenant} AND id=${heldRetryId} AND status='retry'`);
    }
    assert.equal((await call(worker,'GET',read)).statusCode,409);
    // A phone drives the same signed Fastify/PG routes. Browser traffic is
    // intercepted locally; no browser request can leave the synthetic origin.
    const chromiumPath=process.env.PERMIT_REHEARSAL_CHROMIUM;
    if(chromiumPath){
      const web=resolve(import.meta.dirname,'../../web');
      const browserTools=createRequire(resolve(web,'package.json'))('@playwright/test') as typeof import('../../web/node_modules/@playwright/test');
      const script=readFileSync(resolve(web,'e2e/fixtures/permit-private-file-rehearsal.js'),'utf8');
      const browser=await browserTools.chromium.launch({executablePath:chromiumPath,args:['--disable-background-networking']});
      const infectedCorrection=await add('construction_inspection_correction_v1',{projectId:project.id,assigneeId:worker.id,failureId:failure.id});
      await db.update(items).set({status:'assigned'}).where(eq(items.id,infectedCorrection.id));
      const infectedPath=base.replace(correction.id,infectedCorrection.id);
      const openPage=async(actor:Actor,target:{path:string;version:number;assigned:boolean;evidenceId?:string;evidenceVersion?:number})=>{
        const page=await browser.newPage({viewport:{width:390,height:844}});
        const origin='https://permit-fixture.invalid';
        await page.route('**/*',async route=>{
          const req=route.request(),url=new URL(req.url());
          if(url.origin!==origin)return route.abort();
          if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
            <form id="stage"><label>Private proof file <input id="proof-file" type="file" accept="image/png,image/jpeg,application/pdf"></label>
            <button id="upload">Stage private proof</button></form>
            <button id="reload">Check exact receipt</button><button id="retry" hidden>Retry same upload</button>
            <p id="status" role="status"></p><p id="receipt"></p><a id="download" hidden>Download clean file</a>`});
          if(url.pathname!==target.path&&!url.pathname.startsWith(target.path+'/'))return route.abort();
          if(!['GET','POST'].includes(req.method()))return route.abort();
          const seen=await call(actor,req.method() as 'GET'|'POST',url.pathname+url.search,req.postDataJSON()??undefined);
          return route.fulfill({status:seen.statusCode,headers:seen.headers as Record<string,string>,body:seen.rawPayload});
        });
        await page.goto(origin);
        await page.evaluate(value=>Reflect.set(window,'permitFileFixture',value),target);
        await page.addScriptTag({content:script});return page;
      };
      try{
        const technician=await openPage(worker,{path:infectedPath,version:infectedCorrection.version,assigned:true,evidenceId:proof.id,evidenceVersion:proof.version});
        await technician.getByLabel('Private proof file').setInputFiles({name:'synthetic-local-name.png',mimeType:'image/png',buffer:bytes});
        await technician.getByRole('button',{name:'Stage private proof'}).click();
        await browserTools.expect(technician.getByRole('status')).toContainText('Scan pending');
        await browserTools.expect(technician.getByRole('link',{name:'Download clean file'})).toHaveCount(0);
        const staged=await call(worker,'GET',infectedPath+'/receipt?version='+infectedCorrection.version);
        assert.equal(staged.statusCode,200,staged.body);
        assert.doesNotMatch(staged.body,/synthetic-local-name|SYNTHETIC-PROOF/);
        finishScan='infected';
        await processSharedJobBatch({workerId:'synthetic-permit-worker'});
        await technician.getByRole('button',{name:'Check exact receipt'}).click();
        await browserTools.expect(technician.getByRole('status')).toContainText('File withheld');
        await browserTools.expect(technician.getByRole('link',{name:'Download clean file'})).toHaveCount(0);
        assert.equal((await call(worker,'GET',infectedPath+'/'+staged.json().id+'?version='+infectedCorrection.version)).statusCode,409);
        const submitted=await commandConstructionCorrection({tenantId:tenant,actorId:worker.id,projectId:project.id,manager:false},
          infectedCorrection.id,{action:'submit',expectedVersion:infectedCorrection.version,evidenceId:proof.id});
        const reviewer=await openPage(manager,{path:infectedPath,version:submitted.version,assigned:false});
        await browserTools.expect(reviewer.getByRole('button',{name:'Stage private proof'})).toHaveCount(0);
        await reviewer.getByRole('button',{name:'Check exact receipt'}).click();
        await browserTools.expect(reviewer.getByText('Receipt '+staged.json().id,{exact:false})).toBeVisible();
        await browserTools.expect(reviewer.getByRole('status')).toContainText('File withheld');
        await browserTools.expect(reviewer.getByRole('link',{name:'Download clean file'})).toHaveCount(0);

        // A second phone flow exercises the actual file input and download.
        // This synthetic verdict does not stand in for the separate real daemon run.
        const pdfCorrection=await add('construction_inspection_correction_v1',{projectId:project.id,assigneeId:worker.id,failureId:failure.id});
        await db.update(items).set({status:'assigned'}).where(eq(items.id,pdfCorrection.id));
        const pdfProof=await add('industry_v1:inspection_evidence',{inspectionId:inspection.id,category:'photo_reference',
          reference:'SYNTHETIC-PICKER-PROOF',observed:'2026-12-11'},worker.id);
        const pdfPath=base.replace(correction.id,pdfCorrection.id);
        const chosenPdf=createSnapProofPdf(['Synthetic phone picker proof','No customer or site data.']);
        const pdfWorker=await openPage(worker,{path:pdfPath,version:pdfCorrection.version,assigned:true,
          evidenceId:pdfProof.id,evidenceVersion:pdfProof.version});
        await pdfWorker.getByLabel('Private proof file').setInputFiles({name:'synthetic-phone-proof.pdf',mimeType:'application/pdf',buffer:chosenPdf});
        await pdfWorker.getByRole('button',{name:'Stage private proof'}).click();
        await browserTools.expect(pdfWorker.getByRole('status')).toContainText('Scan pending');
        await browserTools.expect(pdfWorker.getByRole('link',{name:'Download clean file'})).toHaveCount(0);
        const pendingPdf=await call(worker,'GET',pdfPath+'/receipt?version='+pdfCorrection.version);
        assert.equal(pendingPdf.statusCode,200,pendingPdf.body);
        assert.doesNotMatch(pendingPdf.body,/synthetic-phone-proof|SYNTHETIC-PICKER-PROOF/);
        assert.equal(pendingPdf.json().mime,'application/pdf');
        assert.equal(pendingPdf.json().size,chosenPdf.length);

        finishScan='clean';
        await processSharedJobBatch({workerId:'synthetic-permit-worker'});
        const priorReviewer=await openPage(manager,{path:pdfPath,version:pdfCorrection.version,assigned:false});
        await priorReviewer.getByRole('button',{name:'Check exact receipt'}).click();
        await browserTools.expect(priorReviewer.getByRole('status')).toContainText('The exact private receipt is unavailable.');
        await browserTools.expect(priorReviewer.getByRole('link',{name:'Download clean file'})).toHaveCount(0);
        const pdfSubmitted=await commandConstructionCorrection({tenantId:tenant,actorId:worker.id,projectId:project.id,manager:false},
          pdfCorrection.id,{action:'submit',expectedVersion:pdfCorrection.version,evidenceId:pdfProof.id});
        const pdfReviewer=await openPage(manager,{path:pdfPath,version:pdfSubmitted.version,assigned:false});
        await browserTools.expect(pdfReviewer.getByRole('button',{name:'Stage private proof'})).toHaveCount(0);
        await pdfReviewer.getByRole('button',{name:'Check exact receipt'}).click();
        await browserTools.expect(pdfReviewer.getByRole('status')).toContainText('A clean scan is recorded.');
        await browserTools.expect(pdfReviewer.getByText('Receipt '+pendingPdf.json().id+' · application/pdf · '+chosenPdf.length+' bytes')).toBeVisible();
        const downloadWaiting=pdfReviewer.waitForEvent('download',{timeout:5000});
        await pdfReviewer.getByRole('link',{name:'Download clean file'}).click();
        const download=await downloadWaiting;
        assert.notEqual(download.suggestedFilename(),'synthetic-phone-proof.pdf');
        assert.deepEqual(readFileSync(await download.path()),chosenPdf);
      }finally{await browser.close();}
    }
    // Use a distinct still-active assignment, not a generic rescan or a
    // manually rewritten safety result, to exercise the clean path.
    finishScan='clean';
    const second=base.replace(correction.id,otherCorrection.id);
    const pdf=createSnapProofPdf(['Synthetic Permit inspection proof','No customer or site data.']);
    const secondUpload=await call(worker,'POST',second,{...form,requestId:randomUUID(),expectedVersion:otherCorrection.version,
      evidenceId:secondProof.id,evidenceVersion:secondProof.version,mime:'application/pdf',contentBase64:pdf.toString('base64')});
    assert.equal(secondUpload.statusCode,201,secondUpload.body);
    await processSharedJobBatch({workerId:'synthetic-permit-worker'});
    const correctionScope={tenantId:tenant,actorId:worker.id,projectId:project.id,manager:false};
    assert.equal((await call(manager,'GET',second+'/'+secondUpload.json().id+'?version='+otherCorrection.version)).statusCode,409);
    const submitted=await commandConstructionCorrection(correctionScope,otherCorrection.id,{action:'submit',expectedVersion:otherCorrection.version,evidenceId:secondProof.id});
    const secondRead=second+'/'+secondUpload.json().id+'?version='+submitted.version;
    const discovery=second+'/receipt?version='+submitted.version;
    const reviewed=await call(manager,'GET',discovery);
    assert.equal(reviewed.statusCode,200,reviewed.body);
    assert.deepEqual(reviewed.json(),{id:secondUpload.json().id,mime:'application/pdf',size:pdf.length,status:'clean'});
    assert.equal((await call(outsider,'GET',discovery)).statusCode,404);
    for(const actor of [manager,worker]){
      const download=await call(actor,'GET',secondRead);
      assert.equal(download.statusCode,200,download.body);
      assert.equal(download.headers['cache-control'],'private, no-store');
      assert.equal(download.headers['x-content-type-options'],'nosniff');
      assert.match(String(download.headers['content-disposition']),/^attachment;/);
      assert.equal(download.headers['content-type'],'application/octet-stream');
      assert.deepEqual(download.rawPayload,pdf);
    }
    if (heldRetryId) {
      assert.equal(scannedBytes,pdf.length,'the real daemon scanned the separate generated PDF exactly once');
      assert.deepEqual((await call(worker,'GET',workerStatus)).json(),
        {id:info.id,mime:'image/png',size:bytes.length,status:'pending'});
      await db.execute(sql`UPDATE shared_jobs SET run_at=NOW()
        WHERE tenant_id=${tenant} AND id=${heldRetryId} AND status='retry'`);
      await processSharedJobBatch({workerId:'synthetic-permit-worker'});
      assert.equal(scannedBytes,pdf.length+bytes.length,'the real daemon accepted the original PNG retry once');
      assert.deepEqual((await call(worker,'GET',workerStatus)).json(),
        {id:info.id,mime:'image/png',size:bytes.length,status:'clean'});
      assert.equal((await call(manager,'GET',read)).statusCode,409,
        'clean does not bypass the required submission version');
    }
    await db.update(items).set({version:secondProof.version+1}).where(and(eq(items.tenantId,tenant),eq(items.id,secondProof.id)));
    assert.equal((await call(manager,'GET',secondRead)).statusCode,404);
    await db.update(items).set({version:secondProof.version}).where(and(eq(items.tenantId,tenant),eq(items.id,secondProof.id)));
    assert.equal((await call(manager,'GET',secondRead.replace('?version='+submitted.version,'?version='+otherCorrection.version))).statusCode,409);
    assert.equal((await call(inTenant,'GET',secondRead)).statusCode,404);
    assert.equal((await call(outsider,'GET',secondRead)).statusCode,404);
    assert.equal((await call(manager,'GET',secondRead.replace(project.id,otherProject.id))).statusCode,404);
    assert.equal((await call(manager,'GET',secondRead.replace(otherCorrection.id,correction.id).replace('?version='+submitted.version,'?version='+correction.version))).statusCode,404);
    await db.delete(tenantUserModuleAccess).where(and(eq(tenantUserModuleAccess.tenantId,tenant),
      eq(tenantUserModuleAccess.userId,manager.id),eq(tenantUserModuleAccess.moduleId,module.id)));
    assert.equal((await call(manager,'GET',secondRead)).statusCode,404,'tenant ownership alone is not a private file grant');
    await db.insert(tenantUserModuleAccess).values({tenantId:tenant,moduleId:module.id,userId:manager.id,accessLevel:'manager'});

    await db.update(items).set({version:submitted.version+1}).where(and(eq(items.tenantId,tenant),eq(items.id,otherCorrection.id)));
    assert.equal((await call(manager,'GET',secondRead)).statusCode,409);
    await db.update(items).set({version:submitted.version}).where(and(eq(items.tenantId,tenant),eq(items.id,otherCorrection.id)));
    // A retained blob is not readable after its explicit custody window.
    await db.execute(sql`UPDATE shared_attachments SET retention_until=NOW()-INTERVAL '1 minute'
      WHERE tenant_id=${tenant} AND object_id=${secondUpload.json().id}`);
    assert.equal((await call(manager,'GET',secondRead)).statusCode,409);
    const withCleanExpired={...emptyInventory,attachments:chromiumPath?4:2,expiredPrimaryBlobs:1,
      expiredPrimaryBytes:pdf.length,expiredOutsideSharedPurge:1,expiredWithOutstandingScan:0};
    assert.deepEqual(await inspectFixturePermitRetention(tenant,module.id),withCleanExpired,
      'previously clean download denied does not demonstrate primary storage purge');
    assert.equal((await call(worker,'GET',secondRead)).statusCode,409);
    assert.deepEqual(await inspectFixturePermitRetention(tenant,module.id),withCleanExpired);
    const exactPurge={tenantId:tenant,moduleId:module.id,fileId:secondUpload.json().id,sha256:secondUpload.json().sha256};
    const oldReceipt=async()=> (await db.select().from(items).where(and(eq(items.id,exactPurge.fileId),eq(items.tenantId,tenant))))[0];
    const original=await oldReceipt();
    assert.ok(original);
    const neighbor=async()=> (await db.execute<{length:number;version:number}>(sql`
      SELECT b.content_length::int AS length,a.version
      FROM shared_attachments a JOIN shared_attachment_blobs b ON b.tenant_id=a.tenant_id AND b.attachment_id=a.id
      WHERE a.tenant_id=${tenant} AND a.module_id=${module.id} AND a.object_id=${info.id} AND a.blob_purged_at IS NULL
    `)).rows[0];
    const intact=await neighbor();
    assert.equal(intact?.length,bytes.length);
    await assert.rejects(rehearseExpiredPermitBlobPurge({...exactPurge,tenantId:'not-a-fixture-uuid'}),/verified disposable loopback fixture/);
    assert.equal(await rehearseExpiredPermitBlobPurge({...exactPurge,tenantId:outsider.currentTenantId}),'withheld');
    assert.equal(await rehearseExpiredPermitBlobPurge({...exactPurge,moduleId:randomUUID()}),'withheld');
    assert.equal(await rehearseExpiredPermitBlobPurge({...exactPurge,sha256:'0'.repeat(64)}),'withheld');
    assert.equal(await rehearseExpiredPermitBlobPurge(firstPurge),'withheld','still-in-retention neighboring file');
    assert.deepEqual(await inspectFixturePermitRetention(tenant,module.id),withCleanExpired);
    const purge=await Promise.all([rehearseExpiredPermitBlobPurge(exactPurge),rehearseExpiredPermitBlobPurge(exactPurge)]);
    assert.deepEqual(purge.sort(),['purged','withheld']);
    assert.deepEqual(await oldReceipt(),original,'purge preserves immutable file receipt and lineage');
    assert.deepEqual(await neighbor(),intact,'the unexpired neighboring blob and its metadata remain unchanged');
    assert.deepEqual(await inspectFixturePermitRetention(tenant,module.id),{...emptyInventory,attachments:withCleanExpired.attachments});
    const [primary]= (await db.execute<{gone:boolean;audit:boolean}>(sql`
      SELECT NOT EXISTS(SELECT 1 FROM shared_attachment_blobs b WHERE b.attachment_id=a.id AND b.tenant_id=a.tenant_id) AS gone,
        a.blob_purged_at IS NOT NULL AND a.sha256=${exactPurge.sha256} AS audit
      FROM shared_attachments a WHERE a.tenant_id=${tenant} AND a.module_id=${module.id} AND a.object_id=${exactPurge.fileId}
    `)).rows;
    assert.deepEqual(primary,{gone:true,audit:true});
    assert.equal((await call(manager,'GET',secondRead)).statusCode,409);
    const returned=await commandConstructionCorrection({tenantId:tenant,actorId:manager.id,projectId:project.id,manager:true},
      otherCorrection.id,{action:'return',requestId:randomUUID(),expectedVersion:submitted.version,expectedEvidenceId:secondProof.id,
        expectedEvidenceVersion:secondProof.version,reason:'Repeat the physical inspection and record new evidence.'});
    assert.equal((await call(worker,'GET',secondRead)).statusCode,409);
    const returnedBase={...form,requestId:randomUUID(),expectedVersion:returned.version};
    for(const oldEvidence of [proof,secondProof]){
      const refused=await call(worker,'POST',second,{...returnedBase,evidenceId:oldEvidence.id,evidenceVersion:oldEvidence.version});
      assert.equal(refused.statusCode,409,'evidence recorded before the exact return cannot stage another file');
    }
    const replacement=await add('industry_v1:inspection_evidence',{inspectionId:inspection.id,category:'photo_reference',
      reference:'FRESH-SYNTHETIC-PROOF',observed:'2026-12-12'},worker.id);
    const staged=await call(worker,'POST',second,{...returnedBase,evidenceId:replacement.id,evidenceVersion:replacement.version});
    assert.equal(staged.statusCode,201,staged.body);
    assert.notEqual(staged.json().id,secondUpload.json().id);
    const replacementRead=second+'/'+staged.json().id+'?version='+returned.version;
    await processSharedJobBatch({workerId:'synthetic-permit-worker'});
    assert.equal((await call(manager,'GET',replacementRead)).statusCode,409,'a clean replacement is not submitted proof');
    const reviewedReplacement=await commandConstructionCorrection(correctionScope,otherCorrection.id,
      {action:'submit',expectedVersion:returned.version,evidenceId:replacement.id});
    const replacementDownload=await call(manager,'GET',replacementRead.replace('?version='+returned.version,'?version='+reviewedReplacement.version));
    assert.equal(replacementDownload.statusCode,200,replacementDownload.body);
    assert.deepEqual(replacementDownload.rawPayload,bytes);
    assert.equal((await call(manager,'GET',secondRead.replace('?version='+submitted.version,'?version='+reviewedReplacement.version))).statusCode,404);
    const stored=await db.execute(sql`SELECT COUNT(*)::int AS n FROM shared_attachments WHERE tenant_id=${tenant}`);
    assert.equal(stored.rows[0]?.n,chromiumPath?5:3,'one durable file per exact assignment version, including both phone checks');

  } finally {
    setAttachmentScannerForTests(null);
    await app.close();await off.close();
    await db.execute(sql`DELETE FROM shared_jobs WHERE tenant_id=${tenant}`);
    await db.execute(sql`DELETE FROM shared_attachment_blobs WHERE tenant_id=${tenant}`);
    await db.execute(sql`DELETE FROM shared_attachments WHERE tenant_id=${tenant}`);
    await db.delete(items).where(eq(items.tenantId,tenant));
    for(const actor of [outsider,inTenant,worker,manager])await cleanupUser(actor.id);
    await cleanupModule(module.id);
  }
});
