import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

for(const result of ['exact','conflict'] as const)test('390px closed drawer never claims success for a wrong void receipt; original command '+result,async({page})=>{
  const origin='http://127.0.0.1:41964',tenant='synthetic-food-void';
  const prefix='/api/modules/food-truck-ops/register/stations/station/history/drawer/void-review';
  const basis='b'.repeat(64),reviewedAt='2026-12-14T13:01:00.000Z';
  const row={id:'original-void',reason:'Customer cancelled',voidedAt:'2026-12-14T12:20:00.000Z',basis,
    status:'awaiting_review',canReview:true,review:null};
  const receipt={basis,outcome:'confirmed_unpaid',sourceRef:'VOID-123',reviewedAt};
  const calls:{url:string;body:unknown}[]=[];
  const built=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';
    import Reviews from './src/components/industry/FoodTruckVoidReviews';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Reviews tenant=${JSON.stringify(tenant)} station="station" drawer="drawer"/>);
  `},bundle:true,write:false,outfile:'food-void-recovery.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',handler=>{
    const req=handler.request(),url=new URL(req.url());
    if(url.origin!==origin)return handler.abort();
    if(url.pathname==='/')return handler.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    if(req.method()==='PUT'){
      calls.push({url:url.pathname,body:req.postDataJSON()});
      expect(url.pathname).toMatch(new RegExp('^'+prefix+'/'+row.id+'/[0-9a-f-]{36}$'));
      expect(req.postDataJSON()).toEqual({basis,outcome:'confirmed_unpaid',sourceRef:'VOID-123',internalOnly:true});
      if(calls.length===1)return handler.fulfill({status:201,json:{...receipt,basis:'c'.repeat(64),sourceRef:'OTHER-VOID'}});
      if(result==='conflict')return handler.fulfill({status:409,json:{code:'VOID_REVIEW_CONFLICT',error:'An immutable review already exists.'}});
      return handler.fulfill({status:200,json:receipt});
    }
    expect(url.pathname).toBe(prefix);
    const original=calls.length<2?row:{...row,status:'reviewed',canReview:false,review:receipt};
    return handler.fulfill({json:{entries:[original,{...row,id:'different-void',canReview:false}],nextCursor:null}});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.addScriptTag({content:built.outputFiles[0].text});
  await page.getByText('Unpaid void review',{exact:true}).click();
  const review=page.getByRole('region',{name:'Unpaid void review'});
  await review.getByRole('button',{name:'Load unpaid voids'}).click();
  await review.getByLabel('Internal review reference').fill('VOID-123');
  await review.getByRole('checkbox').check();
  await review.getByRole('button',{name:'Seal void review'}).click();
  await expect(review.getByRole('alert')).toContainText('No matching receipt was returned',{timeout:2500});
  await expect(review.getByText(/Sealed audit:/)).toHaveCount(0);
  await expect(review.getByRole('button',{name:'Seal void review'})).toBeDisabled();
  expect(calls).toHaveLength(1);
  await review.getByRole('button',{name:'Retry original void review'}).click();
  await expect.poll(()=>calls.length).toBe(2);
  expect(calls[1]).toEqual(calls[0]);
  if(result==='conflict'){
    await expect(review.getByRole('alert')).toContainText('An immutable review already exists');
    await expect(review.getByRole('button',{name:'Seal void review'})).toHaveCount(0);
    await expect(review.getByText(/Sealed audit:/)).toHaveCount(0);
    await review.getByRole('button',{name:'Load unpaid voids'}).click();
  }
  await expect(review.getByText('Sealed audit: Confirmed unpaid · VOID-123')).toBeVisible();
  await expect(review.getByText(/OTHER-VOID/)).toHaveCount(0);
  await expect(review.getByRole('button',{name:'Retry original void review'})).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
