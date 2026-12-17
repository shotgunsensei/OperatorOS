import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

const cases=[
 ['2027-07-31','The successor is not yet valid for visits.'],
 ['2027-08-01','This balance does not confirm eligibility for a specific visit.'],
 ['2027-08-31','This balance does not confirm eligibility for a specific visit.'],
 ['2027-09-01','The successor is past its stated validity window.'],
 ['2027-08-32','The exact successor balance could not be verified.'],
] as const;

for(const [asOf,notice] of cases)test('PET-14 successor balance is not booking eligibility on '+asOf,async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const bundle=await build({stdin:{contents:`import {createRoot} from 'react-dom/client';
 import {PetPackageRenewal} from './src/components/industry/PetPackageRenewal';
 localStorage.setItem('activeTenantId','tenant-syn');
 const pack={id:'package-syn',tenantId:'tenant-syn',title:'July cycle',data:{serviceType:'training',validThrough:'2027-07-31'}};
 const renewal={id:'renewal-syn',tenantId:'tenant-syn',version:3,kind:'package_renewal',status:'approved',data:{packageId:pack.id,successorLabel:'August cycle',
  validFrom:'2027-08-01',validThrough:'2027-08-31',credits:5,previousValidThrough:'2027-07-31'}};
 createRoot(document.querySelector('main')).render(<PetPackageRenewal pack={pack} canWrite store={{canManage:true,records:[renewal]}}/>);`,
 loader:'tsx',resolveDir:web},bundle:true,write:false,outfile:'renewal-window.js',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
 format:'iife',platform:'browser',jsx:'automatic',alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 let reads=0;
 const origin='http://127.0.0.1:42017';
 await page.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width, initial-scale=1"><main></main>'});
  expect(req.method()).toBe('GET');
  expect(req.headers()['x-tenant-id']).toBe('tenant-syn');
  expect(Object.fromEntries(url.searchParams)).toEqual({packageId:'package-syn',renewalId:'renewal-syn',expectedVersion:'3',
   expectedStatus:'approved',includeCurrent:'1'});
  reads++;
  return route.fulfill({json:{state:'issued',packageId:'package-syn',renewalId:'renewal-syn',renewalVersion:3,
   successorPackageId:'successor-syn',credits:5,validFrom:'2027-08-01',validThrough:'2027-08-31',creditBalance:{
    packageId:'successor-syn',packageVersion:1,state:'verified',asOf,unallocated:5,reserved:0,consumed:0}}});
 });
 await page.goto(origin);
 await page.addScriptTag({content:bundle.outputFiles[0].text});
 await page.getByText('Review next package cycle',{exact:true}).click();
 await page.getByRole('button',{name:'Check successor credit balance'}).click();
 const status=page.getByRole('status');
 await expect(status).toContainText(notice,{timeout:3500});
 if(asOf==='2027-08-32')await expect(status).not.toContainText('unallocated');
 else {
  await expect(status).toContainText('5 unallocated');
  await expect(status).toContainText('Not a booking or payment approval.');
 }
 expect(reads).toBe(1);
});

test('PET-14 a malformed source cycle withholds only its new renewal, not the wallet',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const bundle=await build({stdin:{contents:`import {createRoot} from 'react-dom/client';
 import {PetPackageRenewal} from './src/components/industry/PetPackageRenewal';
 localStorage.setItem('activeTenantId','tenant-syn');
 const pack=(id,title,validThrough)=>({id,tenantId:'tenant-syn',title,data:{serviceType:'training',validThrough}});
 const store={canManage:true,create:()=>fetch('/write',{method:'POST'}),records:[{id:'old-paused',tenantId:'tenant-syn',kind:'package_renewal',status:'paused',version:2,
  data:{packageId:'damaged-source',successorLabel:'Reviewed fall cycle',validFrom:'2027-08-01',validThrough:'2027-08-31',credits:2}}]};
 createRoot(document.querySelector('main')).render(<><PetPackageRenewal pack={pack('damaged-source','Damaged source','not-a-date')} canWrite store={store}/>
 <PetPackageRenewal pack={pack('bad-civil','Impossible date','2027-02-30')} canWrite store={store}/>
 <PetPackageRenewal pack={pack('healthy-source','July cycle','2027-07-31')} canWrite store={store}/></>);`,
 loader:'tsx',resolveDir:web},bundle:true,write:false,outfile:'renewal-invalid-source.js',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
 format:'iife',platform:'browser',jsx:'automatic',alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 const origin='http://127.0.0.1:42017';
 let writes=0;
 await page.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin===origin&&url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width,initial-scale=1"><main></main>'});
  if(req.method()!=='GET')writes++;
  return route.abort();
 });
 await page.goto(origin);
 await page.addScriptTag({content:bundle.outputFiles[0].text});
 const damaged=page.locator('details[aria-label="Renew Damaged source"]');
 await damaged.getByText('Review next package cycle',{exact:true}).click();
 await expect(damaged.getByText('The previous package end date could not be verified.')).toBeVisible();
 await expect(damaged.getByText(/Reviewed fall cycle/)).toBeVisible();
 await expect(damaged.getByRole('button',{name:'Resume renewal review'})).toHaveCount(0);
 const impossible=page.locator('details[aria-label="Renew Impossible date"]');
 await impossible.getByText('Review next package cycle',{exact:true}).click();
 await expect(impossible.getByRole('button',{name:'Preview next cycle'})).toHaveCount(0);
 const healthy=page.locator('details[aria-label="Renew July cycle"]');
 await healthy.getByText('Review next package cycle',{exact:true}).click();
 await expect(healthy.getByRole('button',{name:'Preview next cycle'})).toBeVisible();
 await expect(healthy.getByLabel('Next cycle starts')).toHaveAttribute('min','2027-08-01');
 await healthy.getByLabel('Next package name').fill('Synthetic fall cycle');
 await healthy.getByLabel('New cycle credits').fill('2');
 await healthy.getByLabel('Next cycle starts').fill('2027-08-20');
 await healthy.getByLabel('Next cycle ends').fill('2027-08-19');
 await healthy.getByRole('button',{name:'Preview next cycle'}).click();
 await expect(healthy.getByRole('alert')).toContainText('end on or after the start');
 expect(writes).toBe(0);
});
