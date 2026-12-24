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
type Actor=Awaited<ReturnType<typeof createTestUser>>;
type Row={id:string;version:number;status:string;data:Record<string,unknown>};
test('verified historical consignor document and fresh manager-only working copy',{timeout:90000},async()=>{
  const target=new URL(databasePool.options.connectionString??'');
  assert.ok(process.env.NODE_ENV==='test'&&process.env.PARITY_DATABASE_IS_DISPOSABLE==='1'&&
    target.hostname==='127.0.0.1'&&target.username==='church_fixture'&&target.pathname==='/operatoros_consignment_statement_handoff_test');
  const app=Fastify({rewriteUrl:req=>req.url?.startsWith('/api/modules/consignment/industry-operations/')?'/v1'+req.url.slice(4):req.url??'/'});
  let browser:Awaited<ReturnType<typeof chromium.launch>>|undefined,bundle='';
  try{
    await ensureSchemaReady();
    const [manager,bookkeeper,clerk,outsider]=await Promise.all([createTestUser(),createTestUser(),createTestUser(),createTestUser()]);
    const tenantId=manager.currentTenantId,module=await createTestModule('consignment');
    await db.insert(tenantModules).values({tenantId,moduleId:module.id,status:'enabled',source:'admin',allowAllMembers:false});
    await db.insert(tenantUsers).values([{tenantId,userId:bookkeeper.id,role:'member'},{tenantId,userId:clerk.id,role:'member'}]);
    await db.insert(tenantUserModuleAccess).values([
      {tenantId,moduleId:module.id,userId:manager.id,accessLevel:'manager'},
      {tenantId,moduleId:module.id,userId:bookkeeper.id,accessLevel:'manager'},
      {tenantId,moduleId:module.id,userId:clerk.id,accessLevel:'user'},
    ]);
    const [party,otherParty]=[randomUUID(),randomUUID()];
    await db.insert(moduleWorkflowItems).values([party,otherParty].map((id,i)=>({
      id,tenantId,createdByUserId:manager.id,moduleSlug:'consignment',itemType:'industry_v1:consignor',
      title:i?'Neighbor consignor':'Aster consignor',status:'active',data:{reference:i?'PRIVATE-B':'PRIVATE-A'},
    })));
    await app.register(cookie);await registerIndustryOperationsRoutes(app);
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
    const month=day(-3,1).slice(0,7),nextMonth=day(-2,1).slice(0,7),saleDay=day(-3,5);
    async function intake(id:string,sku:string,title:string,amount:number){
      return post('stock_item',title,{consignorId:id,sku,askingPriceCents:amount,consignorShareBps:6000,
        saleCents:null,saleDate:null,settledDate:null,settlementReference:null});
    }
    const sold=await stage(await stage(await intake(party,'PRIVATE-SOLD-SKU','Historical lamp',10000),'on_floor'),'sold',{saleDate:saleDay,saleCents:10000});
    const active=await intake(party,'ACTIVE-TAG-1','Display safe item',20000);
    await intake(otherParty,'FOREIGN-TAG','Neighbor private item',20000);
    const archive=await post('period_statement','Aster closed archive',{consignorId:party,month});
    const endpoint=records+'/consignor-document-preview/'+archive.id+'?version='+archive.version;
    const normal=await call('GET',endpoint);
    assert.equal(normal.statusCode,200,normal.body);assert.equal(normal.json().statement.closingCents,6000);
    // Retained sale amount is tampered but archive still arithmetically balances. This must fail closed.
    await db.update(moduleWorkflowItems).set({data:{...sold.data,saleCents:20000} as Record<string,string|number|boolean|null>}).where(eq(moduleWorkflowItems.id,sold.id));
    const rejected=await call('GET',endpoint);
    assert.equal(rejected.statusCode,409,rejected.body);assert.ok(!rejected.body.includes('6000'));
    await db.update(moduleWorkflowItems).set({data:sold.data as Record<string,string|number|boolean|null>}).where(eq(moduleWorkflowItems.id,sold.id));
    const verified=await call('GET',endpoint);
    assert.equal(verified.statusCode,200,verified.body);
    const report=verified.json();
    assert.equal(report.archiveProof.sourceDigest,archive.data.sourceDigest);assert.equal(report.archiveProof.verified,true);
    assert.equal(report.inventory.knownActive,1);assert.equal(report.inventory.lines[0].sku,'ACTIVE-TAG-1');
    assert.doesNotMatch(verified.body,/PRIVATE-SOLD-SKU|FOREIGN-TAG|PRIVATE-A|PRIVATE-B/);
    assert.equal(verified.headers['cache-control'],'private, no-store');
    for(const r of [await call('GET',endpoint,undefined,clerk),await call('GET',endpoint,undefined,outsider),
      await call('GET',endpoint,undefined,bookkeeper,tenantId,'techdeck')]){
      assert.notEqual(r.statusCode,200);assert.ok(!r.body.includes('6000'));
    }
    assert.equal((await call('GET',endpoint,undefined,bookkeeper)).statusCode,200);
    // Preserve corrected historical month using its original linked adjustment.
    await post('period_adjustment','Documented external correction',{consignorId:party,statementId:archive.id,saleId:sold.id,
      adjustmentCents:275,externalDate:saleDay,reference:'PRIVATE-CORRECTION-REF',reason:'Synthetic finance evidence'});
    const corrected=await post('period_statement','Corrected archive',{consignorId:party,month:nextMonth});
    const another=await call('GET',records+'/consignor-document-preview/'+corrected.id+'?version='+corrected.version);
    assert.equal(another.statusCode,200,another.body);assert.equal(another.json().statement.adjustmentCents,275);
    assert.ok(!another.body.includes('PRIVATE-CORRECTION-REF'));
    const web=resolve(import.meta.dirname,'../..');
    const statements=[archive,corrected].map(row=>({...row,tenantId,kind:'period_statement'}));
    const {outputFiles}=await build({stdin:{resolveDir:web,loader:'tsx',contents:'import React from "react";import {createRoot} from "react-dom/client";import Review from "./src/components/industry/ConsignmentDocumentPreview";localStorage.setItem("activeTenantId",'+JSON.stringify(tenantId)+');createRoot(document.getElementById("root")!).render(<Review tenantId={'+JSON.stringify(tenantId)+'} statements={'+JSON.stringify(statements)+'}/>);'},bundle:true,write:false,outfile:'review.js',platform:'browser',format:'iife',jsx:'automatic',
      define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},alias:{'@':resolve(web,'src')},nodePaths:[resolve(web,'node_modules')]});
    bundle=outputFiles[0].text;
    const origin=await app.listen({host:'127.0.0.1',port:0});
    browser=await chromium.launch({args:['--no-proxy-server','--disable-background-networking']});
    const signed=async(actor:Actor,width:number)=>{
      const context=await browser!.newContext({viewport:{width,height:844},serviceWorkers:'block'});
      await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      await context.addCookies([{name:SESSION_COOKIE_NAME,url:origin,httpOnly:true,sameSite:'Strict',value:signToken({
        userId:actor.id,email:actor.email,role:actor.role,tokenVersion:actor.tokenVersion,sessionType:'module',moduleId:'consignment',tenantId,
      })}]);return context;
    };
    const phone=await signed(manager,390),desktop=await signed(bookkeeper,1366),denied=await signed(clerk,390);
    const pages=await Promise.all([phone.newPage(),desktop.newPage(),denied.newPage()]);
    async function select(page:typeof pages[number],id=archive.id){
      await page.goto(origin+'/review');await page.getByText('Preview a consignor-facing statement',{exact:true}).click();
      await page.getByLabel('Closed statement for document').selectOption(id);await page.getByRole('button',{name:'Preview statement and stock'}).click();
    }
    const before=await db.select().from(moduleWorkflowItems);
    await select(pages[0]);await expect(pages[0].getByText('Balance at period close: $60.00',{exact:true})).toBeVisible();
    assert.equal(await pages[0].evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
    const button='Download verified archived statement';
    const [download]=await Promise.all([pages[0].waitForEvent('download'),pages[0].getByRole('button',{name:button}).click()]);
    const file=await readFile((await download.path())!,'utf8');
    assert.match(file,/Internal review copy/);assert.match(file,/Historical close, not current amount due/);
    assert.match(file,new RegExp(archive.id));assert.match(file,new RegExp(String(archive.data.sourceDigest)));assert.match(file,/6000 cents/);
    assert.doesNotMatch(file,/PRIVATE-SOLD-SKU|ACTIVE-TAG|FOREIGN-TAG|PRIVATE-A|PRIVATE-B|PRIVATE-CORRECTION/);
    assert.deepEqual(await db.select().from(moduleWorkflowItems),before);
    await select(pages[1],corrected.id);
    await expect(pages[1].getByText('Balance at period close: $62.75',{exact:true})).toBeVisible();
    await select(pages[2]);await expect(pages[2].getByRole('alert')).toBeVisible();
    await expect(pages[2].getByRole('button',{name:button})).toHaveCount(0);
    await stage(active,'on_floor');
    let unexpected=0;pages[1].on('download',()=>unexpected++);
    await pages[1].getByRole('button',{name:button}).click();
    await expect(pages[1].getByRole('alert')).toContainText('No file downloaded');assert.equal(unexpected,0);
    await expect(pages[1].getByRole('article',{name:'Consignor statement document preview'})).toHaveCount(0);
    await pages[1].getByRole('button',{name:'Preview statement and stock'}).click();
    await expect(pages[1].getByText('Balance at period close: $62.75',{exact:true})).toBeVisible();
    // The archive digest and line source must still be genuine on fresh download.
    await db.update(moduleWorkflowItems).set({data:{...sold.data,saleCents:20000} as Record<string,string|number|boolean|null>}).where(eq(moduleWorkflowItems.id,sold.id));
    await pages[1].getByRole('button',{name:button}).click();
    await expect(pages[1].getByRole('alert')).toContainText('No file downloaded');assert.equal(unexpected,0);
    await db.update(moduleWorkflowItems).set({data:sold.data as Record<string,string|number|boolean|null>}).where(eq(moduleWorkflowItems.id,sold.id));
    await db.update(tenantUserModuleAccess).set({accessLevel:'user'}).where(and(eq(tenantUserModuleAccess.tenantId,tenantId),eq(tenantUserModuleAccess.userId,bookkeeper.id),eq(tenantUserModuleAccess.moduleId,module.id)));
    assert.equal((await call('GET',endpoint,undefined,bookkeeper)).statusCode,403);
    await phone.close();await desktop.close();await denied.close();
  }finally{await browser?.close();await app.close();await closeDatabasePool();}
});
