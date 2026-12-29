import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px manager prepares actual contract turnover requirements as native open tasks',async({page})=>{
 const tenant='synthetic-tenant',origin='https://turnover-setup.invalid',path='/api/modules/permit-warranty/projects/job-a/turnover-setup',sha='a'.repeat(64);
 let writes=0,original:unknown,dueWrites=0,originalDue:unknown;
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`import {createRoot} from 'react-dom/client';import {ConstructionTurnoverSetup} from './src/components/industry/ConstructionTurnoverSetup';localStorage.setItem('activeTenantId','${tenant}');createRoot(document.getElementById('root')!).render(<ConstructionTurnoverSetup tenantId="${tenant}" projectId="job-a" canWrite onSaved={()=>{}}/>);`},write:false,bundle:true,outfile:'turnover-setup.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 await page.route('**/*',async route=>{
  const r=route.request(),u=new URL(r.url());if(u.origin!==origin)return route.abort();if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  expect(r.headers()['x-tenant-id']).toBe(tenant);const headers={'cache-control':'private, no-store'};
  if(u.pathname===path&&r.method()==='GET')return route.fulfill({headers,json:{projectId:'job-a',projectTitle:'East job',projectVersion:3,targetDate:'2027-01-04',sha256:sha,current:[{id:'existing',title:'Warranty documentation',status:'open',version:1,due:'2027-01-04',note:''}]}});
  if(u.pathname===path&&r.method()==='POST'){writes++;const body=r.postDataJSON();expect(body).toMatchObject({expectedProjectVersion:3,expectedSha256:sha,confirmedMissingRequirements:true,requirements:[{title:'Equipment and serial records',due:'2027-01-04',note:'Actual serial list required.'},{title:'Actual contract item',due:'2027-01-05',note:''}]});
   if(writes===1){original=body;return route.fulfill({status:503,headers,json:{error:'Response lost'}});}
   expect(body).toEqual(original);return route.fulfill({headers,json:{receipt:{id:'setup-a',projectId:'job-a',projectVersion:3,sourceSha256:sha,requestId:body.requestId,requirements:body.requirements.map((r:any,i:number)=>({...r,id:'open-'+i,status:'open',version:1}))},replayed:true}});
  }if(u.pathname===path+'/due-revision'&&r.method()==='POST'){dueWrites++;const body=r.postDataJSON();expect(body).toMatchObject({expectedProjectVersion:3,expectedSha256:sha,confirmedInternalDates:true,reason:'Reviewed access schedule',changes:[{id:'existing',expectedVersion:1,due:'2027-01-06'}]});
   if(dueWrites===1){originalDue=body;return route.fulfill({status:503,headers,json:{error:'Response lost'}});}
   expect(body).toEqual(originalDue);return route.fulfill({headers,json:{receipt:{id:'due-a',projectId:'job-a',sourceSha256:sha,requestId:body.requestId,reason:body.reason,changes:[{id:'existing',title:'Warranty documentation',previousVersion:1,version:2,previousDue:'2027-01-04',due:'2027-01-06',status:'open'}]},replayed:true}});
  }return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});
 await page.getByRole('button',{name:'Read existing turnover requirements'}).click();await expect(page.getByRole('button',{name:'Warranty documentation'})).toBeDisabled();
 await page.getByRole('button',{name:'Equipment and serial records'}).click();await page.getByLabel('Requirement 1 instructions or expected reference').fill('Actual serial list required.');
 await page.getByRole('button',{name:'Add custom requirement'}).click();await page.getByLabel('Requirement 2 title').fill('Actual contract item');await page.getByLabel('Requirement 2 actual due date').fill('2027-01-05');
 await page.getByLabel('I reviewed the exact missing contract requirements').check();await page.getByRole('button',{name:'Review new native checklist items'}).click();
 await page.getByRole('button',{name:'Create or recover exact open checklist items'}).click();await expect(page.getByRole('alert')).toContainText('Recover only the exact original requirements');
 await page.getByRole('button',{name:'Create or recover exact open checklist items'}).click();await expect(page.getByRole('status')).toContainText('Confirmed 2 actual open native turnover requirements');expect(writes).toBe(2);
 await page.getByRole('button',{name:'Read existing turnover requirements'}).click();const dates=page.getByRole('region',{name:'Revise internal turnover due dates'});
 await dates.getByLabel('Revised internal due date for Warranty documentation').fill('2027-01-06');await dates.getByLabel('Reason for internal date changes').fill('Reviewed access schedule');
 await expect(dates.getByRole('button',{name:'Review revised turnover dates'})).toBeDisabled();await dates.getByLabel('I reviewed the actual revised internal deadlines').check();await dates.getByRole('button',{name:'Review revised turnover dates'}).click();
 await dates.getByRole('button',{name:'Record or recover reviewed turnover dates'}).click();await expect(page.getByRole('alert')).toContainText('Recover only the exact original requirements');
 await dates.getByRole('button',{name:'Record or recover reviewed turnover dates'}).click();await expect(page.getByRole('status')).toContainText('Confirmed 1 revised native internal due dates');expect(dueWrites).toBe(2);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
