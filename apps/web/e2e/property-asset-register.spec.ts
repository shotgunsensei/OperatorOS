import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import type {IndustryRecord,IndustryCreate,IndustryPatch} from '../src/lib/auth';

const origin='http://127.0.0.1:47931',root='/api/modules/hoa-property-management/industry-operations';
test('manager registers a verified common-area asset and opens exact linked native work on a 390px phone',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const tenantId=randomUUID(),unitId=randomUUID();
  const units:IndustryRecord[]=[{id:unitId,tenantId,kind:'unit',title:'Common pool room',status:'active',
    data:{propertyName:'Synthetic association',unitCode:'COMMON POOL'},version:1,updatedAt:'2026-12-28T12:00:00Z'}];
  let asset:IndustryRecord|undefined,work:IndustryRecord|undefined;
  let writes=0;
  const bundle=await build({stdin:{resolveDir:resolve(import.meta.dirname,'../src/components/industry'),loader:'tsx',
    contents:`import {createRoot} from 'react-dom/client';import PropertyOperations from './PropertyOperations';
      createRoot(document.getElementById('root')!).render(<PropertyOperations tenantId={${JSON.stringify(tenantId)}} canWrite={true}/>);`},
    tsconfig:resolve(import.meta.dirname,'../tsconfig.json'),define:{'process.env.NODE_ENV':'"production"','process.env':'{}'},
    bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',outdir:resolve(import.meta.dirname,'.virtual-hoa-assets')});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'))!;
  const css=bundle.outputFiles.find(file=>file.path.endsWith('.css'));
  await context.addInitScript(id=>localStorage.setItem('activeTenantId',id),tenantId);
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/portal')return route.fulfill({contentType:'text/html',body:'<html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/portal.css"></head><body><div id="root"></div><script src="/portal.js"></script></body></html>'});
    if(url.pathname==='/portal.js')return route.fulfill({contentType:'application/javascript',body:js.text});
    if(url.pathname==='/portal.css')return route.fulfill({contentType:'text/css',body:css?.text??''});
    if(url.pathname!==root&&!url.pathname.startsWith(root+'/'))return route.fulfill({status:404,json:{}});
    expect(req.headers()['x-tenant-id']).toBe(tenantId);
    if(req.method()==='GET')return route.fulfill({json:{records:[...units,...(asset?[asset]:[]),...(work?[work]:[])],capabilities:{manager:true},nextCursor:null}});
    if(req.method()==='POST'){
      const input=req.postDataJSON() as IndustryCreate;
      if(input.kind==='property_asset'){
        expect(input.data).toMatchObject({unitId,locationKind:'common_area',assetTag:'PUMP-01',sourceConfirmed:true,condition:'attention'});
        expect(input.data.serialNumber).toBe('PRIVATE-SERIAL');
        asset={...input,id:randomUUID(),tenantId,status:'active',version:1,updatedAt:'2026-12-28T12:01:00Z'};
        writes++;return route.fulfill({status:201,json:asset});
      }
      expect(input.kind).toBe('maintenance');
      expect(input.data).toMatchObject({unitId,assetId:asset!.id,assetVersion:2,assetReviewConfirmed:true,
        priority:'planned',dueDate:'2026-12-30',assignee:null,scheduledDate:null});
      work={...input,id:randomUUID(),tenantId,status:'reported',version:1,updatedAt:'2026-12-28T12:03:00Z'};
      writes++;return route.fulfill({status:201,json:work});
    }
    if(req.method()==='PATCH'&&url.pathname===root+'/'+asset!.id){
      const input=req.postDataJSON() as IndustryPatch&{expectedVersion:number};
      expect(input.expectedVersion).toBe(1);
      expect(input.data).toEqual({condition:'out_of_service',conditionNote:'Seal leaking during observed inspection'});
      asset={...asset!,version:2,data:{...asset!.data,...input.data},updatedAt:'2026-12-28T12:02:00Z'};
      writes++;return route.fulfill({json:asset});
    }
    return route.fulfill({status:404,json:{}});
  });
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(origin+'/portal');
  await page.getByRole('button',{name:'Assets',exact:true}).click();
  const form=page.getByRole('form',{name:'Register an asset'});
  await form.getByRole('textbox',{name:'Asset name',exact:true}).fill('Pool circulation pump');
  await form.getByRole('textbox',{name:'Unique asset tag',exact:true}).fill('pump-01');
  await form.getByRole('combobox',{name:'Existing unit or shared-area code'}).selectOption(unitId);
  await form.getByRole('combobox',{name:'Asset location type'}).selectOption('common_area');
  await form.getByRole('textbox',{name:'Physical location detail'}).fill('Pool equipment room');
  await form.getByRole('combobox',{name:'Asset category'}).selectOption('plumbing');
  await form.getByRole('textbox',{name:'Serial number',exact:true}).fill('PRIVATE-SERIAL');
  await form.getByRole('combobox',{name:'Observed condition'}).selectOption('attention');
  await form.getByRole('checkbox').check();
  await form.getByRole('button',{name:'Save asset'}).click();
  const details=page.getByRole('region',{name:'Registered asset details'});
  await expect(details).toContainText('PUMP-01');
  const condition=details.getByRole('form',{name:'Record asset condition'});
  await condition.getByRole('combobox',{name:'Current condition'}).selectOption('out_of_service');
  await condition.getByRole('textbox',{name:'Current observation'}).fill('Seal leaking during observed inspection');
  await condition.getByRole('button',{name:'Save observed condition'}).click();
  await expect(details).toContainText('Version 2');
  const order=details.getByRole('form',{name:'Create asset work order'});
  await order.getByRole('textbox',{name:'Actual issue or work required'}).fill('Replace seal after isolation and confirm pump operation.');
  await order.getByRole('combobox',{name:'Priority'}).selectOption('planned');
  await order.getByLabel('Work due date').fill('2026-12-30');
  await order.getByRole('checkbox').check();
  await order.getByRole('button',{name:'Record linked work order'}).click();
  const native=page.getByRole('region',{name:'Work order details'});
  await expect(native).toContainText('Registered asset: Pool circulation pump · PUMP-01 · Reviewed version 2');
  await page.getByRole('button',{name:'Assets',exact:true}).click();
  await page.getByRole('button',{name:'Open asset: Pool circulation pump'}).click();
  await expect(details.getByRole('region',{name:'Asset linked work history'})).toContainText('Maintain Pool circulation pump');
  await expect(details.getByRole('button',{name:'Retire asset',exact:true})).toBeDisabled();
  expect(writes).toBe(3);expect(errors).toEqual([]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});


