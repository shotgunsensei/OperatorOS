import assert from 'node:assert/strict';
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
import {registerChurchGivingReviewPilotRoutes} from '../../../api/src/routes/church-giving-review-pilot-routes.js';
import {tenantModules,tenantUsers,tenantUserModuleAccess} from '../../../api/src/schema.js';
import {createTestModule,createTestUser,ensureSchemaReady} from '../../../api/test/_setup.js';

test('phone preparer and desktop reviewer use signed blind counts and recover one lost reply', {timeout:60_000},async()=>{
  const target=new URL(databasePool.options.connectionString??'');
  assert.ok(process.env.NODE_ENV==='test'&&process.env.CHURCH_GIVING_SIGNED_FIXTURE==='1'&&
    target.protocol==='postgresql:'&&target.hostname==='127.0.0.1'&&target.username==='church_fixture'&&
    target.pathname==='/operatoros_church_giving_test');
  const endpoint='/api/modules/church-ops/industry-operations/giving-review';
  const app=fastify({rewriteUrl:request=>request.url===endpoint||request.url?.startsWith(endpoint+'/')
    ?'/v1'+request.url.slice(4):request.url??'/'});
  let browser:Awaited<ReturnType<typeof chromium.launch>>|undefined;
  try{
    await ensureSchemaReady();
    await databasePool.query(await readFile(new URL('../../../api/test/fixtures/church-giving-review-schema.sql',import.meta.url),'utf8'));
    const [preparer,reviewer]=await Promise.all([createTestUser(),createTestUser()]);
    const tenantId=preparer.currentTenantId;
    await db.insert(tenantUsers).values({tenantId,userId:reviewer.id,role:'member'});
    const module=await createTestModule('church-ops');
    await db.insert(tenantModules).values({tenantId,moduleId:module.id,source:'admin',status:'enabled',allowAllMembers:false});
    await db.insert(tenantUserModuleAccess).values([preparer,reviewer].map(user=>
      ({tenantId,moduleId:module.id,userId:user.id,accessLevel:'user' as const})));
    await databasePool.query(`INSERT INTO church_giving_pilot.members (tenant_id,user_id,role)
      VALUES ($1,$2,'preparer'),($1,$3,'reviewer')`,[tenantId,preparer.id,reviewer.id]);
    const web=resolve(import.meta.dirname,'../..');
    const {outputFiles}=await build({
      stdin:{resolveDir:web,loader:'tsx',contents:`
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {ChurchGivingReviewPilot} from './src/components/industry/ChurchGivingReviewPilot';
        const role=location.pathname==='/reviewer'?'reviewer':'preparer';
        const scope={tenantId:${JSON.stringify(tenantId)},sessionIdentity:'signed-fixture-'+role,role};
        createRoot(document.getElementById('root')).render(<ChurchGivingReviewPilot scope={scope} currentScope={()=>scope}/>);
      `},bundle:true,write:false,outfile:'giving.js',platform:'browser',format:'iife',jsx:'automatic',
      define:{'process.env.NODE_ENV':'"test"'},nodePaths:[resolve(web,'node_modules')],
    });
    await app.register(cookie);
    registerChurchGivingReviewPilotRoutes(app,{tenantId,preparerId:preparer.id,reviewerId:reviewer.id,pool:databasePool});
    const shell='<!doctype html><meta name="viewport" content="width=device-width"><style>body{margin:14px}code{overflow-wrap:anywhere}input{box-sizing:border-box;width:100%}label{display:block}</style><main id="root"></main><script src="/giving.js"></script>';
    for(const route of ['/preparer','/reviewer'])app.get(route,async(_r,reply)=>reply.type('text/html').send(shell));
    app.get('/giving.js',async(_r,reply)=>reply.type('text/javascript').send(outputFiles[0].text));
    const origin=await app.listen({host:'127.0.0.1',port:0});
    browser=await chromium.launch({executablePath:process.env.CHURCH_GIVING_CHROMIUM||undefined,
      args:['--no-proxy-server','--disable-background-networking']});
    const signed=async(user:typeof preparer,viewport:{width:number;height:number})=>{
      const context=await browser!.newContext({viewport,serviceWorkers:'block'});
      await context.addCookies([{name:SESSION_COOKIE_NAME,url:origin,httpOnly:true,sameSite:'Strict',value:signToken({
        sessionType:'module',moduleId:'church-ops',tenantId,userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,
      })}]);
      return context;
    };
    const phone=await signed(preparer,{width:390,height:844});
    const desk=await signed(reviewer,{width:1366,height:900});
    const preparePage=await phone.newPage(),reviewPage=await desk.newPage();
    let batchId='';
    let dropReply=true;
    const submissions:unknown[]=[];
    await phone.route('**/*',async route=>{
      const address=new URL(route.request().url());
      if(address.origin!==origin)return route.abort();
      if(address.pathname===endpoint && route.request().method()==='POST'){
        const response=await route.fetch({maxRedirects:0});
        assert.equal(response.status(),200);
        batchId=(await response.json()).receipt.batchId;
        return route.fulfill({response});
      }
      return route.continue();
    });
    await desk.route('**/*',async route=>{
      const address=new URL(route.request().url());
      if(address.origin!==origin)return route.abort();
      if(address.pathname===endpoint+'/'+batchId+'/review' && route.request().method()==='POST'){
        const response=await route.fetch({maxRedirects:0});
        assert.equal(response.status(),200);
        submissions.push(route.request().postDataJSON());
        if(dropReply){dropReply=false;return route.abort('connectionreset');}
        return route.fulfill({response});
      }
      return route.continue();
    });

    await preparePage.goto(origin+'/preparer');
    const fund=(number:number)=>preparePage.getByRole('group',{name:'Fund '+number,exact:true});
    await fund(1).getByLabel('Cash (USD)').fill('12');
    await fund(1).getByLabel('Checks (USD)').fill('0');
    await preparePage.getByRole('button',{name:'Add numbered fund'}).click();
    await fund(2).getByLabel('Cash (USD)').fill('0');
    await fund(2).getByLabel('Checks (USD)').fill('3');
    await preparePage.getByRole('button',{name:'Save batch for review'}).click();
    await expect(preparePage.getByRole('status')).toContainText('Batch saved');
    assert.ok(batchId);
    assert.ok(await preparePage.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
    await reviewPage.goto(origin+'/reviewer');
    await reviewPage.getByLabel('Batch reference').fill(batchId);
    await reviewPage.getByRole('button',{name:'Find exact batch'}).click();
    await expect(reviewPage.getByRole('status')).toContainText('Batch found');
    await expect(reviewPage.getByText('2 numbered fund allocations')).toBeVisible();
    await expect(reviewPage.getByText('$12.00',{exact:false})).toHaveCount(0);
    await expect(reviewPage.getByText('$3.00',{exact:false})).toHaveCount(0);
    await reviewPage.getByLabel('Cash (USD)').fill('11.99');
    await reviewPage.getByLabel('Checks (USD)').fill('3.01');
    await reviewPage.getByRole('button',{name:'Confirm independent count'}).click();
    await expect(reviewPage.getByRole('status')).toContainText('Could not confirm');
    await expect(reviewPage.getByRole('heading',{name:'Counts differ'})).toHaveCount(0);
    await reviewPage.getByRole('button',{name:'Retry this exact submission'}).click();
    await expect(reviewPage.getByRole('status')).toContainText('Differences need follow-up');
    await expect(reviewPage.getByText('$0.01 short',{exact:false})).toBeVisible();
    await expect(reviewPage.getByText('$0.01 over',{exact:false})).toBeVisible();
    assert.equal(submissions.length,2);
    assert.deepEqual(submissions[0],submissions[1]);
    assert.equal((await databasePool.query('SELECT count(*)::int AS n FROM church_giving_pilot.reviews')).rows[0].n,1);
    await preparePage.reload();
    await preparePage.getByLabel('Batch reference').fill(batchId);
    await preparePage.getByRole('button',{name:'Reopen saved review'}).click();
    await expect(preparePage.getByRole('status')).toHaveText('Saved review reopened.');
    await expect(preparePage.getByRole('heading',{name:'Counts differ'})).toBeVisible();
  }finally{await browser?.close();await app.close();await closeDatabasePool();}
});
