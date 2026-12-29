import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px manager creates exact native plans for upcoming scheduled inspections across jobs',async({page})=>{
 const tenant='synthetic-tenant',origin='https://planning-work.invalid',path='/api/modules/permit-warranty/preinspection-planning-work';
 const template={id:'template-a',version:2,title:'Electrical readiness',trade:'Electrical',sha256:'a'.repeat(64),requirements:[{label:'Actual panel reference',category:'photo_reference'}]};
 const rows=[{projectId:'job-a',projectTitle:'East site',inspectionId:'inspection-a',title:'Panel readiness',scheduledDate:'2027-01-02',inspectionVersion:1,permitId:'permit-a',permitVersion:3,previousPlanId:null},{projectId:'job-b',projectTitle:'West site',inspectionId:'inspection-b',title:'Service readiness',scheduledDate:'2027-01-03',inspectionVersion:2,permitId:'permit-b',permitVersion:4,previousPlanId:'historical-plan'}];
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`import {createRoot} from 'react-dom/client';import {ConstructionPreinspectionPlanningWork} from './src/components/industry/ConstructionPreinspectionPlanningWork';localStorage.setItem('activeTenantId','${tenant}');createRoot(document.getElementById('root')!).render(<ConstructionPreinspectionPlanningWork tenantId="${tenant}" canWrite openJob={()=>{}}/>);`},write:false,bundle:true,outfile:'planning-work.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 let writes=0,original:unknown;
 await page.route('**/*',async route=>{
  const r=route.request(),u=new URL(r.url());if(u.origin!==origin)return route.abort();if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  expect(r.headers()['x-tenant-id']).toBe(tenant);const headers={'cache-control':'private, no-store'};
  if(u.pathname===path&&r.method()==='GET')return route.fulfill({headers,json:{work:rows,templates:[template],truncated:false,withheld:0}});
  if(u.pathname===path&&r.method()==='POST'){
   writes++;const body=r.postDataJSON();expect(body.confirmedInternalOnly).toBe(true);expect(body.selections.map((s:any)=>[s.inspectionId,s.command.expectedPermitVersion,s.command.previousPlanId])).toEqual([['inspection-a',3,null],['inspection-b',4,'historical-plan']]);
   if(writes===1){original=body;return route.fulfill({status:503,headers,json:{error:'Response lost'}});}
   expect(body).toEqual(original);return route.fulfill({headers,json:{plans:body.selections.map((s:any,i:number)=>({id:'plan-'+i,requestId:s.command.requestId,facts:{projectId:s.projectId,inspectionId:s.inspectionId,template,head:{inspectionVersion:s.command.expectedInspectionVersion,permitVersion:s.command.expectedPermitVersion},previousPlanId:s.command.previousPlanId}})),replayed:true}});
  }
  return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});
 await page.getByRole('button',{name:'Load inspections needing readiness plans'}).click();await page.getByLabel('Trade checklist for Panel readiness').selectOption('template-a:2');await page.getByLabel('Trade checklist for Service readiness').selectOption('template-a:2');
 await page.getByLabel('I reviewed the actual scheduled inspection').check();await page.getByRole('button',{name:'Review selected readiness plans'}).click();
 await page.getByRole('button',{name:'Create or recover exact readiness plans'}).click();await expect(page.getByRole('alert')).toContainText('Recover only the original exact selections');
 await page.getByRole('button',{name:'Create or recover exact readiness plans'}).click();await expect(page.getByRole('status')).toContainText('Confirmed 2 native inspection plans');expect(writes).toBe(2);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
