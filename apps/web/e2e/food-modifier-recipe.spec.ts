import {test,expect,type BrowserContext,type Page} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';

const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
const {build}=req('esbuild') as typeof import('esbuild');
const origin='https://food-receipt-history.invalid';
type Fixture={url:string;tenant:string;station:string;session:string;managerSession:string;cookieName:string;foreignSession:string;foreignTenant:string;menu:string;cashierId:string};

test('manager publishes complete exact option recipe on phone; held cash sale deducts frozen components only',async({browser})=>{
  const compiled=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Register from './src/components/industry/FoodTruckRegister';
    import {setActiveTenantId} from '@/lib/auth';
    const tenant=document.documentElement.dataset.tenant;setActiveTenantId(tenant);
    createRoot(document.getElementById('root')).render(<Register tenantId={tenant} canWrite={true} canManage={document.documentElement.dataset.manager==='yes'}/>);
  `},bundle:true,write:false,outfile:'food-receipt-history.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
    alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
  const server=spawn(process.execPath,['--import','tsx','test/fixtures/serve-food-register-browser.ts','--modifier-recipe'],{cwd:resolve(web,'../api'),env:process.env,stdio:['ignore','pipe','pipe']});
  const contexts:BrowserContext[]=[];
  try{
    const fixture=await new Promise<Fixture>((ready,reject)=>{
      let errors='';server.stderr?.on('data',data=>{errors+=String(data);});
      server.once('error',reject);server.once('exit',code=>reject(new Error('Fixture exited '+code+': '+errors.slice(-2000))));
      createInterface({input:server.stdout!}).on('line',line=>{
        if(line.startsWith('register-fixture-ready '))ready(JSON.parse(line.slice('register-fixture-ready '.length)));
      });
    });
    expect(new URL(fixture.url).hostname).toBe('127.0.0.1');
    async function open(page:Page){await page.goto(origin);await page.addScriptTag({content:compiled.outputFiles[0].text});}
    async function makePage(manager:boolean,width:number){
      const ctx=await browser.newContext({viewport:{width,height:844}});contexts.push(ctx);
      await ctx.addCookies([{name:fixture.cookieName,value:manager?fixture.managerSession:fixture.session,url:origin,httpOnly:true,secure:true,sameSite:'Lax'}]);
      const page=await ctx.newPage();page.setDefaultTimeout(10_000);
      await page.route('**/*',async route=>{
        const request=route.request(),url=new URL(request.url());if(url.origin!==origin)return route.abort();
        if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:`<!doctype html><html data-tenant="${fixture.tenant}" data-manager="${manager?'yes':'no'}"><meta name="viewport" content="width=device-width, initial-scale=1"><body style="margin:12px;background:#161a24;color:#fff;font:16px system-ui"><main id="root"></main></body></html>`});
        if(!url.pathname.startsWith('/api/modules/food-truck-ops/'))return route.abort();
        return route.fulfill({response:await route.fetch({url:fixture.url+url.pathname.replace(/^\/api\//,'/v1/')+url.search,maxRedirects:0})});
      });
      await open(page);return page;
    }

    const manager=await makePage(true,390),cashier=await makePage(false,390);
    const stockRoot='/api/modules/food-truck-ops/register/stations/'+fixture.station+'/stock';
    const beans=crypto.randomUUID(),shell=crypto.randomUUID();
    async function write(path:string,data:object){return manager.evaluate(async({path,data,tenant})=>fetch(path,{method:'PUT',headers:{'Content-Type':'application/json','X-Tenant-Id':tenant},body:JSON.stringify(data)}).then(async r=>({status:r.status,body:await r.json()})),{path,data,tenant:fixture.tenant});}
    for(const [id,name,unit] of [[beans,'Beans stock','g'],[shell,'Shell stock','each']]){
      expect((await write(stockRoot+'/ingredients/'+id,{name,unit,lowStockAt:5})).status).toBe(201);
      expect((await write(stockRoot+'/ingredients/'+id+'/movements/'+crypto.randomUUID(),{kind:'count',quantity:100,revision:0,reason:'Synthetic physical count'})).status).toBe(201);
    }
    await manager.getByText('Stock and recipes',{exact:true}).click();
    const stock=manager.getByRole('region',{name:'Stock and recipes'});
    await stock.getByRole('button',{name:'Load ingredients'}).click();
    await stock.getByRole('button',{name:'Open published menu'}).click();
    const config=stock.getByRole('region',{name:'Exact modifier recipe'});
    await config.getByLabel('Modified menu item and variant').selectOption('taco:regular');
    await config.getByLabel('Beans',{exact:true}).check();await config.getByRole('button',{name:'Load exact configuration'}).click();
    await expect(config).toContainText('No exact configuration published');
    await config.getByLabel('Modified recipe Beans stock').fill('25');await config.getByLabel('Modified recipe Shell stock').fill('1');
    await config.getByLabel('This is the complete recipe for this exact configuration.').check();
    await config.getByRole('button',{name:'Publish exact modified recipe'}).click();await expect(config).toContainText('Exact modified recipe revision 1 published');
    const recipePath=stockRoot+'/menus/'+fixture.menu+'/modifier-recipes';
    const read=async()=>manager.evaluate(async({path,tenant})=>fetch(path,{headers:{'X-Tenant-Id':tenant}}).then(r=>r.json()),{path:recipePath+'?itemId=taco&variantId=regular&modifierIds=beans',tenant:fixture.tenant});
    const first=(await read()).recipe;expect(first.revision).toBe(1);
    const rejected=await fetch(fixture.url+recipePath.replace(/^\/api\//,'/v1/')+'?itemId=taco&variantId=regular&modifierIds=beans',{headers:{cookie:fixture.cookieName+'='+fixture.session,'x-tenant-id':fixture.tenant}});
    expect(rejected.status).toBe(403);
    const foreign=await fetch(fixture.url+recipePath.replace(/^\/api\//,'/v1/')+'?itemId=taco&variantId=regular&modifierIds=beans',{headers:{cookie:fixture.cookieName+'='+fixture.foreignSession,'x-tenant-id':fixture.foreignTenant}});
    expect(foreign.status).toBe(404);
    await cashier.getByRole('textbox',{name:'Opening cash',exact:true}).fill('50.00');await cashier.getByRole('button',{name:'Open drawer'}).click();
    async function hold(option:string,quantity=1){await cashier.getByRole('group',{name:'Menu tiles'}).getByRole('button',{name:/Taco combo/}).click();
      await cashier.getByLabel(new RegExp(option)).check();if(quantity>1)await cashier.getByRole('button',{name:'Set quantity to '+quantity,exact:true}).click();await cashier.getByRole('button',{name:'Add to ticket'}).click();
      await cashier.getByRole('button',{name:'Hold ticket',exact:true}).click();await cashier.getByRole('button',{name:/Resume Taco combo/}).click();}
    await hold('Beans',2);
    await config.getByRole('button',{name:'Copy exact recipe to draft'}).click();
    await config.getByLabel('Modified recipe Beans stock').fill('30');await config.getByLabel('This is the complete recipe for this exact configuration.').check();
    await config.getByRole('button',{name:'Publish exact modified recipe'}).click();await expect(config).toContainText('Exact modified recipe revision 2 published');
    const prep=stock.getByRole('region',{name:'Ingredient prep plan'});
    await prep.getByRole('button',{name:'Open current prep menu'}).click();
    await prep.getByLabel('Item and size to prep').selectOption(JSON.stringify(['taco','regular']));
    await prep.getByRole('region',{name:'Prep modifier configuration'}).getByLabel('Beans',{exact:true}).check();
    await prep.getByLabel('Planned portions').fill('3');await prep.getByRole('button',{name:'Add prep line'}).click();
    await prep.getByRole('button',{name:'Calculate ingredient needs'}).click();
    const results=prep.getByRole('region',{name:'Prep ingredient results'});
    await expect(results).toContainText('Exact modifier recipe found');await expect(results).toContainText('Need 90 g');await expect(results).toContainText('Need 3 each');
    await results.getByLabel('Include Beans stock in physical recount run').check();
    await results.getByLabel('Include Shell stock in physical recount run').check();
    await results.getByRole('button',{name:'Review selected physical recount run'}).click();
    const countRun=stock.getByRole('region',{name:'Physical count run'});
    await expect(countRun.getByLabel('Count Beans stock · g')).toBeChecked();
    await expect(countRun.getByLabel('Count Shell stock · each')).toBeChecked();
    await countRun.getByRole('button',{name:'Start count run'}).click();
    await countRun.getByLabel('Measured quantity (g)').fill('100');
    await countRun.getByRole('button',{name:'Record count and next'}).click();
    await expect(countRun).toContainText('Shell stock');
    await countRun.getByRole('button',{name:'Skip ingredient without recording'}).click();
    await expect(countRun).toContainText('1 physical count recorded. 1 ingredient skipped.');
    await countRun.getByRole('button',{name:'Start another count run'}).click();
    await prep.getByRole('button',{name:'Recheck ingredient balances'}).click();
    await expect(results).toContainText('Recorded balance 100 g');

    await prep.getByLabel('Item and size to prep').selectOption(JSON.stringify(['taco','regular']));
    await prep.getByRole('region',{name:'Prep modifier configuration'}).getByLabel('Rice',{exact:true}).check();
    await prep.getByLabel('Planned portions').fill('1');await prep.getByRole('button',{name:'Add prep line'}).click();
    await prep.getByRole('button',{name:'Calculate ingredient needs'}).click();
    await expect(results).toContainText('Combined ingredient needs are withheld');await expect(results.getByRole('article')).toHaveCount(0);
    await prep.getByRole('button',{name:'Remove prep line 2'}).click();await prep.getByRole('button',{name:'Calculate ingredient needs'}).click();
    await expect(results).toContainText('Need 90 g');
    const runs=prep.getByRole('region',{name:'Measured prep runs'});
    await runs.getByLabel('Prep run reference').fill('BREAKFAST-01');await runs.getByRole('button',{name:'Save reviewed prep run'}).click();
    await expect(runs).toContainText('Exact prep run saved');const measured=runs.getByRole('article',{name:'Original prep run'});
    await expect(measured.getByRole('button',{name:'Record measured prep completion'})).toBeDisabled();
    await measured.getByLabel('Actual portions for line 1').fill('2');
    await measured.getByLabel('Measured ingredient use Beans stock').fill('62');await measured.getByLabel('Measured ingredient use Shell stock').fill('2');
    await measured.getByLabel('Measurement note').fill('Synthetic observed prep yield');
    await measured.getByRole('button',{name:'Record measured prep completion'}).click();
    const runReceipt=measured.getByRole('region',{name:'Measured prep run receipt'});
    await expect(runReceipt).toContainText('Planned 3, measured 2, difference -1');
    await expect(runReceipt).toContainText('Expected for measured output 60 g, measured use 62, variance 2');
    await runs.getByRole('button',{name:'Load saved prep runs'}).click();await runs.getByRole('button',{name:'BREAKFAST-01 | Measured'}).click();
    await expect(runReceipt).toContainText('measured use 62');
    expect(await manager.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await cashier.getByLabel('Cash received').fill('12.00');await cashier.getByRole('button',{name:'Record cash',exact:true}).click();
    await expect(cashier.getByRole('article',{name:'Receipt',exact:true})).toContainText('$11.34');
    const firstReceipt=(await cashier.getByRole('article',{name:'Receipt',exact:true}).getByText(/^Receipt [a-f0-9-]{36}$/).innerText()).slice(8);
    const stationPage=await manager.evaluate(async tenant=>fetch('/api/modules/food-truck-ops/register/stations',{headers:{'X-Tenant-Id':tenant}}).then(r=>r.json()),fixture.tenant);
    const drawer=stationPage.stations.find((r:{id:string})=>r.id===fixture.station).activeDrawer.id;
    const costPath=stockRoot+'/drawers/'+drawer+'/receipts/'+firstReceipt+'/cost-evidence';
    const get=async(path:string)=>manager.evaluate(async({path,tenant})=>fetch(path,{headers:{'X-Tenant-Id':tenant}}).then(async r=>({status:r.status,body:await r.json()})),{path,tenant:fixture.tenant});
    expect((await get(costPath)).body.estimatedCents).toBeNull();
    await manager.getByText('Shift history and receipt lookup',{exact:true}).click();const history=manager.getByRole('region',{name:'Shift history and receipt lookup'});await history.getByLabel('Receipt or order ID').fill(firstReceipt);await history.getByRole('button',{name:'Find original receipt'}).click();const original=history.getByRole('article',{name:'Original receipt details'});await expect(original).toContainText('$11.34');const costs=original.getByRole('region',{name:'Purchase evidence and recipe estimate'});await costs.getByRole('button',{name:'Load recipe estimate'}).click();await costs.getByRole('button',{name:'Load exact sold configuration cost per portion'}).click();await expect(costs.getByRole('region',{name:'Exact sold configuration costs'})).toContainText('Cost per portion withheld');
    expect((await get(costPath+'/configurations')).body).toMatchObject({status:'missing_evidence',estimatedCents:null,configurations:[{modifierIds:['beans'],quantity:2,estimatedCents:null,averagePortionCents:null}]});

    for(const [ingredientId,unit,netCents,netQuantity] of [[beans,'g',400,100],[shell,'each',100,10]] as const){
      expect((await write(costPath+'/'+ingredientId,{commandId:crypto.randomUUID(),unit,netCents,netQuantity,purchaseDate:new Date().toISOString().slice(0,10),sourceRef:'SYN-PURCHASE'})).status).toBe(201);
    }
    expect((await get(costPath)).body).toMatchObject({status:'complete',estimatedCents:'220'});
    await costs.getByRole('button',{name:'Refresh recipe estimate'}).click();await costs.getByRole('button',{name:'Load exact sold configuration cost per portion'}).click();const perPortion=costs.getByRole('region',{name:'Exact sold configuration costs'});await expect(perPortion).toContainText('2 sold portions');await expect(perPortion).toContainText('Estimated ingredient total $2.20; estimated average per portion $1.10');
    expect((await get(costPath+'/configurations')).body).toMatchObject({status:'complete',estimatedCents:'220',configurations:[{modifierIds:['beans'],quantity:2,estimatedCents:'220',averagePortionCents:'110'}]});
    await original.getByText('Record measured extra waste or remake',{exact:true}).click();const waste=original.getByRole('region',{name:'Paid receipt extra waste'});await waste.getByRole('button',{name:'Review paid recipe and stock'}).click();await waste.getByLabel('Extra measured Beans stock (g)').fill('5');await waste.getByLabel('Extra measured Shell stock (each)').fill('1');await waste.getByLabel('Incident reason').fill('Synthetic measured spill and extra shell');await waste.getByLabel(/I measured only additional/).check();await waste.getByRole('button',{name:'Record additional measured waste'}).click();await expect(waste.getByRole('article',{name:'Original extra waste record'})).toContainText('Original sale used 50 g separately.');await waste.getByRole('button',{name:'Check saved waste and latest stock'}).click();await expect(waste.getByRole('article',{name:'Original extra waste record'})).toContainText('extra 5 g');expect((await get(costPath+'/configurations')).body.estimatedCents).toBe('220');

    await cashier.getByRole('button',{name:'Hide receipt'}).click();
    const balances=async()=>manager.evaluate(async({path,tenant})=>fetch(path,{headers:{'X-Tenant-Id':tenant}}).then(r=>r.json()),{path:stockRoot+'/ingredients',tenant:fixture.tenant});
    expect((await balances()).ingredients.find((i:{id:string})=>i.id===beans).onHand).toBe(45);
    expect((await balances()).ingredients.find((i:{id:string})=>i.id===shell).onHand).toBe(97);
    await hold('Rice');await cashier.getByLabel('Cash received').fill('6.00');await cashier.getByRole('button',{name:'Record cash',exact:true}).click();
    await expect(cashier.getByRole('article',{name:'Receipt',exact:true})).toContainText('$5.67');
    expect((await balances()).ingredients.find((i:{id:string})=>i.id===beans).onHand).toBe(45);
    const usage=await manager.evaluate(async({path,tenant})=>fetch(path,{headers:{'X-Tenant-Id':tenant}}).then(r=>r.json()),{path:stockRoot+'/sale-usage',tenant:fixture.tenant});
    expect(JSON.stringify(usage)).toContain('unsupported_modifiers');expect(JSON.stringify(usage)).toContain('deducted');
    await cashier.getByRole('button',{name:'Hide receipt'}).click();
    const currentBeans=(await balances()).ingredients.find((i:{id:string})=>i.id===beans);
    expect((await write(stockRoot+'/ingredients/'+beans+'/movements/'+crypto.randomUUID(),{kind:'count',quantity:0,revision:currentBeans.revision,reason:'Physical depleted count'})).status).toBe(201);
    await prep.getByRole('button',{name:'Recheck ingredient balances'}).click();
    await expect(results).toContainText('Recorded shortfall 90 g');
    await results.getByRole('button',{name:'Review replenishment for Beans stock'}).click();
    const reorder=stock.getByRole('region',{name:'Private reorder worksheet'});
    await reorder.getByRole('button',{name:'Load reorder worksheets'}).click();
    await reorder.getByRole('button',{name:'Use reviewed prep requirement (90 g) as target'}).click();
    const reorderForm=reorder.getByRole('form',{name:'Build reorder worksheet'});
    await expect(reorderForm.getByLabel('Target quantity (g)')).toHaveValue('90');
    await reorderForm.getByLabel('Internal source reference').fill('SYN-PREP-90');
    await reorderForm.getByLabel('Private planning note').fill('Reviewed planned service needs');
    await reorderForm.getByRole('button',{name:'Save reorder worksheet'}).click();
    await expect(reorder).toContainText('Private worksheet saved. No stock was changed.');
    await expect(reorder).toContainText('90 g planned · 0 on hand → target 90 · threshold 5');
    expect((await balances()).ingredients.find((i:{id:string})=>i.id===beans).onHand).toBe(0);

    await hold('Beans');await cashier.getByLabel('Cash received').fill('6.00');await cashier.getByRole('button',{name:'Record cash',exact:true}).click();
    const third=cashier.getByRole('article',{name:'Receipt',exact:true});await expect(third).toContainText('$5.67');
    const thirdReceipt=(await third.getByText(/^Receipt [a-f0-9-]{36}$/).innerText()).slice(8);
    const recount=(await get(stockRoot+'/sale-usage/'+thirdReceipt+'/recount')).body;
    expect(recount).toMatchObject({state:'countable',usageStatus:'insufficient_stock'});
    expect(recount.ingredients.find((i:{ingredientId:string})=>i.ingredientId===beans).requiredQuantity).toBe(30);
    expect(recount.ingredients.find((i:{ingredientId:string})=>i.ingredientId===shell).requiredQuantity).toBe(1);
    expect((await balances()).ingredients.find((i:{id:string})=>i.id===shell).onHand).toBe(97);
    const recountInput={confirmed:true,counts:recount.ingredients.map((i:any)=>({ingredientId:i.ingredientId,unit:i.unit,revision:i.revision,quantity:i.ingredientId===beans?20:96}))};const recountPath=stockRoot+'/sale-usage/'+thirdReceipt+'/recount/'+crypto.randomUUID();const recorded=await write(recountPath,recountInput);expect(recorded.status).toBe(201);expect((await write(recountPath,recountInput)).status).toBe(200);expect((await balances()).ingredients.find((i:{id:string})=>i.id===beans).onHand).toBe(20);expect((await balances()).ingredients.find((i:{id:string})=>i.id===shell).onHand).toBe(96);expect((await get(stockRoot+'/drawers/'+drawer+'/receipts/'+thirdReceipt+'/cost-evidence/configurations')).body).toMatchObject({status:'unavailable',estimatedCents:null});
    const stationRoot=stockRoot.slice(0,-'/stock'.length),nextMenu=crypto.randomUUID();
    const currentMenu=(await get(stationRoot+'/menus/active')).body;
    const newDefinition={...currentMenu.definition,label:'Sibling size recipe fixture',effectiveAt:null,items:currentMenu.definition.items.map((item:any)=>item.id==='taco'?{...item,variants:[...item.variants,{id:'large',name:'Large',priceCents:750}]}:item)};
    expect((await write(stationRoot+'/menus/'+nextMenu+'?base='+encodeURIComponent(currentMenu.id),newDefinition)).status).toBe(201);
    const baseRecipePath=stockRoot+'/menus/'+nextMenu+'/recipes';
    expect((await write(baseRecipePath+'/'+crypto.randomUUID(),{baseRecipeId:null,itemId:'taco',variantId:'regular',batchYield:2,ingredients:[{ingredientId:beans,quantity:40}]})).status).toBe(201);
    const recipeDesk=stock.getByRole('region',{name:'Menu recipes'});
    await recipeDesk.getByRole('button',{name:'Reload published menu'}).click();
    await recipeDesk.getByRole('combobox',{name:/^Menu item and variant/}).selectOption('taco:large');
    await recipeDesk.getByRole('button',{name:'Load recipe history'}).click();
    const sibling=recipeDesk.getByRole('region',{name:'Review sibling size recipe'});
    await sibling.getByLabel('Sibling size').selectOption('regular');
    await sibling.getByRole('button',{name:'Review exact sibling recipe'}).click();
    await sibling.getByLabel('Scale numerator').fill('1');await sibling.getByLabel('Scale denominator').fill('3');
    await expect(sibling.getByRole('button',{name:'Copy reviewed sibling recipe to draft'})).toBeDisabled();
    await sibling.getByLabel('Scale numerator').fill('3');await sibling.getByLabel('Scale denominator').fill('2');
    await expect(sibling).toContainText('Beans stock: 20 → 30 g per item');
    await sibling.getByLabel(/I reviewed actual ingredient quantities/).check();
    await sibling.getByRole('button',{name:'Copy reviewed sibling recipe to draft'}).click();
    await expect(recipeDesk.getByLabel('Menu items per batch')).toHaveValue('2');
    await expect(recipeDesk).toContainText('Beans stock: 60 g per batch');
    await recipeDesk.getByRole('button',{name:'Publish recipe revision'}).click();
    await expect(recipeDesk.getByText('Published revision 1',{exact:true})).toBeVisible();
    const largeRecipe=(await get(baseRecipePath+'?itemId=taco&variantId=large')).body.recipes[0];
    expect(largeRecipe).toMatchObject({variantId:'large',batchYield:2,ingredients:[{ingredientId:beans,quantity:30}]});
    expect((await balances()).ingredients.find((i:{id:string})=>i.id===beans).onHand).toBe(20);
  }finally{await Promise.all(contexts.map(c=>c.close()));if(server.exitCode===null){const exiting=once(server,'exit');server.kill('SIGTERM');await exiting;}}
});
