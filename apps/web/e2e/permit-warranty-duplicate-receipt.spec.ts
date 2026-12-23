import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('390px Permit manager refuses different callback link and withdrawal receipts and keeps the same request',async({page})=>{
  const origin='http://127.0.0.1:42019',projectId='job-a',tenantId='duplicate-fixture';
  const endpoint='/api/modules/permit-warranty/projects/'+projectId+'/warranty-duplicate-review';
  const reported='2027-01-05',reference='INTAKE-7',recordedAt='2027-01-05T13:00:00Z';
  const callbacks=[{id:'original',title:'Original noisy fan',version:2,status:'open',reported,previousEvidenceId:'e-1',
    evidence:{id:'e-1',sha256:'a'.repeat(64),reference,recordedAt}},
  {id:'repeated',title:'Repeated noisy fan',version:3,status:'open',reported,previousEvidenceId:'e-2',
    evidence:{id:'e-2',sha256:'b'.repeat(64),reference,recordedAt}}];
  const note='The reviewed intake shows one callback.';
  const withdrawnNote='Visit confirmed the second concern is separate.';
  const common={projectId,canonicalId:'original',duplicateId:'repeated',canonicalSha256:'a'.repeat(64),duplicateSha256:'b'.repeat(64),recordedAt};
  const link={...common,id:'link-one',sha256:'c'.repeat(64),kind:'link',current:true,isLatest:true,reported,reference,note,previousLinkId:null};
  const withdrawal={...common,id:'withdraw-one',sha256:'d'.repeat(64),kind:'withdrawal',current:false,isLatest:true,note:withdrawnNote,previousLinkId:link.id};
  let reads=0;
  const writeIds:string[]=[];
  let history:unknown[]=[];
  const bundle=await build({stdin:{contents:`
    import {createRoot} from 'react-dom/client';
    import {ConstructionWarrantyDuplicates as Desk} from './src/components/industry/ConstructionWarrantyDuplicates';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenantId)});
    createRoot(document.querySelector('main')).render(<Desk tenantId={${JSON.stringify(tenantId)}} projectId={${JSON.stringify(projectId)}} canWrite sourceRevision="1"/>);
  `,loader:'tsx',resolveDir:web},bundle:true,write:false,outfile:'permit-warranty-duplicate-receipt.js',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},format:'iife',platform:'browser',jsx:'automatic',
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><main></main>'});
    expect(req.headers()['x-tenant-id']).toBe(tenantId);
    if(req.method()==='GET'&&url.pathname===endpoint){
      reads++;return route.fulfill({json:{callbacks,candidates:[{id:'candidate-one',reference,reported,callbacks}],links:history}});
    }
    if(req.method()!=='POST')return route.abort();
    const payload=req.postDataJSON();writeIds.push(payload.requestId);
    if(url.pathname===endpoint+'/links'){
      expect(payload).toMatchObject({canonicalId:'original',duplicateId:'repeated',previousLinkId:null,confirmed:true,note,requestId:expect.any(String)});
      history=[link];
      return route.fulfill({status:writeIds.length===1?201:200,json:{link:writeIds.length===1?{...link,duplicateId:'different-callback'}:link}});
    }
    if(url.pathname===endpoint+'/links/'+link.id+'/withdraw'){
      expect(payload).toEqual({note:withdrawnNote,requestId:expect.any(String)});
      history=[withdrawal,{...link,current:false,isLatest:false}];
      return route.fulfill({status:writeIds.length===3?201:200,json:{link:writeIds.length===3?{...withdrawal,previousLinkId:'different-link'}:withdrawal}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.addScriptTag({content:bundle.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
  await page.getByText('Review possible duplicate callbacks',{exact:true}).click();
  await page.getByLabel('Exact callback').selectOption('original');
  await page.getByRole('checkbox',{name:/I checked this reference/}).check();
  await page.getByLabel('Recorded intake reference').fill('INTAKE-8');
  await expect(page.getByRole('checkbox',{name:/I checked this reference/})).not.toBeChecked();
  await page.getByRole('button',{name:'Record exact callback reference'}).click();
  expect(writeIds).toEqual([]);
  await page.getByLabel('Original callback').selectOption('original');
  await page.getByLabel('Duplicate callback').selectOption('repeated');
  await page.getByLabel('Link reason').fill(note);
  const confirmPair=page.getByRole('checkbox',{name:/Both records refer/});
  await confirmPair.check();
  await page.getByLabel('Duplicate callback').selectOption('original');
  await expect(confirmPair).not.toBeChecked();
  await page.getByLabel('Duplicate callback').selectOption('repeated');
  await page.getByRole('button',{name:'Link reviewed duplicate'}).click();
  expect(writeIds).toEqual([]);
  await confirmPair.check();
  await page.getByRole('button',{name:'Link reviewed duplicate'}).click();
  const retry=page.getByRole('button',{name:'Retry the same callback review'});
  await expect(page.getByRole('alert')).toContainText('The exact saved callback review could not be confirmed.');
  await expect(page.getByRole('status')).toHaveCount(0);
  await expect(page.getByLabel('Link reason')).toHaveValue(note);
  await expect(page.getByLabel('Duplicate callback')).toBeDisabled();
  await expect(page.getByRole('button',{name:'Link reviewed duplicate'})).toBeDisabled();
  expect(reads).toBe(1);
  await retry.click();
  await expect(page.getByRole('status')).toContainText('Internal duplicate link recorded.');
  await page.getByText('Duplicate link history',{exact:true}).click();
  await page.getByRole('button',{name:'Withdraw this link'}).click();
  await page.getByLabel('Withdrawal reason').fill(withdrawnNote);
  await page.getByRole('button',{name:'Record withdrawal'}).click();
  await expect(page.getByRole('alert')).toContainText('The exact saved callback review could not be confirmed.');
  await expect(page.getByRole('status')).toHaveCount(0);
  await retry.click();
  await expect(page.getByRole('status')).toContainText('Link withdrawn.');
  expect(writeIds).toEqual([writeIds[0],writeIds[0],writeIds[2],writeIds[2]]);
  expect(writeIds[0]).not.toBe(writeIds[2]);
});
