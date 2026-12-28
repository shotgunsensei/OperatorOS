import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('phone closed dispatch opens only the exact current reassigned visit package and verifies read-only credit history',async({page})=>{
  const origin='http://127.0.0.1:42648',path='/api/modules/pet-service-manager/industry-operations/package-reconciliation';
  const [tenant,pet,pack,other,visit,incident,backup]=Array.from({length:7},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
  const row=(id:string,kind:string,status:string,version:number,title:string,data:object)=>({id,tenantId:tenant,kind,status,version,title,data});
  const saved=row(incident,'visit_dispatch','reassigned',2,'Coverage',{visitId:visit,visitDate:'2027-01-03',visitTime:'10:00',originalStaff:'First worker',replacementStaff:'Backup worker',replacementQualificationId:backup,reassignedBookingVersion:2,incident:'late',incidentNote:'Coverage issue',resolutionNote:'Backup confirmed'});
  const appointment=row(visit,'service_booking','booked',2,'Assigned visit',{date:'2027-01-03',startTime:'10:00',workerQualificationId:backup,petId:pet,packageId:pack});
  const records=[saved,appointment,row(other,'visit_package','active',1,'Wrong package',{petId:pet}),row(pack,'visit_package','active',4,'Exact reserved package',{petId:pet})];
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`import React from 'react';import {createRoot} from 'react-dom/client';import {PetVisitDispatch} from './src/components/industry/PetVisitDispatch';localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});let rows=${JSON.stringify(records)};if(location.pathname==='/stale') rows=rows.map(r=>r.id===${JSON.stringify(visit)}?{...r,version:3}:r);if(location.pathname==='/missing') rows=rows.filter(r=>r.id!==${JSON.stringify(pack)});createRoot(document.getElementById('root')!).render(<PetVisitDispatch store={{records:rows,canManage:true,working:false,loading:false,error:'',refreshRequired:false} as any} ready canWrite/>);`},
    bundle:true,write:false,outfile:'pet-dispatch-reconciliation-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  let reads=0;
  await page.route('**/*',route=>{
    const req=route.request(),u=new URL(req.url());if(u.origin!==origin)return route.abort();
    if(['/current','/stale','/missing'].includes(u.pathname))return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(u.pathname!==path)throw new Error('Unexpected request '+u.pathname);
    reads++;expect(req.method()).toBe('GET');expect(req.headers()['x-tenant-id']).toBe(tenant);
    expect(u.searchParams.get('packageId')).toBe(pack);expect(u.searchParams.get('expectedVersion')).toBe('4');
    const from=u.searchParams.get('from'),through=u.searchParams.get('through');
    return route.fulfill({json:{state:'checked',complete:true,packageId:pack,version:4,from,through,checkedOn:through,
      issuedCredits:2,openingCredits:2,closingCredits:1,currentUnallocated:1,excludes:{issue:0,visit:0,adjustment:0},invalidTotals:false,
      period:{issued:0,reserved:1,consumed:0,released:0,restored:0,reversed:0},current:{reserved:1,consumed:0,released:0}},headers:{'Cache-Control':'private, no-store'}});
  });
  await page.setViewportSize({width:390,height:844});
  async function open(mode:string){await page.goto(origin+'/'+mode);await page.addScriptTag({content:bundle.outputFiles[0].text});await page.getByText('Visit dispatch',{exact:true}).click();}
  await open('current');expect(reads).toBe(0);
  await page.getByRole('button',{name:'Review this visit’s package credits'}).click();expect(reads).toBe(0);
  const region=page.getByRole('region',{name:'Package credit reconciliation'});
  await expect(region.getByLabel('Package to audit')).toHaveValue(pack);
  await expect(region.getByLabel('Package to audit').locator('option')).toHaveCount(1);
  await region.getByRole('button',{name:'Review credit history'}).click();
  await expect(region).toContainText('1 reserved');await expect(region).toContainText('1 unallocated');expect(reads).toBe(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  for(const mode of ['stale','missing']){await open(mode);await expect(page.getByText('Reassigned to Backup worker')).toBeVisible();await expect(page.getByRole('button',{name:'Review this visit’s package credits'})).toHaveCount(0);}
  expect(reads).toBe(1);
});