test('390px manager reviews pasted physical assets and atomically registers the native batch',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});const tenantId=randomUUID(),unitId=randomUUID(),ids=[randomUUID(),randomUUID()];const unit={id:unitId,tenantId,kind:'unit',title:'Pool room',status:'active',data:{propertyName:'Synthetic association',unitCode:'POOL'},version:1,updatedAt:'2026-12-28T12:00:00Z'};let writes=0;
 const bundle=await build({stdin:{resolveDir:resolve(import.meta.dirname,'../src/components/industry'),loader:'tsx',contents:`import{createRoot}from'react-dom/client';import Batch from './PropertyAssetIntake';createRoot(document.getElementById('root')!).render(<Batch units={[${JSON.stringify(unit)}]} assets={[]} tenantId="${tenantId}" allowed onChanged={()=>document.body.dataset.refreshed='true'}/>);`},tsconfig:resolve(import.meta.dirname,'../tsconfig.json'),define:{'process.env.NODE_ENV':'"production"','process.env':'{}'},bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',outdir:'fixture'});
 await context.addInitScript(id=>localStorage.setItem('activeTenantId',id),tenantId);await context.route('**/*',route=>{const r=route.request(),u=new URL(r.url());if(u.origin!==origin)return route.abort();if(u.pathname==='/portal')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});if(u.pathname===root+'/asset-intake'){expect(r.headers()['x-tenant-id']).toBe(tenantId);const input=r.postDataJSON();expect(input).toMatchObject({unitId,unitVersion:1,locationKind:'common_area',sourceConfirmed:true});expect(input.rows.map((row:any)=>row.assetTag)).toEqual(['PUMP-11','FILTER-12']);writes++;return route.fulfill({status:201,json:{requestId:input.requestId,unitId,assets:input.rows.map((row:any,i:number)=>({id:ids[i],assetTag:row.assetTag,version:1}))}});}return route.abort();});
 await page.goto(origin+'/portal');await page.addScriptTag({content:bundle.outputFiles.find(file=>file.path.endsWith('.js'))!.text});await page.getByText('Register several physical assets',{exact:true}).click();const pane=page.getByRole('region',{name:'Reviewed asset intake batch'});await pane.getByLabel('Batch property location').selectOption(unitId);await pane.getByLabel('Paste asset inventory rows').fill('pump-11\tPump\tPool room\tplumbing\tattention\nfilter-12\tFilter\tFilter shelf\tplumbing\tgood');await pane.getByRole('button',{name:'Review asset inventory'}).click();await expect(pane.getByRole('button',{name:'Register all reviewed assets'})).toBeDisabled();await pane.getByLabel('I verified every asset and location classification against actual property records.').check();await pane.getByRole('button',{name:'Register all reviewed assets'}).click();await expect(pane.getByText(/All 2 native assets registered together/)).toBeVisible();await pane.getByRole('button',{name:'Load current asset register'}).click();await expect(page.locator('body')).toHaveAttribute('data-refreshed','true');expect(writes).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});


