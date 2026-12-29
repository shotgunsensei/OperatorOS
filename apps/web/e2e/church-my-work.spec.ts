import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('Phone Church landing exposes only current scoped work and canonical links, then clears stale organization data',async({page})=>{
 const origin='http://127.0.0.1:41889',tenant='11111111-1111-1111-1111-111111111111',path='/api/modules/church-ops/industry-operations/my-work';
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import React from 'react';import {createRoot} from 'react-dom/client';import ChurchMyWork from './src/components/industry/ChurchMyWork';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')).render(<ChurchMyWork/>);"},
  bundle:true,write:false,outfile:'church-my-work-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 let reads=0;let mode:'scoped'|'staff'|'wrong-tenant'='scoped';
 await page.setViewportSize({width:390,height:844});await page.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
  if(url.pathname===path){
   expect(req.method()).toBe('GET');expect(req.headers()['x-tenant-id']).toBe(tenant);reads++;
   const lanes=mode==='staff'?[{key:'readiness',total:2,attention:1}]:[{key:'volunteer',total:2,attention:1},{key:'groups',total:1,attention:3},{key:'newcomer-followups',total:1,attention:0}];
   return route.fulfill({json:{tenantId:mode==='wrong-tenant'?'other':tenant,lanes,workspaceAccess:mode==='staff'?'user':'none',checkedAt:'2027-01-01T12:00:00Z'},headers:{'Cache-Control':'private, no-store'}});
  }
  return route.abort();
 });
 await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await expect(page.getByRole('heading',{name:'My Church work'})).toBeVisible();expect(reads).toBe(0);
 const load=page.getByRole('button',{name:'Load my current Church work'});
 await load.click();
 await expect(page.getByRole('article',{name:'Volunteer assignments'})).toContainText('2 planned duties. 1 awaiting my response.');
 await expect(page.getByRole('region',{name:'Current work priorities'})).toContainText('2 work areas with recorded next steps');
 await expect(page.getByRole('link',{name:'Open my assignments'})).toHaveAttribute('href','/church-volunteer');
 await expect(page.getByRole('link',{name:'Open my assigned groups'})).toHaveAttribute('href','/church-small-groups');
 await expect(page.getByRole('article',{name:'My small groups'})).toContainText('1 active groups I lead. 3 planned meetings.');
 await expect(page.getByRole('link',{name:'Open my newcomer follow-ups'})).toHaveAttribute('href','/church-newcomer-followups');
 await expect(page.getByRole('link',{name:'Open Church Ops',exact:true})).toHaveCount(0);
 await expect(page.getByRole('link',{name:'Open my service follow-ups'})).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
 // Current access changes clear counts immediately; explicit fresh load required.
 await page.evaluate(()=>window.dispatchEvent(new StorageEvent('storage',{key:'activeTenantId'})));
 await expect(page.getByRole('region',{name:'Assigned workspaces'})).toHaveCount(0);
 await expect(page.getByRole('region',{name:'Current work priorities'})).toHaveCount(0);
 mode='staff';await load.click();
 await expect(page.getByRole('article',{name:'Service readiness'})).toContainText('2 current readiness duties. 1 available for me to work.');
 await expect(page.getByRole('link',{name:'Open Church Ops',exact:true})).toHaveAttribute('href','/app/apps/church-ops');
 await expect(page.getByRole('link',{name:'Open my assignments'})).toHaveCount(0);
 mode='wrong-tenant';await load.click();
 await expect(page.getByRole('alert')).toContainText('Could not verify your exact current organization work.');
 await expect(page.getByRole('link',{name:'Open Church Ops',exact:true})).toHaveCount(0);
 expect(reads).toBe(3);
});
