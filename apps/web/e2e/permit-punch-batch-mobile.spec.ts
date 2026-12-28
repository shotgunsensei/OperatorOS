import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px manager reviews two punch proofs then recovers one atomic acceptance batch',async({page})=>{
 const tenant='synthetic-tenant',origin='https://punch-batch.invalid',base='/api/modules/permit-warranty/projects/job/punch-list';
 const records=[{id:'one',title:'Secure bracket',status:'ready',version:3,canAccept:true,data:{projectId:'job',location:'North room',trade:'Electrical',assigneeId:'worker'}},{id:'two',title:'Repair fitting',status:'ready',version:4,canAccept:true,data:{projectId:'job',location:'South room',trade:'Plumbing',assigneeId:'worker'}}];
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`
 import {createRoot} from 'react-dom/client';import {ConstructionPunchBatch} from './src/components/industry/ConstructionPunchBatch';localStorage.setItem('activeTenantId','${tenant}');
 createRoot(document.getElementById('root')!).render(<ConstructionPunchBatch tenantId="${tenant}" projectId="job" records={${JSON.stringify(records)}} team={[{id:'worker',name:'Worker A'}]} disabled={false} onBusy={()=>{}} onRefresh={async()=>{document.body.dataset.refreshed='true'}}/>);
 `},write:false,bundle:true,outfile:'punch-batch-fixture.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 let reviewed:Record<string,unknown>|undefined,receipt:Record<string,unknown>|undefined,writes=0,reads=0;
 await page.route('**/*',async route=>{const r=route.request(),u=new URL(r.url());if(u.origin!==origin)return route.abort();if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});expect(r.headers()['x-tenant-id']).toBe(tenant);
 if(u.pathname===base+'/batch-review'){const command=r.postDataJSON();expect(command.action).toBe('accept');expect(command.items.length).toBe(2);reviewed={projectId:'job',action:'accept',assigneeId:null,note:command.note,sha256:'a'.repeat(64),selected:records.map((row,i)=>({id:row.id,version:row.version,status:row.status,title:row.title,location:row.data.location,trade:row.data.trade,assigneeId:'worker',before:{id:'before-'+i,reference:'BEFORE-'+i,observed:'2026-12-26',creator:'manager',recordedAt:1},after:{id:'after-'+i,reference:'AFTER-'+i,observed:'2026-12-27',creator:'worker',recordedAt:2}}))};return route.fulfill({json:{review:reviewed}});}
 if(u.pathname===base+'/batch-apply'){writes++;const command=r.postDataJSON();expect(command.expectedSha256).toBe('a'.repeat(64));receipt={id:'batch-saved',requestId:command.requestId,recordedAt:'2026-12-28T12:00:00Z',review:reviewed,changes:records.map(r=>({id:r.id,version:r.version+1,status:'accepted',assigneeId:'worker',witnessId:'decision-'+r.id})),receiptSha256:'b'.repeat(64)};return route.fulfill({status:503,json:{error:'Response lost'}});}
 if(u.pathname===base+'/batch-receipts/'+receipt?.requestId){reads++;return route.fulfill({json:{receipt}});}
 if(u.pathname===base+'/batch-receipts')return route.fulfill({json:{receipts:[receipt]}});return route.abort();});
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});
 await page.getByRole('button',{name:'Review multiple punch items'}).click();await page.getByLabel('Batch action').selectOption('accept');await page.getByRole('button',{name:'Select up to 20 eligible items'}).click();
 await page.getByRole('textbox',{name:/Independent acceptance findings/}).fill('Both room references independently reviewed');await page.getByRole('button',{name:'Review exact selected items'}).click();
 const review=page.getByRole('region',{name:'Exact batch evidence review'});await expect(review.getByText(/BEFORE-0/)).toBeVisible();await expect(review.getByText(/AFTER-1/)).toBeVisible();
 await expect(page.getByRole('button',{name:'Apply reviewed punch batch'})).toBeDisabled();await page.getByLabel(/I reviewed every exact selected item/).check();await page.getByRole('button',{name:'Apply reviewed punch batch'}).click();
 await expect(page.getByText(/All 2 punch items updated/)).toBeVisible();await expect(page.locator('body')).toHaveAttribute('data-refreshed','true');expect(writes).toBe(1);expect(reads).toBe(1);
 await page.getByRole('button',{name:'Load recent batch receipts'}).click();await expect(page.getByText(/Accepted 2 exact items/)).toBeVisible();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