test('390px manager records physical inspection and creates only explicitly reviewed native work',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});const tenantId=randomUUID(),unitId=randomUUID(),ids=[randomUUID(),randomUUID()];const unit={id:unitId,tenantId,kind:'unit',title:'Pool room',status:'active',data:{propertyName:'Synthetic association',unitCode:'POOL'},version:1,updatedAt:'2026-12-28T12:00:00Z'};const assets=ids.map((id,i)=>({id,tenantId,kind:'property_asset',title:i?'Filter':'Pump',status:'active',data:{unitId,assetTag:i?'FILTER-01':'PUMP-01',condition:'attention'},version:1,updatedAt:unit.updatedAt}));let writes=0;
 const bundle=await build({stdin:{resolveDir:resolve(import.meta.dirname,'../src/components/industry'),loader:'tsx',contents:`import{createRoot}from'react-dom/client';import Inspection from './PropertyAssetInspection';createRoot(document.getElementById('root')!).render(<Inspection units={[${JSON.stringify(unit)}]} assets={${JSON.stringify(assets)}} tenantId="${tenantId}" allowed onChanged={()=>document.body.dataset.refreshed='true'}/>);`},tsconfig:resolve(import.meta.dirname,'../tsconfig.json'),define:{'process.env.NODE_ENV':'"production"','process.env':'{}'},bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',outdir:'fixture'});
 await context.addInitScript(id=>localStorage.setItem('activeTenantId',id),tenantId);await context.route('**/*',route=>{const r=route.request(),u=new URL(r.url());if(u.origin!==origin)return route.abort();if(u.pathname==='/portal')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});if(u.pathname===root+'/asset-intake/inspection'){expect(r.headers()['x-tenant-id']).toBe(tenantId);const input=r.postDataJSON();expect(input).toMatchObject({unitId,unitVersion:1,observationsConfirmed:true});expect(input.rows[0]).toMatchObject({assetId:ids[0],condition:'good',work:null});expect(input.rows[1]).toMatchObject({assetId:ids[1],condition:'attention',work:{title:'Maintain Filter',description:'Check observed pressure.',priority:'standard',dueDate:'2026-12-30'}});writes++;return route.fulfill({status:201,json:{requestId:input.requestId,unitId,observations:input.rows.map((row:any,i:number)=>({assetId:row.assetId,assetTag:assets[i].data.assetTag,beforeVersion:1,afterVersion:2,condition:row.condition,note:row.note,workId:row.work?randomUUID():null}))}});}return route.abort();});
 await page.goto(origin+'/portal');await page.addScriptTag({content:bundle.outputFiles.find(file=>file.path.endsWith('.js'))!.text});await page.getByText('Inspect several registered assets',{exact:true}).click();const pane=page.getByRole('region',{name:'Reviewed physical asset inspection'});await pane.getByLabel('Inspection property location').selectOption(unitId);await pane.getByLabel(/Pump · PUMP-01/).check();await pane.getByLabel(/Filter · FILTER-01/).check();await pane.getByLabel('Observed condition for Pump').selectOption('good');await pane.getByLabel('Observation for Pump').fill('Verified pump operation.');await pane.getByLabel('Observation for Filter').fill('Observed filter pressure.');await pane.getByLabel('Create native work for Filter').check();await pane.getByLabel('Work description for Filter').fill('Check observed pressure.');await pane.getByLabel('Due date for Filter').fill('2026-12-30');await pane.getByRole('button',{name:'Review inspection observations'}).click();await expect(pane.getByRole('button',{name:'Record reviewed observations and work'})).toBeDisabled();await pane.getByLabel('I observed these exact assets and confirmed each selected new work requirement.').check();await pane.getByRole('button',{name:'Record reviewed observations and work'}).click();await expect(pane.getByText(/All 2 observed conditions were saved together/)).toBeVisible();await pane.getByRole('button',{name:'Refresh current asset records'}).click();await expect(page.locator('body')).toHaveAttribute('data-refreshed','true');expect(writes).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
