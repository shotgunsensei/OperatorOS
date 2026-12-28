import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {dirname,resolve} from 'node:path';
import {createRequire} from 'node:module';
import test from 'node:test';
import {chromium,expect} from '@playwright/test';
import {build} from 'esbuild';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import {and,eq} from 'drizzle-orm';
import {databasePool,db,closeDatabasePool} from '../../../api/src/db.js';
import {signToken} from '../../../api/src/lib/auth.js';
import {tenantModules,tenantUserModuleAccess,tenantUsers,moduleWorkflowItems,users} from '../../../api/src/schema.js';
import {registerIndustryOperationsRoutes} from '../../../api/src/routes/industry-operations-routes.js';
import {createTestModule,createTestUser,ensureSchemaReady} from '../../../api/test/_setup.js';
import {SESSION_COOKIE_NAME} from '../../../../packages/auth/index.js';

test('signed volunteer decline lost reply and reload recovers historical exact receipt after coordinator backup handoff',{timeout:90_000},async()=>{
 const target=new URL(databasePool.options.connectionString??'');
 assert.ok(process.env.NODE_ENV==='test'&&process.env.PARITY_DATABASE_IS_DISPOSABLE==='1'&&process.env.CHURCH_VOLUNTEER_RECOVERY_FIXTURE==='1'&&
  target.protocol==='postgresql:'&&target.hostname==='127.0.0.1'&&target.username==='church_fixture'&&target.pathname==='/operatoros_church_volunteer_test');
 const api='/api/modules/church-ops/industry-operations',self=api+'/volunteer-self';
 const app=fastify({rewriteUrl:r=>r.url===api||r.url?.startsWith(api+'/')?'/v1'+r.url.slice(4):r.url??'/'});
 let browser:Awaited<ReturnType<typeof chromium.launch>>|undefined;
 try{
  await ensureSchemaReady();
  const [owner,volunteer,backup,outsider]=await Promise.all(Array.from({length:4},()=>createTestUser()));
  const tenant=owner.currentTenantId,module=await createTestModule('church-ops');
  await db.insert(tenantUsers).values([volunteer,backup].map(u=>({tenantId:tenant,userId:u.id,role:'member' as const})));
  await db.insert(tenantModules).values([tenant,outsider.currentTenantId].map(tenantId=>({tenantId,moduleId:module.id,source:'admin' as const,allowAllMembers:false,status:'enabled' as const})));
  await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:owner.id,moduleId:module.id,accessLevel:'manager'});
  const web=resolve(import.meta.dirname,'../..'),require=createRequire(resolve(web,'package.json'));
  const {outputFiles}=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
   import React from 'react';import {createRoot} from 'react-dom/client';
   import ChurchVolunteerSelf from './src/components/industry/ChurchVolunteerSelf';
   localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
   createRoot(document.getElementById('root')).render(<ChurchVolunteerSelf/>);
  `},bundle:true,write:false,outfile:'volunteer-recovery-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
   define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},loader:{'.woff2':'dataurl','.woff':'dataurl'},
   nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
   alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  const js=outputFiles.find(f=>f.path.endsWith('.js')),css=outputFiles.find(f=>f.path.endsWith('.css'));assert.ok(js);
  await app.register(cookie);await registerIndustryOperationsRoutes(app);
  app.get('/',async(_req,reply)=>reply.type('text/html').header('Cache-Control','no-store').send('<!doctype html><html><head><meta name="viewport" content="width=device-width">'+(css?'<link rel="stylesheet" href="/fixture.css">':'')+'</head><body><main id="root"></main><script src="/fixture.js"></script></body></html>'));
  app.get('/fixture.js',async(_req,reply)=>reply.type('text/javascript').header('Cache-Control','no-store').send(js.text));
  if(css)app.get('/fixture.css',async(_req,reply)=>reply.type('text/css').header('Cache-Control','no-store').send(css.text));
  const origin=await app.listen({host:'127.0.0.1',port:0});
  const token=(u:typeof owner)=>signToken({userId:u.id,email:u.email,role:u.role,tokenVersion:u.tokenVersion,sessionType:'platform'});
  const call=(u:typeof owner,path:string,method:'GET'|'POST'|'PATCH'='GET',payload?:Record<string,unknown>)=>app.inject({
   url:path,method,headers:{authorization:'Bearer '+token(u),'x-tenant-id':u.id===outsider.id?outsider.currentTenantId:tenant},...(payload?{payload}:{})});
  const ok=async(r:ReturnType<typeof call>,status=200)=>{const response=await r;assert.equal(response.statusCode,status,response.body);return response.json();};
  const make=async(kind:string,title:string,data:Record<string,unknown>)=>ok(call(owner,api,'POST',{kind,title,data}),201);
  const alice=await make('volunteer','Synthetic volunteer A',{team:'AV',roleNotes:'Private notes A'}),bob=await make('volunteer','Synthetic volunteer B',{team:'AV',roleNotes:'Private notes B'});
  const service=await make('service','Synthetic Sunday',{date:'2027-12-05',time:'09:00',location:'Synthetic sanctuary',handoff:'Never expose these staff notes'});
  const open=await make('coverage','Synthetic sound duty',{serviceId:service.id,volunteerId:'',assignment:'',handoff:'Private coordinator handoff'});
  const assign=(expectedVersion:number,person:{id:string;title:string})=>ok(call(owner,api+'/'+open.id,'PATCH',{status:'assigned',expectedVersion,data:{assignment:person.title,volunteerId:person.id}}));
  const initial=await assign(open.version,alice);
  const link=(u:typeof owner,rosterId:string,action='link')=>ok(call(owner,self+'/link','POST',{action,userId:u.id,volunteerId:rosterId}));
  await link(volunteer,alice.id);await link(backup,bob.id);
  browser=await chromium.launch({args:['--no-proxy-server','--disable-background-networking']});
  const phoneContext=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'});
  const backupContext=await browser.newContext({viewport:{width:1366,height:900},serviceWorkers:'block'});
  for(const [context,user] of [[phoneContext,volunteer],[backupContext,backup]] as const)
   await context.addCookies([{name:SESSION_COOKIE_NAME,value:token(user),url:origin,httpOnly:true,sameSite:'Strict'}]);
  const commands:Record<string,any>[]=[];let savedDecline:string|undefined;let receiptReads=0;
  await phoneContext.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
   if(url.pathname===self+'/respond'&&req.method()==='POST'){
    const command=req.postDataJSON();commands.push(command);
    const upstream=await route.fetch({maxRedirects:0});assert.equal(upstream.status(),200);
    if(command.response==='decline'){savedDecline=(await upstream.json()).receiptId;return route.abort('connectionreset');}
    return route.fulfill({response:upstream});
   }
   if(url.pathname.startsWith(self+'/response-receipts/')&&req.method()==='GET')receiptReads++;
   return route.continue();
  });
  await backupContext.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  const page=await phoneContext.newPage(),pageErrors:string[]=[];page.on('pageerror',e=>pageErrors.push(e.message));
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  await page.goto(origin);await button('Load my assignments').click();
  await button('Review acceptance').click();await button('Confirm acceptance').click();
  await expect(page.getByRole('status')).toContainText('Assignment accepted.');
  await button('Review decline').click();await button('Confirm decline').click();
  await expect(page.getByRole('alert')).toContainText('Retry this same response');
  assert.equal(commands.length,2);assert.equal(commands[1].response,'decline');assert.ok(savedDecline);
  const original=commands[1],key='operatoros:church-volunteer-response:'+tenant;
  const stored=await page.evaluate(key=>sessionStorage.getItem(key),key);
  assert.deepEqual(JSON.parse(stored!),original);
  assert.ok(!stored!.includes('Synthetic')&&!stored!.includes(volunteer.id));
  const managerView=()=>ok(call(owner,api));
  const released=(await managerView()).records.find((r:{id:string})=>r.id===initial.id);
  assert.equal(released.status,'open');assert.equal(released.version,original.coverageVersion+1);
  // Explicit coordinator reassignment and backup's own confirmation, not
  // an automatic response or an external notification.
  const replacement=await assign(released.version,bob);
  const backupPage=await backupContext.newPage();backupPage.on('pageerror',e=>pageErrors.push(e.message));
  await backupPage.goto(origin);await backupPage.getByRole('button',{name:'Load my assignments',exact:true}).click();
  await backupPage.getByRole('button',{name:'Review acceptance',exact:true}).click();
  await backupPage.getByRole('button',{name:'Confirm acceptance',exact:true}).click();
  await expect(backupPage.getByRole('status')).toContainText('Assignment accepted.');
  assert.equal((await managerView()).records.find((r:{id:string})=>r.id===initial.id).status,'confirmed');
  await page.reload();
  await expect(button('Check original saved response')).toBeVisible();
  await expect(button('Retry same response')).toHaveCount(0);
  await button('Check original saved response').click();
  await expect(page.getByRole('status')).toContainText('Original decline recorded. Receipt: '+savedDecline);
  await expect(page.getByRole('status')).toContainText('Historical response, not the current staffing status.');
  await expect(page.getByText('No current assignments were found for this account.')).toBeVisible();
  assert.equal(await page.evaluate(key=>sessionStorage.getItem(key),key),null);
  assert.equal(commands.length,2);assert.equal(receiptReads,1);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  const q=new URLSearchParams({coverageId:original.coverageId,coverageVersion:String(original.coverageVersion),serviceVersion:String(original.serviceVersion),response:original.response});
  const path=self+'/response-receipts/'+original.requestId+'?'+q;
  for(const u of [backup,owner,outsider])assert.equal((await call(u,path)).statusCode,404);
  const receipt=await ok(call(volunteer,path));assert.equal(receipt.receiptId,savedDecline);assert.ok(!JSON.stringify(receipt).includes('Synthetic'));
  // Rejoining or changing the exact link cannot inherit old readback/replay.
  const [membership]=await db.select({id:tenantUsers.id}).from(tenantUsers).where(and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,volunteer.id)));
  await db.delete(tenantUsers).where(eq(tenantUsers.id,membership.id));
  await db.insert(tenantUsers).values({tenantId:tenant,userId:volunteer.id,role:'member'});
  assert.equal((await call(volunteer,path)).statusCode,404);
  await link(volunteer,alice.id,'revoke');await link(volunteer,alice.id);
  assert.equal((await call(volunteer,path)).statusCode,404);
  assert.equal((await call(volunteer,self+'/respond','POST',original)).statusCode,404);
  const rows=await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,tenant),eq(moduleWorkflowItems.itemType,'industry_v1:volunteer_self_receipt')));
  assert.equal(rows.length,3);assert.equal(rows.filter(r=>r.data.requestId===original.requestId).length,1);
  const final=(await managerView()).records.find((r:{id:string})=>r.id===initial.id);
  assert.equal(final.status,'confirmed');assert.equal(final.version,replacement.version+1);assert.equal(final.data.volunteerId,bob.id);
  assert.deepEqual(pageErrors,[]);
 }finally{await browser?.close();await app.close();await closeDatabasePool();}
});
