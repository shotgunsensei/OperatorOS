import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('Phone punch walkthrough reuses only room, trade and worker after exact assignment',async({page})=>{
  const origin='https://permit-punch-walkthrough.invalid',tenant='synthetic-walkthrough',project='job-a',base='/api/modules/permit-warranty/projects/'+project;
  const evidence=[
    {id:'before-a',title:'North frame photo',data:{category:'photo_reference',reference:'PHOTO-101',observed:'2026-12-22'}},
    {id:'before-b',title:'South trim report',data:{category:'report_reference',reference:'REPORT-102',observed:'2026-12-22'}},
  ];
  const bundle=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';
    import {ConstructionPunchList} from './src/components/industry/ConstructionPunchList';
    localStorage.setItem('activeTenantId','${tenant}');
    createRoot(document.querySelector('main')!).render(<ConstructionPunchList tenantId="${tenant}" projectId="${project}" canManage canWrite evidence={${JSON.stringify(evidence)}}/>);
  `},bundle:true,write:false,outfile:'permit-walkthrough.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
  const writes:Array<Record<string,unknown>>=[];let records:unknown[]=[];
  await page.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><main></main>'});
    expect(request.headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===base+'/inspection-corrections/team')return route.fulfill({json:{team:[{id:'worker-a',name:'Crew A'},{id:'worker-b',name:'Crew B'}]}});
    if(url.pathname===base+'/punch-list'&&request.method()==='GET')return route.fulfill({json:{records}});
    if(url.pathname===base+'/punch-list'&&request.method()==='POST'){
      const data=request.postDataJSON();writes.push(data);
      const {title,requestId,...fields}=data;
      const original={id:'punch-a',version:1,status:'open',title,data:{...fields,projectId:project,beforeReference:'PHOTO-101',beforeObserved:'2026-12-22'},canSubmit:false,canAccept:false};
      records=[original];
      if(writes.length===1)return route.abort('connectionreset');
      expect(writes[1]).toEqual(writes[0]);
      return route.fulfill({json:{record:original,replayed:true}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByText('Add a punch item',{exact:true}).click();
  await page.getByRole('button',{name:'Electrical',exact:true}).click({timeout:2000});
  await expect(page.getByLabel('Trade',{exact:true})).toHaveValue('Electrical');
  await page.getByLabel('Issue to correct').fill('Reset outlet cover');
  await page.getByLabel('Job location or room').fill('Kitchen');
  await page.getByLabel('Named worker').selectOption('worker-a');
  const search=page.getByRole('searchbox',{name:'Find before-work reference'});
  await search.fill('101');
  const proof=page.getByRole('combobox',{name:'Before-work reference',exact:true});
  await expect(proof.getByRole('option',{name:/South trim/})).toHaveCount(0);
  await proof.selectOption('before-a');
  await search.fill('102');
  await expect(proof).toHaveValue('before-a');
  await expect(proof.getByRole('option',{name:/North frame/})).toHaveCount(1);
  await page.getByLabel('Work instructions').fill('Correct the north outlet plate.');
  await page.getByLabel('Keep room, trade and worker for the next item').check();
  await page.getByRole('button',{name:'Assign punch item'}).click();
  await expect(page.getByRole('alert')).toContainText('Assignment not yet confirmed');
  await expect(page.getByLabel('Issue to correct')).toBeDisabled();
  await page.getByRole('button',{name:'Retry exact assignment'}).click();
  await expect(page.getByRole('status')).toHaveText('Punch item assigned.');
  await expect(page.getByRole('heading',{name:'Reset outlet cover · Assigned'})).toBeVisible();
  await expect(page.getByLabel('Job location or room')).toHaveValue('Kitchen');
  await expect(page.getByLabel('Trade',{exact:true})).toHaveValue('Electrical');
  await expect(page.getByLabel('Named worker')).toHaveValue('worker-a');
  await expect(page.getByLabel('Issue to correct')).toHaveValue('');
  await expect(proof).toHaveValue('');
  await expect(page.getByLabel('Work instructions')).toHaveValue('');
  await expect(search).toHaveValue('');
  expect(writes).toHaveLength(2);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
