import {test,expect} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..');
test('390px exact ScriptOps runbook survives directory outage but not revoked or mismatched detail',async({page})=>{
  const result=await build({
    stdin:{resolveDir:web,loader:'tsx',contents:`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import TechDeckOperations from './src/components/module-shells/TechDeckOperations';
      localStorage.setItem('activeTenantId','fixture-tenant');
      createRoot(document.querySelector('main')).render(<TechDeckOperations area="runbooks" recordId="runbook" tenantKey="fixture-tenant" canWrite canApprove={false} resolutionHrefFor={path=>path}/>);
    `},bundle:true,write:false,jsx:'automatic',format:'iife',outfile:'runbook.js',
    define:{'process.env.NODE_ENV':'"production"','process.env':'{}'},alias:{'@':resolve(web,'src')},
  });
  const doc={id:'runbook',title:'Exact imported runbook',slug:'runbook',pageType:'runbook',summary:null,content:'Fictional source reference',status:'draft',minimumRole:'member',tags:['ninjamation','imported-reference'],version:2,updatedAt:'2026-12-06T15:00:00Z',directoryOrganizationId:null,directorySiteId:null,revisions:[{id:'rev1',version:1,title:'Original',content:'Fictional first revision',status:'draft',changeNote:null}]};
  const summary={...doc,title:'Stale list summary',version:1,revisions:undefined};
  let detail:'ok'|'denied'|'wrong'='ok',directory=false,writes=0;
  const origin='http://techdeck-fixture.invalid';
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/runbooks/runbook')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><main></main>'});
    if(req.method()!=='GET'){writes++;return route.fulfill({status:500});}
    if(url.pathname.endsWith('/modules/techdeck/workspace'))return route.fulfill({json:{configurationItems:[],relationships:[],folders:[],documents:[summary],evidence:[],reports:[],timeEntries:[],comments:[],alerts:[],lifecycleDue:[],incomplete:[],execution:{enabled:false,reason:'Never executed'}}});
    if(url.pathname.endsWith('/modules/techdeck/documents/runbook')){
      if(detail==='denied')return route.fulfill({status:403,json:{error:'Forbidden'}});
      return route.fulfill({json:detail==='wrong'?{...doc,id:'wrong'}:doc});
    }
    if(url.pathname.endsWith('/organizations'))return directory?route.fulfill({json:{organizations:[],pagination:{}}}):route.fulfill({status:503,json:{error:'Directory unavailable'}});
    return route.fulfill({status:404});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin+'/runbooks/runbook');
  for(const file of result.outputFiles){if(file.path.endsWith('.css'))await page.addStyleTag({content:file.text});else if(file.path.endsWith('.js'))await page.addScriptTag({content:file.text});}
  const editor=page.getByTestId('techdeck-document-editor'),guide=page.getByTestId('techdeck-scriptops-guide');
  const context=page.getByTestId('techdeck-route-record-context');
  await expect(editor).toContainText('Version 2');await expect(guide).toBeVisible();
  await expect(page.getByLabel('Document client')).toBeDisabled();
  await expect(page.getByRole('button',{name:'Save draft',exact:true})).toBeDisabled();
  detail='denied';await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await expect(context).toHaveAttribute('data-found','false');
  await expect(editor).toHaveCount(0);await expect(guide).toHaveCount(0);
  await expect(page.getByText('Stale list summary')).toHaveCount(0);
  detail='wrong';await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await expect(context).toHaveAttribute('data-found','false');
  await expect(editor).toHaveCount(0);
  detail='ok';directory=true;await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await expect(editor).toContainText('Version 2');await expect(guide).toBeVisible();
  await expect(page.getByLabel('Document client')).toBeEnabled();
  expect(writes).toBe(0);
});

test('exact report links replace a stale list row and never display a different report automatically',async({page})=>{
  const result=await build({
    stdin:{resolveDir:web,loader:'tsx',contents:`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import TechDeckOperations from './src/components/module-shells/TechDeckOperations';
      localStorage.setItem('activeTenantId','fixture-tenant');
      createRoot(document.querySelector('main')).render(<TechDeckOperations area="reports" recordId="target" tenantKey="fixture-tenant" canWrite={false} canApprove={false}/>);
    `},bundle:true,write:false,jsx:'automatic',format:'iife',outfile:'report.js',
    define:{'process.env.NODE_ENV':'"production"','process.env':'{}'},alias:{'@':resolve(web,'src')},
  });
  const row={id:'target',name:'Exact saved snapshot',reportType:'asset_inventory',sha256:'a'.repeat(64),snapshot:{configurationItems:{total:9}},createdAt:'2026-12-06T15:00:00Z'};
  const stale={...row,name:'Stale summary',snapshot:{configurationItems:{total:1}}};
  const other={...row,id:'other',name:'Different report'};
  let detail:'ok'|'denied'|'wrong'='ok';
  const origin='http://techdeck-report-fixture.invalid';
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/reports/target')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><main></main>'});
    if(url.pathname.endsWith('/modules/techdeck/workspace'))return route.fulfill({json:{configurationItems:[],relationships:[],folders:[],documents:[],evidence:[],reports:[stale,other],timeEntries:[],comments:[],alerts:[],lifecycleDue:[],incomplete:[],execution:{enabled:false,reason:'Never executed'}}});
    if(url.pathname.endsWith('/modules/techdeck/reports/target')){
      if(detail==='denied')return route.fulfill({status:403,json:{error:'Forbidden'}});
      return route.fulfill({json:detail==='wrong'?other:row});
    }
    return route.fulfill({status:404});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin+'/reports/target');
  for(const file of result.outputFiles){if(file.path.endsWith('.css'))await page.addStyleTag({content:file.text});else if(file.path.endsWith('.js'))await page.addScriptTag({content:file.text});}
  const viewer=page.getByTestId('techdeck-report-viewer'),context=page.getByTestId('techdeck-route-record-context');
  await expect(context).toHaveAttribute('data-found','true');
  await expect(viewer).toContainText('Exact saved snapshot');
  await expect(page.getByText('Stale summary')).toHaveCount(0);
  for(const denied of ['denied','wrong'] as const){
    detail=denied;await page.getByRole('button',{name:'Refresh',exact:true}).click();
    await expect(context).toHaveAttribute('data-found','false');
    await expect(viewer).toHaveCount(0);
    await expect(page.getByText('Stale summary')).toHaveCount(0);
  }
  await page.getByRole('button',{name:/Different report/}).click();
  await expect(viewer).toContainText('Different report');
  await expect(context).toHaveAttribute('data-found','false');
});
