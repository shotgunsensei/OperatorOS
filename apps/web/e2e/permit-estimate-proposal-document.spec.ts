import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px manager reviews exact primary and separate alternate, recovers and exports saved proposal',async({page})=>{
  const origin='https://permit-proposal.invalid',tenant='synthetic-tenant',path='/api/modules/permit-warranty/projects/job/estimates/primary/proposal-documents';
  const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';import {ConstructionEstimateProposal} from './src/components/industry/ConstructionEstimateProposal';
    localStorage.setItem('activeTenantId','${tenant}');createRoot(document.getElementById('root')!).render(<ConstructionEstimateProposal tenantId="${tenant}" projectId="job" estimateId="primary" canWrite/>);
  `},write:false,bundle:true,outfile:'proposal-fixture.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
  nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
  const primary={id:'primary',version:3,serial:1,relationship:'original',title:'Fixture replacement',status:'accepted',scope:'Install 2 units <script>not markup</script>',validThrough:'2027-01-03',presentedOn:'2026-12-26',decidedOn:'2026-12-27',decisionBy:'Customer',approvalRef:'WRITTEN-01',totals:{labor:25000,material:40000,allowance:0},totalCents:65000,itemization:{title:'Unit list',version:1,lines:[{label:'Labor',unit:'hour',category:'labor',quantityMilli:2000,unitPriceCents:12500,extendedCents:25000},{label:'Fixture',unit:'each',category:'material',quantityMilli:2000,unitPriceCents:20000,extendedCents:40000}]}};
  const alternate={...primary,id:'alternate',serial:2,relationship:'alternate',title:'Alternate fixture',status:'presented',decidedOn:'',decisionBy:'',approvalRef:'',totals:{labor:10000,material:20000,allowance:0},totalCents:30000,itemization:null};
  const packet=(include:boolean)=>({format:'operatoros-permit-proposal-v1',projectId:'job',projectTitle:'Warehouse fixtures',site:'Synthetic site',primary,alternates:include?[alternate]:[],currency:'USD',statement:'No additional tax or external delivery is established.'});
  let saved:Record<string,unknown>|undefined,posts=0,reads=0;
  await page.route('**/*',async route=>{const r=route.request(),u=new URL(r.url());if(u.origin!==origin)return route.abort();if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
    expect(r.headers()['x-tenant-id']).toBe(tenant);
    if(u.pathname===path+'/preview'){const include=u.searchParams.get('alternates')==='alternate';return route.fulfill({json:{packet:packet(include),sha256:(include?'b':'a').repeat(64),options:[{id:'alternate',version:3,serial:2,title:'Alternate fixture',status:'presented'}]}});}
    expect(u.pathname).toBe(path);
    if(r.method()==='POST'){posts++;const command=r.postDataJSON();expect(command.alternateIds).toEqual(['alternate']);expect(command.expectedSha256).toBe('b'.repeat(64));saved={id:'reviewed-copy',requestId:command.requestId,recordedAt:'2026-12-28T12:00:00Z',sha256:command.expectedSha256,packet:packet(true)};return route.fulfill({status:503,json:{error:'Response lost'}});}
    reads++;return route.fulfill({json:{documents:saved?[saved]:[]}});
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});
  await page.getByRole('button',{name:'Review customer proposal'}).click();
  const preview=page.frameLocator('iframe[title="Construction proposal preview"]');
  await expect(preview.getByText('$650.00').last()).toBeVisible();
  await page.getByLabel(/V2 Alternate fixture/).check();await page.getByRole('button',{name:'Refresh exact proposal preview'}).click();
  await expect(preview.getByText('Separate alternate total (USD)')).toBeVisible();
  await expect(preview.getByText('$300.00').last()).toBeVisible();
  await page.getByLabel(/I reviewed this exact scope/).check();await page.getByRole('button',{name:'Record manager-reviewed proposal'}).click();
  await expect(page.getByText('Reviewed document saved.')).toBeVisible();expect(posts).toBe(1);
  const download=page.waitForEvent('download');await page.getByRole('button',{name:'Download proposal HTML'}).click();const file=await download;
  const body=await readFile((await file.path())!,'utf8');expect(body).toContain('MANAGER-REVIEWED COPY');expect(body).toContain('WRITTEN-01');expect(body).toContain('&lt;script&gt;not markup&lt;/script&gt;');expect(body).not.toContain('<script>not markup</script>');
  expect(file.suggestedFilename()).toBe('construction-proposal-reviewed-copy.html');
  const frame=page.frames().find(f=>f.url()==='about:srcdoc')!;await frame.evaluate(()=>{window.print=()=>{window.parent.document.body.dataset.printed='yes';};});
  await page.getByRole('button',{name:'Print / Save as PDF'}).click();await expect(page.locator('body')).toHaveAttribute('data-printed','yes');expect(reads).toBeGreaterThanOrEqual(4);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
