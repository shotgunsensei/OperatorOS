import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));

async function mountRevisionFixture(page:import('@playwright/test').Page){
  const origin='https://estimate.invalid',tenant='synthetic-permit-workspace';
  const build=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';
    import {ConstructionEstimateRevisions} from './src/components/industry/ConstructionEstimateRevisions';
    localStorage.setItem('activeTenantId','${tenant}');
    createRoot(document.getElementById('root')!).render(<ConstructionEstimateRevisions tenantId="${tenant}" projectId="exact-job" estimateId="original" canWrite open={()=>{}}/>);
  `},bundle:true,write:false,outfile:'estimate-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
  const original={id:'original',title:'Original job estimate',status:'accepted',version:5,serial:1,relationship:'original',
    parentEstimateId:null,canCreateSuccessor:true,data:{projectId:'exact-job',scope:'Install and test',
      laborCents:'120000',materialCents:'89950',allowanceCents:'10000',validThrough:'2027-01-14',approvalRef:'JOB-OWNER-VERIFIED'}};
  const candidate={id:'alternative',title:'Existing fixture alternate',status:'draft',version:3,serial:2,relationship:'alternate',
    parentEstimateId:'original',canCreateSuccessor:false,data:{projectId:'exact-job',scope:'Reuse the tested fixture',
      laborCents:'110000',materialCents:'60000',allowanceCents:'35000',validThrough:'2027-01-21',approvalRef:''}};
  let changed=false,reads=0;
  const writes:Record<string,unknown>[]=[];
  let saved:typeof candidate|undefined;
  await page.route('**/*',async route=>{
    const r=route.request(),url=new URL(r.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
    expect(url.pathname).toBe('/api/modules/permit-warranty/projects/exact-job/estimates/original/revisions');
    expect(r.headers()['x-tenant-id']).toBe(tenant);
    if(r.method()==='POST'){
      const command=r.postDataJSON();
      writes.push(command);
      const onFile={...candidate,id:'08ef99b1-86bb-4bab-b0f3-2ca6b722818a',serial:3,version:1,relationship:command.relationship,title:command.title,
        data:{...candidate.data,scope:command.scope,laborCents:command.laborCents,materialCents:command.materialCents,
          allowanceCents:command.allowanceCents,validThrough:command.validThrough}};
      saved=onFile;
      return writes.length===1
        ? route.fulfill({status:201,json:{estimate:{...onFile,parentEstimateId:'different-source'},replayed:false}})
        : route.fulfill({status:200,json:{estimate:onFile,replayed:true}});
    }
    expect(r.method()).toBe('GET');
    reads++;
    const alternate=changed?{...candidate,version:4,data:{...candidate.data,materialCents:'62500'}}:candidate;
    return route.fulfill({json:{selected:original,versions:[original,alternate,...(saved?[saved]:[])]}});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.addScriptTag({content:build.outputFiles[0].text});
  const history=page.getByRole('region',{name:'Estimate revision history'});
  await expect(history.getByText('Version 2 · Existing fixture alternate')).toBeVisible();
  return {history,writes,reads:()=>reads,markChanged:()=>{changed=true;}};
}

test('390px Permit compares an exact estimate revision without confusing a draft with approval',async({page})=>{
  const {history,writes,reads,markChanged}=await mountRevisionFixture(page);
  const open=history.getByRole('button',{name:'Review price and scope differences for v2',exact:true});
  await open.click({timeout:3500});
  const comparison=history.getByRole('region',{name:'Estimate price and scope comparison'});
  await expect(comparison.getByText('Original job estimate · Accepted', {exact:true})).toBeVisible();
  await expect(comparison.getByText('Existing fixture alternate · Draft', {exact:true})).toBeVisible();
  await expect(comparison.getByText('Reuse the tested fixture',{exact:true})).toBeVisible();
  await expect(comparison.getByText('-$149.50', {exact:true})).toBeVisible();
  await expect(comparison.getByText('+$250.00', {exact:true})).toBeVisible();
  await expect(comparison.getByRole('heading')).toBeFocused({timeout:2500});
  await page.keyboard.press('Tab');
  await expect(comparison.getByRole('button',{name:'Close comparison'})).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(comparison).toHaveCount(0);
  await expect(open).toBeFocused();
  expect(writes).toEqual([]);
  await page.keyboard.press('Enter');
  await expect(comparison.getByRole('heading')).toBeFocused();
  markChanged();
  await open.click();
  await expect(history.getByRole('alert')).toContainText('The estimate versions changed or could not be verified.');
  await expect(comparison).toHaveCount(0);
  await history.getByRole('button',{name:'Reload estimate versions'}).click();
  await expect(comparison).toHaveCount(0);
  await expect.poll(reads).toBeGreaterThanOrEqual(4);
  await history.getByRole('button',{name:'Review price and scope differences for v2',exact:true}).click();
  await expect(comparison.getByText('-$124.50',{exact:true})).toBeVisible();
  expect(writes).toEqual([]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('390px Permit does not claim a wrong-source draft was saved, and rechecks only its original submission',async({page})=>{
  const {history,writes}=await mountRevisionFixture(page);
  await history.getByText('Create a linked draft',{exact:true}).click();
  const title=history.getByLabel('New estimate title');
  await title.fill('Exact signed-estimate successor');
  await history.getByRole('checkbox').check();
  await history.getByRole('button',{name:'Save linked estimate draft'}).click();
  await expect(history.getByRole('alert')).toContainText('The saved draft could not be verified.',{timeout:3000});
  await expect(history.getByRole('status')).toHaveCount(0);
  await expect(history.getByRole('button',{name:'Open version 3 draft'})).toHaveCount(0);
  expect(writes).toHaveLength(1);
  await expect(title).toBeDisabled();
  await history.getByRole('button',{name:'Check original draft submission'}).click();
  await expect(history.getByRole('status')).toContainText('Version 3 saved as a separate draft.');
  await expect(history.getByRole('button',{name:'Open version 3 draft'})).toBeVisible();
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
});
