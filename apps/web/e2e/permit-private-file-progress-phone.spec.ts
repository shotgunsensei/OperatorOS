import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('390px Permit worker checks only the current private file progress on request',async({page})=>{
 const origin='http://127.0.0.1:41995',tenant='synthetic-progress-tenant';
 const project='d304784f-a003-4ae7-a639-10dce984eedc',id='8af43aeb-0507-4edd-ab36-9a72ccb137cb';
 const base='/api/modules/permit-warranty/projects/'+project+'/inspection-corrections';
 const requests:string[]=[];
 let reply:object={state:'awaiting_check'}, scoped='assigned';
 let delayed:Promise<void>|undefined;
 const built=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
  import React from 'react';import {createRoot} from 'react-dom/client';
  import {ConstructionInspectionCorrections} from './src/components/industry/ConstructionInspectionCorrections';
  const original=${JSON.stringify(tenant)},project=${JSON.stringify(project)};
  localStorage.setItem('activeTenantId',original);
  function App(){
   const [allow,setAllow]=React.useState(false);
   const [tenant,setTenant]=React.useState(original);
   const [version,setVersion]=React.useState(1);
   return <><button onClick={()=>setAllow(true)}>Enable test preview</button>
    <button onClick={()=>setVersion(v=>v+1)}>Switch test assignment</button>
    <button onClick={()=>{localStorage.setItem('activeTenantId','other-organization');setTenant('other-organization');}}>Switch organization</button>
    <ConstructionInspectionCorrections key={tenant+':'+version} tenantId={tenant} projectId={project} canManage={false}
      canWrite attempts={[]} evidence={[]} privateProgress={allow?true:undefined}/>
   </>;
  }
  createRoot(document.getElementById('root')!).render(<App/>);
 `},write:false,bundle:true,outfile:'permit-progress.js',format:'iife',platform:'browser',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
 alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 await page.route('**/*',async route=>{
  const request=route.request(),url=new URL(request.url());
  if(url.origin===origin&&url.pathname==='/fixture')return route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="en"><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div></html>'});
  if(url.origin!==origin||request.method()!=='GET')return route.abort();
  requests.push(url.pathname);
  if(url.pathname===base)return route.fulfill({json:{records:[{id,status:'assigned',version:scoped==='next'?2:1,
   data:{projectId:project,assigneeId:'fixture-worker',failureId:'original',instructions:'Replace broken bracket.'},canSubmit:scoped!=='other'}]}});
  expect(url.search).toBe('');
  expect(request.headers()['x-tenant-id']).toBe(tenant);
  if(url.pathname===base+'/'+id+'/revisions/1/private-file-progress'){
   if(delayed){await delayed;return route.fulfill({json:{state:'checked'}}).catch(()=>{});}
   return route.fulfill({json:reply});
  }
  if(url.pathname===base+'/'+id+'/revisions/2/private-file-progress')return route.fulfill({status:404,json:{error:'NOT SHOWN'}});
  return route.abort();
 });
 await page.setViewportSize({width:390,height:844});
 await page.goto(origin+'/fixture');
 await page.addScriptTag({content:built.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
 await expect(page.getByText('Replace broken bracket.',{exact:false})).toBeVisible();
 const control=page.getByRole('button',{name:'Check private file progress'});
 const panel=page.getByRole('region',{name:'Private file progress'});
 expect(requests).toEqual([base]);
 await expect(control).toHaveCount(0);
 await page.getByRole('button',{name:'Enable test preview'}).click();
 await expect(control).toBeVisible({timeout:1600});
 expect(requests).toEqual([base]);
 await control.focus();await control.press('Enter');
 await expect(panel.getByRole('status')).toHaveText('Waiting for the file check.');
 reply={state:'checked'};
 await control.click();
 await expect(panel.getByRole('status')).toHaveText('File check complete. This does not verify the correction.');
 reply={state:'checked',fileName:'CANARY-NOT-SHOWN'};
 await control.click();
 await expect(panel.getByRole('status')).toHaveText('Private file progress is unavailable for this correction.');
 await expect(page.getByText('CANARY-NOT-SHOWN')).toHaveCount(0);
 let sendLate!:()=>void;
 delayed=new Promise<void>(resolve=>{sendLate=resolve;});
 try{
  await Promise.all([page.waitForRequest(request=>request.url().endsWith('/revisions/1/private-file-progress')),control.click()]);
  await expect(panel.getByRole('status')).toHaveText('Checking current file status…');
  scoped='next';
  await page.getByRole('button',{name:'Switch test assignment'}).click();
  await expect(control).toBeVisible();
  await expect(panel.getByRole('status')).toHaveCount(0);
 }finally{sendLate();}
 await expect(panel.getByRole('status')).toHaveCount(0);
 await control.click();
 await expect(panel.getByRole('status')).toHaveText('Private file progress is unavailable for this correction.');
 await expect(page.getByText('NOT SHOWN')).toHaveCount(0);
 scoped='other';
 await page.getByRole('button',{name:'Switch organization'}).click();
 await expect(panel).toHaveCount(0);
 await expect.poll(()=>requests).toEqual([base,...Array(4).fill(base+'/'+id+'/revisions/1/private-file-progress'),base,base+'/'+id+'/revisions/2/private-file-progress',base]);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
