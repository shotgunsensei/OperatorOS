import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Permit refresh leaves one current exceptions desk and no stale manager-only controls on a phone',async({page})=>{
  const origin='http://127.0.0.1:41958', tenant='synthetic-permit-refresh';
  const api='/api/modules/permit-warranty/';
  let manager=true,writes=0;
  const job={id:'job-1',kind:'project',tenantId:tenant,status:'active',title:'Fixture job',version:1,updatedAt:'2027-06-04T10:00:00Z',
    data:{site:'Fixture East',owner:'Fixture lead',targetDate:'2027-12-05'}};
  const lead={id:'lead-1',title:'Manager-only synthetic lead',status:'pending',site:'Fixture site',contact:'Fixture contact',
    targetDate:'2027-12-05',scopeNote:'Fixture note',receipt:null};
  const correction={id:'repair',jobId:job.id,jobTitle:job.title,title:'Assigned synthetic repair',kind:'correction',status:'assigned',
    due:'2027-12-05',sourceReference:null,urgency:'due_soon'};
  const built=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Permit from './src/components/industry/ConstructionOperations';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Permit tenantId={${JSON.stringify(tenant)}} canWrite/>);
  `},bundle:true,write:false,outfile:'permit-refresh-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    if(req.method()!=='GET'){writes++;return route.abort();}
    if(url.pathname===api+'industry-operations')return route.fulfill({json:{records:[job],nextCursor:null,capabilities:{manager}}});
    if(url.pathname===api+'exception-desk')return route.fulfill({json:{asOf:'2027-12-04',through:'2027-12-11',
      next:null,manager,rows:manager?[{...correction,id:'warranty',title:'Manager-only warranty callback',kind:'warranty',status:'reported'},correction]:[correction]}});
    if(url.pathname===api+'job-intake')return route.fulfill(manager?{json:{leads:[lead],hasMore:false}}:{status:403,json:{error:'Manager only'}});
    if(url.pathname===api+'jurisdiction-deadlines')return route.fulfill(manager?{json:{rows:[]}}:{status:403,json:{error:'Manager only'}});
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.addScriptTag({content:built.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
  const exceptions=page.getByRole('region',{name:'Cross-job exception desk'});
  const intake=page.getByRole('region',{name:'Lead intake and duplicate review'});
  const deadlines=page.getByRole('heading',{name:'Jurisdiction deadline reviews',exact:true});
  const refresh=page.getByRole('button',{name:'Refresh',exact:true});
  await page.getByRole('button',{name:'Job exceptions',exact:true}).click();
  await page.getByRole('button',{name:'Lead intake',exact:true}).click();
  await expect(exceptions.getByRole('button',{name:/Open Manager-only warranty/})).toBeVisible();
  await expect(intake.getByRole('button',{name:lead.title+' · pending',exact:true})).toBeVisible();
  await expect(deadlines).toHaveCount(1);
  manager=false;
  await refresh.click();
  await expect(page.getByRole('button',{name:/lead intake/i})).toHaveCount(0);
  await expect(intake).toHaveCount(0);
  await expect(deadlines).toHaveCount(0);
  await expect(exceptions).toHaveCount(1);
  await expect(exceptions.getByRole('button',{name:/Open Assigned synthetic repair/})).toBeVisible();
  await expect(exceptions.getByRole('button',{name:/Open Manager-only warranty/})).toHaveCount(0);
  manager=true;
  await refresh.click();
  await expect(intake).toHaveCount(1);
  await expect(deadlines).toHaveCount(1);
  await expect(exceptions).toHaveCount(1);
  await expect(exceptions.getByRole('button',{name:/Open Manager-only warranty/})).toBeVisible();
  expect(writes).toBe(0);
});
