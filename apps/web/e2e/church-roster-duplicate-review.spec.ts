import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Phone manager compares exact duplicate labels and sees why consolidation is withheld',async({page})=>{
  const origin='http://127.0.0.1:41947',tenant='church-roster-review-fixture';
  const path='/api/modules/church-ops/industry-operations';
  let requests=0,manager=true;
  const active={tenantId:tenant,kind:'volunteer',status:'active',updatedAt:'2027-01-01T10:00:00Z'};
  const records=[
    {...active,id:'first-roster',version:2,title:'Taylor Example',data:{team:'Media',roleNotes:''}},
    {...active,id:'second-roster',version:1,title:'taylor example',data:{team:'MEDIA',roleNotes:''}},
    {...active,id:'third-roster',version:1,title:'Other person',data:{team:'Welcome',roleNotes:''}},
  ];
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import Church from './src/components/industry/ChurchOperations';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Church tenantId={${JSON.stringify(tenant)}} canWrite />);
  `},bundle:true,write:false,outfile:'church-roster-review-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    expect(route.request().method()).toBe('GET');
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(url.pathname===path)return route.fulfill({json:{records,nextCursor:null,capabilities:{manager}}});
    if(url.pathname===path+'/roster-duplicate-review'){
      expect(manager).toBe(true);
      requests++;
      expect(route.request().headers()['x-tenant-id']).toBe(tenant);
      expect(Object.fromEntries(url.searchParams)).toEqual({leftId:'first-roster',leftVersion:'2',rightId:'second-roster',rightVersion:'1'});
      return route.fulfill({json:{
        left:{id:'first-roster',version:2,name:'Taylor Example',team:'Media',status:'active',createdAt:'2027-01-01T10:00:00.000Z',
          referenceCategories:['Account link history']},
        right:{id:'second-roster',version:1,name:'taylor example',team:'MEDIA',status:'active',createdAt:'2027-01-01T10:00:00.000Z',
          referenceCategories:[]},
        labelMatch:'same-import-label',consolidation:'blocked-no-stable-source',referenceCoverage:'selected-operational-history-only',
      }});
    }
    return route.abort();
  });
  const js=bundle.outputFiles.find(output=>output.path.endsWith('.js'));
  if(!js)throw new Error('Missing Church roster comparison fixture');
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.addScriptTag({content:js.text});
  await page.getByRole('button',{name:/Volunteer roster/}).click();
  await page.getByText('Review possible duplicate roster entries',{exact:true}).click();
  await page.getByLabel('First roster entry').selectOption('first-roster');
  await expect(page.getByLabel('Second roster entry').locator('option[value="third-roster"]')).toHaveCount(0);
  await page.getByLabel('Second roster entry').selectOption('second-roster');
  await page.getByRole('button',{name:'Compare exact entries'}).click();
  const evidence=page.getByRole('region',{name:'Roster duplicate evidence'});
  await expect(evidence).toContainText('Consolidation withheld');
  await expect(evidence).toContainText('does not make the entry safe to merge');
  await expect(evidence).toContainText('Account link history');
  await expect(evidence).toContainText('stable identifier from a verified source');
  await expect(evidence).toContainText('Entry first-roster · v2');
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  manager=false;
  await page.reload();
  await page.addScriptTag({content:js.text});
  await page.getByRole('button',{name:/Volunteer roster/}).click();
  await expect(page.getByText('Teams & volunteers',{exact:true})).toBeVisible();
  await expect(page.getByText('Review possible duplicate roster entries',{exact:true})).toHaveCount(0);
  expect(requests).toBe(1);
});
