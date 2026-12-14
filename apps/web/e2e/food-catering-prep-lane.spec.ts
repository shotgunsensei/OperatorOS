import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('390px manager can work one approved prep lane and find its next recorded shortage',async({page})=>{
  const origin='http://127.0.0.1:41959', tenant='synthetic-catering-prep';
  const route='/api/modules/food-truck-ops/register/catering/inquiry/quotes/quote/prep-readiness';
  const reviewedAt='2027-06-01T09:00:00.000Z';
  const matchCode='2ac4baf45c18';
  const report={matchCode,serviceAt:'2027-06-01T12:00:00.000Z',dueAt:'2027-06-01T11:00:00.000Z',headcount:20,lines:[
    {lineNo:0,item:'Hot fixture soup',lane:'hot',quantity:20,review:{state:'shortage',shortfall:3,revision:1,reviewedAt}},
    {lineNo:1,item:'Cold fixture salad',lane:'cold',quantity:20,review:{state:'ready',shortfall:null,revision:2,reviewedAt}},
    {lineNo:2,item:'Cold fixture dressing',lane:'cold',quantity:20,review:{state:'shortage',shortfall:2,revision:1,reviewedAt}},
    {lineNo:3,item:'Fixture labels',lane:'pack',quantity:20,review:null},
  ]};
  const built=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Readiness from './src/components/industry/FoodTruckCateringReadiness';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Readiness tenant={${JSON.stringify(tenant)}} inquiry="inquiry" quote="quote"/>);
  `},bundle:true,write:false,outfile:'catering-prep-lane.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  const methods:string[]=[];
  let denySheet=false,mismatched=false;
  await page.route('**/*',routeHandler=>{
    const req=routeHandler.request(),url=new URL(req.url());
    if(url.origin!==origin)return routeHandler.abort();
    if(url.pathname==='/')return routeHandler.fulfill({contentType:'text/html',body:'<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div></body></html>'});
    if(url.pathname===route+'/lane-sheet/cold'){
      methods.push(req.method());
      expect(req.headers()['x-tenant-id']).toBe(tenant);
      return denySheet?routeHandler.fulfill({status:404,json:{error:'Prep evidence unavailable'}}):
        routeHandler.fulfill({json:{lane:'cold',matchCode:mismatched?'afbe3218c1ab':matchCode,dueAt:report.dueAt,serviceAt:report.serviceAt,lines:[
          {lineNo:2,quantity:20,state:'ready',shortfall:null},{lineNo:3,quantity:20,state:'shortage',shortfall:2},
        ],contact:'DO NOT EXPORT',price:9999}});
    }
    if(url.pathname===route){
      methods.push(req.method());
      expect(req.headers()['x-tenant-id']).toBe(tenant);
      return routeHandler.fulfill({json:report});
    }
    return routeHandler.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.addScriptTag({content:built.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
  const prep=page.getByRole('region',{name:'Manager prep readiness'});
  await prep.getByRole('button',{name:'Load prep readiness'}).click();
  await expect(prep.getByRole('article')).toHaveCount(4);
  await prep.getByRole('button',{name:'Cold prep',exact:true}).click();
  await expect(prep.getByRole('button',{name:'Cold prep',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(prep.getByRole('article')).toHaveCount(2);
  await expect(prep.getByText('2 prep lines: 1 ready, 1 shortage, 0 need review.')).toBeVisible();
  await expect(prep.getByRole('heading',{name:'Hot fixture soup'})).toHaveCount(0);
  expect(methods).toEqual(['GET']);
  await prep.getByRole('button',{name:'Review next shortage',exact:true}).click();
  await expect(prep.getByRole('heading',{name:'Cold fixture dressing'})).toBeFocused();
  await expect(prep.getByRole('status')).toContainText('First recorded shortage in Cold prep');
  await prep.getByRole('button',{name:'Packing',exact:true}).click();
  await expect(prep.getByRole('article')).toHaveCount(1);
  await prep.getByRole('button',{name:'Review next shortage',exact:true}).click();
  await expect(prep.getByRole('status')).toContainText('No recorded shortages in Packing');
  await expect(prep.getByText('1 prep line: 0 ready, 0 shortages, 1 needs review.')).toBeVisible();
  expect(methods).toEqual(['GET','GET','GET']);
  await prep.getByRole('button',{name:'Cold prep',exact:true}).click();
  await expect(prep.getByText('Approved prep match code: '+matchCode)).toBeVisible();
  const saved=page.waitForEvent('download');
  await prep.getByRole('button',{name:'Download selected lane tally'}).click();
  const download=await saved;
  expect(download.suggestedFilename()).toBe('catering-prep-cold.txt');
  let content='';
  for await (const chunk of await download.createReadStream())content+=chunk;
  expect(content).toContain('Approved line #3 | Planned 20 | Shortage: 2 missing');
  expect(content).toContain('Prep due 2027-06-01 11:00 UTC');
  expect(content).toContain('Approved prep match code: '+matchCode);
  expect(content).not.toMatch(/DO NOT EXPORT|9999|fixture salad|Hot prep/);
  mismatched=true;
  let duplicateDownload=false;
  page.on('download',()=>{duplicateDownload=true;});
  await prep.getByRole('button',{name:'Download selected lane tally'}).click();
  await expect(prep.getByRole('alert')).toContainText('The tally does not match the loaded approved prep brief.');
  denySheet=true;
  await prep.getByRole('button',{name:'Download selected lane tally'}).click();
  await expect(prep.getByRole('alert')).toContainText('Prep evidence unavailable');
  expect(duplicateDownload).toBe(false);
  await expect.poll(()=>prep.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
});
