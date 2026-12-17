import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px manager releases only unused internal exposure and still sees incurred costs',async({page})=>{
  const origin='https://permit-release.invalid',base='/api/modules/permit-warranty/projects/job-a/estimates/estimate-a/cost-controls';
  const bundle=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';
    import {ConstructionCostControls} from './src/components/industry/ConstructionCostControls';
    localStorage.setItem('activeTenantId','synthetic-finance');
    createRoot(document.querySelector('main')!).render(<ConstructionCostControls tenantId="synthetic-finance"
      projectId="job-a" estimateId="estimate-a" canWrite/>);
  `},bundle:true,write:false,outfile:'permit-release.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
    alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
  let done=false,posts=0;
  const original={id:'commitment-1',version:3,title:'Electrical',data:{amountCents:10000,description:'Internal planned line',sourceReference:'COST-01'},
    actualCents:2000,releaseSourceSha256:'a'.repeat(64),release:null};
  await page.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><main></main>'});
    if(url.pathname!==base)return route.abort();
    expect(request.headers()['x-tenant-id']).toBe('synthetic-finance');
    if(request.method()==='POST'){
      expect(request.postDataJSON()).toMatchObject({action:'release_commitment',commitmentId:'commitment-1',
        expectedCommitmentVersion:3,sourceSha256:'a'.repeat(64),sourceReference:'SYN-RELEASE',occurredOn:'2026-12-14',
        reason:'Original vendor scope reduced.'});
      done=true;posts++;return route.fulfill({json:{record:{id:'release-1'}}});
    }
    return route.fulfill({json:{estimateTitle:'Synthetic estimate',estimateVersion:1,baselineCents:50000,changeCents:0,
      budgetCents:50000,committedCents:done?0:10000,actualCents:2000,exposureCents:done?2000:10000,budgetLeftCents:done?48000:40000,
      approvals:[],unapprovedPlans:[],commitments:[done?{...original,releaseSourceSha256:null,release:{id:'release-1',
        data:{releasedCents:8000,actualCentsAtReview:2000,sourceReference:'SYN-RELEASE'}}}:original],
      actual:[{id:'actual-1',data:{commitmentId:'commitment-1',occurredOn:'2026-12-14',sourceReference:'LATE-01',amountCents:2000}}]}});
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByText('Release unused internal commitment').click();
  await page.getByLabel('Documented release reference').fill('SYN-RELEASE');
  await page.getByLabel('Internal release date').fill('2026-12-14');
  await page.getByLabel('Reason for releasing unused exposure').fill('Original vendor scope reduced.');
  await page.getByRole('checkbox',{name:/I checked the source/}).check();
  await page.getByRole('button',{name:'Record internal commitment release'}).click();
  await expect(page.getByText(/Internal release: \$80.00 released after \$20.00/)).toBeVisible();
  await expect(page.getByText('Originally committed $100.00 · Incurred $20.00')).toBeVisible();
  await expect(page.getByText(/LATE-01/)).toBeVisible();
  await expect(page.getByRole('button',{name:'Record internal commitment release'})).toHaveCount(0);
  expect(posts).toBe(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
