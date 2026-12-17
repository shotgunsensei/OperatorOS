import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
for(const wrongReceipt of [false,true]){
test('390px same-asset coordination checks the exact saved pair'+(wrongReceipt?' with a mismatched receipt':''),async({page})=>{
  const origin='https://same-asset-fixture.invalid',tenant='same-asset-test',endpoint='/api/modules/permit-warranty/projects/job-a/warranty/claim-a/evidence-review/same-asset';
  const bundle=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';
    import {ConstructionWarrantySameAsset} from './src/components/industry/ConstructionWarrantySameAsset';
    localStorage.setItem('activeTenantId','${tenant}');
    createRoot(document.querySelector('main')!).render(<ConstructionWarrantySameAsset tenantId="${tenant}"
      projectId="job-a" claimId="claim-a" claimVersion={4} reviewId="review-a" canWrite/>);
  `},bundle:true,write:false,outfile:'same-asset.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
    alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
  const current={id:'claim-a',version:4,reviewId:'review-a',reported:'2026-11-12'};
  const candidate={id:'claim-b',version:2,reviewId:'review-b',reported:'2026-11-13',coordination:null};
  const receipt={id:'coordination-1',decision:'review_together',recordedAt:'2026-11-15T10:00:00Z'};
  let posts=0,stale=false;
  await page.route('**/*',async(route)=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><main></main>'});
    if(url.pathname!==endpoint)return route.abort();
    expect(request.headers()['x-tenant-id']).toBe(tenant);
    if(request.method()==='POST'){
      expect(request.postDataJSON()).toMatchObject({sourceReviewId:'review-a',candidateReviewId:'review-b',candidateId:'claim-b',decision:'review_together',confirmed:true});
      posts++;
      return route.fulfill({json:{receipt:wrongReceipt?{...receipt,id:'other-coordination'}:receipt}});
    }
    return route.fulfill({json:stale?{current:null,candidates:[]}:{current,candidates:[{...candidate,coordination:posts?receipt:null}]}});
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByText('Compare same-asset callbacks',{exact:true}).click();
  const load=page.getByRole('button',{name:'Check current same-asset callbacks'});
  await load.click();
  await expect(page.getByRole('heading',{name:'Callback claim-b · v2 · Reported 2026-11-13'})).toBeVisible();
  await page.getByLabel('Internal coordination').selectOption('review_together');
  await page.getByRole('checkbox').check();
  await page.getByRole('button',{name:'Record exact callback coordination'}).click();
  const confirmed=page.getByText('Internal coordination recorded. Both callbacks and dispatch are unchanged.');
  if(wrongReceipt){
    await expect(page.getByRole('alert')).toContainText('Check current same-asset callbacks again',{timeout:2500});
    await expect(confirmed).toHaveCount(0);
    await expect(page.getByText(/other-coordination/)).toHaveCount(0);
    await expect(page.getByRole('button',{name:'Record exact callback coordination'})).toHaveCount(0);
    await load.click();
  }else await expect(confirmed).toBeVisible();
  await expect(page.getByText('Coordinate internal review · Receipt coordination-1')).toBeVisible();
  stale=true;await load.click();
  await expect(page.getByText('No other open callback with matching current asset evidence was verified.')).toBeVisible();
  await expect(page.getByText('Coordinate internal review · Receipt coordination-1')).toHaveCount(0);
  expect(posts).toBe(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
}