test('390px manager replaces actual physical equipment and checks saved native replacement without repeating write',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});const tenant=randomUUID(),unitId=randomUUID(),oldId=randomUUID(),newId=randomUUID();
 const unit={id:unitId,tenantId:tenant,kind:'unit',title:'Mechanical room',status:'active',data:{propertyName:'Synthetic property',unitCode:'ROOM'},version:1};
 const old={id:oldId,tenantId:tenant,kind:'property_asset',title:'Original pump',status:'active',data:{unitId,assetTag:'OLD-PUMP',locationKind:'common_area',locationDetail:'Mechanical room',category:'plumbing'},version:3};
 let writes=0,reads=0,command:any=null;
 const proof={oldAssetId:oldId,oldTag:'OLD-PUMP',oldVersion:3,retiredVersion:4,newAssetId:newId,newTag:'NEW-PUMP',newVersion:1,unitId};
 const bundle=await build({stdin:{resolveDir:resolve(import.meta.dirname,'../src/components/industry'),loader:'tsx',contents:`import {createRoot} from'react-dom/client';import Desk from './PropertyAssetReplacement';localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});createRoot(document.getElementById('root')!).render(<Desk tenantId=${JSON.stringify(tenant)} asset={${JSON.stringify(old)}} unit={${JSON.stringify(unit)}} allowed={true} openWork={false} onChanged={()=>{}} onOpen={()=>{}}/>);`},tsconfig:resolve(import.meta.dirname,'../tsconfig.json'),define:{'process.env.NODE_ENV':'"production"','process.env':'{}'},bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',outdir:resolve(import.meta.dirname,'.virtual-hoa-assets')});
 const js=bundle.outputFiles.find(f=>f.path.endsWith('.js'))!;
 await context.route('**/*',async route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();if(url.pathname==='/replace')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div><script src="/replace.js"></script>'});if(url.pathname==='/replace.js')return route.fulfill({contentType:'application/javascript',body:js.text});expect(req.headers()['x-tenant-id']).toBe(tenant);
 if(url.pathname===root+'/asset-intake/replacement'){writes++;command=req.postDataJSON();expect(command).toMatchObject({unitId,unitVersion:1,oldAssetId:oldId,oldVersion:3,reason:'Verified removed pump and replacement.',replacementConfirmed:true,replacement:{assetTag:'NEW-PUMP',condition:'good'}});return route.abort();}
 if(url.pathname===root+'/asset-intake/replacement/recover'){reads++;expect(req.postDataJSON()).toEqual(command);return route.fulfill({headers:{'cache-control':'no-store'},json:{requestId:command.requestId,receipt:proof}});}
 if(url.pathname===root+'/asset-intake/replacement/history'){expect(req.postDataJSON()).toEqual({assetId:oldId});return route.fulfill({headers:{'cache-control':'no-store'},json:{assetId:oldId,lineage:[proof]}});}return route.fulfill({status:404});});
 await page.goto(origin+'/replace');const form=page.getByRole('form',{name:'Register verified physical replacement'});await form.getByLabel('Reason original equipment was replaced').fill('Verified removed pump and replacement.');await form.getByLabel('New unique asset tag').fill('new-pump');await form.getByLabel('Observed replacement condition').selectOption('good');await form.getByRole('checkbox').check();await form.getByRole('button',{name:'Record verified asset replacement'}).click();await page.getByRole('button',{name:'Check saved replacement receipt'}).click();await expect(page.getByText('Original native asset replacement receipt verified without repeating the write.')).toBeVisible();await page.getByRole('button',{name:'Open exact replacement lineage'}).click();await expect(page.getByText('OLD-PUMP → NEW-PUMP')).toBeVisible();expect(writes).toBe(1);expect(reads).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
