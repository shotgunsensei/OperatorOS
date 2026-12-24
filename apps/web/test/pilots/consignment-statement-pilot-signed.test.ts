import assert from 'node:assert/strict';
import test from 'node:test';
import {resolve} from 'node:path';
import {chromium,expect} from '@playwright/test';
import {build} from 'esbuild';
import {SESSION_COOKIE_NAME} from '../../../../packages/auth/index.js';
import { randomUUID } from 'node:crypto';
import { and,eq } from 'drizzle-orm';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { db,databasePool,closeDatabasePool } from '../../../api/src/db.js';
import { signToken } from '../../../api/src/lib/auth.js';
import { registerIndustryOperationsRoutes } from '../../../api/src/routes/industry-operations-routes.js';
import { registerConsignmentStatementPilotRoutes } from '../../../api/src/routes/consignment-statement-pilot-routes.js';
import { moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess } from '../../../api/src/schema.js';
import { createTestModule,createTestUser,ensureSchemaReady } from '../../../api/test/_setup.js';

const root='/v1/modules/consignment', records=root+'/industry-operations';
type Actor=Awaited<ReturnType<typeof createTestUser>>;
type Row={id:string;version:number;status:string;data:Record<string,unknown>};
test('signed corrected statement is available only to matching consignor and independent bookkeeper', {timeout:90000},async()=>{
  const target=new URL(databasePool.options.connectionString??'');
  assert.ok(process.env.NODE_ENV==='test'&&process.env.PARITY_DATABASE_IS_DISPOSABLE==='1'&&
    target.hostname==='127.0.0.1'&&target.username==='church_fixture'&&target.pathname==='/operatoros_consignment_statement_test');
  const app=Fastify({rewriteUrl:req=>req.url?.startsWith('/api/modules/consignment/statement-pilot/')?'/v1'+req.url.slice(4):req.url??'/'});
  let browser:Awaited<ReturnType<typeof chromium.launch>>|undefined;
  let bundle='';
  try{
    await ensureSchemaReady();
    const [manager,bookkeeper,seller,neighbor,outsider]=await Promise.all([createTestUser(),createTestUser(),createTestUser(),createTestUser(),createTestUser()]);
    const tenantId=manager.currentTenantId;
    const module=await createTestModule('consignment');
    await db.insert(tenantModules).values({tenantId,moduleId:module.id,status:'enabled',source:'admin',allowAllMembers:false});
    const [bookMembership,sellerMembership,neighborMembership]=await db.insert(tenantUsers).values([
      {tenantId,userId:bookkeeper.id,role:'member'},{tenantId,userId:seller.id,role:'viewer'},{tenantId,userId:neighbor.id,role:'viewer'},
    ]).returning();
    await db.insert(tenantUserModuleAccess).values([
      {tenantId,moduleId:module.id,userId:manager.id,accessLevel:'manager'},
      {tenantId,moduleId:module.id,userId:bookkeeper.id,accessLevel:'manager'},
      {tenantId,moduleId:module.id,userId:seller.id,accessLevel:'none'},
      {tenantId,moduleId:module.id,userId:neighbor.id,accessLevel:'none'},
    ]);
    const [party,otherParty]=[randomUUID(),randomUUID()];
    await db.insert(moduleWorkflowItems).values([party,otherParty].map((id,i)=>({
      id,tenantId,createdByUserId:manager.id,moduleSlug:'consignment',itemType:'industry_v1:consignor',
      title:i?'OTHER SELLER':'PRIVATE SELLER',status:'active',data:{reference:i?'OTHER-REF':'PRIVATE-REF'},
    })));
    await app.register(cookie);
    await registerIndustryOperationsRoutes(app);
    registerConsignmentStatementPilotRoutes(app,{tenantId,
      bookkeeper:{userId:bookkeeper.id,membershipId:bookMembership.id},
      consignors:[{userId:seller.id,membershipId:sellerMembership.id,consignorId:party},
        {userId:neighbor.id,membershipId:neighborMembership.id,consignorId:otherParty}]});
    app.get('/pilot',async(_r,reply)=>reply.type('text/html').send('<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div><script src="/pilot.js"></script>'));
    app.get('/pilot.js',async(_r,reply)=>reply.type('text/javascript').send(bundle));
    await app.ready();
    function call(method:'GET'|'POST'|'PATCH',url:string,payload?:Record<string,unknown>,actor:Actor=manager,tenant=tenantId,sessionModule='consignment'){
      return app.inject({method,url,payload,headers:{authorization:'Bearer '+signToken({
        userId:actor.id,email:actor.email,role:actor.role,tokenVersion:actor.tokenVersion,sessionType:'module',tenantId:tenant,moduleId:sessionModule,
      }),'x-tenant-id':tenant}});
    }
    async function post(kind:string,title:string,data:Record<string,unknown>){
      const r=await call('POST',records,{kind,title,data});assert.equal(r.statusCode,201,r.body);return r.json<Row>();
    }
    async function stage(row:Row,status:string,data?:Record<string,unknown>){
      const r=await call('PATCH',records+'/'+row.id,{expectedVersion:row.version,status,...(data?{data}:{})});
      assert.equal(r.statusCode,200,r.body);return r.json<Row>();
    }
    const day=(delta:number,date:number)=>{const now=new Date();return new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()+delta,date)).toISOString().slice(0,10);};
    const priorMonth=day(-3,1).slice(0,7),correctedMonth=day(-2,1).slice(0,7),saleDay=day(-3,5),paidDay=day(-2,4);
    async function sale(id:string,sku:string,amount:number){
      const initial=await post('stock_item',sku,{consignorId:id,sku,askingPriceCents:amount,consignorShareBps:6000,
        saleCents:null,saleDate:null,settledDate:null,settlementReference:null});
      return stage(await stage(initial,'on_floor'),'sold',{saleDate:saleDay,saleCents:amount});
    }
    const sold=await sale(party,'PRIVATE-SKU',10000);
    await sale(otherParty,'OTHER-SKU',20000);
    const prior=await post('period_statement','Original month',{consignorId:party,month:priorMonth});
    const otherPrior=await post('period_statement','Other original month',{consignorId:otherParty,month:priorMonth});
    await stage(sold,'settled',{settledDate:paidDay,settlementReference:'SECRET-EXTERNAL-REF'});
    const adjustment=await post('period_adjustment','Documented external correction',{consignorId:party,statementId:prior.id,saleId:sold.id,
      adjustmentCents:275,externalDate:saleDay,reference:'SECRET-ADJUSTMENT-REF',reason:'Synthetic finance evidence'});
    const close=await post('period_statement','Corrected month',{consignorId:party,month:correctedMonth});
    assert.equal(close.data.openingCents,6000);
    assert.equal(close.data.recordedPaidCents,6000);
    assert.equal(close.data.adjustmentCents,275);
    assert.equal(close.data.closingCents,275);
    const endpoint=(row:Row,version=row.version)=>root+'/statement-pilot/'+row.id+'?version='+version;
    // None of these principal IDs come from a browser claim. Broad module
    // viewer/manager access is deliberately not the same as external party.
    const read=(actor:Actor,row=close,version=row.version)=>call('GET',endpoint(row,version),undefined,actor);
    const before=await db.select().from(moduleWorkflowItems);
    const own=await read(seller);
    assert.equal(own.statusCode,200,own.body);
    const ownBody=own.json();
    assert.equal(own.headers['cache-control'],'private, no-store');
    assert.deepEqual(ownBody,{statementId:close.id,version:close.version,month:correctedMonth,
      openingCents:6000,salePayableCents:0,recordedPaidCents:6000,recordedReturnCents:0,adjustmentCents:275,closingCents:275,
      verified:true,role:'consignor',disposition:'archived-records-only'});
    assert.deepEqual((await read(seller)).json(),ownBody);
    const review=await read(bookkeeper);
    assert.equal(review.statusCode,200,review.body);
    assert.deepEqual(review.json(),{...ownBody,role:'bookkeeper'});
    assert.equal((await read(neighbor,otherPrior)).statusCode,200);
    for(const forbidden of [await read(neighbor),await read(seller,otherPrior),await read(outsider),await read(manager)]){
      assert.equal(forbidden.statusCode,404,forbidden.body);
      assert.ok(!forbidden.body.includes('275'));
    }
    assert.notEqual((await call('GET',records,undefined,seller)).statusCode,200);
    assert.notEqual((await call('GET',records+'/payable-proof/'+close.id,undefined,seller)).statusCode,200);
    assert.notEqual((await call('POST',endpoint(close),{consignorId:party},seller)).statusCode,200);
    assert.notEqual((await call('GET',endpoint(close),undefined,seller,seller.currentTenantId)).statusCode,200);
    assert.notEqual((await call('GET',endpoint(close),undefined,seller,tenantId,'techdeck')).statusCode,200);
    assert.equal((await read(seller,close,close.version+1)).statusCode,404);
    assert.equal((await call('GET',endpoint(close)+'&consignorId='+otherParty,undefined,seller)).statusCode,400);
    for(const privateValue of [sold.id,adjustment.id,party,'SECRET-EXTERNAL-REF','SECRET-ADJUSTMENT-REF','PRIVATE-REF','OTHER-SELLER']){
      assert.ok(!own.body.includes(privateValue));assert.ok(!review.body.includes(privateValue));
    }
    // Render the same exact signed reader on a real phone viewport and
    // bookkeeper desktop. No general module UI or real SSO grant is mounted.
    const web=resolve(import.meta.dirname,'../..');
    const {outputFiles}=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
      import React from 'react';import {createRoot} from 'react-dom/client';
      import Reader from './src/components/industry/ConsignmentStatementPilot';
      localStorage.setItem('activeTenantId',${JSON.stringify(tenantId)});
      const p=new URLSearchParams(location.search);
      createRoot(document.getElementById('root')!).render(<Reader tenantId={${JSON.stringify(tenantId)}} statementId={p.get('id')!}
        version={Number(p.get('version'))} role={p.get('role') as 'consignor'|'bookkeeper'}/>);
    `},bundle:true,write:false,outfile:'pilot.js',platform:'browser',format:'iife',jsx:'automatic',
      define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},alias:{'@':resolve(web,'src')},nodePaths:[resolve(web,'node_modules')]});
    bundle=outputFiles[0].text;
    const origin=await app.listen({host:'127.0.0.1',port:0});
    browser=await chromium.launch({args:['--no-proxy-server','--disable-background-networking']});
    const signed=async(actor:Actor,width:number)=>{
      const context=await browser!.newContext({viewport:{width,height:844},serviceWorkers:'block'});
      await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      await context.addCookies([{name:SESSION_COOKIE_NAME,url:origin,httpOnly:true,sameSite:'Strict',value:signToken({
        userId:actor.id,email:actor.email,role:actor.role,tokenVersion:actor.tokenVersion,sessionType:'module',moduleId:'consignment',tenantId,
      })}]);
      return context;
    };
    const [phone,desktop,foreign]=await Promise.all([signed(seller,390),signed(bookkeeper,1366),signed(neighbor,390)]);
    const [sellerPage,bookPage,neighborPage]=await Promise.all([phone.newPage(),desktop.newPage(),foreign.newPage()]);
    const path='/api/modules/consignment/statement-pilot/'+close.id+'?version='+close.version;
    const sellerUrl=origin+'/pilot?id='+close.id+'&version='+close.version+'&role=consignor';
    const observed:string[]=[];
    sellerPage.on('request',r=>{if(r.url()===origin+path)observed.push(r.method());});
    let interrupted=false;
    await sellerPage.route(origin+path,route=>{
      if(!interrupted){interrupted=true;return route.abort('failed');}return route.continue();
    });
    await sellerPage.goto(sellerUrl);
    await expect(sellerPage.getByRole('alert')).toContainText('Retry this exact statement');
    await expect(sellerPage.getByText('$2.75',{exact:true})).toHaveCount(0);
    await sellerPage.getByRole('button',{name:'Retry statement'}).click();
    await expect(sellerPage.getByRole('status')).toContainText('Consignor view');
    await expect(sellerPage.getByText('$2.75',{exact:true})).toHaveCount(2);
    await sellerPage.reload();
    await expect(sellerPage.getByRole('status')).toContainText('Consignor view');
    assert.deepEqual(observed,['GET','GET','GET']);
    assert.equal(await sellerPage.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
    await bookPage.goto(origin+'/pilot?id='+close.id+'&version='+close.version+'&role=bookkeeper');
    await expect(bookPage.getByRole('status')).toContainText('Bookkeeper review');
    await expect(bookPage.getByText('$2.75',{exact:true})).toHaveCount(2);
    await bookPage.getByRole('button',{name:'Reopen exact statement'}).click();
    await expect(bookPage.getByRole('status')).toContainText('Bookkeeper review');
    await neighborPage.goto(sellerUrl);
    await expect(neighborPage.getByRole('alert')).toContainText('Exact archived statement unavailable');
    await expect(neighborPage.getByText('$2.75',{exact:true})).toHaveCount(0);
    await phone.close();await desktop.close();await foreign.close();
    assert.deepEqual(await db.select().from(moduleWorkflowItems),before,'Reads must not change any source, close or payout evidence');
    // Source tampering cannot turn a previously seen aggregate into a new verified statement.
    await db.update(moduleWorkflowItems).set({data:{...adjustment.data,adjustmentCents:276} as Record<string,string|number|boolean|null>}).where(eq(moduleWorkflowItems.id,adjustment.id));
    const corrupt=await read(seller);assert.equal(corrupt.statusCode,409,corrupt.body);assert.ok(!corrupt.body.includes('275'));
    await db.update(moduleWorkflowItems).set({data:adjustment.data as Record<string,string|number|boolean|null>}).where(eq(moduleWorkflowItems.id,adjustment.id));
    assert.deepEqual((await read(seller)).json(),ownBody);
    // A withdrawn/recreated membership is not the original approved association.
    await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,tenantId),eq(tenantUsers.userId,seller.id)));
    assert.notEqual((await read(seller)).statusCode,200);
    await db.insert(tenantUsers).values({tenantId,userId:seller.id,role:'viewer'});
    assert.equal((await read(seller)).statusCode,404);
    await db.update(tenantUserModuleAccess).set({accessLevel:'user'}).where(and(eq(tenantUserModuleAccess.tenantId,tenantId),eq(tenantUserModuleAccess.userId,bookkeeper.id),eq(tenantUserModuleAccess.moduleId,module.id)));
    assert.notEqual((await read(bookkeeper)).statusCode,200);
  }finally{await browser?.close();await app.close();await closeDatabasePool();}
});
