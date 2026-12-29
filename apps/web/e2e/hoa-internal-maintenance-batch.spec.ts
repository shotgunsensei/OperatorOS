import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px manager schedules an unscheduled order and assigns two exact visits across units using one reviewed staff workload and receipt recovery',async({page})=>{
 const origin='https://hoa-workload.invalid',tenant='11111111-1111-1111-1111-111111111111',manager='manager',staff='worker';
 const units=[{id:'unit-a',tenantId:tenant,version:1,status:'active',data:{propertyName:'Pine',unitCode:'A'}},{id:'unit-b',tenantId:tenant,version:2,status:'active',data:{propertyName:'Pine',unitCode:'B'}}];
 const visits=units.map((u,i)=>({id:'work-'+i,tenantId:tenant,version:3,status:i?'assigned':'scheduled',title:'Repair '+(i+1),data:{unitId:u.id,scheduledDate:i?null:'2027-01-01',dueDate:'2027-01-01'}}));
 const base='/api/modules/hoa-property-management/industry-operations/internal-maintenance';
 const bundle=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`
 import {createRoot} from 'react-dom/client';import Work from './src/components/industry/PropertyInternalMaintenanceBatch';localStorage.setItem('activeTenantId','${tenant}');createRoot(document.getElementById('root')!).render(<Work tenantId="${tenant}" visits={${JSON.stringify(visits)}} units={${JSON.stringify(units)}} disabled={false} onChanged={()=>{document.body.dataset.refreshed='true'}}/>);
 `},bundle:true,write:false,outfile:'hoa-workload-fixture.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))},
 plugins:[{name:'synthetic-auth',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const state={user:{id:'"+manager+"'},captureIdentity:()=>()=>true};export function useAuth(){return state}"}));}}]});
 let receipt:{id:string;requestId:string;ownerUserId:string;assigned:unknown[]}|undefined,writes=0,reads=0;
 await page.route('**/*',route=>{
  const r=route.request(),u=new URL(r.url()),answer=(json:unknown)=>route.fulfill({json,headers:{'Cache-Control':'private, no-store'}});
  if(u.origin!==origin)return route.abort();if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  expect(r.headers()['x-tenant-id']).toBe(tenant);
  if(u.pathname===base+'/owner-lookup')return answer({id:staff,membershipId:'member',name:'Verified worker'});
  if(u.pathname===base+'/batch-review'){const input=r.postDataJSON();expect(input.orders).toHaveLength(2);expect(input.orders[0].newScheduledDate).toBeUndefined();expect(input.orders[1].newScheduledDate).toBe('2027-01-02');return answer({review:{tenantId:tenant,ownerUserId:staff,ownerMembershipId:'member',ownerName:'Verified worker',digest:'a'.repeat(64),selected:input.orders.map((o:Record<string,string>,i:number)=>({...o,title:visits[i].title,property:'Pine',unit:units[i].data.unitCode,scheduledDate:o.newScheduledDate??'2027-01-01',priority:'standard',...(o.newScheduledDate?{dueDate:'2027-01-01',previousStatus:'assigned'}:{})}))}});}
  if(u.pathname===base+'/batch-bind'){writes++;const cmd=r.postDataJSON();expect(cmd.internalStaffOnlyConfirmed).toBe(true);expect(cmd.expectedDigest).toBe('a'.repeat(64));receipt={id:'batch',requestId:cmd.requestId,ownerUserId:staff,assigned:cmd.orders.map((o:{workId:string;unitId:string;workVersion:number;newScheduledDate?:string},i:number)=>({workId:o.workId,unitId:o.unitId,workVersion:o.workVersion+1,taskId:'task-'+i,taskVersion:1,receiptId:'receipt-'+i,...(o.newScheduledDate?{scheduledDate:o.newScheduledDate}:{})}))};return route.abort('failed');}
  if(u.pathname===base+'/batch-receipts/'+receipt?.requestId){reads++;return answer({receipt});}return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
 await page.getByText('Assign an internal maintenance workload',{exact:true}).click();await page.getByLabel('Internal worker account email').fill('staff@example.test');await page.getByRole('button',{name:'Verify workload staff account'}).click();
 await expect(page.getByText('Verified worker: Verified worker')).toBeVisible();await page.getByRole('checkbox',{name:/Repair 1/}).check();await page.getByRole('checkbox',{name:/Repair 2/}).check();await expect(page.getByRole('button',{name:'Review selected workload'})).toBeDisabled();await page.getByLabel('Workday for selected unscheduled orders').fill('2027-01-02');await page.getByRole('button',{name:'Review selected workload'}).click();
 await expect(page.getByRole('button',{name:'Assign all reviewed native orders'})).toBeDisabled();await page.getByLabel(/I verified every order/).check();await page.getByRole('button',{name:'Assign all reviewed native orders'}).click();await expect(page.getByText(/2 native assignments recorded/)).toBeVisible();expect(writes).toBe(1);expect(reads).toBe(1);
 await page.getByRole('button',{name:'Refresh current visit agenda'}).click();await expect(page.locator('body')).toHaveAttribute('data-refreshed','true');expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
