import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {createClamAvScanner} from '../../../api/src/lib/clamav-scanner.js';
import {connect} from 'node:net';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import test from 'node:test';
import {chromium,expect} from '@playwright/test';
import {build} from 'esbuild';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import {sql} from 'drizzle-orm';
import {SESSION_COOKIE_NAME} from '../../../../packages/auth/index.js';
import {closeDatabasePool,databasePool,db} from '../../../api/src/db.js';
import {signToken} from '../../../api/src/lib/auth.js';
import {ATTACHMENT_SCAN_JOB,setAttachmentScannerForTests} from '../../../api/src/lib/shared-attachments.js';
import {processSharedJob} from '../../../api/src/lib/shared-background-jobs.js';
import {requestAttachmentRescan} from '../../../api/src/lib/shared-platform-control-plane.js';
import {moduleWorkflowItems as items,tenantModules,tenantUsers,tenantUserModuleAccess} from '../../../api/src/schema.js';
import {registerConstructionCorrectionRoutes} from '../../../api/src/routes/construction-correction-routes.js';
import {createTestModule,createTestUser,ensureSchemaReady} from '../../../api/test/_setup.js';

test('signed Permit phone worker loses an upload reply, submits once after scan, and desktop manager reopens exact bytes', {timeout:70_000},async()=>{
  const target=new URL(databasePool.options.connectionString??'');
  assert.ok(process.env.PERMIT_CUSTODY_SIGNED_FIXTURE==='1'&&process.env.NODE_ENV==='test'&&
    target.protocol==='postgresql:'&&target.hostname==='127.0.0.1'&&target.username==='church_fixture'&&
    target.pathname==='/operatoros_permit_custody_test');
  // The ordinary fixture still uses its deterministic scanner. This separate
  // proof invokes a genuine runner-local daemon only on the explicitly marked
  // GitHub-hosted disposable database; no inherited scanner endpoint is allowed.
  const realClamAv=process.env.PERMIT_CUSTODY_CLAMAV_FIXTURE==='1';
  if(realClamAv)assert.ok(process.env.CI==='true'&&process.env.GITHUB_ACTIONS==='true'&&
    process.env.RUNNER_ENVIRONMENT==='github-hosted'&&process.env.PARITY_DATABASE_IS_DISPOSABLE==='1'&&
    target.port==='55455'&&process.env.APP_ENV==='test'&&process.env.OPERATOROS_DETERMINISTIC_PROVIDER_MODE==='1');
  const realScanner=()=>createClamAvScanner({host:'127.0.0.1',port:55456,timeoutMs:5000});
  const outageScanner=()=>createClamAvScanner({host:'127.0.0.1',port:55457,timeoutMs:1000});
  const prefix='/api/modules/permit-warranty/';
  const server=fastify({rewriteUrl:req=>req.url?.startsWith(prefix)?'/v1'+req.url.slice(4):req.url??'/'});
  let browser:Awaited<ReturnType<typeof chromium.launch>>|undefined;
  try{
    await ensureSchemaReady();
    const [owner,worker]=await Promise.all([createTestUser(),createTestUser()]);
    const tenantId=owner.currentTenantId;
    const module=await createTestModule('permit-warranty');
    await db.insert(tenantModules).values({tenantId,moduleId:module.id,status:'enabled',source:'admin',allowAllMembers:false});
    await db.insert(tenantUsers).values({tenantId,userId:worker.id,role:'member'});
    await db.insert(tenantUserModuleAccess).values([owner,worker].map(u=>({tenantId,userId:u.id,moduleId:module.id,accessLevel:'user' as const})));
    const seed=async(itemType:string,data:Record<string,string>,status='active',createdAt=new Date('2026-12-21T09:30:00Z'),who=owner.id)=>{
      const [row]=await db.insert(items).values({tenantId,moduleSlug:'permit-warranty',itemType,
        title:'Synthetic Permit '+itemType,data,status,createdAt,createdByUserId:who}).returning();
      return row;
    };
    const project=await seed('industry_v1:project',{});
    const permit=await seed('industry_v1:permit',{projectId:project.id});
    const inspection=await seed('industry_v1:inspection',{permitId:permit.id});
    const failed=await seed('industry_v1:inspection_attempt',{inspectionId:inspection.id,outcome:'corrections_required',occurred:'2026-12-21'});
    const evidence=await seed('industry_v1:inspection_evidence',{inspectionId:inspection.id,category:'photo_reference',
      reference:'Fixture repair reference',observed:'2026-12-21'},'active',new Date('2026-12-21T10:30:00Z'),worker.id);
    const correction=await seed('construction_inspection_correction_v1',{projectId:project.id,failureId:failed.id,
      assigneeId:worker.id,instructions:'Repair inspection issue',due:'2026-12-23'},'assigned');
    const board=prefix+'projects/'+project.id+'/inspection-corrections';
    const upload=board+'/'+correction.id+'/private-files';
    const web=resolve(import.meta.dirname,'../..');
    const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
      import React from 'react';import {createRoot} from 'react-dom/client';
      import {ConstructionInspectionCorrections} from './src/components/industry/ConstructionInspectionCorrections';
      const tenant=${JSON.stringify(tenantId)};
      localStorage.setItem('activeTenantId',tenant);
      createRoot(document.getElementById('root')).render(<ConstructionInspectionCorrections tenantId={tenant}
        projectId=${JSON.stringify(project.id)} canManage={location.pathname==='/manager'} canWrite
        attempts={${JSON.stringify([failed])}} evidence={${JSON.stringify([evidence])}}/>);
    `},bundle:true,write:false,outfile:'permit-pilot.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')}});
    await server.register(cookie);
    registerConstructionCorrectionRoutes(server,r=>(r as {user:{id:string}}).user.id===owner.id,{privateFilePilotTenantId:tenantId});
    const page='<!doctype html><meta name="viewport" content="width=device-width"><main id="root"></main><script src="/permit-pilot.js"></script>';
    for(const path of ['/manager','/worker'])server.get(path,async(_req,reply)=>reply.type('text/html').send(page));
    server.get('/permit-pilot.js',async(_req,reply)=>reply.type('text/javascript').send(bundle.outputFiles[0].text));
    const origin=await server.listen({host:'127.0.0.1',port:0});
    browser=await chromium.launch({executablePath:process.env.PERMIT_CUSTODY_CHROMIUM||undefined,
      args:['--no-proxy-server','--disable-background-networking']});
    const login=async(user:typeof owner,width:number)=>{
      const context=await browser!.newContext({viewport:{width,height:900},acceptDownloads:true,serviceWorkers:'block'});
      await context.addCookies([{name:SESSION_COOKIE_NAME,url:origin,httpOnly:true,sameSite:'Strict',value:signToken({
        sessionType:'module',moduleId:'permit-warranty',tenantId,userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,
      })}]);
      return context;
    };
    const phone=await login(worker,390),desktop=await login(owner,1366);
    let fileId='';
    const payloads:unknown[]=[],retryRequests:unknown[]=[];
    await phone.route('**/*',async route=>{
      const address=new URL(route.request().url());
      if(address.origin!==origin)return route.abort();
      if(address.pathname===upload&&route.request().method()==='POST'){
        const upstream=await route.fetch({maxRedirects:0});
        assert.equal(upstream.status(),payloads.length===0?201:200);
        const result=await upstream.json();
        if(payloads.length===0)fileId=result.file.id;
        assert.equal(result.file.id,fileId);
        payloads.push(route.request().postDataJSON());
        if(payloads.length===1)return route.abort('connectionreset');
        return route.fulfill({response:upstream});
      }
      if(realClamAv&&address.pathname===upload+'/'+fileId+'/retry-scan'&&route.request().method()==='POST'){
        const upstream=await route.fetch({maxRedirects:0});
        assert.equal(upstream.status(),202);
        retryRequests.push(route.request().postDataJSON());
        if(retryRequests.length===1)return route.abort('connectionreset');
        return route.fulfill({response:upstream});
      }
      return route.continue();
    });
    await desktop.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    const workerPage=await phone.newPage(),managerPage=await desktop.newPage();
    const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNQiFn2HwAD5AIigjVZHAAAAABJRU5ErkJggg==','base64');
    const digest=createHash('sha256').update(bytes).digest('hex');
    if(realClamAv){
      // Fixed local daemon and no-listener port. Never test against a supplied
      // address. Match a harmless local synthetic ClamAV fixture signature,
      // not a live sample or a production signature feed.
      const unavailable=await new Promise<string>((done,reject)=>{
        const socket=connect({host:'127.0.0.1',port:55457});
        socket.setTimeout(1000,()=>{socket.destroy();reject(new Error('Outage endpoint did not refuse a connection'));});
        socket.once('connect',()=>{socket.destroy();reject(new Error('Outage endpoint is listening'));});
        socket.once('error',error=>{socket.destroy();done((error as NodeJS.ErrnoException).code??'');});
      });
      assert.equal(unavailable,'ECONNREFUSED');
      const marker=Buffer.from('%PDF-1.7\n%OperatorOS harmless PW08 scanner qualification marker\n','ascii');
      const stage=async(content:Buffer,mimeType:string)=>{
        // A separate synthetic project keeps the real-scanner cases from
        // changing the existing exact browser workload or its duplicate count.
        const fixtureProject=await seed('industry_v1:project',{});
        const fixturePermit=await seed('industry_v1:permit',{projectId:fixtureProject.id});
        const fixtureInspection=await seed('industry_v1:inspection',{permitId:fixturePermit.id});
        const fixtureFailure=await seed('industry_v1:inspection_attempt',{inspectionId:fixtureInspection.id,
          outcome:'corrections_required',occurred:'2026-12-21'});
        const fixtureEvidence=await seed('industry_v1:inspection_evidence',{inspectionId:fixtureInspection.id,
          category:'photo_reference',reference:'Synthetic scanner proof reference',observed:'2026-12-21'},
          'active',new Date('2026-12-21T10:30:00Z'),worker.id);
        const record=await seed('construction_inspection_correction_v1',{projectId:fixtureProject.id,failureId:fixtureFailure.id,
          assigneeId:worker.id,instructions:'Synthetic scanner qualification',due:'2026-12-23'},'assigned');
        const itemUrl=origin+prefix+'projects/'+fixtureProject.id+'/inspection-corrections/'+record.id;
        const checksum=createHash('sha256').update(content).digest('hex');
        const response=await phone.request.post(itemUrl+'/private-files',{data:{
          expectedVersion:record.version,requestId:randomUUID(),mimeType,sha256:checksum,contentBase64:content.toString('base64'),
        }});
        assert.equal(response.status(),201);
        const file=(await response.json()).file;
        assert.equal(file.scanStatus,'pending');
        const statusUrl=itemUrl+'/private-files/'+file.id+'/status?revision='+record.version+'&sha256='+checksum;
        const downloadUrl=itemUrl+'/private-files/'+file.id+'/download?revision='+record.version+'&sha256='+checksum;
        return {record,itemUrl,file,checksum,statusUrl,downloadUrl,evidenceId:fixtureEvidence.id};
      };
      const scan=async(fileId:string,scanner:ReturnType<typeof realScanner>|null,previous:'pending'|'retry')=>{
        // Claim exactly the named fixture's job; never run the global queue.
        // The retry case advances only the isolated fixture clock (run_at).
        const lease='permit-real-clamav-'+randomUUID();
        const claimed=await db.execute(sql`UPDATE shared_jobs SET status='processing',lease_owner=${lease},
          run_at=NOW()-interval '1 second' WHERE tenant_id=${tenantId} AND module_id=${module.id}
          AND handler_key=${ATTACHMENT_SCAN_JOB} AND payload_json->>'attachmentId'=${fileId}
          AND status=${previous} RETURNING *`);
        assert.equal(claimed.rows.length,1);
        setAttachmentScannerForTests(scanner);
        try{await processSharedJob(claimed.rows[0]);}finally{setAttachmentScannerForTests(null);}
        const result=await db.execute(sql`SELECT status,attempt_count,last_error_code FROM shared_jobs
          WHERE tenant_id=${tenantId} AND id=${String(claimed.rows[0].id)}`);
        assert.equal(result.rows.length,1);
        return result.rows[0];
      };
      const deny=async(staged:Awaited<ReturnType<typeof stage>>,expectedScan:'infected'|'pending'|'unavailable')=>{
        const status=await phone.request.get(staged.statusUrl);
        assert.equal(status.status(),200);
        const receipt=(await status.json()).file;
        assert.equal(receipt.scanStatus,expectedScan);
        assert.equal(receipt.sha256,staged.checksum);
        // Even the current receipt after a scanner verdict cannot be submitted.
        const rejected=await phone.request.patch(staged.itemUrl,{data:{
          action:'submit',expectedVersion:staged.record.version,evidenceId:staged.evidenceId,
          privateFile:{id:receipt.id,attachmentVersion:receipt.attachmentVersion,sha256:receipt.sha256},
        }});
        assert.equal(rejected.status(),409);
        const [managerDenied,workerDenied]=await Promise.all([
          desktop.request.get(staged.downloadUrl),phone.request.get(staged.downloadUrl),
        ]);
        assert.equal(managerDenied.status(),404);
        assert.equal(workerDenied.status(),404);
        const rows=await db.execute(sql`SELECT status,version FROM module_workflow_items
          WHERE tenant_id=${tenantId} AND id=${staged.record.id}`);
        assert.equal(rows.rows[0]?.status,'assigned');
        assert.equal(rows.rows[0]?.version,staged.record.version);
      };
      const detected=await stage(marker,'application/pdf');
      assert.deepEqual(await scan(detected.file.id,realScanner(),'pending'),
        {status:'completed',attempt_count:1,last_error_code:null});
      await deny(detected,'infected');
      console.info('PW08-CLAMAV: actual daemon matched the harmless synthetic signature; current receipt, submission and exact bytes remained blocked.');
      const interrupted=await stage(bytes,'image/png');
      assert.deepEqual(await scan(interrupted.file.id,outageScanner(),'pending'),
        {status:'retry',attempt_count:1,last_error_code:'ATTACHMENT_SCANNER_UNAVAILABLE'});
      await deny(interrupted,'pending');
      console.info('PW08-CLAMAV: refused connection retained pending storage and exact retry job; submission and download remained blocked.');
      assert.deepEqual(await scan(interrupted.file.id,realScanner(),'retry'),
        {status:'completed',attempt_count:2,last_error_code:null});
      const recovered=(await (await phone.request.get(interrupted.statusUrl)).json()).file;
      assert.equal(recovered.id,interrupted.file.id);
      assert.equal(recovered.scanStatus,'clean');
      assert.equal(recovered.sha256,interrupted.checksum);
      assert.equal(recovered.attachmentVersion,interrupted.file.attachmentVersion+1);
      const accepted=await phone.request.patch(interrupted.itemUrl,{data:{
        action:'submit',expectedVersion:interrupted.record.version,evidenceId:interrupted.evidenceId,
        privateFile:{id:recovered.id,attachmentVersion:recovered.attachmentVersion,sha256:recovered.sha256},
      }});
      assert.equal(accepted.status(),200);
      const submitted=(await accepted.json()).record;
      const reopened=await desktop.request.get(interrupted.downloadUrl.replace('revision='+interrupted.record.version,'revision='+submitted.version));
      assert.equal(reopened.status(),200);
      assert.deepEqual(await reopened.body(),bytes);
      const exactRows=await db.execute(sql`SELECT count(*)::int AS n FROM shared_attachments
        WHERE tenant_id=${tenantId} AND object_id LIKE ${'correction:'+interrupted.record.id+':%'} AND sha256=${interrupted.checksum}`);
      assert.equal(exactRows.rows[0]?.n,1);
      console.info('PW08-CLAMAV: same original job retried against the actual daemon; clean receipt and exact authorized bytes recovered without a second upload.');
      // A disabled scanner can produce an explicit unavailable receipt rather
      // than a transport retry. Only the worker's private route may recover it.
      const disabled=await stage(bytes,'image/png');
      assert.deepEqual(await scan(disabled.file.id,null,'pending'),{status:'completed',attempt_count:1,last_error_code:null});
      await deny(disabled,'unavailable');
      const unavailableReceipt=(await (await phone.request.get(disabled.statusUrl)).json()).file;
      assert.equal(unavailableReceipt.scanRetryAvailable,true);
      setAttachmentScannerForTests(realScanner());
      try{
        await assert.rejects(requestAttachmentRescan({tenantId,moduleId:module.id,attachmentId:disabled.file.id,actorUserId:owner.id}),
          {code:'ATTACHMENT_RESCAN_NOT_FOUND'});
        const retryUrl=disabled.statusUrl.replace('/status?','/retry-scan?');
        const restarted=await phone.request.post(retryUrl,{data:{attachmentVersion:unavailableReceipt.attachmentVersion}});
        assert.equal(restarted.status(),202);
        const pending=(await restarted.json()).file;
        assert.equal(pending.id,disabled.file.id);assert.equal(pending.scanStatus,'pending');
        assert.equal(pending.attachmentVersion,unavailableReceipt.attachmentVersion+1);
        assert.equal(pending.scanRetryAvailable,undefined);
      }finally{setAttachmentScannerForTests(null);}
      assert.deepEqual(await scan(disabled.file.id,realScanner(),'pending'),{status:'completed',attempt_count:1,last_error_code:null});
      const cleared=(await (await phone.request.get(disabled.statusUrl)).json()).file;
      assert.equal(cleared.scanStatus,'clean');
      assert.equal(cleared.id,disabled.file.id);
      console.info('PW08-CLAMAV: explicit unavailable receipt recovered only through authorized private route; generic rescan remained fenced.');
    }
    await workerPage.goto(origin+'/worker');
    await workerPage.getByLabel('Your recorded repair reference').selectOption(evidence.id);
    await workerPage.getByLabel('Choose a private repair file').setInputFiles({name:'never-store-this.png',mimeType:'image/png',buffer:bytes});
    await expect(workerPage.getByText('Checked on this device. Nothing has been uploaded.')).toBeVisible();
    const button=workerPage.getByRole('button',{name:'Upload selected file privately'});
    const submit=workerPage.getByRole('button',{name:'Submit repair proof'});
    await expect(submit).toBeDisabled();
    assert.equal(payloads.length,0);
    await button.click();
    await expect(workerPage.getByText('The exact file is already staged.',{exact:false})).toBeVisible();
    assert.ok(fileId);
    assert.equal(payloads.length,1);
    // Lose the local tab state and reopen the authoritative metadata without
    // touching raw bytes or replaying the committed upload.
    await workerPage.reload();
    await workerPage.getByLabel('Your recorded repair reference').selectOption(evidence.id);
    await workerPage.getByRole('button',{name:'Find my saved private files'}).click();
    await workerPage.getByRole('button',{name:'Use saved file '+fileId.slice(-8)}).click();
    await expect(workerPage.getByText('Waiting for the file scan.',{exact:false})).toBeVisible();
    assert.equal(payloads.length,1);
    await expect(submit).toBeDisabled();
    await managerPage.goto(origin+'/manager');
    await expect(managerPage.getByText(/Synthetic Permit .* · Assigned/)).toBeVisible();
    await expect(managerPage.getByRole('button',{name:'Download submitted private proof'})).toHaveCount(0);
    const downloads=upload+'/'+fileId+'/download';
    const denied=await desktop.request.get(origin+downloads+'?revision='+correction.version+'&sha256='+digest);
    assert.equal(denied.status(),404);
    if(realClamAv){
      // Exercise five real refused connections to reach the original job's
      // actual dead-letter state; no injected verdicts and no synthetic row
      // status edits. Move only the fixture retry timestamp when claiming.
      const exactJob=()=>db.execute(sql`SELECT id,idempotency_key,requested_by_user_id,payload_json,
        status,attempt_count,max_attempts,last_error_code FROM shared_jobs WHERE tenant_id=${tenantId}
        AND module_id=${module.id} AND handler_key=${ATTACHMENT_SCAN_JOB} AND payload_json->>'attachmentId'=${fileId}`);
      const originalJob=(await exactJob()).rows[0];
      assert.ok(originalJob);assert.equal(originalJob.status,'pending');assert.equal(originalJob.max_attempts,5);
      for(let attempt=1;attempt<=5;attempt++){
        const lease='permit-dead-letter-fixture-'+randomUUID();
        const claimed=await db.execute(sql`UPDATE shared_jobs SET status='processing',lease_owner=${lease},
          run_at=NOW()-interval '1 second' WHERE tenant_id=${tenantId} AND id=${String(originalJob.id)}
            AND status=${attempt===1?'pending':'retry'} RETURNING *`);
        assert.equal(claimed.rows.length,1);
        setAttachmentScannerForTests(outageScanner());
        try{await processSharedJob(claimed.rows[0]);}finally{setAttachmentScannerForTests(null);}
        const result=(await exactJob()).rows[0];
        assert.equal(result.attempt_count,attempt);
        assert.equal(result.status,attempt===5?'dead_letter':'retry');
        assert.equal(result.last_error_code,'ATTACHMENT_SCANNER_UNAVAILABLE');
      }
      const statusUrl=origin+upload+'/'+fileId+'/status?revision='+correction.version+'&sha256='+digest;
      const retryUrl=statusUrl.replace('/status?','/retry-scan?');
      const dead=(await (await phone.request.get(statusUrl)).json()).file;
      assert.equal(dead.scanStatus,'pending');assert.equal(dead.scanRetryAvailable,true);
      await workerPage.getByRole('button',{name:'Check scan status'}).click();
      const scanButton=workerPage.getByRole('button',{name:'Retry saved file scan'});
      await expect(scanButton).toBeEnabled();await expect(submit).toBeDisabled();
      setAttachmentScannerForTests(realScanner());
      try{
        // Exact same tenant manager cannot restart the worker's staged proof.
        assert.equal((await desktop.request.post(retryUrl,{data:{attachmentVersion:dead.attachmentVersion}})).status(),404);
        assert.equal((await phone.request.post(retryUrl.replace(digest,'0'.repeat(64)),{data:{attachmentVersion:dead.attachmentVersion}})).status(),404);
        assert.equal((await phone.request.post(retryUrl,{data:{attachmentVersion:dead.attachmentVersion,contentBase64:'YQ=='}})).status(),400);
        // Simulated DB corruption of this synthetic blob must not requeue.
        const corrupted=Buffer.from(bytes);corrupted[corrupted.length-1]=corrupted[corrupted.length-1]!^1;
        await db.execute(sql`UPDATE shared_attachment_blobs SET content=${corrupted} WHERE tenant_id=${tenantId} AND attachment_id=${fileId}`);
        assert.equal((await phone.request.post(retryUrl,{data:{attachmentVersion:dead.attachmentVersion}})).status(),409);
        assert.equal((await exactJob()).rows[0]?.status,'dead_letter');
        await db.execute(sql`UPDATE shared_attachment_blobs SET content=${bytes} WHERE tenant_id=${tenantId} AND attachment_id=${fileId}`);
        // The accepted 202 response is deliberately lost. Browser must recover
        // the exact newer metadata, without replaying bytes or a second POST.
        await scanButton.click();
        await expect(workerPage.getByText('Waiting for the file scan.',{exact:false})).toBeVisible();
        await expect(scanButton).toHaveCount(0);
        await expect(submit).toBeDisabled();
        assert.deepEqual(retryRequests,[{attachmentVersion:dead.attachmentVersion}]);
        assert.equal((await phone.request.post(retryUrl,{data:{attachmentVersion:dead.attachmentVersion}})).status(),404);
      }finally{setAttachmentScannerForTests(null);}
      const jobs=(await exactJob()).rows;
      assert.equal(jobs.length,1);
      assert.equal(jobs[0].id,originalJob.id);assert.equal(jobs[0].idempotency_key,originalJob.idempotency_key);
      assert.deepEqual(jobs[0].payload_json,originalJob.payload_json);
      assert.equal(jobs[0].requested_by_user_id,originalJob.requested_by_user_id);
      assert.equal(jobs[0].status,'pending');assert.equal(jobs[0].attempt_count,0);
      const current=(await (await phone.request.get(statusUrl)).json()).file;
      assert.equal(current.id,fileId);assert.equal(current.attachmentVersion,dead.attachmentVersion+1);
      assert.equal(current.scanRetryAvailable,undefined);assert.equal(payloads.length,1);
      const audit=await db.execute(sql`SELECT count(*)::int AS n FROM admin_audit_logs WHERE tenant_id=${tenantId}
        AND action='permit_private_proof_scan_retry_requested' AND details->>'targetId'=${fileId}`);
      assert.equal(audit.rows[0]?.n,1);
      console.info('PW08-CLAMAV: actual five-attempt dead-letter recovered through signed phone workflow, one audit, original job and exact blob preserved, lost response required no second POST.');
    }
    const lease='permit-browser-fixture-'+randomUUID();
    const job=await db.execute(sql`UPDATE shared_jobs SET status='processing',lease_owner=${lease}
      WHERE tenant_id=${tenantId} AND module_id=${module.id} AND handler_key=${ATTACHMENT_SCAN_JOB}
        AND payload_json->>'attachmentId'=${fileId} AND status='pending' RETURNING *`);
    assert.equal(job.rows.length,1);
    setAttachmentScannerForTests(realClamAv?realScanner():{name:'synthetic-permit-browser',configured:true,async scan(input){
      assert.deepEqual(input,{content:bytes,detectedMimeType:'image/png',sha256:digest});return 'clean';
    }});
    try{await processSharedJob(job.rows[0]);}finally{setAttachmentScannerForTests(null);}
    await workerPage.getByRole('button',{name:'Check scan status'}).click();
    await expect(workerPage.getByText('File scan passed.',{exact:false})).toBeVisible();
    await submit.click();
    await expect(workerPage.getByText(/Proof recorded for manager review/)).toBeVisible();
    await managerPage.reload();
    // Same signed manager now reviews the exact clean image in the board,
    // without writing a browser download or caching the evidence. Every
    // preview reauthorizes the submitted receipt before and after reading.
    await managerPage.bringToFront();
    const review=managerPage.getByRole('button',{name:'Review submitted private proof'});
    const image=managerPage.getByRole('img',{name:'Verified submitted private repair image'});
    const panel=managerPage.getByRole('region',{name:'Verified private proof review'});
    const exactRevision=(await db.execute(sql`SELECT version FROM module_workflow_items WHERE tenant_id=${tenantId} AND id=${correction.id}`)).rows[0]?.version;
    assert.equal(typeof exactRevision,'number');
    const submittedStatus=origin+upload+'/'+fileId+'/status?revision='+exactRevision+'&sha256='+digest;
    const submittedDownload=origin+downloads+'?revision='+exactRevision+'&sha256='+digest;
    let automaticDownloads=0;
    const previewReads:string[]=[];
    const recordRead=(request:import('@playwright/test').Request)=>{
      if(request.url()===submittedStatus){assert.equal(request.method(),'GET');previewReads.push('status');}
      if(request.url()===submittedDownload){assert.equal(request.method(),'GET');previewReads.push('bytes');}
    };
    managerPage.on('request',recordRead);
    managerPage.on('download',()=>{automaticDownloads++;});
    assert.equal((await phone.request.get(submittedStatus)).status(),404);
    assert.equal((await phone.request.get(submittedDownload)).status(),404);
    assert.equal((await desktop.request.get(submittedStatus.replace(digest,'0'.repeat(64)))).status(),404);
    await review.click();
    await expect(panel).toBeVisible();await expect(image).toBeVisible();
    await expect.poll(()=>image.evaluate((img:HTMLImageElement)=>({complete:img.complete,width:img.naturalWidth,height:img.naturalHeight})))
      .toEqual({complete:true,width:1,height:1});
    assert.match((await image.getAttribute('src'))??'',/^blob:/);
    assert.deepEqual(previewReads,['status','bytes','status']);
    assert.equal(automaticDownloads,0);
    await managerPage.getByRole('button',{name:'Close private proof review'}).click();
    await expect(panel).toHaveCount(0);
    previewReads.length=0;
    // A valid same-origin authorized response with altered bytes must never
    // become a rendered image. The synthetic storage itself is untouched.
    await managerPage.route(submittedDownload,async route=>{
      const response=await route.fetch({maxRedirects:0});
      assert.equal(response.status(),200);
      const altered=Buffer.from(await response.body());altered[altered.length-1]=altered[altered.length-1]!^1;
      return route.fulfill({response,body:altered});
    },{times:1});
    await review.click();
    await expect(managerPage.getByText('The current file could not be verified. Refresh the correction before trying again.')).toBeVisible();
    await expect(panel).toHaveCount(0);assert.deepEqual(previewReads,['status','bytes']);
    previewReads.length=0;
    // A denied final exact read after the bytes were transferred is not a
    // valid preview, even when the original hash and first receipt matched.
    let statusReads=0;
    await managerPage.route(submittedStatus,async route=>{
      statusReads++;
      if(statusReads===2)return route.fulfill({status:404,contentType:'application/json',headers:{'Cache-Control':'private, no-store'},body:'{}'});
      return route.continue();
    },{times:2});
    await review.click();
    await expect(managerPage.getByText('The current file could not be verified. Refresh the correction before trying again.')).toBeVisible();
    await expect(panel).toHaveCount(0);assert.deepEqual(previewReads,['status','bytes','status']);
    previewReads.length=0;
    await review.click();await expect(image).toBeVisible();
    await desktop.setOffline(true);
    assert.equal(await managerPage.evaluate(()=>navigator.onLine),false);
    await expect(panel).toHaveCount(0);
    await desktop.setOffline(false);
    await expect(panel).toHaveCount(0);
    assert.deepEqual(previewReads,['status','bytes','status']);assert.equal(automaticDownloads,0);
    console.info('PW08: signed manager review reauthorized exact clean metadata, verified image bytes without a download, rejected altered bytes and a denied final read, and withdrew the ephemeral preview offline.');
    managerPage.off('request',recordRead);
    const save=managerPage.getByRole('button',{name:'Download submitted private proof'});
    const [download]=await Promise.all([managerPage.waitForEvent('download'),save.click()]);
    assert.equal(download.suggestedFilename(),'inspection-proof.png');
    assert.deepEqual(await readFile((await download.path())!),bytes);assert.equal(automaticDownloads,1);
    await review.click();await expect(image).toBeVisible();
    const uploaded=await db.execute(sql`SELECT count(*)::int AS n FROM shared_attachments WHERE tenant_id=${tenantId} AND object_id LIKE ${'correction:'+correction.id+':%'} AND sha256=${digest}`);
    assert.equal(uploaded.rows[0]?.n,1);
    await managerPage.getByText('Return submitted proof for correction',{exact:true}).click();
    await managerPage.getByLabel('Reason for returning this proof').fill('Synthetic test: repair reference needs a clearer view.');
    await managerPage.getByRole('button',{name:'Return exact proof'}).click();
    await expect(managerPage.getByText(/Proof returned to the assigned worker/)).toBeVisible();
    await expect(save).toHaveCount(0);await expect(image).toHaveCount(0);
    assert.equal((await desktop.request.get(submittedStatus)).status(),404);
    assert.equal((await desktop.request.get(submittedDownload)).status(),404);
  }finally{await browser?.close();await server.close();await closeDatabasePool();}
});
