import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px field worker submits separate after-work references across jobs and recovers one original batch',async({page})=>{
 const tenant='synthetic-tenant',origin='https://punch-worker.invalid',base='/api/modules/permit-warranty';
 const rows=[{id:'one',projectId:'job-a',jobTitle:'East job',title:'Panel A',version:1,status:'open',location:'East room',trade:'Electrical',instructions:'Repair actual panel',beforeReference:'BEFORE-A',canSubmit:true},{id:'two',projectId:'job-b',jobTitle:'West job',title:'Panel B',version:2,status:'rework',location:'West room',trade:'Electrical',instructions:'Repair actual panel',beforeReference:'BEFORE-B',canSubmit:true}];
 const proofs=[{id:'proof-a',title:'A photo reference',reference:'AFTER-A',observed:'2026-12-28'},{id:'proof-b',title:'B photo reference',reference:'AFTER-B',observed:'2026-12-28'}];let writes=0,original:unknown;
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`import {createRoot} from 'react-dom/client';import {ConstructionPunchWorkerBatch} from './src/components/industry/ConstructionPunchWorkerBatch';localStorage.setItem('activeTenantId','${tenant}');createRoot(document.getElementById('root')!).render(<ConstructionPunchWorkerBatch tenantId="${tenant}" openJob={()=>{}}/>);`},write:false,bundle:true,outfile:'punch-worker-batch.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 await page.route('**/*',async route=>{const r=route.request(),u=new URL(r.url());if(u.origin!==origin)return route.abort();if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  expect(r.headers()['x-tenant-id']).toBe(tenant);
  if(u.pathname===base+'/punch-agenda')return route.fulfill({headers:{'cache-control':'private, no-store'},json:{rows,truncated:false}});
  for(let i=0;i<rows.length;i++){const x=rows[i];if(u.pathname===base+'/projects/'+x.projectId+'/punch-list/'+x.id+'/agenda-proof')return route.fulfill({headers:{'cache-control':'private, no-store'},json:{id:x.id,version:x.version,proofs:[proofs[i]],truncated:false}});}
  if(u.pathname===base+'/punch-agenda/worker-batch'){writes++;const c=r.postDataJSON();expect(c.items.map((x:any)=>[x.id,x.afterEvidenceId,x.expectedVersion])).toEqual([['one','proof-a',1],['two','proof-b',2]]);
   if(writes===1){original=c;return route.fulfill({status:503,headers:{'cache-control':'private, no-store'},json:{error:'Response lost'}});}
   expect(c).toEqual(original);return route.fulfill({headers:{'cache-control':'private, no-store'},json:{receipt:{id:'batch-receipt',requestId:c.requestId,items:c.items.map((x:any,i:number)=>({...x,previousVersion:x.expectedVersion,version:x.expectedVersion+1,status:'ready',location:rows[i].location,trade:rows[i].trade,beforeReference:rows[i].beforeReference,afterReference:proofs[i].reference}))},replayed:true}});
  }return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});
 await page.getByRole('button',{name:'Submit multiple of my completed punch items'}).click();await page.getByRole('button',{name:'Load my assigned open punch items'}).click();
 await page.getByLabel('East job / Panel A').check();await page.getByLabel('My distinct after-work reference for Panel A').selectOption('proof-a');await page.getByLabel('West job / Panel B').check();await page.getByLabel('My distinct after-work reference for Panel B').selectOption('proof-b');
 await page.getByLabel('I recorded and reviewed each exact after-work reference').check();await page.getByRole('button',{name:'Review selected punch submissions'}).click();await page.getByRole('button',{name:'Record or recover exact worker punch batch'}).click();await expect(page.getByRole('alert')).toContainText('recover only the original batch');
 await page.getByRole('button',{name:'Record or recover exact worker punch batch'}).click();await expect(page.getByRole('status')).toContainText('Confirmed 2 native punch items submitted for independent acceptance');expect(writes).toBe(2);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
