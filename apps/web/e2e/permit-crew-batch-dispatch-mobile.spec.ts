import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px manager reviews actual adjacent cross-job crew visits and recovers a lost batch receipt',async({page})=>{
 const tenant='synthetic-tenant',origin='https://crew-batch.invalid',base='/api/modules/permit-warranty/crew-batch-dispatch';
 const milestones=[{projectId:'job-a',projectTitle:'East job',milestoneId:'m1',milestoneTitle:'Panel A',version:1,plannedStart:'2027-02-01',plannedDue:'2027-02-01'},{projectId:'job-b',projectTitle:'West job',milestoneId:'m2',milestoneTitle:'Panel B',version:2,plannedStart:'2027-02-01',plannedDue:'2027-02-01'}],team=[{id:'worker',name:'Synthetic worker'}];
 let writes=0,original:unknown;const digest='a'.repeat(64);
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`import {createRoot} from 'react-dom/client';import {ConstructionCrewBatchDispatch} from './src/components/industry/ConstructionCrewBatchDispatch';localStorage.setItem('activeTenantId','${tenant}');createRoot(document.getElementById('root')!).render(<ConstructionCrewBatchDispatch tenantId="${tenant}"/>);`},write:false,bundle:true,outfile:'crew-batch.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 await page.route('**/*',async route=>{const r=route.request(),u=new URL(r.url());if(u.origin!==origin)return route.abort();if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  expect(r.headers()['x-tenant-id']).toBe(tenant);
  if(u.pathname===base)return route.fulfill({headers:{'cache-control':'private, no-store'},json:{milestones,team,truncated:false}});
  if(u.pathname===base+'/review'){const c=r.postDataJSON();expect(c.items.map((x:any)=>[x.projectId,x.appointment.assigneeId,x.appointment.startsAt,x.appointment.endsAt])).toEqual([['job-a','worker','2027-02-01T09:00:00.000Z','2027-02-01T10:00:00.000Z'],['job-b','worker','2027-02-01T10:00:00.000Z','2027-02-01T11:00:00.000Z']]);return route.fulfill({headers:{'cache-control':'private, no-store'},json:{reviewSha256:digest,items:c.items.map((x:any)=>({projectId:x.projectId,appointment:x.appointment,milestone:{id:x.appointment.milestoneId,version:x.expectedMilestoneVersion}}))}});}
  if(u.pathname===base+'/apply'){writes++;const c=r.postDataJSON();expect(c.reviewSha256).toBe(digest);if(writes===1){original=c;return route.fulfill({status:503,headers:{'cache-control':'private, no-store'},json:{error:'Response lost'}});}
   expect(c).toEqual(original);return route.fulfill({headers:{'cache-control':'private, no-store'},json:{receipt:{id:'batch-receipt',batchId:c.body.batchId,reviewSha256:digest,appointments:c.body.items.map((x:any)=>({projectId:x.projectId,id:'saved-'+x.appointment.milestoneId,...x.appointment,version:1}))},replayed:true}});}
  return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});
 await page.getByRole('button',{name:'Assign multiple native crew visits'}).click();await page.getByRole('button',{name:'Load unassigned native milestones'}).click();
 for(const [job,name,start,end] of [['East job','Panel A','09:00','10:00'],['West job','Panel B','10:00','11:00']]){
  await page.getByLabel(job+' / '+name).check();await page.getByLabel('Assigned worker for '+name).selectOption('worker');await page.getByLabel('Visit start UTC for '+name).fill('2027-02-01T'+start);await page.getByLabel('Visit end UTC for '+name).fill('2027-02-01T'+end);
 }
 await page.getByRole('button',{name:'Review all proposed crew windows'}).click();await page.getByLabel('I reviewed each actual worker').check();await page.getByRole('button',{name:'Record or recover exact crew batch'}).click();await expect(page.getByRole('alert')).toContainText('Recover only the original batch');await page.getByRole('button',{name:'Record or recover exact crew batch'}).click();await expect(page.getByRole('status')).toContainText('Confirmed 2 native internal crew appointments');expect(writes).toBe(2);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
