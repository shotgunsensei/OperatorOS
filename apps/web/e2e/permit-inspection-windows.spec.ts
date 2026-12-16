import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('inspection manager compares two internal UTC alternatives and editing clears the result', async ({page})=>{
 const origin='http://127.0.0.1:42017';
 await page.setViewportSize({width:390,height:844});
 const bundle=await build({stdin:{contents:`import {createRoot} from 'react-dom/client';import {ConstructionInspectionSchedule} from './src/components/industry/ConstructionInspectionSchedule';localStorage.setItem('activeTenantId','lab-org');createRoot(document.querySelector('main')).render(<ConstructionInspectionSchedule tenantId="lab-org" projectId="project-a" inspectionId="i" sourceRevision="v1" canWrite onSaved={()=>{}} onClose={()=>{}}/>);`,loader:'tsx',resolveDir:web},bundle:true,write:false,outfile:'permit-inspection-windows.js',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},format:'iife',platform:'browser',jsx:'automatic',alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});

 let calls=0;
await page.route('**/*',async r=>{const u=new URL(r.request().url());if(u.origin!==origin)return r.abort();if(u.pathname==='/')return r.fulfill({contentType:'text/html',body:'<main></main>'});if(u.pathname.endsWith('/team'))return r.fulfill({json:{team:[{id:'worker-syn',name:'Synthetic worker'}]}});if(u.pathname.endsWith('/schedule-moves'))return r.fulfill({json:{current:{id:'i',version:1,permitVersion:1,status:'scheduled',date:'2027-01-05',authorityRecord:null,canMove:true},history:[]}});if(u.pathname.endsWith('/compare')){calls++;expect(r.request().method()).toBe('POST');expect(r.request().headers()['x-tenant-id']).toBe('lab-org');const data=r.request().postDataJSON();expect(data.windows).toHaveLength(2);expect(data.expectedDate).toBe('2027-01-05');expect(data.windows[0].startsAt).toBe('2027-01-06T10:00:00.000Z');return r.fulfill({json:{checkedAt:'2027-01-01',windows:data.windows.map((w:{startsAt:string;endsAt:string},i:number)=>({...w,status:i?'no_recorded_overlap':'overlap',crew:i?0:1,warranty:0,unknown:false}))}});}return r.abort();});
await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});await page.getByText('Internal inspection schedule and move history').click();await page.getByLabel('Permit worker').selectOption('worker-syn');await page.getByLabel('First window start').fill('2027-01-06T10:00');await page.getByLabel('First window end').fill('2027-01-06T11:00');await page.getByLabel('Second window start').fill('2027-01-06T11:00');await page.getByLabel('Second window end').fill('2027-01-06T12:00');await page.getByRole('button',{name:'Compare windows'}).click();await expect(page.getByRole('status')).toContainText('Recorded overlap: 1 crew');await expect(page.getByRole('status')).toContainText('No overlap found');await page.getByLabel('Second window end').fill('2027-01-06T12:30');await expect(page.getByRole('status')).toHaveCount(0);expect(calls).toBe(1);
});
