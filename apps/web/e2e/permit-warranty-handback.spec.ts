import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('assigned Permit technician retries a blocked warranty handback without accepting a repair', async ({page})=>{
 await page.setViewportSize({width:390,height:844});
 const bundle=await build({stdin:{contents:`import {createRoot} from 'react-dom/client';import {ConstructionWarrantyAssignedService} from './src/components/industry/ConstructionWarrantyAssignedService';localStorage.setItem('activeTenantId','lab-org');createRoot(document.querySelector('main')).render(<ConstructionWarrantyAssignedService tenantId="lab-org" projectId="job-a" claimId="claim-syn" canManage={false} canWrite/>);`,loader:'tsx',resolveDir:web},bundle:true,write:false,outfile:'permit-warranty-handback.js',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},format:'iife',platform:'browser',jsx:'automatic',alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});

 const origin='http://127.0.0.1:42017',api='/api/modules/permit-warranty/projects/job-a/warranty/claim-syn/service-dispatch';let visit:{id:string;version:number;status:string;canHandBack:boolean;canSubmit:boolean;data:Record<string,string>}={id:'visit-syn',version:2,status:'arrived',canHandBack:true,canSubmit:true,data:{startsAt:'2027-01-01T10:00:00Z',endsAt:'2027-01-01T11:00:00Z'}};
let submissions=0;
await page.route('**/*',async r=>{const u=new URL(r.request().url());if(u.origin!==origin)return r.abort();if(u.pathname==='/')return r.fulfill({contentType:'text/html',body:'<main></main>'});if(u.pathname===api)return r.fulfill({json:{visits:[visit]}});if(u.pathname===api+'/visit-syn'&&r.request().method()==='PATCH'){submissions++;expect(r.request().headers()['x-tenant-id']).toBe('lab-org');expect(r.request().postDataJSON()).toEqual({action:'hand_back',expectedVersion:2,reasonCode:'parts_required',detail:'Synthetic bracket needed.'});if(submissions===1)return r.fulfill({status:503,json:{error:'Temporary synthetic interruption. Try again.'}});visit={...visit,version:3,status:'handed_back',canHandBack:false,canSubmit:false,data:{...visit.data,handbackAt:'2027-01-01T10:15:00Z',handbackReasonCode:'parts_required',handbackDetail:'Synthetic bracket needed.'}};return r.fulfill({json:{visit}});}return r.abort();});
await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});await page.getByText('Hand back this visit',{exact:true}).click();await page.getByLabel('Handback reason').selectOption('parts_required');await page.getByLabel('Internal detail').fill('Synthetic bracket needed.');await page.getByRole('button',{name:'Send to internal review'}).click();await expect(page.getByRole('alert')).toContainText('Temporary synthetic interruption');await page.getByRole('button',{name:'Send to internal review'}).click();await expect(page.getByRole('status')).toContainText('No repair was accepted');await expect(page.getByText('Handback: Parts needed',{exact:false})).toBeVisible();await expect(page.getByRole('button',{name:'Submit repair proof'})).toHaveCount(0);
expect(submissions).toBe(2);
});
