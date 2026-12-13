import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('selected Permit closeout handoff shows internal counts and withholds stale evidence', async ({page})=>{
 await page.setViewportSize({width:390,height:844});
 const bundle=await build({stdin:{contents:`import {createRoot} from 'react-dom/client';import {ConstructionPrivateCloseout} from './src/components/industry/ConstructionPrivateCloseout';localStorage.setItem('activeTenantId','lab-org');createRoot(document.querySelector('main')).render(<ConstructionPrivateCloseout tenantId="lab-org" projectId="job-a" canAttest/>);`,loader:'tsx',resolveDir:web},bundle:true,write:false,outfile:'permit-closeout-handoff.js',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},format:'iife',platform:'browser',jsx:'automatic',alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});

 const origin='http://127.0.0.1:42017',api='/api/modules/permit-warranty/projects/job-a/closeout-packets',digest='a'.repeat(64),packet={id:'packet-a',digest,serial:1,attestedAt:'2027-01-05T10:00:00Z',previousDigest:null};let changed=false;
await page.route('**/*',async r=>{const u=new URL(r.request().url());if(u.origin!==origin)return r.abort();if(u.pathname==='/')return r.fulfill({contentType:'text/html',body:'<main></main>'});if(u.pathname===api)return r.fulfill({json:{packets:[packet],nextBefore:null}});if(u.pathname===api+'/applicability')return r.fulfill({json:{state:'matches',latest:packet,changes:[]}});if(u.pathname===api+'/packet-a/handoff'){expect(u.searchParams.get('digest')).toBe(digest);expect(r.request().headers()['x-tenant-id']).toBe('lab-org');return r.fulfill({json:{state:changed?'changed':'current',digest,version:1,attestedAt:packet.attestedAt,summary:changed?null:{requirements:[{kind:'permit',count:1}],internalRecordCount:1,originalFilesIncluded:0,externalSignaturesVerified:false,deliveryRecorded:false}}});}return r.abort();});
await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});const open=page.getByRole('button',{name:'Check handoff v1'}),region=page.getByRole('region',{name:'Handoff check v1'});await open.click();await expect(region).toContainText('Permits: 1');await expect(region).toContainText('No original files');changed=true;await open.click();await expect(region).toContainText('The job evidence changed');await expect(region.getByText('Permits: 1')).toHaveCount(0);
});
