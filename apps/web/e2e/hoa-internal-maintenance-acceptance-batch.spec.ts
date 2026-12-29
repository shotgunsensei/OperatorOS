import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
for(const correction of [false,true])test(correction?'390px manager returns reviewed completion cohort with individually entered correction directions':'390px manager reviews each native resolution before accepting the exact cohort and reads the lost receipt',async({page})=>{
 const origin='https://hoa-accept-cohort.invalid',tenant=randomUUID(),manager=randomUUID();
 const units=[{id:randomUUID(),tenantId:tenant,version:1,status:'active',data:{propertyName:'Pine',unitCode:'A'}},{id:randomUUID(),tenantId:tenant,version:2,status:'active',data:{propertyName:'Pine',unitCode:'B'}}];
 const reviews=units.map((u,i)=>({id:randomUUID(),tenantId:tenant,version:3,status:'awaiting_acceptance',title:'Repair '+(i+1),data:{unitId:u.id}}));
 const taskIds=reviews.map(()=>randomUUID()),base='/api/modules/hoa-property-management/industry-operations/internal-maintenance';
 const bundle=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:
  `import {createRoot} from 'react-dom/client';import Work from './src/components/industry/PropertyInternalMaintenanceAcceptanceBatch';localStorage.setItem('activeTenantId','${tenant}');createRoot(document.getElementById('root')!).render(<Work tenantId="${tenant}" reviews={${JSON.stringify(reviews)}} units={${JSON.stringify(units)}} disabled={false} onChanged={()=>{document.body.dataset.refreshed='true'}}/>);`},
  bundle:true,write:false,outfile:'hoa-acceptance-fixture.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
  nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const state={user:{id:'"+manager+"'},captureIdentity:()=>()=>true};export function useAuth(){return state}"}));}}]});
 let receipt:{id:string;requestId:string;accepted?:unknown[];returned?:unknown[]}|undefined,writes=0,reads=0;
 await page.route('**/*',route=>{
  const r=route.request(),u=new URL(r.url()),answer=(json:unknown)=>route.fulfill({json,headers:{'Cache-Control':'private, no-store'}});
  if(u.origin!==origin)return route.abort();if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  expect(r.headers()['x-tenant-id']).toBe(tenant);
  if(u.pathname===base+'/accept-batch-review'){const input=r.postDataJSON();expect(input.orders).toHaveLength(2);return answer({review:{tenantId:tenant,digest:'a'.repeat(64),selected:input.orders.map((o:{workId:string},i:number)=>({...o,title:reviews[i].title,property:'Pine',unit:units[i].data.unitCode,taskId:taskIds[i],taskVersion:3,ownerName:'Worker',resolution:'Verified actual work '+(i+1)}))}});}
  const decisionPath=correction?'/return-batch':'/accept-batch';
  if(u.pathname===base+decisionPath){writes++;const cmd=r.postDataJSON();expect(cmd.independentlyReviewed).toBe(true);
   if(correction)expect(cmd.corrections).toEqual(reviews.map((r,i)=>({workId:r.id,reason:'Correct item '+(i+1)+' and verify.'})));else expect(cmd.reviewedWorkIds).toHaveLength(2);
   expect(cmd.expectedDigest).toBe('a'.repeat(64));
   const entries=cmd.orders.map((o:{workId:string;unitId:string;workVersion:number},i:number)=>({workId:o.workId,unitId:o.unitId,workVersion:o.workVersion+1,taskId:taskIds[i],taskVersion:4,receiptId:randomUUID()}));
   receipt={id:randomUUID(),requestId:cmd.requestId,...(correction?{returned:entries}:{accepted:entries})};return route.abort('failed');}
  if(u.pathname===base+decisionPath+'-receipts/'+receipt?.requestId){reads++;return answer({receipt});}return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
 await page.getByText('Review and accept several completed internal orders',{exact:true}).click();
 await page.getByRole('checkbox',{name:/Repair 1/}).check();await page.getByRole('checkbox',{name:/Repair 2/}).check();
 await page.getByRole('button',{name:'Load exact completion evidence'}).click();
 await expect(page.getByText('Verified actual work 1')).toBeVisible();await expect(page.getByText('Verified actual work 2')).toBeVisible();
 if(correction)await page.getByLabel('Reviewed cohort action').selectOption('return');
 const accept=page.getByRole('button',{name:correction?'Return 2 reviewed internal orders for correction':'Accept 2 reviewed internal orders together'}),checks=page.getByRole('checkbox',{name:'I independently reviewed this exact completion.'});
 await expect(accept).toBeDisabled();await checks.nth(0).check();await expect(accept).toBeDisabled();await checks.nth(1).check();if(correction){await expect(accept).toBeDisabled();await page.getByLabel('Correction needed for Repair 1').fill('Correct item 1 and verify.');await expect(accept).toBeDisabled();await page.getByLabel('Correction needed for Repair 2').fill('Correct item 2 and verify.');}await accept.click();
 await expect(page.getByText(correction?/Returned 2 independently reviewed internal orders for correction/:/Accepted 2 independently reviewed native work orders/)).toBeVisible();expect(writes).toBe(1);expect(reads).toBe(1);
 await page.getByRole('button',{name:'Refresh current visit agenda'}).click();await expect(page.locator('body')).toHaveAttribute('data-refreshed','true');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});


test('390px assigned staff submit separate actual maintenance completions atomically and read retained receipts',async({page})=>{
 const origin='https://hoa-staff-cohort.invalid',tenant=randomUUID(),staff=randomUUID(),base='/api/modules/hoa-property-management/industry-operations/internal-maintenance';
 const rows=[1,2].map(n=>({workId:randomUUID(),unitId:randomUUID(),unitVersion:1,workVersion:3,taskId:randomUUID(),taskVersion:2,title:'Repair '+n,unit:'Unit '+n,scheduledDate:'2027-01-02'}));
 const bundle=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`import {createRoot} from 'react-dom/client';import Work from './src/components/industry/PropertyInternalMaintenanceStaffBatch';localStorage.setItem('activeTenantId','${tenant}');createRoot(document.getElementById('root')!).render(<Work tenantId="${tenant}" disabled={false} onChanged={()=>{document.body.dataset.refreshed='true'}}/>);`},bundle:true,write:false,outfile:'hoa-staff-fixture.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))},plugins:[{name:'synthetic-auth',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const state={user:{id:'"+staff+"'},captureIdentity:()=>()=>true};export function useAuth(){return state}"}));}}]});
 let writes=0,reads=0;const receipts=new Map<string,unknown>();
 await page.route('**/*',route=>{const r=route.request(),u=new URL(r.url()),answer=(json:unknown)=>route.fulfill({json,headers:{'Cache-Control':'private, no-store'}});
  if(u.origin!==origin)return route.abort();if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  expect(r.headers()['x-tenant-id']).toBe(tenant);
  if(u.pathname===base+'/my-ready-work')return answer({tenantId:tenant,ready:rows,more:false});
  if(u.pathname===base+'/submit-staff-batch'){writes++;const p=r.postDataJSON();expect(p.performedWorkConfirmed).toBe(true);expect(p.entries.map((e:{resolution:string})=>e.resolution)).toEqual(['Performed actual repair 1','Performed actual repair 2']);for(const e of p.entries){receipts.set(base+'/'+e.workId+'/receipt/'+e.requestId,{...e,id:randomUUID(),taskVersion:e.taskVersion+1,action:'submit',taskStatus:'submitted',nativeWorkVersion:e.workVersion+1,nativeStatus:'awaiting_acceptance'});}return route.abort('failed');}
  if(receipts.has(u.pathname)){reads++;return answer({receipt:receipts.get(u.pathname)});}return route.abort();});
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
 await page.getByText('Submit my completed internal work together',{exact:true}).click();await page.getByRole('button',{name:'Load my ready internal work'}).click();
 await page.getByLabel(/Include completed Repair 1/).check();await page.getByLabel(/Include completed Repair 2/).check();
 await page.getByLabel('Actual completion for Repair 1').fill('Performed actual repair 1');await page.getByLabel('Actual completion for Repair 2').fill('Performed actual repair 2');
 const submit=page.getByRole('button',{name:'Submit selected completed work for review'});await expect(submit).toBeDisabled();await page.getByLabel('I performed each selected task and recorded its actual completion independently.').check();await submit.click();
 await expect(page.getByText(/Submitted 2 exact performed work orders/)).toBeVisible();expect(writes).toBe(1);expect(reads).toBe(2);await expect(page.locator('body')).toHaveAttribute('data-refreshed','true');expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
