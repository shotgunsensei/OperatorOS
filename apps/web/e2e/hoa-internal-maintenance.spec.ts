import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Desktop manager binds exact internal work, 390px staff acknowledges and reports, independent native review returns and accepts',async({page,browser})=>{
 const origin='http://127.0.0.1:42644',tenant='11111111-1111-1111-1111-111111111111',manager='22222222-2222-2222-2222-222222222222',staff='33333333-3333-3333-3333-333333333333';
 const unitId='44444444-4444-4444-4444-444444444444',workId='55555555-5555-5555-5555-555555555555',taskId='66666666-6666-6666-6666-666666666666',membershipId='77777777-7777-7777-7777-777777777777';
 const base='/api/modules/hoa-property-management/industry-operations/internal-maintenance',path=base+'/'+workId,stamp='2027-01-01T00:00:00.000Z';
 const unit={id:unitId,tenantId:tenant,kind:'unit',title:'Synthetic unit',version:1,status:'active',data:{unitCode:'UNIT-1'},updatedAt:stamp};
 const work={id:workId,tenantId:tenant,kind:'maintenance',title:'Synthetic scheduled latch check',version:3,status:'scheduled',data:{unitId,description:'Fictional internal work',scheduledDate:'2027-01-02',resolution:null as string|null},updatedAt:stamp};
 let taskStatus='',taskVersion=0;
 const actions:any[]=[],receipts=new Map<string,any>(),reads:string[]=[];
 let acceptance:{receiptId:string;recordedAt:string}|null=null;
 const names:Record<string,string>={bind:'bound',acknowledge:'acknowledged',submit:'submitted',return:'bound',accept:'accepted',withdraw:'withdrawn'};
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import React from 'react';import {createRoot} from 'react-dom/client';import Work from './src/components/industry/PropertyInternalMaintenance';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");function Demo(){const [work,setWork]=React.useState(JSON.parse(localStorage.getItem('fixtureWork')||'null'));const [receipt,setReceipt]=React.useState('');async function refresh(){setWork(await (await fetch('/fixture/current')).json())}return <><h1>Exact native maintenance order</h1><button onClick={()=>void refresh()}>Refresh native order</button><p>Native work: {work.status}</p><p>Native version: {work.version}</p>{work.data.resolution&&<p>Resolution: {work.data.resolution}</p>}<Work unit={"+JSON.stringify(unit)+"} work={work} canManage={location.pathname==='/manager'} disabled={false} onChanged={id=>{setReceipt(id);void refresh()}}/>{receipt&&<p>Native refresh receipt: {receipt}</p>}</>};createRoot(document.getElementById('root')).render(<Demo/>);"},
  bundle:true,write:false,outfile:'hoa-internal-maintenance-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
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
  if(url.pathname==='/fixture/current')return answer(work);
  if(url.pathname===base+'/owner-lookup'&&method==='POST')return answer({id:staff,membershipId,name:'Verified staff'});
  if(url.pathname===path&&method==='GET')return answer({tenantId:tenant,workId,unitId,unitVersion:1,workVersion:work.version,workStatus:work.status,manager:managerRole,canBind:managerRole&&!taskStatus,
   task:taskStatus?{id:taskId,version:taskVersion,status:taskStatus,ownerUserId:staff,sourceCurrent:true,
    canAcknowledge:!managerRole&&taskStatus==='bound',canSubmit:!managerRole&&taskStatus==='acknowledged',canReview:managerRole&&taskStatus==='submitted',canWithdraw:managerRole&&taskStatus!=='accepted',
    acceptance,...(managerRole?{ownerName:'Verified staff',ownerCurrent:true}:{})}:null});
  if(url.pathname===path&&method==='POST'){
   const c=req.postDataJSON();expect(c.confirmed).toBe(true);expect(c.unitId).toBe(unitId);expect(c.workVersion).toBe(work.version);
   if(c.action==='bind'){expect(c.ownerUserId).toBe(staff);expect(c.ownerMembershipId).toBe(membershipId);expect(c.internalStaffOnlyConfirmed).toBe(true);}
   else{expect(c.taskId).toBe(taskId);expect(c.taskVersion).toBe(taskVersion);}
   actions.push(c);taskVersion++;taskStatus=names[c.action];
   if(c.action==='bind')work.version++;
   if(c.action==='submit'){work.version++;work.status='awaiting_acceptance';work.data.resolution=c.resolution;}
   if(c.action==='return'){work.version++;work.status='scheduled';work.data.resolution=null;}
   if(c.action==='accept'){work.version++;work.status='accepted';}
   const receipt={id:crypto.randomUUID(),workId,unitId,unitVersion:1,workVersion:c.workVersion,requestId:c.requestId,taskId,taskVersion,action:c.action,taskStatus,nativeWorkVersion:work.version,nativeStatus:work.status,recordedAt:stamp};
   receipts.set(c.requestId,receipt);if(c.action==='accept')acceptance={receiptId:receipt.id,recordedAt:stamp};
   return route.abort('failed');
  }
  if(url.pathname.startsWith(path+'/receipt/')&&method==='GET'){const id=url.pathname.split('/').at(-1)!;reads.push(id);return answer({receipt:receipts.get(id)});}
  return answer({},404);
 });
 try{
  await setup(page,true);await setup(phone,false);await page.setViewportSize({width:1280,height:900});
  const js=bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text;
  const open=async(target:typeof page,role:string)=>{await target.goto(origin+'/'+role);await target.evaluate(w=>localStorage.setItem('fixtureWork',JSON.stringify(w)),work);await target.addScriptTag({content:js});};
  await open(page,'manager');const desk=page.getByRole('region',{name:'Verified internal staff work'});
  const load=async(target:typeof desk)=>target.getByRole('button',{name:'Load exact internal work'}).click();
  await load(desk);
  await desk.getByLabel('Exact internal staff account email').fill('staff@example.test');
  await desk.getByRole('button',{name:'Verify staff account'}).click();await expect(desk).toContainText('Verified internal account: Verified staff');
  const confirm=async(target:typeof desk,label:string)=>{await target.getByRole('button',{name:label,exact:true}).click();
   await expect(target.getByRole('button',{name:'Confirm internal work action'})).toBeDisabled();await target.getByRole('checkbox').check();
   await target.getByRole('button',{name:'Confirm internal work action'}).click();};
  await confirm(desk,'Bind exact internal staff');await expect(page.getByText(/Native refresh receipt:/)).toBeVisible();await expect(page.getByText('Native version: 4')).toBeVisible();await load(desk);
  await expect(desk).toContainText('Current internal work: bound');await expect(desk).toContainText('Verified assigned staff: Verified staff');
  await open(phone,'staff');const worker=phone.getByRole('region',{name:'Verified internal staff work'});
  await load(worker);await expect(worker.getByRole('button',{name:'Independently accept exact native work'})).toHaveCount(0);
  await confirm(worker,'Acknowledge scheduled work');await expect(worker).toContainText('Current internal work: acknowledged');
  const resolution='Synthetic latch tightened and cycled twice.';
  await worker.getByLabel(/Operational completion only/).fill(resolution);
  await confirm(worker,'Submit operational completion');await expect(phone.getByText('Native work: awaiting_acceptance')).toBeVisible();
  expect(work.status).toBe('awaiting_acceptance');expect(actions).toHaveLength(3);
  await page.getByRole('button',{name:'Refresh native order'}).click();await expect(page.getByText('Resolution: '+resolution)).toBeVisible();await load(desk);
  await expect(desk).toContainText('Submitted; manager acceptance pending');
  await confirm(desk,'Return for additional internal work');await expect(page.getByText('Native work: scheduled')).toBeVisible();
  await phone.getByRole('button',{name:'Refresh native order'}).click();await expect(phone.getByText('Native work: scheduled')).toBeVisible();await load(worker);
  await confirm(worker,'Acknowledge scheduled work');await expect(worker).toContainText('Current internal work: acknowledged');
  await worker.getByLabel(/Operational completion only/).fill(resolution);await confirm(worker,'Submit operational completion');
  await expect(phone.getByText('Native work: awaiting_acceptance')).toBeVisible();
  expect(await phone.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole('button',{name:'Refresh native order'}).click();await expect(page.getByText('Native work: awaiting_acceptance')).toBeVisible();await load(desk);
  await confirm(desk,'Independently accept exact native work');await expect(page.getByText('Native work: accepted')).toBeVisible();await load(desk);
  await expect(desk.getByText(/Verified native acceptance receipt:/)).toBeVisible();
  expect(actions.map(a=>a.action)).toEqual(['bind','acknowledge','submit','return','acknowledge','submit','accept']);
  expect(reads).toEqual(actions.map(a=>a.requestId));expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
 }finally{await phoneContext.close();}
});
