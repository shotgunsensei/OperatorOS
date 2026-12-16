import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('390px manager opens the exact native passing visit only from a refreshed verified correction',async({page})=>{
  const origin='http://127.0.0.1:41965',tenant='synthetic-permit-passing-visit',api='/api/modules/permit-warranty/';
  const asRow=(id:string,kind:string,title:string,status:string,data:Record<string,unknown>)=>({
    id,tenantId:tenant,kind,title,status,version:1,data,updatedAt:'2027-01-01T00:00:00.000Z',
  });
  const job='project',permit='permit',inspection='inspection',otherPermit='other-permit',otherInspection='other-inspection';
  const rows=[
    asRow(job,'project','Fixture job','active',{site:'Fixture site',owner:'Fixture lead',targetDate:'2090-10-23'}),
    asRow(permit,'permit','Fixture permit','issued',{projectId:job,authority:'Fixture authority',number:'P-100'}),
    asRow(otherPermit,'permit','Second permit','issued',{projectId:job,authority:'Fixture authority',number:'P-200'}),
    asRow(inspection,'inspection','Fixture equipment inspection','passed',{permitId:permit,date:'2090-10-22'}),
    asRow(otherInspection,'inspection','Other permit inspection','passed',{permitId:otherPermit,date:'2090-10-23'}),
    asRow('failure','inspection_attempt','Failed fixture visit','recorded',{inspectionId:inspection,occurred:'2090-10-20',
      outcome:'corrections_required',correctionDue:'2090-10-23',inspector:'Fixture inspector',findings:'Synthetic bracket needed repair.'}),
    asRow('proof','inspection_evidence','Fixture repair reference','recorded',{inspectionId:inspection,observed:'2090-10-21',
      category:'correction',reference:'PROOF-100',observation:'Synthetic bracket repair'}),
    asRow('pass','inspection_attempt','Recorded fixture passing visit','recorded',{inspectionId:inspection,occurred:'2090-10-22',
      outcome:'passed',reference:'AUTH-EXACT-100',inspector:'Fixture inspector',findings:'Synthetic bracket checked.'}),
    asRow('other-pass','inspection_attempt','Unrelated passing visit','recorded',{inspectionId:otherInspection,occurred:'2090-10-23',
      outcome:'passed',reference:'AUTH-OTHER-200',inspector:'Fixture inspector',findings:'Other fixture.'}),
  ];
  const correction=asRow('correction','inspection_correction','Verified fixture correction','verified',{
    projectId:job,failureId:'failure',assigneeId:'worker',evidenceId:'proof',reinspectionId:'pass',due:'2090-10-23',verifiedAt:'2090-10-22',
  });
  let correctionReads=0, writes=0, freshManager=true;
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Permit from './src/components/industry/ConstructionOperations';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Permit tenantId={${JSON.stringify(tenant)}} canWrite/>);
  `},bundle:true,write:false,outfile:'permit-passing-visit.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',handler=>{
    const req=handler.request(),url=new URL(req.url());
    if(url.origin!==origin)return handler.abort();
    if(url.pathname==='/')return handler.fulfill({contentType:'text/html',body:'<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div></body></html>'});
    if(req.method()!=='GET'){writes++;return handler.abort();}
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===api+'industry-operations')return handler.fulfill({json:{records:rows,nextCursor:null,capabilities:{manager:true}}});
    if(url.pathname===api+'projects/'+job+'/inspection-corrections'){
      correctionReads++;return handler.fulfill({json:{records:[{...correction,canSubmit:false}],capabilities:{manager:freshManager}}});
    }
    if(url.pathname===api+'projects/'+job+'/inspection-corrections/team')return handler.fulfill({json:{team:[]}});
    return handler.fulfill({status:404,json:{error:'Fixture does not have this secondary record'}});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.addScriptTag({content:bundle.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
  const corrections=page.getByRole('region',{name:'Assigned inspection corrections'});
  const open=corrections.getByRole('button',{name:'Open recorded passing visit',exact:true});
  await expect(open).toBeVisible();
  correction.version=2;
  await open.click();
  await expect(corrections.getByRole('alert')).toContainText('The exact verified correction or visit changed.');
  await expect(page.getByText('Authority reference: AUTH-EXACT-100',{exact:true})).not.toBeVisible();
  freshManager=false; // The browser still has its previous page capability.
  await open.click();
  await expect(corrections.getByRole('alert')).toContainText('Manager access could not be confirmed');
  await expect(page.getByText('Authority reference: AUTH-EXACT-100',{exact:true})).not.toBeVisible();
  freshManager=true;
  await open.click();
  const visit=page.getByRole('listitem').filter({hasText:'Authority reference: AUTH-EXACT-100'});
  await expect(visit).toBeFocused();
  await expect(visit).toContainText('Recorded fixture passing visit · Passed');
  await expect(page.getByRole('heading',{name:'Other permit inspection',exact:true})).toHaveCount(0);
  expect(correctionReads).toBe(4);
  expect(writes).toBe(0);
});
