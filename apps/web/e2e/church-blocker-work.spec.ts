import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Desktop manager assigns and independently resolves native blocker after 390px staff execution',async({page,browser})=>{
 const origin='http://127.0.0.1:41908',tenant='11111111-1111-1111-1111-111111111111',manager='22222222-2222-2222-2222-222222222222',staff='33333333-3333-3333-3333-333333333333';
 const serviceId='44444444-4444-4444-4444-444444444444',blockerId='55555555-5555-5555-5555-555555555555',taskId='66666666-6666-6666-6666-666666666666',membershipId='77777777-7777-7777-7777-777777777777';
 const base='/api/modules/church-ops/industry-operations/blocker-work',path=base+'/'+blockerId,stamp='2027-01-01T00:00:00.000Z';
 const service={id:serviceId,tenantId:tenant,kind:'service',title:'Synthetic Sunday',version:1,status:'planned',data:{date:'2027-01-02'},updatedAt:stamp};
 const blocker={id:blockerId,tenantId:tenant,kind:'service_blocker',title:'Synthetic equipment setup',version:1,status:'open',data:{serviceId,owner:'AV',due:'2027-01-01',detail:'Verify equipment setup',decision:''},updatedAt:stamp};
 let taskStatus='',taskVersion=0,nativeStatus='open',nativeVersion=1;
 const actions:any[]=[],receipts=new Map<string,any>(),reads:string[]=[];
 const names:Record<string,string>={assign:'assigned',acknowledge:'acknowledged',submit:'submitted',return:'acknowledged',resolve:'resolved',withdraw:'withdrawn'};
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import React from 'react';import {createRoot} from 'react-dom/client';import Work from './src/components/industry/ChurchBlockerWork';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");function Demo(){const [blocker,setBlocker]=React.useState("+JSON.stringify(blocker)+");const [receipt,setReceipt]=React.useState('');return <><h1>Exact service setup</h1><p>Native blocker: {blocker.status}</p><Work service={"+JSON.stringify(service)+"} blocker={blocker} canManage={location.pathname==='/manager'} disabled={false} onResolved={id=>{setReceipt(id);setBlocker({...blocker,status:'resolved',version:2})}}/>{receipt&&<p>Native refresh receipt: {receipt}</p>}</>};createRoot(document.getElementById('root')).render(<Demo/>);"},
  bundle:true,write:false,outfile:'church-blocker-work-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));
   b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const user={id:location.pathname==='/manager'?"+JSON.stringify(manager)+":"+JSON.stringify(staff)+"};const state={user,captureIdentity:()=>()=>true};export function useAuth(){return state};"}));
  }}]});
 const phoneContext=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'}),phone=await phoneContext.newPage();
 const setup=async(target:typeof page,managerRole:boolean)=>target.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url()),method=req.method(),answer=(json:any,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private, no-store'}});
  if(url.origin!==origin)return route.abort();
  if(url.pathname==='/manager'||url.pathname==='/staff')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
  if(url.pathname===base+'/owner-lookup'&&method==='POST')return answer({id:staff,membershipId,name:'Verified staff'});
  if(url.pathname===path&&method==='GET')return answer({tenantId:tenant,blockerId,serviceId,serviceVersion:1,blockerVersion:nativeVersion,blockerStatus:nativeStatus,manager:managerRole,
   task:taskStatus?{id:taskId,version:taskVersion,status:taskStatus,ownerUserId:staff,sourceCurrent:nativeStatus==='open',canWork:!managerRole&&nativeStatus==='open',canReview:managerRole&&taskStatus==='submitted',...(managerRole?{ownerName:'Verified staff',ownerCurrent:true}:{})}:null});
  if(url.pathname===path&&method==='POST'){
   const command=req.postDataJSON();expect(command.confirmed).toBe(true);expect(command.serviceId).toBe(serviceId);expect(command.blockerVersion).toBe(nativeVersion);
   if(command.action==='assign'){expect(command.ownerUserId).toBe(staff);expect(command.ownerMembershipId).toBe(membershipId);}
   else{expect(command.taskId).toBe(taskId);expect(command.taskVersion).toBe(taskVersion);}
   actions.push(command);taskVersion++;taskStatus=names[command.action];if(command.action==='resolve'){nativeVersion++;nativeStatus='resolved';}
   const receipt={id:crypto.randomUUID(),blockerId,serviceId,serviceVersion:1,blockerVersion:command.blockerVersion,requestId:command.requestId,taskId,taskVersion,action:command.action,taskStatus,nativeBlockerVersion:nativeVersion,recordedAt:stamp};
   receipts.set(command.requestId,receipt);return route.abort('failed');
  }
  if(url.pathname.startsWith(path+'/receipt/')&&method==='GET'){const id=url.pathname.split('/').at(-1)!;reads.push(id);return answer({receipt:receipts.get(id)});}
  return answer({},404);
 });
 try{
  await setup(page,true);await setup(phone,false);await page.setViewportSize({width:1280,height:900});
  const js=bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text;
  await page.goto(origin+'/manager');await page.addScriptTag({content:js});
  const desk=page.getByRole('region',{name:'Assigned operational blocker work'});
  await desk.getByRole('button',{name:'Load exact blocker work'}).click();
  await desk.getByLabel('Exact internal staff account email').fill('synthetic@example.test');
  await desk.getByRole('button',{name:'Verify staff account'}).click();await expect(desk).toContainText('Verified internal account: Verified staff');
  const confirm=async(target:typeof desk,label:string)=>{await target.getByRole('button',{name:label,exact:true}).click();
   await expect(target.getByRole('button',{name:'Confirm operational action'})).toBeDisabled();await target.getByRole('checkbox').check();
   await target.getByRole('button',{name:'Confirm operational action'}).click();};
  await confirm(desk,'Assign exact blocker');await expect(desk).toContainText('Current task: assigned');await expect(desk).toContainText('Verified assigned staff: Verified staff');expect(actions).toHaveLength(1);
  await phone.goto(origin+'/staff');await phone.addScriptTag({content:js});const worker=phone.getByRole('region',{name:'Assigned operational blocker work'});
  await worker.getByRole('button',{name:'Load exact blocker work'}).click();
  await expect(worker.getByRole('button',{name:'Independently review and resolve native blocker'})).toHaveCount(0);
  await confirm(worker,'Acknowledge assigned work');await expect(worker).toContainText('Current task: acknowledged');
  await confirm(worker,'Report operational work complete');await expect(worker).toContainText('Blocker remains open until separate manager resolution');
  expect(nativeStatus).toBe('open');expect(actions).toHaveLength(3);expect(await phone.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await desk.getByRole('button',{name:'Load exact blocker work'}).click();await expect(desk).toContainText('Work submitted; blocker remains open');
  await confirm(desk,'Return for more internal work');await expect(desk).toContainText('Current task: acknowledged');
  await worker.getByRole('button',{name:'Load exact blocker work'}).click();await confirm(worker,'Report operational work complete');
  await expect(worker).toContainText('Work submitted');expect(nativeStatus).toBe('open');
  await desk.getByRole('button',{name:'Load exact blocker work'}).click();await confirm(desk,'Independently review and resolve native blocker');
  await expect(page.getByText('Native blocker: resolved')).toBeVisible();await expect(page.getByText(/Native refresh receipt:/)).toBeVisible();
  expect(actions.map(a=>a.action)).toEqual(['assign','acknowledge','submit','return','submit','resolve']);
  expect(reads).toEqual(actions.map(a=>a.requestId));expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
 }finally{await phoneContext.close();}
});
