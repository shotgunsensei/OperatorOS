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

test('390px warranty review withholds success for an unrelated written turnover receipt',async({page})=>{
  const origin='https://warranty-evidence.invalid',tenant='warranty-test';
  const endpoint='/api/modules/permit-warranty/projects/job-a/warranty/claim-a/evidence-review';
  const bundle=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';
    import {ConstructionWarrantyEvidenceReview} from './src/components/industry/ConstructionWarrantyEvidenceReview';
    localStorage.setItem('activeTenantId','${tenant}');
    createRoot(document.querySelector('main')!).render(<ConstructionWarrantyEvidenceReview tenantId="${tenant}"
      projectId="job-a" claimId="claim-a" claimVersion={4} canWrite/>);
  `},bundle:true,write:false,outfile:'warranty-evidence.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
    alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
  const claim={id:'claim-a',version:4,reported:'2026-11-12'},asset={id:'asset-a',assetTag:'PUMP-A',name:'Pump',edition:2,
    startsOn:'2026-01-01',endsOn:'2026-12-31',writtenReference:'WRITTEN-A',sha256:'c'.repeat(64)};
  const install={id:'install-a',reference:'INSTALLED-A',title:'Pump signoff',entrySha256:'a'.repeat(64)};
  const comparison={projectId:'job-a',claim,asset,installation:{packetId:'packet-a',packetVersion:1,packetSha256:'d'.repeat(64),entryId:install.id,...install},
    dateFinding:'within_recorded_dates',legalCoverageDetermined:false,sha256:'b'.repeat(64)};
  const reason='Written term / exclusion: Synthetic written provision WP-7\nActual callback observation: Actual pump condition observed\nFollow-up / evidence gap: Await written exclusion clarification';
  const review={id:'review-a',projectId:'job-a',claimId:claim.id,recordedAt:'2026-11-12T11:00:00Z',sourceSha256:comparison.sha256,
    previousReviewId:null,decision:'needs_follow_up',reason,legalCoverageDetermined:false,snapshot:comparison};
  const commands:unknown[]=[];
  await page.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><main></main>'});
    if(url.pathname!==endpoint)return route.abort();
    expect(request.headers()['x-tenant-id']).toBe(tenant);
    if(request.method()==='POST'){
      commands.push(request.postDataJSON());
      return route.fulfill({status:commands.length===1?201:200,json:{replayed:commands.length>1,review:commands.length===1?
        {...review,snapshot:{...comparison,installation:{...comparison.installation,reference:'WRITTEN-FOR-DIFFERENT-INSTALL'}}}:review}});
    }
    return route.fulfill({json:{claim,assets:[asset],installEntries:url.searchParams.has('assetId')?[install]:[],
      comparison:url.searchParams.has('entryId')?comparison:null,current:commands.length?review:null,history:commands.length?[review]:[]}});
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByText('Review warranty evidence for this callback',{exact:true}).click();
  await page.getByLabel('Current equipment edition').selectOption(asset.id);
  await page.getByLabel('Referenced turnover entry').selectOption(install.id);
  const exact=page.getByRole('region',{name:'Exact claim evidence'});
  await exact.getByLabel('Internal evidence decision').selectOption('needs_follow_up');
  await exact.getByText('Document a human warranty evidence assessment',{exact:true}).click();
  const worksheet=exact.getByRole('region',{name:'Written warranty evidence assessment'});
  await worksheet.getByLabel('Actual written term or exclusion reference').fill('Synthetic written provision WP-7');
  await worksheet.getByLabel('Actual defect or condition observed').fill('Actual pump condition observed');
  await worksheet.getByLabel('Remaining evidence or human follow-up').fill('Await written exclusion clarification');
  await worksheet.getByRole('button',{name:'Build editable assessment reason'}).click();
  await expect(exact.getByLabel('Internal review reason')).toHaveValue(reason);
  await exact.getByRole('checkbox').check();
  const save=exact.getByRole('button',{name:'Save exact evidence review'});
  await save.click();
  await expect(page.getByRole('alert')).toContainText('The exact warranty review receipt could not be verified.',{timeout:3500});
  const saved=page.getByText('Internal evidence review saved. Coverage, dispatch and payments are unchanged.');
  await expect(saved).toHaveCount(0);
  await expect(exact.getByLabel('Internal review reason')).toHaveValue(reason);
  await expect(exact.getByRole('checkbox')).toBeChecked();
  expect(commands).toHaveLength(1);
  await save.click();
  await expect(saved).toBeVisible();
  expect(commands).toHaveLength(2);
  expect(commands[1]).toEqual(commands[0]);
});
