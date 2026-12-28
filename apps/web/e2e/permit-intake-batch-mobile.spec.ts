import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px manager reviews distinct accepted leads and recovers two exact native job receipts',async({page})=>{
 const tenant='synthetic-tenant',origin='https://intake-batch.invalid',base='/api/modules/permit-warranty/job-intake';
 const leads=[{id:'one',title:'Roof request',site:'East site',contact:'Synthetic A',targetDate:'2027-01-08',scopeNote:'Roof work',status:'pending',version:1},{id:'two',title:'Door request',site:'West site',contact:'Synthetic B',targetDate:'2027-01-09',scopeNote:'Door work',status:'pending',version:1}];
 let writes=0,original:unknown;
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`import {createRoot} from 'react-dom/client';import {ConstructionIntakeBatch} from './src/components/industry/ConstructionIntakeBatch';localStorage.setItem('activeTenantId','${tenant}');createRoot(document.getElementById('root')!).render(<ConstructionIntakeBatch tenantId="${tenant}" openJob={()=>{}}/>);`},write:false,bundle:true,outfile:'intake-batch.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 await page.route('**/*',async route=>{const r=route.request(),u=new URL(r.url());if(u.origin!==origin)return route.abort();if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  expect(r.headers()['x-tenant-id']).toBe(tenant);
  if(u.pathname===base)return route.fulfill({headers:{'cache-control':'private, no-store'},json:{leads,hasMore:false}});
  if(u.pathname===base+'/batch-review'){expect(r.postDataJSON().ids).toEqual(['one','two']);return route.fulfill({headers:{'cache-control':'private, no-store'},json:{reviews:leads.map((lead,i)=>({lead,reviewToken:String(i+1).repeat(64),matches:[]}))}});}
  if(u.pathname===base+'/batch-convert'){writes++;const c=r.postDataJSON();expect(c.items.map((x:any)=>[x.id,x.command.disposition,x.command.reviewToken])).toEqual([['one','new_job','1'.repeat(64)],['two','new_job','2'.repeat(64)]]);
   if(writes===1){original=c;return route.fulfill({status:503,headers:{'cache-control':'private, no-store'},json:{error:'Lost response'}});}
   expect(c).toEqual(original);return route.fulfill({headers:{'cache-control':'private, no-store'},json:{receipts:c.items.map((x:any,i:number)=>({id:x.id,requestId:x.command.requestId,lead:{...leads[i],status:'converted',version:2,receipt:{jobId:'job-'+x.id,disposition:x.command.disposition,reason:x.command.reason}}})),replayed:true}});
  }return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});
 await page.getByRole('button',{name:'Review independent accepted leads together'}).click();await page.getByRole('button',{name:'Refresh pending leads for batch'}).click();await page.getByLabel('Roof request / East site / Synthetic A').check();await page.getByLabel('Door request / West site / Synthetic B').check();
 await page.getByRole('button',{name:'Check selected exact duplicate reviews'}).click();await page.getByLabel('Disposition for Roof request').selectOption('new_job');await page.getByLabel('Disposition for Door request').selectOption('new_job');await page.getByLabel('I independently reviewed each actual accepted request').check();
 await page.getByRole('button',{name:'Confirm selected lead dispositions'}).click();await page.getByRole('button',{name:'Record or recover exact lead batch'}).click();await expect(page.getByRole('alert')).toContainText('Retry only the original batch');await page.getByRole('button',{name:'Record or recover exact lead batch'}).click();
 await expect(page.getByRole('status')).toContainText('Confirmed 2 exact native job receipts');expect(writes).toBe(2);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
