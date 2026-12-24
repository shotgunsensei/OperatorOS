import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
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
import {moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../../../api/src/schema.js';
import {createTestModule,createTestUser,ensureSchemaReady} from '../../../api/test/_setup.js';

const records='/v1/modules/consignment/industry-operations';
const endpoint=records+'/payout-batch-review';
const browserEndpoint='/api/modules/consignment/industry-operations/payout-batch-review';
type Actor=Awaited<ReturnType<typeof createTestUser>>;
type Row={id:string;version:number;status:string;data:Record<string,unknown>};
type Pin={statementId:string;version:number;sourceDigest:string};
test('signed manager and bookkeeper verify exact multi-consignor unpaid review packet without payout writes',{timeout:90000},async()=>{
  const target=new URL(databasePool.options.connectionString??'');
  assert.ok(process.env.NODE_ENV==='test'&&process.env.PARITY_DATABASE_IS_DISPOSABLE==='1'&&
    target.hostname==='127.0.0.1'&&target.username==='church_fixture'&&target.pathname==='/operatoros_consignment_batch_payout_test');
  const app=Fastify({rewriteUrl:req=>req.url?.startsWith('/api/modules/consignment/industry-operations/')?'/v1'+req.url.slice(4):req.url??'/'});
  let browser:Awaited<ReturnType<typeof chromium.launch>>|undefined,bundle='';
  try{
    await ensureSchemaReady();
    const [manager,bookkeeper,seller,outsider]=await Promise.all([createTestUser(),createTestUser(),createTestUser(),createTestUser()]);
    const tenantId=manager.currentTenantId;
    const module=await createTestModule('consignment');
    await db.insert(tenantModules).values({tenantId,moduleId:module.id,status:'enabled',source:'admin',allowAllMembers:false});
    await db.insert(tenantUsers).values([{tenantId,userId:bookkeeper.id,role:'member'},{tenantId,userId:seller.id,role:'viewer'}]);
    await db.insert(tenantUserModuleAccess).values([
      {tenantId,moduleId:module.id,userId:manager.id,accessLevel:'manager'},
      {tenantId,moduleId:module.id,userId:bookkeeper.id,accessLevel:'manager'},
      {tenantId,moduleId:module.id,userId:seller.id,accessLevel:'none'},
    ]);
    const [party,otherParty]=[randomUUID(),randomUUID()];
    await db.insert(moduleWorkflowItems).values([party,otherParty].map((id,i)=>({
      id,tenantId,createdByUserId:manager.id,moduleSlug:'consignment',itemType:'industry_v1:consignor',
      title:i?'Bramble consignor':'Aster consignor',status:'active',data:{reference:i?'PRIVATE-B':'PRIVATE-A'},
    })));
    await app.register(cookie);
    await registerIndustryOperationsRoutes(app);
    app.get('/review',async(_r,reply)=>reply.type('text/html').send('<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div><script src="/review.js"></script>'));
    app.get('/review.js',async(_r,reply)=>reply.type('text/javascript').send(bundle));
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
    const month=day(-3,1).slice(0,7),nextMonth=day(-2,1).slice(0,7),saleDay=day(-3,5),paidDay=day(-2,4);
    async function sale(id:string,sku:string,amount:number){
      const initial=await post('stock_item',sku,{consignorId:id,sku,askingPriceCents:amount,consignorShareBps:6000,
        saleCents:null,saleDate:null,settledDate:null,settlementReference:null});
      return stage(await stage(initial,'on_floor'),'sold',{saleDate:saleDay,saleCents:amount});
    }
    const sold=await sale(party,'PRIVATE-SKU-A',10000);
    const otherSold=await sale(otherParty,'PRIVATE-SKU-B',20000);
    const a=await post('period_statement','Aster archived close',{consignorId:party,month});
    const b=await post('period_statement','Bramble archived close',{consignorId:otherParty,month});
    const pin=(row:Row):Pin=>({statementId:row.id,version:row.version,sourceDigest:String(row.data.sourceDigest)});
    const pins=[pin(a),pin(b)].sort((x,y)=>x.statementId.localeCompare(y.statementId));
    const input={statements:pins};
    const read=(actor:Actor=manager,body:Record<string,unknown>=input)=>call('POST',endpoint,body,actor);
    const before=await db.select().from(moduleWorkflowItems);
    const verified=await read();
    assert.equal(verified.statusCode,200,verified.body);
    assert.equal(verified.headers['cache-control'],'private, no-store');
    const result=verified.json();
    assert.equal(result.totalUnpaidCents,18000);
    assert.match(result.snapshot,/^[a-f0-9]{64}$/);
    assert.equal(result.rows.length,2);
    assert.deepEqual(result.rows.map((r:any)=>({statementId:r.statementId,version:r.version,sourceDigest:r.sourceDigest})),pins);
    assert.deepEqual(result.rows.map((r:any)=>({id:r.statementId,closed:r.closingCents,unpaid:r.unpaidCents,open:r.openItemCount})).sort((x:any,y:any)=>x.id.localeCompare(y.id)),
      [{id:a.id,closed:6000,unpaid:6000,open:1},{id:b.id,closed:12000,unpaid:12000,open:1}].sort((x,y)=>x.id.localeCompare(y.id)));
    assert.deepEqual((await read(bookkeeper)).json(),result);
    assert.deepEqual((await read(bookkeeper,{...input,expectedSnapshot:result.snapshot})).json(),result);
    for(const noAccess of [await read(seller),await read(outsider),await call('POST',endpoint,input,bookkeeper,bookkeeper.currentTenantId),
      await call('POST',endpoint,input,bookkeeper,tenantId,'techdeck')]){
      assert.notEqual(noAccess.statusCode,200,noAccess.body);assert.ok(!noAccess.body.includes('18000'));
    }
    const missing=await read(manager,{statements:[pin(a),{...pin(b),statementId:randomUUID()}]});
    assert.equal(missing.statusCode,404,missing.body);assert.ok(!missing.body.includes('6000'));
    assert.equal((await read(manager,{statements:[pin(a),pin(a)]})).statusCode,400);
    assert.equal((await read(manager,{statements:[pin(a),{...pin(b),version:b.version+1}]})).statusCode,409);
    assert.equal((await read(manager,{statements:[pin(a),{...pin(b),sourceDigest:'0'.repeat(64)}]})).statusCode,409);
    assert.ok(!verified.body.includes('PRIVATE-SKU')&&!verified.body.includes('PRIVATE-A')&&!verified.body.includes('PRIVATE-B'));
    assert.deepEqual(await db.select().from(moduleWorkflowItems),before,'Preview, recheck and denials are read-only');

    const web=resolve(import.meta.dirname,'../..');
    const statements=[a,b].map(row=>({...row,tenantId,kind:'period_statement'}));
    const {outputFiles}=await build({stdin:{resolveDir:web,loader:'tsx',contents:'import React from "react";import {createRoot} from "react-dom/client";import Review from "./src/components/industry/ConsignmentBatchPayoutReview";localStorage.setItem("activeTenantId",'+JSON.stringify(tenantId)+');createRoot(document.getElementById("root")!).render(<Review tenantId={'+JSON.stringify(tenantId)+'} statements={'+JSON.stringify(statements)+'}/>);'},bundle:true,write:false,outfile:'review.js',platform:'browser',format:'iife',jsx:'automatic',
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
    const phone=await signed(manager,390),desktop=await signed(bookkeeper,1366),denied=await signed(seller,390);
    const pages=await Promise.all([phone.newPage(),desktop.newPage(),denied.newPage()]);
    async function select(page:typeof pages[number]){
      await page.goto(origin+'/review');
      await page.getByText('Review multiple consignor payout balances',{exact:true}).click();
      await page.getByRole('checkbox',{name:/Aster consignor/}).check();
      await page.getByRole('checkbox',{name:/Bramble consignor/}).check();
      await page.getByRole('button',{name:'Verify selected payable balances'}).click();
    }
    await select(pages[0]);
    await expect(pages[0].getByText('Verified selected unpaid shares: $180.00')).toBeVisible();
    assert.equal(await pages[0].evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
    const [download]=await Promise.all([pages[0].waitForEvent('download'),pages[0].getByRole('button',{name:'Download verified working copy'}).click()]);
    const file=await readFile((await download.path())!,'utf8');
    assert.match(file,/Not payout authorization/);assert.match(file,/18000 cents/);assert.match(file,new RegExp(a.id));assert.match(file,new RegExp(String(b.data.sourceDigest)));
    assert.ok(!file.includes('PRIVATE-SKU')&&!file.includes('PRIVATE-A'));
    await select(pages[1]);
    await expect(pages[1].getByText('Verified selected unpaid shares: $180.00')).toBeVisible();
    await select(pages[2]);
    await expect(pages[2].getByRole('alert')).toBeVisible();
    await expect(pages[2].getByText('Verified selected unpaid shares:',{exact:false})).toHaveCount(0);
    assert.deepEqual(await db.select().from(moduleWorkflowItems),before,'Browser export remains read-only');
    // An actual recorded outside settlement changes the current source, without
    // rewriting the archived close. Old selected receipt must not download.
    await stage(sold,'settled',{settledDate:paidDay,settlementReference:'PRIVATE-PAID-REF'});
    const paidBefore=await db.select().from(moduleWorkflowItems);
    let unexpectedDownloads=0;pages[1].on('download',()=>unexpectedDownloads++);
    await pages[1].getByRole('button',{name:'Download verified working copy'}).click();
    await expect(pages[1].getByRole('alert')).toContainText('No file downloaded');
    await expect(pages[1].getByText('Verified selected unpaid shares:',{exact:false})).toHaveCount(0);
    assert.equal(unexpectedDownloads,0);
    assert.equal((await read(manager,{...input,expectedSnapshot:result.snapshot})).statusCode,409);
    await pages[1].getByRole('button',{name:'Verify selected payable balances'}).click();
    await expect(pages[1].getByText('Verified selected unpaid shares: $120.00')).toBeVisible();
    assert.deepEqual(await db.select().from(moduleWorkflowItems),paidBefore,'Recheck did not record payout');
    // The original digest is a real source proof, not just a well-shaped hash.
    await db.update(moduleWorkflowItems).set({data:{...otherSold.data,saleCents:20001} as Record<string,string|number|boolean|null>}).where(eq(moduleWorkflowItems.id,otherSold.id));
    assert.equal((await read()).statusCode,409);
    await db.update(moduleWorkflowItems).set({data:otherSold.data as Record<string,string|number|boolean|null>}).where(eq(moduleWorkflowItems.id,otherSold.id));
    // A documented correction is a separate finance review, not an inferred amount to pay.
    await post('period_adjustment','Documented external correction',{consignorId:party,statementId:a.id,saleId:sold.id,
      adjustmentCents:275,externalDate:saleDay,reference:'PRIVATE-CORRECTION',reason:'Synthetic finance evidence'});
    const corrected=await post('period_statement','Current corrected archive',{consignorId:party,month:nextMonth});
    assert.equal((await read()).statusCode,409,'Old archive no longer latest');
    assert.equal((await read(manager,{statements:[pin(corrected),pin(b)].sort((x,y)=>x.statementId.localeCompare(y.statementId))})).statusCode,409,'Corrections require their separate policy review');
    await db.update(tenantUserModuleAccess).set({accessLevel:'user'}).where(and(eq(tenantUserModuleAccess.tenantId,tenantId),eq(tenantUserModuleAccess.userId,bookkeeper.id),eq(tenantUserModuleAccess.moduleId,module.id)));
    assert.equal((await read(bookkeeper)).statusCode,403);
    await phone.close();await desktop.close();await denied.close();
  }finally{await browser?.close();await app.close();await closeDatabasePool();}
});
