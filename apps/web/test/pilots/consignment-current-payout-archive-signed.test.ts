import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import test from 'node:test';
import {chromium,expect} from '@playwright/test';
import {build} from 'esbuild';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import {SESSION_COOKIE_NAME} from '../../../../packages/auth/index.js';
import {closeDatabasePool,databasePool,db} from '../../../api/src/db.js';
import {signToken} from '../../../api/src/lib/auth.js';
import {registerIndustryOperationsRoutes} from '../../../api/src/routes/industry-operations-routes.js';
import {moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../../../api/src/schema.js';
import {createTestModule,createTestUser,ensureSchemaReady} from '../../../api/test/_setup.js';

test('signed shop manager downloads only a current, unambiguous payout working copy', {timeout:75_000}, async()=>{
  const target=new URL(databasePool.options.connectionString??'');
  assert.ok(process.env.NODE_ENV==='test'&&process.env.CONSIGNMENT_PAYOUT_SIGNED_FIXTURE==='1'&&
    target.protocol==='postgresql:'&&target.hostname==='127.0.0.1'&&target.username==='church_fixture'&&
    target.pathname==='/operatoros_consignment_payout_test');
  const endpoint='/api/modules/consignment/industry-operations/payout-subset-preview';
  const app=fastify({rewriteUrl:req=>req.url===endpoint?'/v1'+endpoint.slice(4):req.url??'/'});
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    await ensureSchemaReady();
    const [manager,clerk]=await Promise.all([createTestUser(),createTestUser()]);
    const tenantId=manager.currentTenantId;
    await db.insert(tenantUsers).values({tenantId,userId:clerk.id,role:'member'});
    const module=await createTestModule('consignment');
    await db.insert(tenantModules).values({tenantId,moduleId:module.id,source:'admin',status:'enabled',allowAllMembers:false});
    await db.insert(tenantUserModuleAccess).values([
      {tenantId,moduleId:module.id,userId:manager.id,accessLevel:'manager'},
      {tenantId,moduleId:module.id,userId:clerk.id,accessLevel:'user'},
    ]);
    const consignorId=randomUUID();
    const scope={tenantId,createdByUserId:manager.id,moduleSlug:'consignment'};
    const archived=(id:string,month:string,periodThrough:string,closingCents:number)=>({...scope,id,
      itemType:'industry_v1:period_statement',title:'Closed month',status:'closed',
      data:{consignorId,month,periodThrough,closingCents,sourceDigest:'a'.repeat(64),consignorTitle:'PRIVATE seller'}});
    const old=archived(randomUUID(),'2025-01','2025-01-31',0);
    const current=archived(randomUUID(),'2025-02','2025-02-28',1500);
    const stock=(sku:string,title:string,saleCents:number)=>({...scope,id:randomUUID(),
      itemType:'industry_v1:stock_item',title,status:'sold',data:{consignorId,sku,saleDate:'2025-02-15',saleCents,consignorShareBps:5000}});
    await db.insert(moduleWorkflowItems).values([old,current,stock('TAG-1','Blue jacket',2000),stock('TAG-2','Desk lamp',1000)]);
    const snapshot=async()=>JSON.stringify((await db.select().from(moduleWorkflowItems)).toSorted((a,b)=>a.id.localeCompare(b.id)));
    const before=await snapshot();
    const statements=[old,current].map(row=>({...row,kind:'period_statement',version:1}));
    const web=resolve(import.meta.dirname,'../..');
    const {outputFiles}=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
      import React from 'react';import {createRoot} from 'react-dom/client';
      import Subset from './src/components/industry/ConsignmentPayoutSubset';
      localStorage.setItem('activeTenantId',${JSON.stringify(tenantId)});
      createRoot(document.getElementById('root')!).render(<Subset tenantId=${JSON.stringify(tenantId)} statements={${JSON.stringify(statements)}}/>);
    `},bundle:true,write:false,outfile:'payout.js',platform:'browser',format:'iife',jsx:'automatic',
      define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},alias:{'@':resolve(web,'src')},nodePaths:[resolve(web,'node_modules')]});
    await app.register(cookie);
    await registerIndustryOperationsRoutes(app);
    app.get('/',async(_r,reply)=>reply.type('text/html').send('<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div><script src="/payout.js"></script>'));
    app.get('/payout.js',async(_r,reply)=>reply.type('text/javascript').send(outputFiles[0].text));
    const origin=await app.listen({host:'127.0.0.1',port:0});
    browser=await chromium.launch({executablePath:process.env.CONSIGNMENT_PAYOUT_CHROMIUM,
      args:['--no-proxy-server','--disable-background-networking']});
    const signed=async(user:typeof manager,width:number)=>{
      const context=await browser!.newContext({viewport:{width,height:844},serviceWorkers:'block'});
      await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      await context.addCookies([{name:SESSION_COOKIE_NAME,url:origin,httpOnly:true,sameSite:'Strict',value:signToken({
        sessionType:'module',moduleId:'consignment',tenantId,userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,
      })}]);
      return context;
    };
    const phone=await signed(manager,390),desk=await signed(clerk,1366);
    const page=await phone.newPage(),clerkPage=await desk.newPage();
    const query={statementId:current.id,version:1,selection:[]};
    const clerkResponse=await desk.request.post(origin+endpoint,{data:query,headers:{'X-Tenant-Id':tenantId}});
    assert.equal(clerkResponse.status(),403);
    await clerkPage.goto(origin);
    const staleResponse=await phone.request.post(origin+endpoint,{data:{...query,statementId:old.id},headers:{'X-Tenant-Id':tenantId}});
    assert.equal(staleResponse.status(),409);
    await page.goto(origin);
    await page.getByText('Review a subset of unpaid items',{exact:true}).click();
    const picker=page.getByLabel('Statement for subset review');
    await expect(picker.locator('option')).toHaveCount(2);
    await expect(picker.locator('option').last()).toHaveAttribute('value',current.id);
    await picker.selectOption(current.id);
    await page.getByRole('button',{name:'Load current unpaid lines'}).click();
    await page.getByRole('checkbox',{name:/TAG-1/}).check();
    await page.getByRole('button',{name:/Verify selected unpaid shares/}).click();
    await expect(page.getByText('Identified unpaid left after selection: $5.00')).toBeVisible();
    const downloadAction=page.getByRole('button',{name:'Download verified payout working copy'});
    const [download]=await Promise.all([page.waitForEvent('download'),downloadAction.click()]);
    const file=await readFile((await download.path())!,'utf8');
    assert.match(file,/TAG-1 · Blue jacket · \$10\.00/);
    assert.match(file,/Not payout authorization/);
    for(const privateField of ['PRIVATE seller',current.id,consignorId,'TAG-2'])assert.ok(!file.includes(privateField));
    assert.equal(await snapshot(),before);
    const newArchive=archived(randomUUID(),'2025-02','2025-02-28',1500);
    await db.insert(moduleWorkflowItems).values(newArchive);
    const beforeConflict=await snapshot();
    let downloadsAfterConflict=0;page.on('download',()=>downloadsAfterConflict++);
    await downloadAction.click();
    await expect(page.getByRole('alert')).toContainText('No file downloaded. The latest closed statement is ambiguous');
    assert.equal((await phone.request.post(origin+endpoint,{data:{...query,statementId:newArchive.id},headers:{'X-Tenant-Id':tenantId}})).status(),409);
    assert.equal(downloadsAfterConflict,0);
    assert.equal(await snapshot(),beforeConflict);
  } finally {
    await browser?.close();await app.close();await closeDatabasePool();
  }
});
