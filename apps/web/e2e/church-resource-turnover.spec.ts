import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Desktop coordinator and 390px custodian observe independent resource turnover without early release',async({page,browser})=>{
 const origin='http://127.0.0.1:42644',tenant='11111111-1111-1111-1111-111111111111',manager='22222222-2222-2222-2222-222222222222',staff='33333333-3333-3333-3333-333333333333';
 const resourceId='44444444-4444-4444-4444-444444444444',reservationId='55555555-5555-5555-5555-555555555555',taskId='66666666-6666-6666-6666-666666666666',membershipId='77777777-7777-7777-7777-777777777777';
 const base='/api/modules/church-ops/industry-operations/resource-turnover',path=base+'/'+reservationId,stamp='2027-01-01T00:00:00.000Z';
 const resource={id:resourceId,tenantId:tenant,kind:'church_resource',title:'Portable speaker',version:1,status:'active',data:{code:'AV-01',campusTimeZone:'Etc/UTC'},updatedAt:stamp};
 const reservation={id:reservationId,tenantId:tenant,kind:'resource_reservation',title:'Synthetic service equipment',version:2,status:'approved',data:{resourceId,date:'2027-01-02',setupStart:'09:00',useStart:'09:15',useEnd:'10:00',resetEnd:'10:30'},updatedAt:stamp};
 let taskStatus='',taskVersion=0,nativeStatus='approved',nativeVersion=2;
 const actions:any[]=[],receipts=new Map<string,any>(),reads:string[]=[];
 let completedReceipt:{receiptId:string;recordedAt:string}|null=null;
 const names:Record<string,string>={assign:'assigned',checkout:'checked-out',reset:'reset-reported',complete:'completed',withdraw:'withdrawn','archive-cancelled':'withdrawn'};
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import React from 'react';import {createRoot} from 'react-dom/client';import Work from './src/components/industry/ChurchResourceTurnover';import Workday from './src/components/industry/ChurchResourceWorkday';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");function Demo(){const [reservation,setReservation]=React.useState("+JSON.stringify(reservation)+");const [receipt,setReceipt]=React.useState('');return <><h1>Exact booked equipment</h1><p>Native reservation: {reservation.status}</p>{location.pathname==='/manager'?<Work resource={"+JSON.stringify(resource)+"} reservation={reservation} canManage={location.pathname==='/manager'} disabled={false} onCompleted={id=>{setReceipt(id);setReservation({...reservation,status:'completed',version:3})}}/>:<Workday tenantId={"+JSON.stringify(tenant)+"} records={["+JSON.stringify(resource)+",reservation]} canManage={false} disabled={false} reload={()=>{}}/>}{receipt&&<p>Native refresh receipt: {receipt}</p>}</>};createRoot(document.getElementById('root')).render(<Demo/>);"},
  bundle:true,write:false,outfile:'church-resource-turnover-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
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
  if(url.pathname===base+'/my-current'&&method==='GET')return answer({tenantId:tenant,manager:managerRole,unavailableCount:0,current:managerRole?[]:[{reservationId,reservationVersion:nativeVersion,resourceId,resourceVersion:1,status:taskStatus,setupAt:1798842000000,canCheckout:taskStatus==='assigned',canReset:taskStatus==='checked-out'}]});
  if(url.pathname===base+'/owner-lookup'&&method==='POST')return answer({id:staff,membershipId,name:'Verified custodian'});
  if(url.pathname===path&&method==='GET')return answer({tenantId:tenant,reservationId,resourceId,resourceVersion:1,reservationVersion:nativeVersion,reservationStatus:nativeStatus,manager:managerRole,canAssign:managerRole&&!taskStatus,
   task:taskStatus?{id:taskId,version:taskVersion,status:taskStatus,ownerUserId:staff,sourceCurrent:nativeStatus==='approved',canCheckout:!managerRole&&taskStatus==='assigned',
    canReset:!managerRole&&taskStatus==='checked-out',canReview:managerRole&&taskStatus==='reset-reported',canWithdraw:managerRole&&taskStatus==='assigned',canArchive:false,completion:completedReceipt,
    ...(managerRole?{ownerName:'Verified custodian',ownerCurrent:true}:{})}:null});
  if(url.pathname===path&&method==='POST'){
   const command=req.postDataJSON();expect(command.confirmed).toBe(true);expect(command.resourceId).toBe(resourceId);expect(command.reservationVersion).toBe(nativeVersion);
   if(command.action==='assign'){expect(command.ownerUserId).toBe(staff);expect(command.ownerMembershipId).toBe(membershipId);}
   else{expect(command.taskId).toBe(taskId);expect(command.taskVersion).toBe(taskVersion);}
   actions.push(command);taskVersion++;taskStatus=names[command.action];if(command.action==='complete'){nativeVersion++;nativeStatus='completed';}
   const receipt={id:crypto.randomUUID(),reservationId,resourceId,resourceVersion:1,reservationVersion:command.reservationVersion,requestId:command.requestId,taskId,taskVersion,action:command.action,taskStatus,nativeReservationVersion:nativeVersion,recordedAt:stamp};
   receipts.set(command.requestId,receipt);
   if(command.action==='complete')completedReceipt={receiptId:receipt.id,recordedAt:stamp};
   return route.abort('failed');
  }
  if(url.pathname.startsWith(path+'/receipt/')&&method==='GET'){const id=url.pathname.split('/').at(-1)!;reads.push(id);return answer({receipt:receipts.get(id)});}
  return answer({},404);
 });
 try{
  await setup(page,true);await setup(phone,false);await page.setViewportSize({width:1280,height:900});
  const js=bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text;
  await page.goto(origin+'/manager');await page.addScriptTag({content:js});const desk=page.getByRole('region',{name:'Assigned room/equipment turnover'});
  await desk.getByRole('button',{name:'Load exact turnover'}).click();
  await desk.getByLabel('Exact internal staff account email').fill('custodian@example.test');
  await desk.getByRole('button',{name:'Verify staff account'}).click();await expect(desk).toContainText('Verified internal account: Verified custodian');
  const confirm=async(target:typeof desk,label:string)=>{await target.getByRole('button',{name:label,exact:true}).click();
   await expect(target.getByRole('button',{name:'Confirm turnover action'})).toBeDisabled();await target.getByRole('checkbox').check();
   await target.getByRole('button',{name:'Confirm turnover action'}).click();};
  await confirm(desk,'Assign exact turnover');await expect(desk).toContainText('Current turnover: assigned');await expect(desk).toContainText('Verified assigned staff: Verified custodian');
  expect(actions).toHaveLength(1);
  await phone.goto(origin+'/staff');await phone.addScriptTag({content:js});const workday=phone.getByRole('region',{name:'My assigned resource work'});await workday.getByRole('button',{name:'Load my assigned resource duties'}).click();await expect(workday).toContainText('1 current duties');await workday.getByRole('button',{name:'Open my exact resource duty'}).click();const worker=phone.getByRole('region',{name:'Assigned room/equipment turnover'});
  await worker.getByRole('button',{name:'Load exact turnover'}).click();
  await expect(worker.getByRole('button',{name:'Independently verify return and complete reservation'})).toHaveCount(0);
  await confirm(worker,'Record observed setup and checkout');await expect(worker).toContainText('Current turnover: checked-out');
  await confirm(worker,'Report observed reset and return');await expect(worker).toContainText('Return reported; the native approval remains until separate manager completion');
  expect(nativeStatus).toBe('approved');expect(actions).toHaveLength(3);expect(await phone.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await desk.getByRole('button',{name:'Load exact turnover'}).click();await expect(desk).toContainText('Return reported; native approval remains');
  await confirm(desk,'Independently verify return and complete reservation');
  await expect(page.getByText('Native reservation: completed')).toBeVisible();await expect(page.getByText(/Native refresh receipt:/)).toBeVisible();
  await desk.getByRole('button',{name:'Load exact turnover'}).click();await expect(desk.getByText(/Verified native completion receipt:/)).toBeVisible();
  expect(actions.map(a=>a.action)).toEqual(['assign','checkout','reset','complete']);
  expect(reads).toEqual(actions.map(a=>a.requestId));expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
 }finally{await phoneContext.close();}
});
