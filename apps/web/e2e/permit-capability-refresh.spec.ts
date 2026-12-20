import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Permit refresh leaves one current exceptions desk and no stale manager-only controls on a phone',async({page})=>{
  const origin='http://127.0.0.1:41958', tenant='synthetic-permit-refresh';
  const api='/api/modules/permit-warranty/';
  let manager=true,showOriginal=true,writes=0,summaryVersion=3;
  let dueDate='2027-12-05';
  const job={id:'job-1',kind:'project',tenantId:tenant,status:'active',title:'Fixture job',version:1,updatedAt:'2027-06-04T10:00:00Z',
    data:{site:'Fixture East',owner:'Fixture lead',targetDate:'2027-12-05'}};
  const alternate={...job,id:'job-2',data:{...job.data,site:'Fixture West'}};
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
    if(url.pathname===api+'industry-operations')return route.fulfill({json:{records:!showOriginal?[alternate]:manager?[job,
      {...job,id:'warranty',kind:'warranty',title:'Manager-only warranty callback',status:'reported',version:4,
        data:{projectId:job.id,due:dueDate,reported:dueDate,contact:'',note:'Synthetic callback',resolution:''}}]:[job],
      nextCursor:null,capabilities:{manager}}});
    if(url.pathname===api+'exception-desk'){
      const asOf=url.searchParams.get('asOf')!;
      dueDate=asOf;
      const through=new Date(Date.parse(asOf+'T00:00:00Z')+7*86400000).toISOString().slice(0,10);
      return route.fulfill({json:{asOf,through,next:null,manager,rows:manager?[{...correction,id:'warranty',
        title:'Manager-only warranty callback',kind:'warranty',status:'reported',due:dueDate,version:summaryVersion},correction]:[correction]}});
    }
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
  const open=exceptions.getByRole('button',{name:/Open Manager-only warranty/});
  await expect(open).toBeVisible();
  await open.click();
  await expect(page.getByRole('alert').filter({hasText:'This follow-up changed or is no longer accessible.'})).toBeVisible();
  await expect(page.getByRole('button',{name:'Warranty callbacks',exact:true})).toHaveAttribute('aria-pressed','false');
  await expect(exceptions).toHaveCount(1);
  summaryVersion=4;
  await exceptions.getByRole('button',{name:'Refresh exceptions'}).click();
  await open.click();
  await expect(page.getByRole('button',{name:'Warranty callbacks',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(page.getByRole('heading',{name:'Manager-only warranty callback',exact:true})).toBeFocused();
  await expect(exceptions).toHaveCount(0);
  showOriginal=false;
  await refresh.click();
  const picker=page.getByRole('combobox',{name:'Current project',exact:true});
  const unavailable=page.getByRole('status').filter({hasText:'The previously open project is no longer available.'});
  const overview=page.getByRole('region',{name:'Project overview',exact:true});
  await expect(unavailable).toBeVisible();
  await expect(picker).toHaveValue('');
  await expect(overview).toHaveCount(0);
  await expect(page.getByRole('heading',{name:'Manager-only warranty callback',exact:true})).toHaveCount(0);
  showOriginal=true;
  await refresh.click();
  await expect(picker).toHaveValue(job.id);
  await expect(overview).toContainText('Fixture East');
  showOriginal=false;
  await refresh.click();
  await expect(unavailable).toBeVisible();
  await picker.selectOption(alternate.id);
  await expect(overview).toContainText('Fixture West');
  await expect(unavailable).toHaveCount(0);
  expect(writes).toBe(0);
});
