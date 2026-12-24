import assert from 'node:assert/strict';
import test from 'node:test';
import {resolve} from 'node:path';
import {chromium,expect} from '@playwright/test';
import {build} from 'esbuild';
import {SESSION_COOKIE_NAME} from '../../../../packages/auth/index.js';
import {randomUUID} from 'node:crypto';
import {and,eq} from 'drizzle-orm';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db,databasePool,closeDatabasePool} from '../../../api/src/db.js';
import {signToken} from '../../../api/src/lib/auth.js';
import {registerIndustryOperationsRoutes} from '../../../api/src/routes/industry-operations-routes.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../../../api/src/schema.js';
import {createTestModule,createTestUser,ensureSchemaReady} from '../../../api/test/_setup.js';

const root='/v1/modules/permit-warranty',records=root+'/industry-operations';
type Actor=Awaited<ReturnType<typeof createTestUser>>;
type Row={id:string;version:number;status:string;data:Record<string,unknown>};
test('signed declined repair receipt, independent manager review and linked follow-up',{timeout:90000},async()=>{
  const target=new URL(databasePool.options.connectionString??'');
  assert.ok(process.env.NODE_ENV==='test'&&process.env.PARITY_DATABASE_IS_DISPOSABLE==='1'&&target.hostname==='127.0.0.1'&&target.username==='church_fixture'&&target.pathname==='/operatoros_permit_declined_repair_test');
  const app=Fastify({rewriteUrl:req=>req.url?.startsWith('/api/modules/permit-warranty/')?'/v1'+req.url.slice(4):req.url??'/'});
  let browser:Awaited<ReturnType<typeof chromium.launch>>|undefined,bundle='';
  try{
    await ensureSchemaReady();
    const [manager,reviewer,technician,outsider]=await Promise.all([createTestUser(),createTestUser(),createTestUser(),createTestUser()]);
    const tenantId=manager.currentTenantId,module=await createTestModule('permit-warranty');
    await db.insert(tenantModules).values({tenantId,moduleId:module.id,status:'enabled',source:'admin',allowAllMembers:false});
    await db.insert(tenantUsers).values([{tenantId,userId:reviewer.id,role:'member'},{tenantId,userId:technician.id,role:'member'}]);
    await db.insert(tenantUserModuleAccess).values([
      {tenantId,moduleId:module.id,userId:manager.id,accessLevel:'manager'},
      {tenantId,moduleId:module.id,userId:reviewer.id,accessLevel:'manager'},
      {tenantId,moduleId:module.id,userId:technician.id,accessLevel:'user'},
    ]);
    await app.register(cookie);await registerIndustryOperationsRoutes(app);
    app.get('/review',async(_r,reply)=>reply.type('text/html').send('<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div><script src="/review.js"></script>'));
    app.get('/review.js',async(_r,reply)=>reply.type('text/javascript').send(bundle));
    await app.ready();
    function call(method:'GET'|'POST'|'PATCH',url:string,payload?:Record<string,unknown>,actor:Actor=manager,tenant=tenantId,sessionModule='permit-warranty'){
      return app.inject({method,url,payload,headers:{authorization:'Bearer '+signToken({
        userId:actor.id,email:actor.email,role:actor.role,tokenVersion:actor.tokenVersion,sessionType:'module',tenantId:tenant,moduleId:sessionModule,
      }),'x-tenant-id':tenant}});
    }
    function status(r:Awaited<ReturnType<typeof call>>,code:number){assert.equal(r.statusCode,code,r.body);return r.json();}
    async function post(kind:string,title:string,data:Record<string,unknown>){return status(await call('POST',records,{kind,title,data}),201) as Row;}
    const today=new Date().toISOString().slice(0,10),h=3600000,offset=(n:number)=>new Date(Date.now()+n*h).toISOString();
    const job=await post('project','Synthetic repair site',{site:'Synthetic site',owner:'Synthetic owner',targetDate:offset(168).slice(0,10)});
    const neighbor=await post('project','Another job',{site:'Neighbor',owner:'Neighbor',targetDate:offset(168).slice(0,10)});
    async function proofFixture(title:string,start:number){
      const claim=await post('warranty',title,{projectId:job.id,reported:today,due:offset(168).slice(0,10),contact:'PRIVATE-HOMEOWNER',note:'Private claim note',resolution:''});
      const path=root+'/projects/'+job.id+'/warranty/'+claim.id+'/service-dispatch';
      const visit=status(await call('POST',path,{requestId:randomUUID(),assigneeId:technician.id,startsAt:offset(start),endsAt:offset(start+1),workNote:'Synthetic repair'}),201).visit;
      const url=path+'/'+visit.id;
      const arrival=status(await call('PATCH',url,{action:'arrive',expectedVersion:visit.version},technician),200).visit;
      const proof=status(await call('PATCH',url,{action:'submit_proof',expectedVersion:arrival.version,repairSummary:'Repaired seal',proofReference:'REPAIR-EXACT-1'},technician),200).visit;
      const command={action:'decline',expectedVersion:proof.version,expectedClaimVersion:claim.version,ackDate:today,ackReference:'DECLINE-EXACT-1',declineReason:'Leak remains after repair'};
      return {claim,path,url,proof,command};
    }
    const initial=await proofFixture('First callback',-1);
    const {claim,path,url,proof,command}=initial;
    const denied=await call('PATCH',url,command,technician);
    // Red should prove absence of the action, not fail on an unrelated setup check.
    const saved=status(await call('PATCH',url,command,reviewer),200).visit;
    assert.equal(denied.statusCode,403,denied.body);
    assert.equal(saved.status,'declined');assert.equal(saved.version,proof.version+1);assert.equal(saved.data.declinedBy,reviewer.id);
    assert.equal(saved.data.ackReference,undefined);assert.equal(saved.data.acceptedBy,undefined);
    assert.equal(saved.data.declineReference,command.ackReference);assert.equal(saved.data.declineReason,command.declineReason);
    assert.equal(saved.data.declineDate,today);assert.equal(saved.data.proofReference,'REPAIR-EXACT-1');
    const audits=await db.select().from(activityFeed).where(eq(activityFeed.entityId,saved.id));
    const retry=status(await call('PATCH',url,command,reviewer),200).visit;assert.deepEqual(retry,saved);
    assert.deepEqual(await db.select().from(activityFeed).where(eq(activityFeed.entityId,saved.id)),audits);
    assert.equal((await call('PATCH',url,{...command,declineReason:'A different response'},reviewer)).statusCode,409);
    assert.equal((await call('PATCH',url,command,manager)).statusCode,409);
    const outsideTenant=await call('PATCH',url,command,outsider);assert.equal(outsideTenant.statusCode,404);assert.ok(!outsideTenant.body.includes(command.ackReference));
    assert.equal((await call('PATCH',url.replace(job.id,neighbor.id),command,reviewer)).statusCode,404);
    assert.equal((await call('POST',url+'/resolve-callback',{requestId:randomUUID(),expectedClaimVersion:claim.version,expectedVisitVersion:saved.version})).statusCode,409);
    const reopenedView=status(await call('GET',path,undefined,reviewer),200).visits[0];
    assert.equal(reopenedView.id,saved.id);assert.deepEqual(reopenedView.data,saved.data);
    assert.equal(reopenedView.canResolve,false);assert.equal(reopenedView.canReopen,true);
    const scheduled=status(await call('PATCH',records+'/'+claim.id,{expectedVersion:claim.version,status:'scheduled'}),200);
    assert.equal((await call('PATCH',records+'/'+claim.id,{expectedVersion:scheduled.version,status:'resolved',data:{resolution:'Incorrect closure'}})).statusCode,409);
    const followUp=status(await call('POST',url+'/reopen',{requestId:randomUUID(),expectedVersion:saved.version,reason:'Review remaining leak',assigneeId:technician.id,startsAt:offset(-0.25),endsAt:offset(0.75),workNote:'Follow-up'}),201).visit;
    const history=status(await call('GET',path),200).visits;
    assert.equal(followUp.data.reopensVisitId,saved.id);assert.equal(followUp.data.declineReference,undefined);
    const old=history.find((r:Row)=>r.id===saved.id);assert.equal(old.data.declineReference,command.ackReference);assert.equal(old.data.successorId,followUp.id);
    assert.equal((await call('PATCH',url,command,reviewer)).statusCode,409);
    assert.equal((await call('PATCH',records+'/'+claim.id,{expectedVersion:scheduled.version,status:'resolved',data:{resolution:'Still not accepted'}})).statusCode,409);

    const successorUrl=path+'/'+followUp.id;
    const followArrival=status(await call('PATCH',successorUrl,{action:'arrive',expectedVersion:followUp.version},technician),200).visit;
    const followProof=status(await call('PATCH',successorUrl,{action:'submit_proof',expectedVersion:followArrival.version,repairSummary:'Corrected remaining seal',proofReference:'REPAIR-FOLLOWUP'},technician),200).visit;
    const followAcceptance=status(await call('PATCH',successorUrl,{action:'accept',expectedVersion:followProof.version,ackDate:today,ackReference:'ACCEPTED-FOLLOWUP'},reviewer),200).visit;
    const acceptedClosure=status(await call('POST',successorUrl+'/resolve-callback',{requestId:randomUUID(),expectedClaimVersion:scheduled.version,expectedVisitVersion:followAcceptance.version}),201).receipt;
    assert.equal(acceptedClosure.visitId,followUp.id);
    const resolved=(await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,claim.id)))[0];
    assert.equal(resolved.status,'resolved');
    const second=await proofFixture('Phone callback',-1);
    const changed={...second.command,expectedClaimVersion:second.claim.version+1};
    assert.equal((await call('PATCH',second.url,changed,reviewer)).statusCode,409);
    assert.equal((await call('PATCH',second.url,{...second.command,ackDate:'2000-01-01'},reviewer)).statusCode,409);
    assert.equal((await call('PATCH',second.url,{...second.command,expectedVersion:second.proof.version+1},reviewer)).statusCode,409);
    const web=resolve(import.meta.dirname,'../..');
    const props={tenantId,projectId:job.id,claimId:second.claim.id,canWrite:true,canManage:true,claimVersion:second.claim.version,claimStatus:second.claim.status};
    const {outputFiles}=await build({stdin:{resolveDir:web,loader:'tsx',contents:'import React from "react";import {createRoot} from "react-dom/client";import {ConstructionWarrantyAssignedService as Review} from "./src/components/industry/ConstructionWarrantyAssignedService";localStorage.setItem("activeTenantId",'+JSON.stringify(tenantId)+');createRoot(document.getElementById("root")!).render(<Review {...'+JSON.stringify(props)+'}/>);'},bundle:true,write:false,outfile:'review.js',platform:'browser',format:'iife',jsx:'automatic',
      define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},alias:{'@':resolve(web,'src')},nodePaths:[resolve(web,'node_modules')]});
    bundle=outputFiles[0].text;
    const origin=await app.listen({host:'127.0.0.1',port:0});
    browser=await chromium.launch({args:['--no-proxy-server','--disable-background-networking']});
    const signed=async(actor:Actor,width:number)=>{
      const context=await browser!.newContext({viewport:{width,height:844},serviceWorkers:'block'});
      await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      await context.addCookies([{name:SESSION_COOKIE_NAME,url:origin,httpOnly:true,sameSite:'Strict',value:signToken({
        userId:actor.id,email:actor.email,role:actor.role,tokenVersion:actor.tokenVersion,sessionType:'module',moduleId:'permit-warranty',tenantId,
      })}]);return context;
    };
    const phone=await signed(reviewer,390),desktop=await signed(manager,1366);
    const page=await phone.newPage(),wide=await desktop.newPage();
    let patches=0;
    await page.route('**/service-dispatch/*',async route=>{
      if(route.request().method()!=='PATCH')return route.continue();
      patches++;const response=await route.fetch();assert.equal(response.status(),200);
      return route.fulfill({response,json:{visit:{id:randomUUID()}}}); // lost exact response; signed readback only
    });
    await page.goto(origin+'/review');
    await page.getByText('Record homeowner-declined repair',{exact:true}).click();
    await page.getByLabel('Homeowner response reference').fill('PHONE-DECLINE-2');
    await page.getByLabel('Response date').fill(today);
    await page.getByLabel('Reason homeowner declined').fill('Water still appears');
    await page.getByLabel('I reviewed the actual homeowner response').check();
    await page.getByRole('button',{name:'Save declined repair acknowledgment'}).click();
    await expect(page.getByRole('status')).toContainText('Verified your original declined repair acknowledgment');
    assert.equal(patches,1);
    await expect(page.getByText('Homeowner declined repair — internal record')).toBeVisible();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
    await wide.goto(origin+'/review');
    await expect(wide.getByText('PHONE-DECLINE-2',{exact:false})).toBeVisible();
    await expect(wide.getByText('Water still appears',{exact:false})).toBeVisible();
    await expect(wide.getByText('Resolve callback from accepted repair',{exact:true})).toHaveCount(0);
    await wide.reload();await expect(wide.getByText('PHONE-DECLINE-2',{exact:false})).toBeVisible();
    const final=status(await call('GET',second.path),200).visits;
    assert.equal(final.length,1);assert.equal(final[0].data.declineReference,'PHONE-DECLINE-2');
    assert.equal(final[0].data.declinedBy,reviewer.id);
    const source=(await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,second.claim.id)))[0];
    assert.equal(source.version,second.claim.version);assert.equal(source.status,second.claim.status);
    await phone.close();await desktop.close();
  }finally{await browser?.close();await app.close();await closeDatabasePool();}
});
