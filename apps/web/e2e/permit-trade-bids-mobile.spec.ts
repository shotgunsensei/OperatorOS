import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
async function buildBidFixture(tenant:string,canWrite=true){
  return await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';
    import {ConstructionTradeBidReviews} from './src/components/industry/ConstructionTradeBidReviews';
    localStorage.setItem('activeTenantId','${tenant}');
    createRoot(document.getElementById('root')!).render(<ConstructionTradeBidReviews tenantId="${tenant}" projectId="job" estimateId="estimate" canWrite={${canWrite}}/>);
  `},bundle:true,write:false,outfile:'bid-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
}
for(const response of ['lost','wrong-estimate','wrong-spread'] as const)test('390px manager verifies the exact private trade quote receipt after a '+response+' response',async({page})=>{
  const origin='https://desk.invalid',tenant='permit-bid-fixture';
  const bundle=await buildBidFixture(tenant);
  let saved:Record<string,unknown>, firstPayload:unknown;
  let posts=0,failReload=false;
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
    if(!url.pathname.endsWith('/job/estimates/estimate/cost-controls/bid-reviews'))return route.abort();
    expect(route.request().headers()['x-tenant-id']).toBe(tenant);
    if(route.request().method()==='POST'){
      const data=route.request().postDataJSON();
      expect(data).toMatchObject({trade:'Electrical',estimateVersion:7,confirmedReceived:true,bids:[
        {reference:'QUOTE-A',amountCents:30025,scope:'Install equipment',exclusions:'Cleanup'},
        {reference:'QUOTE-B',amountCents:29000,scope:'Install equipment',exclusions:'Disposal'},
      ]});
      posts++;
      if(posts===2){expect(data).toEqual(firstPayload);failReload=true;return route.fulfill({json:{review:saved}});}
      firstPayload=data;
      saved={...data,id:'sealed-review',projectId:'job',estimateId:'estimate',recordedAt:'2026-12-14T00:00:00Z',
        bids:data.bids.map((bid:{amountCents:number})=>({...bid,spreadCents:bid.amountCents-29000}))};
      if(response==='lost')return route.abort('failed');
      const incorrect=response==='wrong-estimate'?{...saved,estimateId:'unrelated-estimate'}:
        {...saved,bids:data.bids.map((bid:{amountCents:number})=>({...bid,spreadCents:0}))};
      return route.fulfill({json:{review:incorrect}});
    }
    if(failReload){failReload=false;return route.abort('failed');}
    return route.fulfill({json:{estimateVersion:7,reviews:saved?[saved]:[],hasEarlier:false}});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByText('Compare received trade bids',{exact:true}).click();
  await page.getByRole('button',{name:'Load bid comparison history'}).click();
  await page.getByLabel('Trade',{exact:true}).fill('Electrical');
  for(const [i,amount,exclusions] of [[1,'300.25','Cleanup'],[2,'290.00','Disposal']] as const){
    const group=page.getByRole('group',{name:'Received quote '+i});
    await group.getByLabel('Quote reference').fill(i===1?'QUOTE-A':'QUOTE-B');
    await group.getByLabel('Quoted USD total').fill(amount);
    await group.getByLabel('Included scope').fill('Install equipment');
    await group.getByLabel('Exclusions').fill(exclusions);
  }
  await page.getByLabel('Scope and exclusions review').fill('Compared the quoted exclusions.');
  await page.getByRole('checkbox').check();
  await page.getByRole('button',{name:'Seal internal bid comparison'}).click();
  await expect(page.getByRole('alert')).toContainText('The comparison may already be saved',{timeout:3500});
  await expect(page.getByText('Internal comparison recorded: sealed-review')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Seal internal bid comparison'})).toHaveCount(0);
  await page.evaluate(()=>localStorage.setItem('activeTenantId','other-org'));
  await page.getByRole('button',{name:'Retry the same comparison'}).click();
  await expect(page.getByRole('alert')).toContainText('The organization changed');
  expect(posts).toBe(1);
  await page.evaluate(key=>localStorage.setItem('activeTenantId',key),tenant);
  await page.getByRole('button',{name:'Retry the same comparison'}).click();
  await expect.poll(()=>posts).toBe(2);
  await expect(page.getByRole('alert')).toContainText('The comparison was saved. Reload history');
  await expect(page.getByRole('button',{name:'Retry the same comparison'})).toHaveCount(0);
  await page.getByRole('button',{name:'Load bid comparison history'}).click();
  await page.getByText('Electrical · 2026-12-14 UTC · 2 quotes').click();
  await expect(page.getByText(/\$10\.25 above lowest recorded price/)).toBeVisible();
  await expect(page.getByText('Exclusions: Disposal')).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

for(const canWrite of [true,false])test('390px exact bid history finds shared quote references without mixing estimates, writable='+canWrite,async({page})=>{
  const tenant='permit-bid-fixture',origin='https://desk.invalid';
  const bundle=await buildBidFixture(tenant,canWrite);
  const comparison=(id:string,reference:string,estimateId='estimate',estimateVersion=7)=>({
    id,projectId:'job',estimateId,estimateVersion,trade:'Electrical',recordedAt:'2026-12-14T00:00:00Z',
    note:'Note for '+id,bids:[
      {reference,amountCents:30000,scope:'Panel service',exclusions:'Cleanup',spreadCents:1000},
      {reference:id+'-ALT',amountCents:29000,scope:'Panel service',exclusions:'Disposal',spreadCents:0},
    ],
  });
  let reads=0,crossed=false;
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
    expect(url.pathname).toBe('/api/modules/permit-warranty/projects/job/estimates/estimate/cost-controls/bid-reviews');
    expect(route.request().method()).toBe('GET');
    expect(route.request().headers()['x-tenant-id']).toBe(tenant);
    reads++;
    const reviews=[comparison('april-review','QT-120'),comparison('may-review','QT-120','estimate',6),comparison('decoy-review','QT-1200')];
    if(crossed)reviews.push(comparison('foreign-review','QT-120','another-estimate'));
    return route.fulfill({json:{estimateVersion:7,reviews,hasEarlier:true}});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByText('Compare received trade bids',{exact:true}).click();
  await page.getByRole('button',{name:'Load bid comparison history'}).click();
  if(canWrite)await page.getByLabel('Trade',{exact:true}).fill('Plumbing draft');
  const search=page.getByRole('searchbox',{name:'Find a quote or comparison reference'});
  await search.fill(' qt-120 ');
  await expect(page.getByText('2 exact matches in loaded history')).toBeVisible();
  await expect(page.getByText('decoy-review',{exact:false})).toHaveCount(0);
  await page.getByText(/april-review.*estimate v7/i).click();
  await expect(page.getByText('Note for april-review')).toBeVisible();
  await expect(page.getByText('Note for may-review')).not.toBeVisible();
  await search.fill('MAY-REVIEW');
  await expect(page.getByText('1 exact match in loaded history')).toBeVisible();
  await expect(page.getByText(/may-review.*estimate v6/i)).toBeVisible();
  await search.fill('QT-12');
  await expect(page.getByText('No exact reference in the loaded comparisons. Older comparisons are not searched.')).toBeVisible();
  expect(reads).toBe(1);
  if(canWrite)await expect(page.getByLabel('Trade',{exact:true})).toHaveValue('Plumbing draft');
  else await expect(page.getByRole('button',{name:'Seal internal bid comparison'})).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  crossed=true;
  await page.getByRole('button',{name:'Load bid comparison history'}).click();
  await expect(page.getByRole('alert')).toContainText('History could not be verified for this job and estimate');
  await expect(page.getByRole('searchbox')).toHaveCount(0);
  await expect(page.getByText(/foreign-review/)).toHaveCount(0);
});
