import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px recurring defect reopens the exact accepted punch item and retains both reviews',async({page})=>{
  const origin='https://permit-punch-fixture.invalid',base='/api/modules/permit-warranty/projects/job-a';
  const bundle=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';
    import {ConstructionPunchList} from './src/components/industry/ConstructionPunchList';
    localStorage.setItem('activeTenantId','synthetic-punch');
    createRoot(document.querySelector('main')!).render(<ConstructionPunchList tenantId="synthetic-punch" projectId="job-a" canManage canWrite evidence={[]}/>);
  `},bundle:true,write:false,outfile:'permit-punch-reopen.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
    alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
  const accepted={id:'acceptance-a',attempt:2,status:'accepted',reviewNote:'An earlier repair was reviewed.',afterReference:'OLD-AFTER',afterEvidenceId:'after-id',assigneeId:'worker',reviewedBy:'reviewer',reviewedVersion:5};
  const old={id:'punch-a',title:'Recurring trim defect',status:'accepted',version:6,reopenAcceptanceId:accepted.id,
    data:{projectId:'job-a',location:'North frame',trade:'Trim',assigneeId:'worker',instructions:'Repair trim',beforeEvidenceId:'before-id',beforeObserved:'2027-01-01',beforeReference:'ORIGINAL',afterEvidenceId:'after-id',afterObserved:'2027-01-02',afterReference:'OLD-AFTER',submittedBy:'worker',submittedAt:'2027-01-02T12:00:00Z',acceptance:accepted.reviewNote},reviewHistory:[accepted]};
  let reopened=false,writes=0;
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><main></main>'});
    expect(req.headers()['x-tenant-id']).toBe('synthetic-punch');
    if(url.pathname===base+'/inspection-corrections/team')return route.fulfill({json:{team:[]}});
    const active={...old,status:'rework',version:7,reopenAcceptanceId:null,data:{...old.data,reviewNote:'The north edge split again.',
      afterEvidenceId:null,afterReference:null,afterObserved:null,submittedBy:null,submittedAt:null,acceptance:null,lastReturnedEvidenceId:'after-id',lastReopenId:'reopened-a'},reviewHistory:[accepted,{...accepted,id:'reopened-a',reviewedVersion:6,acceptanceId:accepted.id,status:'reopened',reviewNote:'The north edge split again.'}]};
    if(url.pathname===base+'/punch-list')return route.fulfill({json:{records:[reopened?active:old]}});
    if(url.pathname===base+'/punch-list/punch-a'&&req.method()==='PATCH'){
      expect(req.postDataJSON()).toEqual({action:'reopen',expectedVersion:6,expectedAcceptanceId:'acceptance-a',reason:'The north edge split again.'});
      reopened=true;writes++;return route.fulfill({json:{record:active}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByText('Reopen recurring defect').click();
  await page.getByLabel('What recurred').fill('The north edge split again.');
  await page.getByRole('button',{name:'Reopen exact accepted punch item'}).click();
  await expect(page.getByRole('heading',{name:'Recurring trim defect · Returned for rework'})).toBeVisible();
  await expect(page.getByText('North frame · Trim')).toBeVisible();
  await expect(page.getByRole('status')).toContainText('Fresh after-work proof is required.');
  await page.getByText('Independent review history (2)').click();
  await expect(page.getByText('An earlier repair was reviewed.')).toBeVisible();
  await expect(page.getByText('Attempt 2 · Recurring defect reopened')).toBeVisible();
  await expect(page.getByText('Reopen recurring defect',{exact:true})).toHaveCount(0);
  expect(writes).toBe(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
