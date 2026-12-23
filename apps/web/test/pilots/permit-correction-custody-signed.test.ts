import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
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
import {moduleWorkflowItems as items,tenantModules,tenantUsers,tenantUserModuleAccess} from '../../../api/src/schema.js';
import {registerConstructionCorrectionRoutes} from '../../../api/src/routes/construction-correction-routes.js';
import {createTestModule,createTestUser,ensureSchemaReady} from '../../../api/test/_setup.js';

test('signed Permit phone worker loses an upload reply, submits once after scan, and desktop manager reopens exact bytes', {timeout:70_000},async()=>{
  const target=new URL(databasePool.options.connectionString??'');
  assert.ok(process.env.PERMIT_CUSTODY_SIGNED_FIXTURE==='1'&&process.env.NODE_ENV==='test'&&
    target.protocol==='postgresql:'&&target.hostname==='127.0.0.1'&&target.username==='church_fixture'&&
    target.pathname==='/operatoros_permit_custody_test');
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
    const payloads:unknown[]=[];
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
      return route.continue();
    });
    await desktop.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    const workerPage=await phone.newPage(),managerPage=await desktop.newPage();
    const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNQiFn2HwAD5AIigjVZHAAAAABJRU5ErkJggg==','base64');
    const digest=createHash('sha256').update(bytes).digest('hex');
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
    const lease='permit-browser-fixture-'+randomUUID();
    const job=await db.execute(sql`UPDATE shared_jobs SET status='processing',lease_owner=${lease}
      WHERE tenant_id=${tenantId} AND module_id=${module.id} AND handler_key=${ATTACHMENT_SCAN_JOB}
        AND payload_json->>'attachmentId'=${fileId} AND status='pending' RETURNING *`);
    assert.equal(job.rows.length,1);
    setAttachmentScannerForTests({name:'synthetic-permit-browser',configured:true,async scan(input){
      assert.deepEqual(input,{content:bytes,detectedMimeType:'image/png',sha256:digest});return 'clean';
    }});
    try{await processSharedJob(job.rows[0]);}finally{setAttachmentScannerForTests(null);}
    await workerPage.getByRole('button',{name:'Check scan status'}).click();
    await expect(workerPage.getByText('File scan passed.',{exact:false})).toBeVisible();
    await submit.click();
    await expect(workerPage.getByText(/Proof recorded for manager review/)).toBeVisible();
    await managerPage.reload();
    const save=managerPage.getByRole('button',{name:'Download submitted private proof'});
    const [download]=await Promise.all([managerPage.waitForEvent('download'),save.click()]);
    assert.equal(download.suggestedFilename(),'inspection-proof.png');
    assert.deepEqual(await readFile((await download.path())!),bytes);
    const uploaded=await db.execute(sql`SELECT count(*)::int AS n FROM shared_attachments WHERE tenant_id=${tenantId} AND sha256=${digest}`);
    assert.equal(uploaded.rows[0]?.n,1);
    await managerPage.getByText('Return submitted proof for correction',{exact:true}).click();
    await managerPage.getByLabel('Reason for returning this proof').fill('Synthetic test: repair reference needs a clearer view.');
    await managerPage.getByRole('button',{name:'Return exact proof'}).click();
    await expect(managerPage.getByText(/Proof returned to the assigned worker/)).toBeVisible();
    await expect(save).toHaveCount(0);
  }finally{await browser?.close();await server.close();await closeDatabasePool();}
});
